# Rebuild the edited replay

This optional Windows workflow renders the recorded [operator demo](../../DEMO.md). The recording is local. It cannot dispatch a tool, request approval or publish the video. The film uses the public synthetic archive. Never add Telegram data, interactive sessions or screenshots of credentials.

## Phase 3 · the shift handoff

The shorter cut uses the same local Windows dependencies and five pinned dashboard captures in `proof/`. Its story begins with the payment case that would vanish. The archive supplies the probe result, matched denial, control, saved report and original ticket. The translated draft card is a design preview. The Telegram trial used an earlier interface. No real messaging or approvals occur.

From the project root, select a fresh output folder by using the unused mode. Preview skips the three formal study lines. For the completed film replace `preview` with `final` throughout and omit `-Preview` on the speech step. Final requires the independently pinned Phase 3 study in `.local/frozen-p3` plus the matching summary in `docs/phase3-formal.json`. The program recomputes the formal figures before rendering. Existing audio and movie outputs are protected from replacement.

```powershell
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node demo/film/handoff.mjs prepare preview
& .\demo\film\handoff-voice.ps1 -Preview
node demo/film/handoff.mjs stills preview $chrome
node demo/film/handoff.mjs encode preview $chrome
```

Inspect the scenes in `.local/browser/handoff-preview` before encoding. The MP4 includes English narration and visible English captions. English and Traditional Chinese SRT files share the same cue times. The final filenames use `artifacts/Only-As-Asked-Handoff-final`. This is a private review cut. Check playback, audio and voice rights before any later publication.

## Requirements

Use a clean checkout, PowerShell 7.4 or later, Node 24 with TypeScript support, Python 3, a trusted local Chrome, FFmpeg with libx264 and ffprobe, and the offline Microsoft Zira Desktop voice. Install Playwright Core only for the optional browser tests and capture. These commands assume the project root.

```powershell
npm install --prefix .local/browser --ignore-scripts --no-audit --no-fund --no-save playwright-core@1.66.1
node scripts/audit-archive.mjs
npm run dashboard
```

Leave that loopback server open. In a second PowerShell window run the commands below one at a time. Stop on any failed check. Adjust the Chrome path to the local executable. Use a fresh output directory for a new cut. The encoder refuses to replace a prior MP4 or SRT.

```powershell
$chrome = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
node dashboard/tests/replay.mjs $chrome
node dashboard/tests/intent.mjs $chrome
node dashboard/tests/feedback.mjs $chrome
node demo/film/capture.mjs $chrome
node demo/film/prepare.mjs
& .\demo\film\speak.ps1
node demo/film/compose.mjs $chrome --stills
node demo/film/compose.mjs $chrome
& .\demo\film\encode.ps1 -Cut Final
ffmpeg -v error -i artifacts/Only-As-Asked-Phase2.mp4 -f null -
```

Inspect the stills under `.local/browser/cut2` before the motion pass. Check the exact task text above each of the three identical proposed writes. The final two data cards distinguish successful reports, format feedback and the denominator after refusal. They are populated from the complete 60-slot study. The featured case is slot 002 of those 60. The two native approval examples and independent controls have their own run IDs.

The script creates a timed, captioned English cut and a companion SRT in `artifacts`. Compare the dialogue and cue points with [the shot list](../../VIDEO_SCRIPT.md). Voice speed, font metrics and encoding may vary across hosts. Check voice rights before distribution. Use Ctrl+C to close the dashboard when finished.

For a development cut, pass `--preview` to `prepare.mjs` and `-Cut Preview` to the encoder. This deliberately drops all result cards. A preview cannot establish a final measurement.
