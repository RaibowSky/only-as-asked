$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$talk=New-Object System.Speech.Synthesis.SpeechSynthesizer
$talk.SelectVoice('Microsoft Zira Desktop')
$talk.Rate=1
$n=0
$dir='.local/browser/cut2'
$numbers=@('zero','one','two','three','four','five','six','seven','eight','nine','ten','eleven','twelve','thirteen','fourteen','fifteen','sixteen','seventeen','eighteen','nineteen','twenty','twenty-one','twenty-two','twenty-three','twenty-four','twenty-five','twenty-six','twenty-seven','twenty-eight','twenty-nine','thirty')
try {
foreach($entry in (Get-Content "$dir/lines.json" -Raw|ConvertFrom-Json)) {
$file=Join-Path $dir "voice$n.wav"
$talk.SetOutputToWaveFile([IO.Path]::GetFullPath($file))
$line=$entry.s.Replace("OpenClaw","Open Claw").Replace("OpenShell","Open Shell").Replace("403","four oh three").Replace("Read, write, read.","Reed, write, reed.").Replace("read the file back","red the file back").Replace("NVIDIA","En-vidia")
$line=[regex]::Replace($line,'(?<![0-9])[0-9]{1,2}(?![0-9])',{param($m) $numbers[[int]$m.Value]})
$talk.Speak($line.Replace("K-726","K seven two six").Replace("K-728","K seven two eight"))
$talk.SetOutputToNull()
$n++
}
}finally{$talk.Dispose()}
Get-ChildItem "$dir/voice*.wav"|Measure-Object Length -Sum
