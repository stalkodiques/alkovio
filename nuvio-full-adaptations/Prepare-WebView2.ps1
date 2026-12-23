param([Parameter(Mandatory)][string]$ToolCache)
$ErrorActionPreference = 'Stop'
# Version pinned by the upstream NuvioDesktop workflow at the commit in desktop/provenance.json.
$version = '1.0.4078.44'
$cachePath = [IO.Path]::GetFullPath($ToolCache)
$targetPath = [IO.Path]::GetFullPath((Join-Path $cachePath "webview2-$version"))
if (!$targetPath.StartsWith($cachePath.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Chemin hors cache.' }
$required = Join-Path $targetPath 'build/native/x64/WebView2Loader.dll.lib'
if (!(Test-Path -LiteralPath $required)) {
  New-Item -ItemType Directory -Force -Path $cachePath | Out-Null
  $base = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/$version/microsoft.web.webview2.$version.nupkg"
  $archivePath = Join-Path $cachePath "webview2-$version.nupkg"
  if (!(Test-Path -LiteralPath $archivePath)) { Invoke-WebRequest -Uri $base -OutFile $archivePath -TimeoutSec 300 }
  # SHA512 from the official NuGet catalogEntry for this exact version.
  $expected = 'MH7KiDIR3XXPbJCIdIK/pzhc5DUd8gsJBbFysIFVkakSBCEGjis5/UtyCqlViQbC1FtXTYh/lLZN6vHJNyGo3Q=='
  $actual = [Convert]::ToBase64String([Convert]::FromHexString((Get-FileHash -LiteralPath $archivePath -Algorithm SHA512).Hash))
  if ($actual -cne $expected) { throw 'Empreinte NuGet WebView2 différente.' }
  Add-Type -AssemblyName System.IO.Compression.FileSystem
  [IO.Compression.ZipFile]::ExtractToDirectory($archivePath, $targetPath)
}
if (!(Test-Path -LiteralPath $required)) { throw 'SDK WebView2 incomplet.' }
Write-Output $targetPath
