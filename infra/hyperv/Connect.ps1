#requires -Version 7.4
# All remote operations are explicit and run as oaa. No host administration.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidateSet('Trust','Deploy','Bootstrap','Verify','Shell','Ollama','Shutdown')][string]$Action,
    [string]$Address,
    [string]$Fingerprint
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false # Every external status is checked below.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ([Security.Principal.WindowsPrincipal]::new($identity).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run this script as a normal user.'
}
$openssh = "$env:SystemRoot\System32\OpenSSH"
$root = 'E:\OAA-Example-Client'
$config = "$root\ssh_config"
$hostsFile = "$root\known_hosts"
$acl = Get-Acl -LiteralPath $root
if (-not $acl.AreAccessRulesProtected -or $acl.GetOwner([Security.Principal.SecurityIdentifier]) -ne $identity.User -or
    (Get-Item -LiteralPath $root).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
    -not (Test-Path -LiteralPath "$root\client-v1" -PathType Leaf) -or
    -not (Test-Path -LiteralPath "$root\id_ed25519" -PathType Leaf)) { throw 'Prepare the dedicated client first.' }
foreach ($item in Get-ChildItem -Force -LiteralPath $root) {
    if ($item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected link in client folder.' }
}

function Invoke-OaaGuest([string]$Command) {
    & "$openssh\ssh.exe" -F $config oaa-demo $Command
    if ($LASTEXITCODE -ne 0) { throw "SSH command failed ($LASTEXITCODE). Stop before checkpointing." }
}
if ($Action -eq 'Trust') {
    # Verify the out-of-band console fingerprint before sending any credentials.
    if ($Address -notmatch '^(?:10\.\d{1,3}|172\.(?:1[6-9]|2\d|3[01])|192\.168)\.\d{1,3}\.\d{1,3}\z' -or
        ([ipaddress]::Parse($Address)).ToString() -cne $Address -or
        $Fingerprint -cnotmatch '^SHA256:[A-Za-z0-9+/]{43}\z') {
        throw 'Use the exact private IPv4 and SHA256 fingerprint printed in the Hyper-V console.'
    }
    $scan = @(& "$openssh\ssh-keyscan.exe" -T 10 -t ed25519 $Address 2>$null)
    # Win32-OpenSSH #2140: some Windows builds propose an unsupported KEX.
    # Only retry an empty response. Never fall back after a key mismatch.
    $alternate = Join-Path $env:ProgramFiles 'Git\usr\bin\ssh-keyscan.exe'
    if ($scan.Count -eq 0 -and (Test-Path -LiteralPath $alternate -PathType Leaf)) {
        $scan = @(& $alternate -T 10 -t ed25519 $Address 2>$null)
    }
    if ($LASTEXITCODE -ne 0 -or $scan.Count -ne 1 -or
        $scan[0] -cnotmatch ('^' + [regex]::Escape($Address) + ' ssh-ed25519 ([A-Za-z0-9+/]{68})\z')) {
        throw 'Could not read exactly one Ed25519 host key. Wait for boot and check the console address.'
    }
    $hostKey = $Matches[1]
    $actual = [Convert]::ToBase64String([Security.Cryptography.SHA256]::HashData([Convert]::FromBase64String($hostKey))).TrimEnd('=')
    if ("SHA256:$actual" -cne $Fingerprint) { throw 'Host fingerprint mismatch. No key accepted.' }
    $record = "oaa-demo ssh-ed25519 $hostKey"
    if (Test-Path -LiteralPath $hostsFile) {
        if ((Get-Content -LiteralPath $hostsFile -Raw).Trim() -cne $record) { throw 'Existing host identity differs. No rotation permitted.' }
    } else {
        Set-Content -LiteralPath $hostsFile -Encoding ascii -Value $record
    }
    @"
Host oaa-demo
    HostName $Address
    HostKeyAlias oaa-demo
    Port 22
    User oaa
    UserKnownHostsFile E:/OAA-Example-Client/known_hosts
    GlobalKnownHostsFile none
    HostKeyAlgorithms ssh-ed25519
    StrictHostKeyChecking yes
    UpdateHostKeys no
    IdentityFile E:/OAA-Example-Client/id_ed25519
    IdentityAgent none
    IdentitiesOnly yes
    ForwardAgent no
    BatchMode yes
    ConnectTimeout 10
    ExitOnForwardFailure yes
    ServerAliveInterval 15
    ServerAliveCountMax 3
"@ | Set-Content -LiteralPath $config -Encoding ascii
} elseif ($Address -or $Fingerprint) { throw 'Only Trust accepts connection details.' }
if (-not (Test-Path -LiteralPath $config -PathType Leaf) -or -not (Test-Path -LiteralPath $hostsFile -PathType Leaf)) {
    throw 'Run Trust with the Hyper-V console identity first.'
}
$check = 'test "$(id -un)" = oaa && test "$(hostname)" = oaa-demo && cloud-init status --wait'
$cwd = 'cd /home/oaa/only-as-asked'
switch ($Action) {
    'Trust' { Invoke-OaaGuest $check }
    'Deploy' {
        Invoke-OaaGuest $check
        $repo = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
        $commit = & git.exe -C $repo rev-parse --verify HEAD
        if ($LASTEXITCODE -ne 0 -or $commit -cnotmatch '^(?:[a-f0-9]{40}|[a-f0-9]{64})\z') { throw 'Expected a committed HEAD.' }
        # Reject links, submodules, control characters, secrets by filename and unreviewable escaped names.
        $tree = & git.exe -C $repo -c core.quotePath=false ls-tree -r --full-tree $commit
        if ($LASTEXITCODE -ne 0 -or -not $tree) { throw 'Cannot inspect tracked files.' }
        foreach ($line in $tree) {
            if ($line -cnotmatch '^100(?:644|755) blob [0-9a-f]+\t([^"\\\x00-\x1f]+)\z') { throw 'Unsupported tracked file type or filename.' }
            # The root-level example is excluded from the archive below.
            if ($Matches[1] -ceq '.env.example') { continue }
            if ($Matches[1] -match '(?:^|/)(?:\.git|\.ssh|\.env[^/]*|\.npmrc|id_(?:rsa|ed25519)|[^/]*\.(?:env(?:\.[^/]*)?|pem|pfx|p12|key))(?:/|$)') {
                throw 'Sensitive filename in HEAD. Review tracked files before deploying.'
            }
        }
        $token = [guid]::NewGuid().ToString('N')
        $filename = "oaa-$token.tar"
        $tar = Join-Path $root $filename
        try {
            & git.exe -C $repo archive --format=tar "--output=$tar" $commit -- . ':(exclude).env.example'
            if ($LASTEXITCODE -ne 0) { throw 'git archive failed.' }
            $digest = (Get-FileHash -LiteralPath $tar).Hash.ToLowerInvariant()
            Push-Location -LiteralPath $root
            try {
                & "$openssh\scp.exe" -F $config -q $filename "oaa-demo:/home/oaa/$filename"
                if ($LASTEXITCODE -ne 0) { throw 'Archive transfer failed.' }
            } finally { Pop-Location }

            # Each release has its own directory. Never replace an existing real working directory.
            $install = @"
set -eu
umask 077
cd /home/oaa
trap 'rm -f -- $filename' EXIT
printf '%s  %s\n' '$digest' '$filename' | sha256sum --check -
mkdir -p releases
test ! -L releases
if test -e only-as-asked && test ! -L only-as-asked; then echo 'Refusing to overwrite a directory.' >&2; exit 1; fi
if test -d releases/$commit; then
    test ! -L releases/$commit
    grep -Fxq '$digest' releases/$commit.sha256
else
    mkdir releases/.staging-$token
    tar -xf $filename --no-same-owner --no-same-permissions -C releases/.staging-$token
    mv -T releases/.staging-$token releases/$commit
    printf '%s\n' '$digest' > releases/$commit.sha256
fi
ln -s /home/oaa/releases/$commit .next-$token
mv -Tf .next-$token only-as-asked
printf 'Active release %s\n' '$commit'
"@
            Invoke-OaaGuest ($install -replace '\r\n', "`n")
        } finally {
            if (Test-Path -LiteralPath $tar -PathType Leaf) { Remove-Item -LiteralPath $tar }
        }
    }
    'Bootstrap' { Invoke-OaaGuest "$check && $cwd && bash infra/guest/bootstrap.sh" }
    'Verify' { Invoke-OaaGuest "$check && $cwd && bash infra/guest/verify.sh" }
    'Shell' {
        & "$openssh\ssh.exe" -F $config oaa-demo
        if ($LASTEXITCODE -ne 0) { throw "SSH exited with $LASTEXITCODE." }
    }
    'Ollama' {
        Write-Warning 'While connected, guest-local programs can use text inference with qwen3.5:4b. Press Ctrl+C to disconnect.'
        & node.exe (Join-Path $PSScriptRoot 'ollama-relay.mjs')
        if ($LASTEXITCODE -ne 0) { throw 'Ollama reverse tunnel closed or failed.' }
    }
    'Shutdown' { Invoke-OaaGuest "$check && sudo -n /usr/sbin/shutdown -h +1" }
}
