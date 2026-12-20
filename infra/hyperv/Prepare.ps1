#requires -Version 7.4
# Run from a normal PowerShell 7 prompt. This file never imports Hyper-V.
[CmdletBinding()]
param([switch]$RemoveImageCache)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ([Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Use a non-elevated PowerShell prompt for preparation.'
}
$root = 'E:\OAA-Example-Client'
$marker = Join-Path $root 'client-v1'
$source = 'https://cloud-images.ubuntu.com/releases/noble/release-20261213/ubuntu-24.04-server-cloudimg-amd64.img'
$expected = 'ce8aacfc51dca2628edf87901336f21d0443bb9961d8523e727f33d76c2c77e2'
$img = Join-Path $root 'ubuntu.img'
$vhd = Join-Path $root 'base.vhd'
$iso = Join-Path $root 'seed.iso'
$key = Join-Path $root 'id_ed25519'
$manifest = Join-Path $root 'handoff.json'
if (-not (Test-Path -LiteralPath $root)) {
    if ($RemoveImageCache) { throw 'No client cache found.' }
    $folder = New-Item -ItemType Directory -Path $root
    $acl = [Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($identity.User)
    foreach ($sid in @($identity.User, [Security.Principal.SecurityIdentifier]::new('S-1-5-18'),
            [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid, 'FullControl',
            'ContainerInherit,ObjectInherit', 'None', 'Allow'))
    }
    Set-Acl -LiteralPath $folder.FullName -AclObject $acl
    New-Item -Path $marker -ItemType File | Out-Null
}
$acl = Get-Acl -LiteralPath $root
if ((Get-Item -LiteralPath $root).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
    -not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $identity.User -or
    -not (Test-Path -LiteralPath $marker -PathType Leaf)) { throw 'Unrecognized client directory.' }
foreach ($item in Get-ChildItem -Force -LiteralPath $root) {
    if ($item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected link in client folder.' }
}
if ($RemoveImageCache) {
    # Explicit opt-in after successful boot. Never delete SSH identity, config or VM assets.
    foreach ($file in @($img, $vhd, $iso, $manifest, "$img.part", "$vhd.part", "$iso.part")) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { Remove-Item -LiteralPath $file }
    }
    return
}
if (-not (Test-Path -LiteralPath $key)) {
    if ((Test-Path -LiteralPath "$key.pub") -or (Test-Path -LiteralPath $iso)) {
        throw 'Missing private identity. Refusing to replace a provisioned key.'
    }
    & "$env:SystemRoot\System32\OpenSSH\ssh-keygen.exe" -q -t ed25519 -f $key -C 'oaa-demo-only' -N ''
    if ($LASTEXITCODE -ne 0) { throw 'Dedicated SSH identity generation failed.' }
}
if (-not (Test-Path -LiteralPath "$key.pub")) { throw 'Public key missing.' }
if (-not (Test-Path -LiteralPath $manifest)) {
    if ((Test-Path -LiteralPath $iso) -or (Test-Path -LiteralPath $vhd)) {
        throw 'Unverified previous preparation. Review files, then use -RemoveImageCache before retrying.'
    }
    if (-not (Test-Path -LiteralPath $img)) {
        Write-Host 'Downloading one pinned Ubuntu image (580 MiB). No model downloads.'
        Invoke-WebRequest -Uri $source -OutFile "$img.part" -MaximumRedirection 0
        if ((Get-FileHash -LiteralPath "$img.part").Hash -ne $expected) { throw 'Ubuntu download hash mismatch.' }
        Move-Item -LiteralPath "$img.part" -Destination $img
    }
    if ((Get-FileHash -LiteralPath $img).Hash -ne $expected) { throw 'Ubuntu image hash mismatch.' }
    foreach ($step in @('seed', 'vhd')) {
        & node.exe (Join-Path $PSScriptRoot 'image.mjs') $step $root
        if ($LASTEXITCODE -ne 0) { throw "Preparation failed at $step. Check for a partial image." }
    }
    Move-Item -LiteralPath "$iso.part" -Destination $iso
    Move-Item -LiteralPath "$vhd.part" -Destination $vhd
    [ordered]@{
        Disk = (Get-FileHash -LiteralPath $vhd).Hash
        Seed = (Get-FileHash -LiteralPath $iso).Hash
        PublicIdentity = (Get-FileHash -LiteralPath "$key.pub").Hash
    } | ConvertTo-Json | Set-Content -LiteralPath $manifest -Encoding ascii
}
$trust = Get-Content -LiteralPath $manifest -Raw | ConvertFrom-Json
if ((Get-FileHash -LiteralPath $vhd).Hash -ne $trust.Disk -or
    (Get-FileHash -LiteralPath $iso).Hash -ne $trust.Seed -or
    (Get-FileHash -LiteralPath "$key.pub").Hash -ne $trust.PublicIdentity) {
    throw 'Prepared file changed. Refusing handoff.'
}
Write-Host 'Review Manage.ps1. In a separate administrator prompt at the project root run'
Write-Host ('.\infra\hyperv\Manage.ps1 -Action Create -DiskHash {0} -SeedHash {1}' -f $trust.Disk,$trust.Seed)
