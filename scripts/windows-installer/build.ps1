#requires -Version 7.2
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $Archive,
    [Parameter(Mandatory)][string] $Output,
    [string] $Version,
    [string] $ExpectedSha256
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (!$IsWindows -or ![Environment]::Is64BitProcess) { throw 'Use 64-bit PowerShell 7.2+ on Windows.' }

# Read only resource bytes. Never load the supplied apphost as executable code.
function Export-PackageIcon([IO.Stream] $Executable, [string] $Destination) {
    $memory = [IO.MemoryStream]::new()
    $Executable.CopyTo($memory)
    $memory.Position = 0
    $image = [System.Reflection.PortableExecutable.PEReader]::new($memory)
    try {
        $rva = $image.PEHeaders.PEHeader.ResourceTableDirectory.RelativeVirtualAddress
        if ($rva -le 0) { throw 'Missing resource table.' }
        [byte[]]$resource = $image.GetSectionData($rva).GetContent()
        function Get-DirectoryEntry([int] $Table, [int] $Id = -1) {
            $count = [BitConverter]::ToUInt16($resource, $Table+12) + [BitConverter]::ToUInt16($resource, $Table+14)
            for ($i = 0; $i -lt $count; $i++) {
                $offset = $Table + 16 + $i*8
                if ($Id -eq -1 -or [BitConverter]::ToUInt32($resource, $offset) -eq $Id) {
                    return [int]([BitConverter]::ToUInt32($resource, $offset+4) -band 0x7fffffff)
                }
            }
            throw "Missing PE resource $Id."
        }
        function Get-ResourceData([int] $Type, [int] $Id = -1) {
            $entry = Get-DirectoryEntry (Get-DirectoryEntry (Get-DirectoryEntry 0 $Type) $Id)
            $start = [BitConverter]::ToUInt32($resource, $entry) - $rva
            $length = [BitConverter]::ToUInt32($resource, $entry+4)
            $bytes = [byte[]]::new($length)
            [Array]::Copy($resource, $start, $bytes, 0, $length)
            return ,$bytes
        }
        $group = Get-ResourceData 14
        $count = [BitConverter]::ToUInt16($group, 4)
        if ($count -lt 1 -or $group.Length -lt 6+14*$count) { throw 'Invalid icon directory.' }
        $icons = [Collections.Generic.List[byte[]]]::new()
        $writer = [IO.BinaryWriter]::new([IO.File]::Open($Destination, [IO.FileMode]::CreateNew))
        try {
            $writer.Write($group, 0, 6)
            $position = 6 + 16*$count
            for ($i = 0; $i -lt $count; $i++) {
                $offset = 6 + 14*$i
                $icon = Get-ResourceData 3 ([BitConverter]::ToUInt16($group, $offset+12))
                if ($icon.Length -ne [BitConverter]::ToUInt32($group, $offset+8)) { throw 'Invalid icon length.' }
                $writer.Write($group, $offset, 12)
                $writer.Write([int]$position)
                $icons.Add($icon)
                $position += $icon.Length
            }
            foreach ($item in $icons) { $writer.Write($item) }
        } finally { $writer.Dispose() }
    } finally { $image.Dispose(); $memory.Dispose() }
}

$zipPath = (Resolve-Path -LiteralPath $Archive).ProviderPath
$outPath = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
if ([IO.Path]::GetExtension($outPath) -ine '.exe' -or (Test-Path -LiteralPath $outPath)) {
    throw 'Output must be a new EXE file.'
}
if ($zipPath.Contains(',')) { throw 'Use an input path without commas (compiler resource syntax).' }
$fx = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$dotnet = (Get-Command dotnet.exe -CommandType Application | Select-Object -First 1).Source
$compilers = foreach ($line in (& $dotnet --list-sdks)) {
    if ($line -match '^([0-9]+)\.[^ ]+ \[(.+)\]$' -and [int]$Matches[1] -ge 8) {
        $sdk = $line.Split(' ')[0]
        $path = Join-Path $Matches[2] "$sdk\Roslyn\bincore\csc.dll"
        if (Test-Path -LiteralPath $path -PathType Leaf) { $path }
    }
}
$compiler = @($compilers) | Select-Object -Last 1
if (!$compiler) { throw '.NET SDK 8 or newer is required for building.' }

$directory = [IO.Path]::GetDirectoryName($outPath)
$work = Join-Path $directory ('.installer-build-' + [Guid]::NewGuid().ToString('N'))
[void][IO.Directory]::CreateDirectory($work)
$manifest = Join-Path $work 'checksums.txt'
$attributes = Join-Path $work 'Version.cs'
$iconPath = Join-Path $work 'app.ico'
$payloadHash = (Get-FileHash -LiteralPath $zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
if ($ExpectedSha256 -and $ExpectedSha256 -ine $payloadHash) { throw 'Input SHA-256 mismatch.' }
$checksums = [Collections.Generic.List[string]]::new()
$checksums.Add($payloadHash)
$archiveFile = [IO.Compression.ZipFile]::OpenRead($zipPath)
try {
    $metadata = $archiveFile.GetEntry('EmbeddedServer/tokentracker/package.json')
    if (!$metadata) { throw 'Missing Windows Local package metadata.' }
    $reader = [IO.StreamReader]::new($metadata.Open())
    try { $package = $reader.ReadToEnd() | ConvertFrom-Json } finally { $reader.Dispose() }
    if ($package.name -cne 'tokentracker-windows-local') { throw 'Expected Windows Local ZIP.' }
    if (!$Version) { $Version = $package.version }
    if ($Version -cne $package.version -or $Version -notmatch '^\d{1,4}\.\d{1,4}\.\d{1,4}(?:[-+][0-9A-Za-z.-]+)?$') {
        throw 'Version does not match package.json or is not supported.'
    }
    $apphost = $archiveFile.GetEntry('TokenTracker.exe').Open()
    try { Export-PackageIcon $apphost $iconPath } finally { $apphost.Dispose() }

    $hasher = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($entry in $archiveFile.Entries) {
            if ($entry.FullName.EndsWith('/')) { continue }
            if ($entry.FullName -match '[\x00-\x1F]') { throw 'Invalid ZIP entry name.' }
            $data = $entry.Open()
            try { $hash = [Convert]::ToHexString($hasher.ComputeHash($data)).ToLowerInvariant() }
            finally { $data.Dispose() }
            $checksums.Add($hash + ' ' + $entry.FullName)
        }
    } finally { $hasher.Dispose() }
} finally { $archiveFile.Dispose() }
[IO.File]::WriteAllText($manifest, ($checksums -join [char]10), [Text.UTF8Encoding]::new($false))
$numeric = ($Version -split '[-+]')[0] + '.0'
$source = @"
using System.Reflection;
[assembly: AssemblyTitle("TokenTracker Local Offline Installer")]
[assembly: AssemblyProduct("TokenTracker Local")]
[assembly: AssemblyVersion("$numeric")]
[assembly: AssemblyFileVersion("$numeric")]
[assembly: AssemblyInformationalVersion("$Version")]
"@
[IO.File]::WriteAllText($attributes, $source, [Text.UTF8Encoding]::new($false))

$binary = Join-Path $work 'TokenTracker-Local-Setup-win-x64.exe'
$options = @(
    '/noconfig', '/nostdlib+', '/nologo', '/target:winexe', '/platform:x64', '/langversion:7.3',
    '/optimize+', '/deterministic+', '/debug-', '/warnaserror+', '/codepage:65001',
    "/out:$binary", "/win32icon:$iconPath", "/win32manifest:$PSScriptRoot\installer.manifest",
    "/resource:$zipPath,Package.zip,private", '/resource:checksums.txt,Package.checksums,private'
)
foreach ($reference in 'mscorlib','System','System.Core','System.Drawing','System.Windows.Forms','System.IO.Compression') {
    $options += "/reference:$fx\$reference.dll"
}
$options += @("$PSScriptRoot\LocalInstaller.cs", $attributes)
Push-Location -LiteralPath $work
try {
    & $dotnet $compiler @options
    if ($LASTEXITCODE -ne 0) { throw "Compiler exited with $LASTEXITCODE." }
    $check = Start-Process -FilePath $binary -ArgumentList '--verify' -WindowStyle Hidden -Wait -PassThru
    if ($check.ExitCode -ne 0) { throw "Embedded package verification failed ($($check.ExitCode))." }
    [IO.File]::Move($binary, $outPath)
} finally { Pop-Location }
[pscustomobject]@{
    Output = $outPath
    Version = $Version
    Files = $checksums.Count - 1
    Size = (Get-Item -LiteralPath $outPath).Length
    SHA256 = (Get-FileHash -LiteralPath $outPath -Algorithm SHA256).Hash.ToLowerInvariant()
    PayloadSHA256 = $payloadHash
}
