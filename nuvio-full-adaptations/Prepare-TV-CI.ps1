param(
    [Parameter(Mandatory = $true)][string]$WorkDirectory,
    [Parameter(Mandatory = $true)][string]$JavaHome,
    [Parameter(Mandatory = $true)][string]$AndroidSdk,
    [string]$PackageDirectory = $PSScriptRoot,
    [string]$ArchivePath
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Cette préparation est prévue pour le build TV Windows.' }
$packageRoot = (Resolve-Path -LiteralPath $PackageDirectory).Path
$javaRoot = (Resolve-Path -LiteralPath $JavaHome).Path
$sdkRoot = (Resolve-Path -LiteralPath $AndroidSdk).Path
$workRoot = [IO.Path]::GetFullPath($WorkDirectory)
$manifest = Get-Content -LiteralPath (Join-Path $packageRoot 'tv/sources.json') -Raw | ConvertFrom-Json

foreach ($required in @((Join-Path $javaRoot 'bin/java.exe'), (Join-Path $sdkRoot 'platforms/android-36/android.jar'), (Join-Path $sdkRoot 'build-tools/35.0.0/aapt2.exe'))) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw 'JDK 21, Android 36 et Build Tools 35 doivent être préparés avant cette étape.' }
}
if ($manifest.upstream.commit -notmatch '^[0-9a-f]{40}$' -or $manifest.upstream.archiveSha256 -notmatch '^[0-9a-f]{64}$') {
    throw 'La provenance TV est invalide.'
}
$expectedUrl = "https://codeload.github.com/NuvioMedia/NuvioTV/zip/$($manifest.upstream.commit)"
if ($manifest.upstream.archiveUrl -cne $expectedUrl) { throw 'La provenance doit désigner le commit TV épinglé sur le dépôt officiel.' }
if (Test-Path -LiteralPath $workRoot) { throw 'Choisir un nouveau dossier de préparation : aucun fichier existant ne sera remplacé.' }
$null = New-Item -ItemType Directory -Path $workRoot

$download = Join-Path $workRoot 'upstream-tv.zip'
if ($ArchivePath) {
    Copy-Item -LiteralPath (Resolve-Path -LiteralPath $ArchivePath).Path -Destination $download
} else {
    Invoke-WebRequest -Uri $expectedUrl -OutFile $download -TimeoutSec 300 -MaximumRedirection 0
}
if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash.ToLowerInvariant() -cne $manifest.upstream.archiveSha256) {
    throw 'Empreinte de cette archive TV différente du commit livré. Aucune source ne sera compilée.'
}

$unpack = Join-Path $workRoot 'upstream'
Expand-Archive -LiteralPath $download -DestinationPath $unpack
$source = Join-Path $unpack "NuvioTV-$($manifest.upstream.commit)"
if (-not (Test-Path -LiteralPath (Join-Path $source 'gradlew.bat') -PathType Leaf)) { throw 'Structure inattendue dans cette archive TV vérifiée.' }
Push-Location -LiteralPath $source
try {
    & git apply --check (Join-Path $packageRoot 'tv/patches/0001-alkoscan-full-tv.patch')
    if ($LASTEXITCODE -ne 0) { throw 'Le correctif TV ne correspond pas aux sources vérifiées.' }
} finally { Pop-Location }
& (Join-Path $packageRoot 'tv/Reappliquer-TV.ps1') -SourceDirectory $source | Write-Host

# Seuls les caches Gradle et les données Android de test résident ici. Les
# paramètres explicites réutilisent les JDK/SDK du runner sans copie ni junction.
$toolCache = Join-Path $workRoot 'build-cache'
$null = New-Item -ItemType Directory -Path $toolCache

$receipt = [ordered]@{
    formatVersion = 1
    target = 'tv'
    upstreamCommit = $manifest.upstream.commit
    upstreamArchiveSha256 = $manifest.upstream.archiveSha256
    variant = 'fullDebug'
    applicationId = $manifest.applicationId
    patchSha256 = (Get-FileHash -LiteralPath (Join-Path $packageRoot 'tv/patches/0001-alkoscan-full-tv.patch') -Algorithm SHA256).Hash.ToLowerInvariant()
}
$receipt | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $workRoot 'build-provenance.json') -Encoding utf8
[PSCustomObject]@{
    SourceDirectory = $source
    ToolCache = $toolCache
    JavaDirectory = $javaRoot
    AndroidSdkDirectory = $sdkRoot
    ProvenanceFile = (Join-Path $workRoot 'build-provenance.json')
}
