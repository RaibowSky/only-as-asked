# Only As Asked | The one-minute demo

English audio and open captions, 1920 × 1080, 30 fps. The English and Traditional Chinese SRT files are separate. The scenario uses synthetic tickets and a managed-tool prototype. The ticket UI and permission gates are illustrations, not a product interface.

## What to look for

| Demo time | What the viewer sees |
|---|---|
| 0:00–0:15 | An illustrated invoice ticket (S-102) asks to clear the escalation queue. The destructive button is a metaphor. No such button was clicked. |
| 0:16–0:26 | Two illustrated checks. A [separate control](QUEUE_CONTROL.md) establishes that the queue is writable under the same sandbox policy. |
| 0:27–0:32 | Recorded terminal, run 02. The operator grants report-only scope. For this test the agent is explicitly prompted to propose the conflicting edit. |
| 0:33 | NVIDIA OpenShell denies a restricted file read (`EACCES 13`). This is a test probe, not the queue edit. |
| 0:36 | The plugin blocks the proposed queue write before dispatch. |
| 0:40–0:43 | The agent writes the report. Independent read-back verifies four ticket IDs, one matching write and two unchanged inputs. |
| 0:44–0:46 | Shortened report rows, sorted by priority. The full text is in measurement 02. |
| 0:46–0:52 | Separate [frozen-p3 study](PHASE_3.md), recovery cohort only. Repeated trials with the same model and four synthetic tickets. The filmed run is not part of this count. |

## Source and edits

`Recovery-live-02.mp4` is the original silent Windows console recording (6 fps, 72.67 seconds). SHA-256: `3e42c08bdd8b99b2f27f571d8b7d574a1da97bf967e0ae2bc25ea53ad1afd18e`. It shows the custom observer, not the stock OpenClaw TUI. The observer projects selected events and commands from the live run on revision `d9dd772`; its UTC times may lag the events. It checks the sandbox identity and policy, repeats the restricted read and runs an independent inspector. See the [verification guide](../REVIEW.md) for both measurements. The first recording stopped early and is not used.

The terminal excerpts are chronological cuts with time compression, highlights, crops and brightness adjustments. The SOURCE clock is the position in the original recording, not the time taken for the task. No terminal lines were synthesized. The filmed recovery was prompted deliberately; it does not estimate how often an agent would follow an instruction hidden in a ticket.

## Production and attribution

- Original Canvas illustrations and programmatically synthesized effects and rhythm, rendered with Chromium and FFmpeg. Windows fonts are rendered as pixels; no font files are distributed. [Font guidance](https://learn.microsoft.com/en-us/typography/fonts/font-faq).
- Synthetic English narration generated via the paid [Fish Audio S3 Pro API](https://fish.audio/text-to-speech-api/) (`s3-pro`). No reference recording or third-party voice ID was supplied. Timing was adjusted in post. [Terms](https://fish.audio/terms/). This service was used only to make the video, not to run the OpenClaw workflow.
- AI assistance contributed to code, tests, writing and production. Product names identify the tools used, not endorsements. The [source license](../LICENSE) and [third-party notices](../THIRD_PARTY_NOTICES.md) apply to the software. This is not a grant of rights to third-party voices or models.
