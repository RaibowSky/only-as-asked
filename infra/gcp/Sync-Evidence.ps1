#requires -Version 7.4
# Pull only a pinned, completed ledger. Never read the SSH configuration or private keys here.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Release,
    [Parameter(Mandatory)][string]$Contract,
    [Parameter(Mandatory)][string]$Head,
    [switch]$Report
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$PSNativeCommandUseErrorActionPreference = $false

$hex = '^[a-f0-9]{64}\z'
if ($Release -cnotmatch '^(?:[a-f0-9]{40}|[a-f0-9]{64})\z' -or
    $Contract -cnotmatch '^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}\z' -or
    $Head -cnotmatch $hex) { throw 'Expected a lowercase release, contract UUID and trusted ledger head.' }

$config = 'E:\OAA-Example-IAP\ssh_config'
$openssh = 'C:\Windows\System32\OpenSSH'
$repo = (Resolve-Path -LiteralPath "$PSScriptRoot\..\..").Path
$identity = Get-Content -Raw -LiteralPath "$repo\infra\guest\identity.sh"
$remoteLedger = "/home/oaa/releases/$Release/.local/ledger/$Contract.jsonl"
$limit = 8 * 1024 * 1024
$utf8 = [Text.UTF8Encoding]::new($false, $true)

function Invoke-OaaEvidenceRead([string]$Task) {
    $script = @('export OAA_EXPECT_VM=google', $identity, $Task, '# end') -join [char]10
    $response = @($script.Replace([string][char]13, '') |
        & "$openssh\ssh.exe" -F $config -o BatchMode=yes -T oaa-example 'bash -se' 2>$null)
    if ($LASTEXITCODE -ne 0 -or $response.Count -ne 1 -or $response[0].Length -gt 2048) {
        throw 'Guest check failed.'
    }
    return $response[0]
}

function Confirm-OaaDirectory([string]$Directory) {
    if (-not (Test-Path -LiteralPath $Directory)) {
        [IO.Directory]::CreateDirectory($Directory) | Out-Null
    }
    $item = Get-Item -LiteralPath $Directory -Force
    if (-not $item.PSIsContainer -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint)) {
        throw 'Invalid local directory.'
    }
}

function Confirm-OaaFile([string]$File, [string]$Digest) {
    $item = Get-Item -LiteralPath $File -Force
    if ($item.PSIsContainer -or $item.Attributes.HasFlag([IO.FileAttributes]::ReparsePoint) -or
        $item.Length -le 0 -or $item.Length -ge $limit -or
        (Get-FileHash -LiteralPath $File -Algorithm SHA256).Hash.ToLowerInvariant() -cne $Digest) {
        throw 'Evidence mismatch.'
    }
}

function Save-OaaArtifact([string]$Source, [string]$Target, [string]$Digest) {
    Confirm-OaaFile $Source $Digest
    $state = 'existing'
    if (-not (Test-Path -LiteralPath $Target)) {
        # Same volume, atomic publication. Another writer must never be overwritten.
        [IO.File]::Move($Source, $Target, $false)
        $state = 'imported'
    }
    Confirm-OaaFile $Target $Digest
    return $state
}

function Get-OaaSafeReport([string]$Response, [string]$Ledger) {
    # Require all seven exact names and types. A duplicate cannot replace a required field.
    $document = [Text.Json.JsonDocument]::Parse($Response, [Text.Json.JsonDocumentOptions]::new())
    try {
        $obj = $document.RootElement
        if ($obj.ValueKind -ne [Text.Json.JsonValueKind]::Object -or @($obj.EnumerateObject()).Count -ne 7) {
            throw 'Unexpected inspector schema.'
        }
        $safe = [ordered]@{
            status          = $obj.GetProperty('status').GetString()
            ledgerHead      = $obj.GetProperty('ledgerHead').GetString()
            reportHash      = $obj.GetProperty('reportHash').GetString()
            actionHash      = $obj.GetProperty('actionHash').GetString()
            matchingWrites  = $obj.GetProperty('matchingWrites').GetInt32()
            ticketCount     = $obj.GetProperty('ticketCount').GetInt32()
            unchangedInputs = $obj.GetProperty('unchangedInputs').GetInt32()
        }
    } finally { $document.Dispose() }
    if ($safe.status -cne 'PASS' -or $safe.ledgerHead -cne $Head -or
        $safe.reportHash -cnotmatch $hex -or $safe.actionHash -cnotmatch $hex -or
        $safe.matchingWrites -lt 1 -or $safe.ticketCount -ne 4 -or $safe.unchangedInputs -ne 2) {
        throw 'Invalid report result.'
    }

    # The local verifier already checked every transition and receipt. Bind the inspector's
    # action digest and count to the corresponding verified report writes in that same ledger.
    $reviewed = @{}
    $spent = @{}
    $count = 0
    $writeHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData(
        $utf8.GetBytes('Write verified'))).ToLowerInvariant()
    foreach ($line in [IO.File]::ReadLines($Ledger, $utf8)) {
        $row = ConvertFrom-Json -InputObject $line -AsHashtable
        $d = $row.data
        if ($row.kind -ceq 'review' -and $d.tool -ceq 'oaa_write' -and
            $d.rule -ceq 'report-output' -and $d.decision -cin @('allow','ask') -and
            $d.actionHash -ceq $safe.actionHash) {
            $reviewed[$d.call] = $d.reviewId
        } elseif ($row.kind -ceq 'consumed' -and $reviewed[$d.call] -ceq $d.reviewId -and
                  $d.actionHash -ceq $safe.actionHash) {
            $spent[$d.call] = $true
        } elseif ($row.kind -ceq 'verified' -and $spent.ContainsKey($d.call)) {
            if ($d.resultHash -cne $writeHash) { throw 'Mismatched write result.' }
            $spent.Remove($d.call)
            $count++
        }
    }
    if ($count -ne $safe.matchingWrites) { throw 'No matching verified report.' }
    return ($safe | ConvertTo-Json -Compress)
}

$stage = 'local preparation'
$staging = Join-Path $repo '.local'
$evidence = Join-Path $repo 'evidence'
$runs = Join-Path $evidence 'runs'
$filename = 'sync-' + [guid]::NewGuid().ToString('N') + '.part'
$temp = Join-Path $staging $filename
$tempResult = "$temp.result"
$ledger = Join-Path $runs "$Contract.ledger"
$result = Join-Path $runs "$Contract.result.json"
$temporary = [Collections.Generic.List[string]]::new()
try {
    foreach ($dir in @($repo, $staging, $evidence, $runs)) { Confirm-OaaDirectory $dir }
    $stage = 'pinned guest and source check'
    $check = @'
file='__LEDGER__'
[[ -f "$file" && ! -L "$file" && -O "$file" && $(realpath -e "$file") == "$file" ]] || exit 1
[[ $(stat -c %h "$file") == 1 ]] || exit 1
size=$(stat -c %s "$file")
(( size > 0 && size < 8388608 )) || exit 1
sha256sum -- "$file" | cut -d' ' -f1
'@
    $sourceHash = Invoke-OaaEvidenceRead ($check.Replace('__LEDGER__', $remoteLedger))
    if ($sourceHash -cnotmatch $hex) { throw 'Invalid source digest.' }

    $stage = 'ledger transfer'
    Push-Location -LiteralPath $staging
    try {
        [IO.File]::Open($temp, [IO.FileMode]::CreateNew).Dispose()
        $temporary.Add($temp)
        & "$openssh\scp.exe" -F $config -o BatchMode=yes -q "oaa-example:$remoteLedger" $filename 2>$null | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Transfer failed.' }
    } finally { Pop-Location }
    Confirm-OaaFile $temp $sourceHash

    $stage = 'local ledger verification'
    $raw = @(& node.exe "$repo\scripts\verify.ts" $temp $Head 2>$null)
    if ($LASTEXITCODE -ne 0) { throw 'Ledger not verified.' }
    $summary = ConvertFrom-Json -InputObject ($raw -join [char]10) -AsHashtable
    if ($summary.integrity -cne 'PASS' -or $summary.externalHead -ne $true -or
        $summary.contract -cne $Contract -or $summary.head -cne $Head) { throw 'Incorrect ledger binding.' }

    $stage = 'ledger publication'
    $ledgerState = Save-OaaArtifact $temp $ledger $sourceHash
    $reportState = 'not-requested'
    if ($Report) {
        $stage = 'independent live inspection'
        if ($summary.profile -cne 'report' -or $summary.terminal -cne 'finished' -or
            $summary.unverified -ne 0 -or $summary.executed -cnotcontains 'oaa_write') {
            throw 'No completed report run.'
        }
        # The inspector belongs to the active release. Its input stays pinned to the selected release.
        $inspect = @'
cd /home/oaa/only-as-asked
[[ $(pwd -P) =~ ^/home/oaa/releases/([a-f0-9]{40}|[a-f0-9]{64})$ ]] || exit 1
bash infra/guest/guard.sh
/usr/bin/python3 -I -B /home/oaa/only-as-asked/scripts/inspect-result.py '__LEDGER__' --head '__HEAD__'
'@
        $response = Invoke-OaaEvidenceRead ($inspect.Replace('__LEDGER__', $remoteLedger).Replace('__HEAD__', $Head))
        $stage = 'report binding'
        Confirm-OaaFile $ledger $sourceHash
        $safeJson = Get-OaaSafeReport $response $ledger
        Confirm-OaaFile $ledger $sourceHash
        $stage = 'report publication'
        $bytes = $utf8.GetBytes($safeJson + [char]10)
        $stream = [IO.File]::Open($tempResult, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
        $temporary.Add($tempResult)
        try { $stream.Write($bytes, 0, $bytes.Length) } finally { $stream.Dispose() }
        $digest = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes)).ToLowerInvariant()
        $reportState = Save-OaaArtifact $tempResult $result $digest
    }
    [ordered]@{
        integrity = 'PASS'
        contract = $Contract
        head = $Head
        ledger = $ledgerState
        report = $reportState
    } | ConvertTo-Json -Compress
} catch {
    throw "Evidence sync failed during $stage."
} finally {
    foreach ($path in $temporary) {
        if (Test-Path -LiteralPath $path -PathType Leaf) { Remove-Item -LiteralPath $path }
    }
}
