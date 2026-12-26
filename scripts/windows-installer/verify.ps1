#requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Archive,
    [Parameter(Mandatory)][string] $Installer,
    [Parameter(Mandatory)][string] $TestDirectory
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw 'Run on Windows.' }
$zip = (Resolve-Path -LiteralPath $Archive).ProviderPath
$exe = (Resolve-Path -LiteralPath $Installer).ProviderPath
$root = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($TestDirectory)
if (Test-Path -LiteralPath $root) { throw 'Specify a new, short, disposable test directory.' }
if ($root.Length -gt 140) { throw 'Choose a test directory with a shorter path.' }
[void][IO.Directory]::CreateDirectory($root)

function Test-PackageCommand([string] $Arguments, [int] $Expected) {
    $p = Start-Process -FilePath $exe -ArgumentList $Arguments -WorkingDirectory $root -WindowStyle Hidden -Wait -PassThru
    if ($p.ExitCode -ne $Expected) { throw "Unexpected installer exit code $($p.ExitCode), expected $Expected." }
}

Test-PackageCommand '--verify' 0
Test-PackageCommand '--unknown' 2
$occupied = Join-Path $root 'occupied'
[void][IO.Directory]::CreateDirectory($occupied)
$sentinel = Join-Path $occupied 'TokenTracker.exe'
[IO.File]::WriteAllText($sentinel, 'do-not-replace')
[IO.File]::SetAttributes($sentinel, [IO.FileAttributes]::Hidden)
Test-PackageCommand ('--extract "' + $occupied + '"') 1
if ([IO.File]::ReadAllText($sentinel) -ne 'do-not-replace' -or [IO.Directory]::GetFileSystemEntries($occupied).Length -ne 1) {
    throw 'Existing files were not preserved.'
}
$target = Join-Path $root '解压 校验'
[void][IO.Directory]::CreateDirectory($target)
Test-PackageCommand ('--extract "' + $target + '"') 0
Test-PackageCommand ('--extract "' + $target + '"') 1
$files = @(Get-ChildItem -LiteralPath $target -Recurse -File -Force)
$stream = [IO.Compression.ZipFile]::OpenRead($zip)
$hasher = [Security.Cryptography.SHA256]::Create()
try {
    $count = 0
    foreach ($item in $stream.Entries) {
        if ($item.FullName.EndsWith('/')) { continue }
        $path = [IO.Path]::GetFullPath([IO.Path]::Combine($target, $item.FullName))
        if (!$path.StartsWith($target + '\', [System.StringComparison]::OrdinalIgnoreCase)) { throw 'Unsafe test input.' }
        $entry = $item.Open()
        try { $expected = [Convert]::ToHexString($hasher.ComputeHash($entry)) } finally { $entry.Dispose() }
        if ($expected -cne (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash) { throw "Hash mismatch at $($item.FullName)" }
        $count++
    }
    if ($count -ne $files.Count) { throw 'Extra files in output.' }
} finally { $hasher.Dispose(); $stream.Dispose() }

[pscustomobject]@{
    VerifiedFiles = $count
    ExistingFilesPreserved = $true
    RepeatExtractionBlocked = $true
    ApplicationStartedByTest = $false
    InstallerSHA256 = (Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash.ToLowerInvariant()
    Destination = $target
}
