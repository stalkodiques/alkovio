param(
  [Parameter(Mandatory)][ValidateSet('tv', 'mobile', 'desktop')][string]$Target,
  [Parameter(Mandatory)][string]$SourceDirectory,
  [Parameter(Mandatory)][string]$ToolCache,
  [string]$JavaDirectory,
  [string]$AndroidSdkDirectory,
  [string]$WebView2Directory,
  [ValidateRange(1024, 8192)][int]$KotlinHeapMiB = 4096,
  [switch]$TestsOnly,
  [string[]]$Tasks
)
$ErrorActionPreference = 'Stop'
$sourcePath = (Resolve-Path -LiteralPath $SourceDirectory).Path
$cachePath = [IO.Path]::GetFullPath($ToolCache)
$jdkPath = if ($JavaDirectory) { (Resolve-Path -LiteralPath $JavaDirectory).Path } else { Join-Path $cachePath $(if ($Target -eq 'tv') { 'jdk-21' } else { 'jdk-25' }) }
$sdkPath = if ($AndroidSdkDirectory) { (Resolve-Path -LiteralPath $AndroidSdkDirectory).Path } else { Join-Path $cachePath 'android-sdk' }
$platform = if ($Target -eq 'tv') { 'platforms/android-36/android.jar' } else { 'platforms/android-37.1/android.jar' }
foreach ($required in @((Join-Path $sourcePath 'gradlew.bat'), (Join-Path $jdkPath 'bin/java.exe'), (Join-Path $sdkPath $platform))) {
  if (!(Test-Path -LiteralPath $required)) { throw 'Sources ou outils de compilation incomplets. Consulter README.md.' }
}
$environmentNames = @('JAVA_HOME','PATH','ANDROID_SDK_ROOT','ANDROID_HOME','ANDROID_USER_HOME','GRADLE_USER_HOME','NUVIO_SUPABASE_URL','NUVIO_SUPABASE_ANON_KEY')
$previousEnvironment = @{}
foreach ($name in $environmentNames) { $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process') }
$originalDirectory = Get-Location
$temporaryProperties = $null
try {
  $env:JAVA_HOME = $jdkPath
  $env:PATH = (Join-Path $jdkPath 'bin') + [IO.Path]::PathSeparator + $env:PATH
  $env:ANDROID_SDK_ROOT = $sdkPath
  $env:ANDROID_HOME = $sdkPath
  $env:ANDROID_USER_HOME = Join-Path $cachePath 'android-user'
  $env:GRADLE_USER_HOME = Join-Path $cachePath 'gradle'
  New-Item -ItemType Directory -Force -Path $env:ANDROID_USER_HOME, $env:GRADLE_USER_HOME | Out-Null
  # The upstream generation task declares this optional file as a Gradle input
  # even when configuration comes entirely from the process environment.
  $propertiesPath = Join-Path $sourcePath 'local.properties'
  if (!(Test-Path -LiteralPath $propertiesPath)) {
    New-Item -ItemType File -Path $propertiesPath -Value '# Temporary empty input for the Alkoscan test build.' | Out-Null
    $temporaryProperties = @{ Path = $propertiesPath; Hash = (Get-FileHash -LiteralPath $propertiesPath -Algorithm SHA256).Hash }
  }
  # This is Nuvio's documented PUBLIC client configuration, never a user token.
  # Keep the discovered key in this process only. Do not copy generated build
  # sources, Gradle caches or local.properties into the development package.
  if (!$env:NUVIO_SUPABASE_URL -or !$env:NUVIO_SUPABASE_ANON_KEY) {
    try {
      $response = Invoke-WebRequest -Uri 'https://nuvio.tv/docs/server-api' -TimeoutSec 30 -MaximumRedirection 0
      $document = [string]$response.Content
      if ([Text.Encoding]::UTF8.GetByteCount($document) -gt 1048576 -or !$document.Contains('https://api.nuvio.tv')) { throw 'Unexpected public document.' }
      $publicKeys = @([regex]::Matches($document, 'sb_publishable_[A-Za-z0-9_-]{20,256}') | ForEach-Object Value | Select-Object -Unique)
      if ($publicKeys.Count -ne 1) { throw 'Unexpected public configuration.' }
      $env:NUVIO_SUPABASE_URL = 'https://api.nuvio.tv'
      $env:NUVIO_SUPABASE_ANON_KEY = $publicKeys[0]
    } catch { throw 'Configuration publique Nuvio indisponible. Aucun compte personnel ni fichier privé ne sera utilisé.' }
  }
  if (!$Tasks) {
    $Tasks = switch ($Target) {
      'tv' { @(':app:testFullDebugUnitTest', '--tests', 'com.nuvio.tv.core.plugin.AlkoscanPluginProfileTest', '--tests', 'com.nuvio.tv.core.plugin.PluginBinaryFetchTest') }
      'mobile' { @(':composeApp:testAndroidHostTest', '--tests', 'com.nuvio.app.features.plugins.Alkoscan*') }
      'desktop' { @(':composeApp:desktopTest', '--tests', 'com.nuvio.app.features.plugins.Alkoscan*') }
    }
    # --tests applies to a test task only. Run packaging as a second invocation.
  }
  Set-Location -LiteralPath $sourcePath
  $options = @('--no-daemon', '--no-configuration-cache', '--stacktrace', '--max-workers=2', '-Dorg.gradle.jvmargs=-Xmx3072m -XX:MaxMetaspaceSize=768m -Dfile.encoding=UTF-8', "-Pkotlin.daemon.jvmargs=-Xmx${KotlinHeapMiB}m")
  if ($Target -eq 'mobile') { $options += '-Pnuvio.android.distribution=full' }
  if ($Target -eq 'desktop') {
    if (!$WebView2Directory) { $WebView2Directory = Join-Path $cachePath 'webview2-1.0.4078.44' }
    if (!(Test-Path -LiteralPath (Join-Path $WebView2Directory 'build/native/x64/WebView2Loader.dll.lib'))) { throw 'Exécutez Prepare-WebView2.ps1 avant de compiler Desktop.' }
    $options += "-Pnuvio.webview2.dir=$WebView2Directory"
    # Same Temurin 25 packaging option as NuvioDesktop's pinned official CI:
    # .github/workflows/desktop-release.yml, Windows "Build MSI" step.
    $options += '-Pcompose.desktop.packaging.checkJdkVendor=false'
  }
  & .\gradlew.bat @Tasks @options
  if ($LASTEXITCODE -ne 0) { throw "Échec de compilation ou des tests $Target (code $LASTEXITCODE)." }
  if (!$TestsOnly) {
    $packageTask = switch ($Target) { 'tv' { ':app:assembleFullDebug' }; 'mobile' { ':androidApp:assembleFullDebug' }; 'desktop' { ':composeApp:createDistributable' } }
    $packageOptions = @($options)
    if ($Target -eq 'tv') {
      # Zipflinger holds large native-library byte arrays while writing the
      # four ABI APKs and the universal APK. Keep packaging serial and give
      # this invocation its own heap; test and compiler limits stay unchanged.
      $packageOptions = @($options | ForEach-Object {
        if ($_ -eq '--max-workers=2') { '--max-workers=1' }
        elseif ($_ -like '-Dorg.gradle.jvmargs=*') { '-Dorg.gradle.jvmargs=-Xmx5120m -XX:MaxMetaspaceSize=768m -Dfile.encoding=UTF-8' }
        else { $_ }
      })
    }
    & .\gradlew.bat $packageTask @packageOptions
    if ($LASTEXITCODE -ne 0) { throw "Échec du paquet $Target (code $LASTEXITCODE)." }
  }
} finally {
  Set-Location -LiteralPath $originalDirectory
  if ($temporaryProperties -and (Test-Path -LiteralPath $temporaryProperties.Path) -and (Get-FileHash -LiteralPath $temporaryProperties.Path -Algorithm SHA256).Hash -eq $temporaryProperties.Hash) {
    Remove-Item -LiteralPath $temporaryProperties.Path
  }
  foreach ($name in $environmentNames) { [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name], 'Process') }
}
