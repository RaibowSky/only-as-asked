# Local speech only. No microphone, profile, cloud provider or credentials.
[CmdletBinding()]
param([switch]$Preview)
$ErrorActionPreference = 'Stop'
$folder = if ($Preview) {'.local/browser/handoff-preview'} else {'.local/browser/handoff-final'}
$script = Join-Path $folder 'lines.json'
if (-not (Test-Path -LiteralPath $script -PathType Leaf)) {throw 'Run handoff.mjs prepare first.'}
Add-Type -AssemblyName System.Speech
$voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
try {
    $voice.SelectVoice('Microsoft Zira Desktop')
    $voice.Rate = 1
    $numbers = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four twenty-five twenty-six twenty-seven twenty-eight twenty-nine thirty'.Split(' ')
    $i=0
    foreach ($entry in (Get-Content -LiteralPath $script -Raw -Encoding utf8 | ConvertFrom-Json)) {
        $wav = Join-Path $folder "voice$i.wav"
        if (Test-Path -LiteralPath $wav) {throw 'Preserve previous audio files.'}
        $line = $entry.en.Replace('OpenClaw','Open Claw').Replace('OpenShell','Open Shell').Replace('NVIDIA','En-vidia').Replace('to read','to reed')
        $line = [regex]::Replace($line,'\b[0-9]{1,2}\b',{param($m) $numbers[[int]$m.Value]})
        $voice.SetOutputToWaveFile([IO.Path]::GetFullPath($wav))
        $voice.Speak($line)
        $voice.SetOutputToNull()
        $i++
    }
    Write-Output "Recorded $i offline speech clips."
} finally {
    $voice.Dispose()
}
