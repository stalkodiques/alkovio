param(
    [Parameter(Mandatory)][ValidateSet('tv', 'mobile', 'desktop')][string]$Target,
    [Parameter(Mandatory)][string]$WorkDirectory,
    [Parameter(Mandatory)][string]$JavaHome,
    [Parameter(Mandatory)][string]$AndroidSdk,
    [string]$PackageDirectory = $PSScriptRoot,
    [string]$ArchivePath
)

$ErrorActionPreference = 'Stop'
if (-not $IsWindows) { throw 'Cette préparation cible les runners Windows.' }
$packageRoot = (Resolve-Path -LiteralPath $PackageDirectory).Path
$javaRoot = (Resolve-Path -LiteralPath $JavaHome).Path
$sdkRoot = (Resolve-Path -LiteralPath $AndroidSdk).Path
$workRoot = [IO.Path]::GetFullPath($WorkDirectory)
$specification = @{
    tv = @{ Repository = 'NuvioTV'; Commit = 'd96970ca74498138ffcda781c07507071b1e6dbb'; ArchiveSha256 = '683aaea302527fc93fa7b3bfb886fddc22be098409bf5903dafc0a05fd39faf5'; Platform = 'android-36'; BuildTools = '35.0.0'; Java = 21; Identity = 'fr.alkoscan.nuviotest.tv' }
    mobile = @{ Repository = 'NuvioMobile'; Commit = '333093ab112a1663b9f27f40d461ab78e023ff0e'; ArchiveSha256 = 'aab479cce7e1af31f5166b1c4f248a0b3dffc1f9dfe70fc0e78df8405d348da2'; Platform = 'android-37.1'; BuildTools = '37.0.0'; Java = 25; Identity = 'fr.alkoscan.nuviotest.mobile' }
    desktop = @{ Repository = 'NuvioDesktop'; Commit = '1d282e566d35438e20906bf5e71ac8cabef03797'; ArchiveSha256 = 'b0001f52e71e502a1fb5e283ce4c2058bc88ca3ec05e589bcbe214f866909075'; Platform = 'android-37.1'; BuildTools = '37.0.0'; Java = 25; Identity = 'AlkoscanNuvioTest' }
}[$Target]
$expectedUrl = "https://codeload.github.com/NuvioMedia/$($specification.Repository)/zip/$($specification.Commit)"
$manifestFile = if ($Target -eq 'tv') { 'tv/sources.json' } else { "$Target/provenance.json" }
$manifest = Get-Content -LiteralPath (Join-Path $packageRoot $manifestFile) -Raw | ConvertFrom-Json
$upstream = if ($Target -eq 'tv') { $manifest.upstream } else { $manifest }
$archiveUrl = if ($Target -eq 'tv') { $upstream.archiveUrl } else { $manifest.archiveUrl }
if ($upstream.commit -cne $specification.Commit -or $upstream.archiveSha256 -cne $specification.ArchiveSha256 -or $archiveUrl -cne $expectedUrl) {
    throw 'La provenance ne correspond pas au dépôt officiel et au commit épinglés.'
}
foreach ($required in @((Join-Path $javaRoot 'bin/java.exe'), (Join-Path $sdkRoot "platforms/$($specification.Platform)/android.jar"), (Join-Path $sdkRoot "build-tools/$($specification.BuildTools)/aapt2.exe"))) {
    if (-not (Test-Path -LiteralPath $required -PathType Leaf)) { throw 'JDK ou SDK requis absent. Préparer les outils du runner avant les sources.' }
}
$patchRelative = if ($Target -eq 'tv') { 'tv/patches/0001-alkoscan-full-tv.patch' } else { "$Target/alkoscan-test.patch" }
$patchFile = Join-Path $packageRoot $patchRelative
$patchHash = (Get-FileHash -LiteralPath $patchFile -Algorithm SHA256).Hash.ToLowerInvariant()
if ($Target -ne 'tv' -and ($manifest.patchSha256 -notmatch '^[0-9a-f]{64}$' -or $patchHash -cne $manifest.patchSha256)) {
    throw 'Empreinte du correctif différente de sa provenance.'
}
if (Test-Path -LiteralPath $workRoot) { throw 'Choisir un nouveau dossier de préparation : aucun fichier existant ne sera remplacé.' }
$null = New-Item -ItemType Directory -Path $workRoot
$download = Join-Path $workRoot "upstream-$Target.zip"
if ($ArchivePath) {
    Copy-Item -LiteralPath (Resolve-Path -LiteralPath $ArchivePath).Path -Destination $download
} else {
    Invoke-WebRequest -Uri $expectedUrl -OutFile $download -TimeoutSec 300 -MaximumRedirection 0
}
if ((Get-FileHash -LiteralPath $download -Algorithm SHA256).Hash.ToLowerInvariant() -cne $specification.ArchiveSha256) {
    throw "Empreinte de l’archive différente des sources épinglées. Construction arrêtée."
}
$unpack = Join-Path $workRoot 'upstream'
Expand-Archive -LiteralPath $download -DestinationPath $unpack
$source = Join-Path $unpack "$($specification.Repository)-$($specification.Commit)"
if (-not (Test-Path -LiteralPath (Join-Path $source 'gradlew.bat') -PathType Leaf)) { throw "Structure inattendue dans l’archive vérifiée." }
Push-Location -LiteralPath $source
try {
    & git -c core.autocrlf=false -c core.longpaths=true apply --check $patchFile
    if ($LASTEXITCODE -ne 0) { throw 'Le correctif ne correspond pas aux sources vérifiées.' }
    if ($Target -ne 'tv') {
        & git -c core.autocrlf=false -c core.longpaths=true apply $patchFile
        if ($LASTEXITCODE -ne 0) { throw 'Application du correctif impossible.' }
    }
} finally { Pop-Location }
if ($Target -eq 'tv') {
    & (Join-Path $packageRoot 'tv/Reappliquer-TV.ps1') -SourceDirectory $source | Write-Host
} else {
    $sourcePrefix = $source.TrimEnd('\', '/') + [IO.Path]::DirectorySeparatorChar
    foreach ($entry in $manifest.changedFiles) {
        $file = [IO.Path]::GetFullPath((Join-Path $source $entry.path))
        if (-not $file.StartsWith($sourcePrefix, [StringComparison]::OrdinalIgnoreCase) -or $entry.sha256 -notmatch '^[0-9a-f]{64}$') { throw 'Chemin ou empreinte de correctif invalide.' }
        if (-not (Test-Path -LiteralPath $file -PathType Leaf) -or (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant() -cne $entry.sha256) {
            throw "Empreinte du fichier corrigé différente : $($entry.path)"
        }
    }
}
$toolCache = Join-Path $workRoot 'build-cache'
$null = New-Item -ItemType Directory -Path $toolCache
$receiptFile = Join-Path $workRoot 'build-provenance.json'
[ordered]@{
    formatVersion = 1
    target = $Target
    upstreamRepository = "https://github.com/NuvioMedia/$($specification.Repository)"
    upstreamCommit = $specification.Commit
    upstreamArchiveSha256 = $specification.ArchiveSha256
    patchSha256 = $patchHash
    variant = $(if ($Target -eq 'desktop') { 'portableWindows' } else { 'fullDebug' })
    applicationId = $specification.Identity
    javaMajor = $specification.Java
    androidPlatform = $specification.Platform
} | ConvertTo-Json | Set-Content -LiteralPath $receiptFile -Encoding utf8
[PSCustomObject]@{
    SourceDirectory = $source
    ToolCache = $toolCache
    JavaDirectory = $javaRoot
    AndroidSdkDirectory = $sdkRoot
    ProvenanceFile = $receiptFile
}
