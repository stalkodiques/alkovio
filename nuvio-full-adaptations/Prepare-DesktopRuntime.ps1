param(
    [Parameter(Mandatory)][string]$SourceDirectory,
    [switch]$ValidateOnly
)
$ErrorActionPreference = 'Stop'
# This archive contains an LFS pointer; official CI materializes the same DLL.
$commit = '1d282e566d35438e20906bf5e71ac8cabef03797'
$relative = 'composeApp/src/desktopMain/native/windows/runtime/libmpv-2.dll'
$expectedHash = '07c68bb211f23a218ded0a36eb12207dc3aeb44e5318ffca6ce9dcc7c3173906'
$expectedSize = 115320296
$source = (Resolve-Path -LiteralPath $SourceDirectory).Path
if (-not (Test-Path -LiteralPath (Join-Path $source 'gradlew.bat') -PathType Leaf)) { throw 'Sources Desktop absentes.' }
$target = Join-Path $source $relative
$inputFile = Get-Item -LiteralPath $target
if ($inputFile.Length -eq $expectedSize -and (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant() -ceq $expectedHash) {
    Write-Output $target
    return
}
if ($inputFile.Length -gt 1024) { throw 'Runtime Desktop différent du binaire ou du pointeur épinglés.' }
$pointer = Get-Content -LiteralPath $target -Raw
if ($pointer -notmatch '(?m)^version https://git-lfs.github.com/spec/v1\r?$' -or
    $pointer -notmatch "(?m)^oid sha256:$expectedHash\r?`$" -or $pointer -notmatch "(?m)^size $expectedSize\r?`$") {
    throw 'Pointeur LFS Desktop inattendu.'
}
$url = "https://media.githubusercontent.com/media/NuvioMedia/NuvioDesktop/$commit/$relative"
if ($ValidateOnly) {
    [PSCustomObject]@{ Url = $url; Sha256 = $expectedHash; Size = $expectedSize }
    return
}
$pending = Join-Path $inputFile.DirectoryName ([IO.Path]::GetRandomFileName() + '.part')
try {
    Invoke-WebRequest -Uri $url -OutFile $pending -TimeoutSec 300 -MaximumRedirection 0
    if ((Get-Item -LiteralPath $pending).Length -ne $expectedSize -or (Get-FileHash -LiteralPath $pending -Algorithm SHA256).Hash.ToLowerInvariant() -cne $expectedHash) {
        throw 'Empreinte ou taille du runtime Desktop différente du pointeur LFS vérifié.'
    }
    Move-Item -LiteralPath $pending -Destination $target -Force
} finally {
    if (Test-Path -LiteralPath $pending) { Remove-Item -LiteralPath $pending }
}
Write-Output $target
