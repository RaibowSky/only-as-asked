# Third-party components

This repository supplies source and installation instructions. It does not redistribute operating systems, model weights, package directories, VM disks, SSH material or provider credentials.

| Component | Purpose | Reference |
|---|---|---|
| OpenClaw and official OpenShell extension 2026.12.16 | Native host, SDK and sandbox integration | [Upstream MIT license](https://github.com/openclaw/openclaw/blob/v2026.12.16/LICENSE) and [extension source](https://github.com/openclaw/openclaw/tree/v2026.12.16/extensions/openshell). The extension npm package lacks a separate license field |
| OpenShell 0.1.12 | Sandbox, policy and runtime control plane | [Apache-2.0](https://github.com/ai-openshell/openshell/blob/v0.1.12/LICENSE) |
| TypeBox 1.4.5 | Tool schemas | [MIT](https://github.com/sinclairzx81/typebox) |
| TypeScript 6.0.3 and Node.js types 24.12.0 | Development and type checks | [TypeScript](https://github.com/microsoft/TypeScript) uses Apache-2.0. [DefinitelyTyped](https://github.com/DefinitelyTyped/DefinitelyTyped) uses MIT |
| Node.js, Python, OpenSSH, Ubuntu 24.04, Docker Engine and Hyper-V | Development and lab infrastructure | Separately provided under their respective terms. See [host](docs/HYPERV.md) and [guest](docs/GUEST.md) instructions |
| Ollama and qwen3.5:4b | Locally installed reviewer and lab model | [Ollama](https://ollama.com/) and [model listing](https://ollama.com/library/qwen3.5:4b). No model is bundled |
| Telegram | Optional test-bot transport | [Bot API](https://core.telegram.org/bots/api). Requires a dedicated account and network access |
| Playwright Core 1.66.1 and Google Chrome | Optional [browser regression checks](dashboard/tests/replay.mjs) and capture of the project dashboard | Locally installed development tools. Neither is bundled |
| Windows speech synthesis and FFmpeg | Local review copy with English narration and captions | The [preview notes](docs/PREVIEW.md) identify the separately generated media. No voice files, browser or encoder binaries are distributed with the source |

See [the lockfile](package-lock.json) for exact npm artifacts and integrity checks and [prior work](PRIOR_WORK.md) for project provenance. The product is independent of OpenClaw, NVIDIA and other vendors. Their names identify integrations.
