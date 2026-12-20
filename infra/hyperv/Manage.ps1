#requires -Version 5.1
#requires -RunAsAdministrator
# Manual operations only. No elevation, subprocess, dot-sourcing, download,
# password, SSH connection, host feature, service, switch or firewall changes.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Create','Checkpoint','Start','Status')][string]$Action,
    [ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$DiskHash,
    [ValidatePattern('^[0-9A-Fa-f]{64}$')][string]$SeedHash,
    [switch]$Verified
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = 'E:\OAA-Example-VM'
$client = 'E:\OAA-Example-Client'
$name = 'OnlyAsAsked-2404'
$disk = "$root\Disks\ubuntu.vhdx"
$iso = "$root\seed.iso"
$record = "$root\vm-id"
$checkpoint = 'OnlyAsAsked-clean-2404'
$defaultSwitch = [guid]'c08cb7b8-9b3c-408e-8e30-5e16a3aeb444'
$drive = [IO.DriveInfo]::new('E:\')
if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS') { throw 'Requires local NTFS E:.' }
if ((Get-Service -Name vmms).Status -ne 'Running') { throw 'Hyper-V must already be running.' }
Import-Module "$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules\Hyper-V" -ErrorAction Stop

function Assert-OaaNotLinked([string]$File) {
    if ((Get-Item -Force -LiteralPath $File).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw "Links are not supported at $File."
    }
}
function Assert-OaaRoot {
    Assert-OaaNotLinked $root
    $acl = Get-Acl -LiteralPath $root
    $owner = $acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if (-not $acl.AreAccessRulesProtected -or $owner -ne 'S-1-5-32-544') {
        throw 'VM root has the wrong owner or ACL. Refusing to adopt it.'
    }
    $write = [Security.AccessControl.FileSystemRights]'Write,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership'
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and ($rule.FileSystemRights -band $write) -and
            $rule.IdentityReference.Value -notin @('S-1-5-18','S-1-5-32-544')) {
            throw 'Unexpected VM root write permission.'
        }
    }
}
function Copy-OaaInput([string]$File, [string]$Hash, [long]$Bytes) {
    $source = Join-Path $client $File
    $dest = Join-Path $root $File
    Assert-OaaNotLinked $client
    Assert-OaaNotLinked $source
    $reader = [IO.File]::OpenRead($source)
    try {
        if ($reader.Length -ne $Bytes) { throw "Wrong size for $File." }
        $writer = [IO.File]::Open($dest, 'CreateNew', 'Write', 'None')
        try { $reader.CopyTo($writer) } finally { $writer.Dispose() }
    } finally { $reader.Dispose() }
    if ((Get-FileHash -LiteralPath $dest -Algorithm SHA256).Hash -ne $Hash) {
        throw "Staged hash mismatch for $File. Review partial files manually."
    }
}
function Get-OaaVm {
    Assert-OaaRoot
    foreach ($item in @($record, "$root\Disks", "$root\Configuration", "$root\Checkpoints", "$root\Paging")) {
        Assert-OaaNotLinked $item
    }
    $machine = Get-VM -Id ([guid](Get-Content -LiteralPath $record -Raw).Trim())
    $volumes = @(Get-VMHardDiskDrive -VM $machine)
    $adapters = @(Get-VMNetworkAdapter -VM $machine)
    if ($machine.Name -ne $name -or $machine.Generation -ne 2 -or
        ($machine.ConfigurationLocation.TrimEnd('\') -ne "$root\Configuration" -and
         $machine.ConfigurationLocation -notlike "$root\Configuration\*") -or
        $machine.SmartPagingFilePath.TrimEnd('\') -ne "$root\Paging" -or
        $machine.SnapshotFileLocation.TrimEnd('\') -ne "$root\Checkpoints" -or
        $volumes.Count -ne 1 -or $adapters.Count -ne 1 -or $adapters[0].SwitchId -ne $defaultSwitch) {
        throw 'VM identity, disk, storage or network mismatch.'
    }
    $currentDisk = $volumes[0].Path
    if ([IO.Path]::GetDirectoryName($currentDisk) -ne "$root\Disks" -or
        ($currentDisk -ne $disk -and [IO.Path]::GetExtension($currentDisk) -ne '.avhdx')) {
        throw 'VM disk is outside the managed set.'
    }
    return $machine
}

if ($Action -eq 'Create') {
    if (Test-Path -LiteralPath $record) {
        $vm = Get-OaaVm
        Write-Host 'VM already exists. Nothing changed. Use Start if it is off.'
        $vm | Select-Object Name, Generation, State, ConfigurationLocation
        return
    }
    if (-not $DiskHash -or -not $SeedHash) { throw 'Run Prepare.ps1 as a normal user. Copy both expected hashes.' }
    if ((Test-Path -LiteralPath $root) -or (Get-VM -Name $name -ErrorAction SilentlyContinue)) {
        throw 'Existing name, unrecognized VM or interrupted preparation. No overwrite.'
    }
    if ($drive.AvailableFreeSpace -lt 30GB) { throw 'At least 30 GiB free space required on E:.' }
    $switch = Get-VMSwitch -Id $defaultSwitch
    if ($switch.SwitchType -ne 'Internal') { throw 'Expected the existing Default Switch.' }
    $security = [Security.AccessControl.DirectorySecurity]::new()
    $security.SetAccessRuleProtection($true, $false)
    $security.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))
    foreach ($sid in @('S-1-5-18','S-1-5-32-544')) {
        $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    # Create with the final ACL, leaving no inheritable write window.
    if ($PSVersionTable.PSEdition -eq 'Desktop') {
        [IO.Directory]::CreateDirectory($root, $security) | Out-Null
    } else {
        [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($root), $security)
    }
    Assert-OaaRoot
    foreach ($child in @('Disks','Configuration','Paging','Checkpoints')) {
        New-Item -ItemType Directory -Path (Join-Path $root $child) | Out-Null
    }

    Copy-OaaInput 'seed.iso' $SeedHash 131072
    Copy-OaaInput 'base.vhd' $DiskHash (3758096384L + 512)
    $base = Get-VHD -Path "$root\base.vhd"
    if ($base.VhdType -ne 'Fixed' -or $base.Size -ne 3758096384L -or $base.ParentPath) {
        throw 'Expected a standalone 3.5 GiB fixed Ubuntu VHD.'
    }
    Convert-VHD -Path "$root\base.vhd" -DestinationPath $disk -VHDType Dynamic
    Resize-VHD -Path $disk -SizeBytes 80GB
    $result = Get-VHD -Path $disk
    if ($result.VhdType -ne 'Dynamic' -or $result.Size -ne 80GB) { throw 'Dynamic disk validation failed.' }
    # Only the new, application-owned staging copy is discarded after verification.
    Remove-Item -LiteralPath 'E:\OAA-Example-VM\base.vhd'

    $vm = New-VM -Name $name -Generation 2 -Path "$root\Configuration" -VHDPath $disk -SwitchName $switch.Name -MemoryStartupBytes 16GB
    Set-VM -VM $vm -ProcessorCount 8 -AutomaticCheckpointsEnabled $false -CheckpointType Standard -AutomaticStartAction Nothing -AutomaticStopAction ShutDown -SnapshotFileLocation "$root\Checkpoints" -SmartPagingFilePath "$root\Paging"
    Set-VMFirmware -VM $vm -EnableSecureBoot On -SecureBootTemplate MicrosoftUEFICertificateAuthority -FirstBootDevice (Get-VMHardDiskDrive -VM $vm)
    Add-VMDvdDrive -VM $vm -Path $iso
    [IO.File]::WriteAllText($record, $vm.Id.ToString())
    $vm = Get-OaaVm
    Start-VM -VM $vm
    Write-Host 'Open the VM console in Hyper-V Manager. Verify IPv4 and SSH fingerprint from the login banner.'
    return
}

$vm = Get-OaaVm
if ($Action -eq 'Status') {
    $vm | Select-Object Name,State,Generation,ProcessorCount,ConfigurationLocation,SnapshotFileLocation
    Get-VMHardDiskDrive -VM $vm | Select-Object Path
    Get-VMSnapshot -VM $vm | Select-Object Name, CreationTime
    return
}
if ($Action -eq 'Start') {
    if ($vm.State -eq 'Running') { Write-Host 'Already running.'; return }
    if ($vm.State -ne 'Off') { throw 'Start only supports a powered-off VM.' }
    Start-VM -VM $vm
    return
}
if (Get-VMSnapshot -VM $vm | Where-Object Name -EQ $checkpoint) {
    Write-Host 'Clean checkpoint already present. No second snapshot created.'
    return
}
if (-not $Verified -or $vm.State -ne 'Off') {
    throw 'Complete Connect.ps1 -Action Verify, confirm a clean baseline, shut down via SSH and rerun with -Verified.'
}
if ((Get-VMHardDiskDrive -VM $vm).Path -ne $disk -or (Get-VMSnapshot -VM $vm)) {
    throw 'Unexpected existing checkpoint or disk. Refusing a dirty baseline.'
}
$dvd = @(Get-VMDvdDrive -VM $vm)
if ($dvd.Count -gt 1 -or ($dvd.Count -eq 1 -and $dvd[0].Path -ne $iso)) { throw 'Unexpected DVD.' }
if ($dvd.Count -eq 1) { Remove-VMDvdDrive -VMDvdDrive $dvd[0] }
Checkpoint-VM -VM $vm -SnapshotName $checkpoint
if (-not (Get-VMSnapshot -VM $vm | Where-Object Name -EQ $checkpoint)) { throw 'Checkpoint not found.' }
Write-Host 'Verified baseline saved. Run Manage.ps1 -Action Start to resume.'
