#requires -Version 7.4
# Operator only. Never read file contents or change an existing ACL.
[CmdletBinding(DefaultParameterSetName='Check')]
param(
    [Parameter(Mandatory,ParameterSetName='Initialize')][switch]$Initialize,
    [Parameter(Mandatory,ParameterSetName='Check')][switch]$Check
)
$ErrorActionPreference='Stop'
$dir='E:\OAA-Example-Private'
$path=Join-Path $dir 'telegram.env'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$owner=$identity.User
$sidType=[Security.Principal.SecurityIdentifier]
function Assert-OaaPrivatePath([string]$ItemPath,[bool]$Folder) {
    $item=Get-Item -Force -LiteralPath $ItemPath
    if ($item.PSIsContainer -ne $Folder -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $item.LinkType) {throw 'Link or type'}
    $acl=Get-Acl -LiteralPath $ItemPath
    if ($acl.GetOwner($sidType).Value -ne $owner.Value) {throw 'Owner'}
    $rules=$acl.GetAccessRules($true,$true,$sidType)
    $found=$false
    foreach($rule in $rules) {
        if ($rule.AccessControlType -eq 'Allow') {
            if ($rule.IdentityReference.Value -ne $owner.Value) {throw 'Private access required'}
            $found=$true
        }
    }
    if (-not $found) {throw 'Missing private access'}
}
try {
    if (-not $IsWindows -or ([IO.DriveInfo]::new('E')).DriveType -ne 'Fixed' -or
        ([Security.Principal.WindowsPrincipal]::new($identity)).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {throw 'Standard Windows account required'}
    if ($Initialize) {
        if(Test-Path -LiteralPath $dir){throw 'Directory already exists'}
        $acl=[Security.AccessControl.DirectorySecurity]::new()
        $acl.SetAccessRuleProtection($true,$false)
        $acl.SetOwner($owner)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($owner,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        [IO.FileSystemAclExtensions]::Create([IO.DirectoryInfo]::new($dir),$acl)
        Assert-OaaPrivatePath $dir $true
        $stream=[IO.File]::Open($path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try {
            $stream.Write([Text.Encoding]::ASCII.GetBytes("OAA_APPROVER_ID=`r`nTELEGRAM_BOT_TOKEN=`r`n"))
        } finally { $stream.Dispose() }
    }
    Assert-OaaPrivatePath $dir $true
    Assert-OaaPrivatePath $path $false
    if($Initialize){Write-Output 'Private blank template created. Fill it privately.'}
} catch {
    Write-Output 'BLOCKED. Check the private directory manually. No credentials displayed.'
    exit 1
}
