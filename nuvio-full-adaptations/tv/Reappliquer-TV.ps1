param(
    [Parameter(Mandatory = $true)]
    [string]$SourceDirectory
)

$ErrorActionPreference = 'Stop'
$sourceRoot = (Resolve-Path -LiteralPath $SourceDirectory).Path.TrimEnd('\', '/')
$sourcePrefix = $sourceRoot + [IO.Path]::DirectorySeparatorChar
$manifest = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'sources.json') -Raw | ConvertFrom-Json
if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'gradlew.bat') -PathType Leaf)) {
    throw 'Le dossier cible doit être une extraction des sources NuvioTV du commit indiqué dans sources.json.'
}

$copies = @()
foreach ($entry in $manifest.files) {
    $target = [IO.Path]::GetFullPath((Join-Path $sourceRoot $entry.path))
    $overlay = [IO.Path]::GetFullPath((Join-Path (Join-Path $PSScriptRoot 'overlay') $entry.path))
    if (-not $target.StartsWith($sourcePrefix, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Un chemin de correctif sort du dossier source.'
    }
    $expected = $entry.sha256.ToLowerInvariant()
    if ((Get-FileHash -LiteralPath $overlay -Algorithm SHA256).Hash.ToLowerInvariant() -ne $expected) {
        throw "Le fichier du paquet est altéré : $($entry.path)"
    }
    if (Test-Path -LiteralPath $target -PathType Leaf) {
        $actual = (Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash.ToLowerInvariant()
        if ($actual -eq $expected) { continue }
        if (-not $entry.baseSha256 -or $actual -ne $entry.baseSha256.ToLowerInvariant()) {
            throw "Le fichier cible diffère de la base attendue : $($entry.path)"
        }
    } elseif ($entry.baseSha256) {
        throw "Le fichier amont attendu est absent : $($entry.path)"
    }
    $copies += @{ Target = $target; Overlay = $overlay }
}

# Toutes les vérifications précèdent les écritures.
foreach ($copy in $copies) {
    $null = New-Item -ItemType Directory -Force -Path ([IO.Path]::GetDirectoryName($copy.Target))
    Copy-Item -LiteralPath $copy.Overlay -Destination $copy.Target
}
Write-Output "Correctif TV appliqué : $($copies.Count) fichier(s), commit amont $($manifest.upstream.commit)."
