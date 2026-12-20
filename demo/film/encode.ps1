#requires -Version 7.4
# Use only the dedicated project directory and the reviewed presentation.
[CmdletBinding()]
param([ValidateSet("Preview","Final")] [string]$Cut="Preview")
$ErrorActionPreference='Stop'
$dir='.local/browser/cut2'
$info=Get-Content -Raw -LiteralPath "$dir/timing.json"|ConvertFrom-Json
if($info.checkOnly -or [bool]$info.preview -ne ($Cut -eq 'Preview')){ throw 'Compose the requested cut first.' }
$duration=[double]$info.duration
if($duration -le 0 -or $duration -gt 180 -or ($Cut -eq 'Final' -and $duration -lt 120)){throw 'Check duration.'}
if($Cut -eq "Final"){
    & node scripts/audit-archive.mjs | Out-Null
    if ($LASTEXITCODE -ne 0){throw 'Check the evidence archive first.'}
}
$fade=($duration-0.64).ToString('0.00',[Globalization.CultureInfo]::InvariantCulture)
$name=if($Cut -eq "Final"){"artifacts/Only-As-Asked-Phase2"}else{"$dir/Preview"}
if(-not (Test-Path -LiteralPath 'artifacts')){New-Item -ItemType Directory -Path artifacts|Out-Null}
if((Test-Path -LiteralPath "$name.mp4") -or (Test-Path -LiteralPath "$name.en.srt")){ throw 'Keep the previous render. Choose a new version before re-encoding.' }
& ffmpeg -n -nostdin -hide_banner -loglevel error -f concat -safe 1 -i "$dir/timeline.txt" -f s16le -ar 22050 -ac 1 -i "$dir/audio.pcm" -map 0:v:0 -map 1:a:0 -vf "fps=25,format=yuv420p,fade=in:st=0:d=0.24,fade=out:st=$fade`:d=0.64" -c:v libx264 -threads 4 -preset fast -crf 15 -af 'highpass=f=65,alimiter=limit=0.93,aresample=44100' -c:a aac -b:a 128k -movflags +faststart -metadata title='Only As Asked | Who can clear the queue?' -shortest "$name.mp4"
if ($LASTEXITCODE -ne 0) { throw 'Encoding did not finish.' }
[IO.File]::Copy((Resolve-Path "$dir/captions.srt").Path,(Join-Path $PWD "$name.en.srt"),$false)
& ffprobe -v error -show_entries stream=codec_name,duration,width,height:format=size -of csv "$name.mp4"
if($LASTEXITCODE -ne 0){ throw 'Check the media streams.' }
