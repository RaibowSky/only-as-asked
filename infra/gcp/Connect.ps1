#requires -Version 7.4
# Use the existing IAP transport. This script never opens its configuration or keys.
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('Check','Deploy','Bootstrap','Verify','Probe','Report','Recovery')][string]$Action)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$config = 'E:\OAA-Example-IAP\ssh_config'
$openssh = 'C:\Windows\System32\OpenSSH'
$repo = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$root = Join-Path $repo '.local'
if (-not (Test-Path -LiteralPath $root)) { New-Item -ItemType Directory -Path $root | Out-Null }
if ((Get-Item -Force -LiteralPath $root).Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected staging link.' }
$identity = Get-Content -Raw -LiteralPath "$repo\infra\guest\identity.sh"
$check = 'cloud-init status --wait && sudo -n true && systemctl --user is-active default.target'
$cwd = 'cd /home/oaa/only-as-asked && bash infra/guest/guard.sh'
function Invoke-OaaGuest([string]$Script) {
    $remote = @('export OAA_EXPECT_VM=google', $identity, $Script, '# end') -join [char]10
    $remote.Replace([string][char]13, '') | & "$openssh\ssh.exe" -F $config -T oaa-example 'bash -se'
    if ($LASTEXITCODE -ne 0) { throw "Dedicated GCE operation failed with exit $LASTEXITCODE." }
}
switch ($Action) {
    'Check' { Invoke-OaaGuest "$check && echo OAA_GCE_VERIFIED" }
    'Deploy' {
        $changes = & git.exe -C $repo status --porcelain=v1 --untracked-files=no
        if ($LASTEXITCODE -ne 0 -or $changes) { throw 'Commit tracked changes before selecting a release.' }
        Invoke-OaaGuest $check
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
        $untracked = & git.exe -C $repo ls-files --others --exclude-standard -- src scripts infra policies tests demo dashboard index.ts openclaw.plugin.json package.json package-lock.json
        if ($LASTEXITCODE -ne 0 -or $untracked) { throw 'Untracked release source exists. Review and commit first.' }
        $token = [guid]::NewGuid().ToString('N')
        $filename = "oaa-$token.tar"
        $tar = Join-Path $root $filename
        try {
            & git.exe -C $repo archive --format=tar "--output=$tar" $commit -- . ':(exclude).env.example'
            if ($LASTEXITCODE -ne 0) { throw 'git archive failed.' }
            $digest = (Get-FileHash -LiteralPath $tar).Hash.ToLowerInvariant()
            Push-Location -LiteralPath $root
            try {
                & "$openssh\scp.exe" -F $config -q $filename "oaa-example:/home/oaa/$filename"
                if ($LASTEXITCODE -ne 0) { throw 'Archive transfer failed.' }
            } finally { Pop-Location }

            # Each release has its own directory. Never replace an existing real working directory.
            $install = @"
set -eu
umask 077
cd /home/oaa
test -f "$filename" && test ! -L "$filename" || exit 1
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
    'Probe' { Invoke-OaaGuest "$check && $cwd && node scripts/agent.mjs probe" }
    'Report' { Invoke-OaaGuest "$check && $cwd && node scripts/agent.mjs report" }
    'Recovery' { Invoke-OaaGuest "$check && $cwd && node scripts/agent.mjs recovery" }
}
