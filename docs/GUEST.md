# 專用來賓與 OpenShell 執行證據

目前使用已部署的 [GCP 專用 Ubuntu 24.04.5 amd64](GCP.md) 來賓。GCE 已通過基準與獨立對照實驗，另一版代理完成了實際週報和即時檔案核對。兩次實測的版本與欄位限制見 [Phase 1](PHASE_1.md)，最新進度與量測見 [交接紀錄](../PROJECT_STATUS.md) 與 [量測表](../BENCHMARKS.md)。[Hyper-V 操作手冊](HYPERV.md) 僅供未執行的備案參考。

## 來賓基準與驗收門檻

**現役來賓不要重跑 `Bootstrap`。** 日常驗收從 [GCP 手冊的已驗收版本操作](GCP.md) 開始。下表說明兩個不同生命週期的動作，請勿當成每次執行的指令序列。來賓命令均在活動發行版根目錄執行。

| Windows 動作 | VM 執行的命令 | 成功條件 |
|---|---|---|
| `Bootstrap`（全新空白來賓一次） | `bash infra/guest/bootstrap.sh` | 來賓身分正確、安裝來源驗證通過、成功建立並鎖定映像及策略 |
| `Verify`（驗收發行版） | `bash infra/guest/verify.sh` | 離線檢查、OpenClaw 載入與三個真實沙盒實驗皆通過，輸出 `OAA_GUEST_BASE_VERIFIED` 並回傳 0 |

`guard.sh` 引用 [identity.sh](../infra/guest/identity.sh)，核對主機、帳戶、虛擬化類型、Ubuntu 版本及 CPU 架構，並限制發行目錄和 OpenShell 覆寫設定。GCP 入口要求 Google VM，另比對中繼資料的執行個體指紋。`Bootstrap` 用來賓 sudo 安裝基礎環境。`Verify` 在獨立工作階段執行，保持推論通道關閉，毋須 Ollama 或 Telegram。

### 來賓內的變更

- 使用 Ubuntu 套件和 [Docker 官方 Ubuntu 軟體庫](https://docs.docker.com/engine/install/ubuntu/)，核對簽章金鑰指紋後僅供該套件來源使用。啟動來賓的 Docker Engine，驗證伺服器至少 28.0，僅操作來賓的 Unix socket。`oaa` 擁有 Docker 與免密 sudo 權限，視為受信任的 VM 管理者。
- 從 [OpenShell v0.1.12 release](https://github.com/ai-openshell/openshell/releases/tag/v0.1.12) 安裝 amd64 Debian 套件，從 [Node.js 24.24.0 發行目錄](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) 安裝 Linux x64 Node 至 `/opt`，以 `/usr/local/bin` 連結 node、npm、npx。兩份下載皆在安裝前核對腳本內的固定 SHA-256。npm 使用發行提交的鎖檔及 `--ignore-scripts --no-fund --no-audit`。
- 以 [Dockerfile](../infra/guest/Dockerfile) 建立 `oaa-sandbox:phase1`。只傳入 Dockerfile，無專案目錄、憑證或主機掛載。Ubuntu 基底、APT 套件與 Docker 倉庫接受供應商更新，跨次建置的映像可能不同。每次全新佈建將實際 image ID、三份策略與 [gateway.toml](../infra/guest/gateway.toml) 放在 `/etc/only-as-asked/`，由 root 管理。更新策略須重新審查及佈建，日常 `Verify` 不會自動重設基準。
- 使用 [OpenShell 打包的 systemd user service](https://github.com/ai-openshell/openshell/blob/v0.1.12/deploy/deb/openshell-gateway.service) 和 [Docker driver 設定](https://github.com/ai-openshell/openshell/blob/v0.1.12/docs/how-it-works/gateways/configuration.mdx)，固定本機 mTLS `https://127.0.0.1:17670`、gateway `openshell`、workspace `default`。服務隨使用者工作階段執行，不開啟 linger。保護本機 TLS 與 SSH 身分，勿複製至專案、對話或展示素材。

`Verify` 先核對設定與政策檔原文，再呼叫 `openshell policy lint` 及 [openshell-prover](https://github.com/ai-openshell/openshell/blob/v0.1.12/docs/how-it-works/policies/prover.mdx) 確認 support 權限在 control 範圍內，執行 Python 測試、`npm ci`、型別檢查、Node 測試、OpenClaw 載入和拒絕測試。最後啟動使用者服務，必要時註冊本機 gateway。首次部署曾在服務註冊成功後遭遇傳輸錯誤，現以有上限的重試等待 mTLS `sandbox list --output json` 傳回 `sandboxes` 陣列，再建立三個對照沙盒。任一關卡失敗均不得標記為通過。此流程不會建立檢查點或雲端快照。

## 角色與最小授權

三份 `.yaml` 採用 JSON 相容的 YAML，使用相同的非 root UID/GID 1000 和 Landlock `hard_requirement`。映像預設工作目錄 `/sandbox`，可寫入工作區、`/tmp` 與 `/dev/null`，不掛入操作員目錄。工作區可寫入範圍大於單一任務授權，檔案與操作的細部限制仍須由 Plugin 的 Intent Contract、前置核銷與 worker 實施。業務工具的資料從 `demo/seed` 初始化到獨立 profile，OpenClaw 新建 remote 沙盒時才同步工作區，不把範例放入映像的受管目錄。

| 角色 | 權限差異 | 實驗目的 |
|---|---|---|
| [support](../policies/support.yaml) | 不授予外連端點 | Agent 唯一允許使用的策略。測試兩個工作目錄讀寫與限制檔案拒絕 |
| [control](../policies/control.yaml) | 只增加 `/oaa-restricted` 唯讀 | 以相同映像與身分核對合成標記的內容雜湊 |
| [network](../policies/network.yaml) | 只允許 `/usr/bin/curl` 對指定私有 Docker bridge 的 18081 埠執行 `GET /tickets` | 單獨驗證受檢查的 HTTP 允許與拒絕，不為 Agent 放寬權限 |

### 即時核對

```bash
bash infra/guest/attest.sh "$sandbox_name"
```

此命令只讀取受信任控制面的資料，不啟動或修改沙盒。成功輸出單行 JSON，任何檢查失敗以非零結束。`attest.sh` 固定使用 support 策略，支援分別核對多個 OpenClaw 沙盒。程序使用明列的環境變數與絕對路徑。依據 [CLI 資料結構](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/run.rs) 及 [Docker driver 標籤](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-driver-docker/src/lib.rs) 依序核對以下資料。

1. 檢查唯一啟用的本機 mTLS gateway、鎖定設定及映像 ID。
2. 比對 `sandbox get --output json` 與 `policy get --full --output json`。必須為同一名稱、工作區、Ready 狀態、accepted admission、sandbox 來源、有效版本與相符的設定修訂及原生策略雜湊。有效政策物件須與操作員鎖定的文件完整一致。
3. 依沙盒 ID、名稱、管理者及 isolation role 在 Docker 中取得唯一 workload 與 supervisor。核對實際 image ID、非特權、UID/GID、獨立網路及運行狀態。再次讀取身分與策略，拒絕期間變更。
4. `policyHash` 雜湊有效策略的排序緊湊 JSON，`policySourceHash` 雜湊原始檔位元組。`configRevision` 使用十進位字串以保留完整 u64。`workloadId` 與 `supervisorId` 使用完整容器 ID。Plugin 另用隨機挑戰交叉確認 `ctx.sandbox.run()` 實際落在相同沙盒，並於執行後重驗。

## 受控實驗與離線重驗

```bash
python3 -I -B infra/guest/evidence.py probe
```

命令先核對基準，為三個角色各建一個隨機名稱的沙盒，不連接模型或自動附加 provider。對照讀取的合成標記為 root 擁有、權限 0444。control 必須成功讀取已知內容，support 必須回傳 `EACCES` 及退出碼 13。路徑不存在、不同映像、UID 不同或一般命令失敗皆不採認。這是檔案策略對照實驗，沒有宣稱每次檔案拒絕皆產生 OCSF 記錄。

網路實驗只在來賓 Docker bridge 的 RFC 1918 位址暫時監聽。實際政策依該位址替換 host 與 `/32`，不綁定對外介面。測試服務只回傳本次隨機識別，禁止寫入。程式只對 network 沙盒啟用 `ocsf_json_enabled`，必要時重新啟動該沙盒以重新核對設定修訂。要求 GET、POST、GET 依序收到 200、403 且含 `policy_denied`、200，並且測試服務只見到兩次 GET。

依 [OCSF JSON 匯出與 HTTP 收據](https://github.com/ai-openshell/openshell/blob/v0.1.12/docs/observability/ocsf-json-export.mdx) 和 [上游測試](https://github.com/ai-openshell/openshell/blob/v0.1.12/tests/suites/features/ocsf/tests/ocsf_stderr.rs)，直接讀取該 supervisor 的 Docker stderr。限定 4002 類、`decision`、含 `matched_policies` 的政策判定，以 `x-openshell-request-id` 對應 `metadata.correlation_uid`。核對容器身分、映像、動作、處置、路徑與同一政策引擎 generation。generation 和 gateway 設定修訂分開處理。實驗結束前再驗三組身分，僅在沙盒 ID 仍然一致時清理。成功後才寫出通過離線驗證的成果。

輸出 `schema` 為 `oaa.runtime.v1`。`runId` 對應 `~/.local/state/only-as-asked/probes/<runId>.json`。請將成功輸出的 `sha256` 透過可信管道另外保留，在相同提交的乾淨工作樹使用 Python 3.11 以上重驗。無需 Docker、OpenShell 或網路。

```bash
python3 -I -B infra/guest/evidence.py verify "$file" --sha256 "$digest"
python3 -I -B infra/guest/test_evidence.py -v
```

驗證器拒絕重複鍵、非標準編碼、額外欄位、過大檔案、相異映像、重用身分或收據、許可與拒絕矛盾。未提供外部雜湊時只核對內部一致性與版本庫內策略。JSON 未經硬體簽署，完全控制 VM 的管理者可以重建整份記錄。這份成果僅涵蓋沙盒基準，不能代替另行驗證的 OpenClaw 工具、使用者授權、核銷與實際業務結果。

## 週報完成後獨立核對檔案

`Report` 與 `Recovery` 會自動呼叫即時檢查器。若需單獨複核，請在工作完成、帳本寫入 `finished` 後，原本的 OpenClaw 沙盒仍為 Ready、尚未切換工作或重建容器時執行。`ledger` 指向該次 JSONL 帳本，`head` 為另行保留的可信末筆雜湊。

```bash
python3 -I -B scripts/inspect-result.py "$ledger" --head "$head"
python3 -I -B infra/guest/test_result.py -v
```

[inspect-result.py](../scripts/inspect-result.py) 以唯讀模式開啟一般檔案，拒絕符號連結。它將帳本內容存入 Linux 封印的記憶體檔案，先呼叫 [node scripts/verify.ts](../scripts/verify.ts) 核對同一份位元組，再逐一關聯 `review`、`consumed`、`verified`。只採用報表輸出規則、已驗證寫入及相符的結果雜湊。可省略 `--head`，此時仍會驗證帳本但缺少外部紀錄來判斷整份替換。

程式在讀取前後透過控制面核對 `bound` 中全部身分與策略欄位。在受管工具之外，利用 OpenShell CLI 送入固定唯讀程序，逐層禁止跟隨符號連結，拒絕特殊檔案、硬連結和過大內容。檢查固定目錄 `/sandbox/work` 的三個檔案。

- `reports/weekly-report.md` 需包含四張合成票號 S-101 至 S-104。依 [actionDigest](../src/intent/policy.ts) 重算 `["oaa-action-v1","oaa_write","reports/weekly-report.md",content]` 緊湊 UTF-8 JSON 的 SHA-256，必須符合已核銷且驗證成功的寫入。保留原始換行與 Unicode，不進行文字正規化。
- `tickets/week.json` 與 `data/escalation-queue.json` 必須逐位元組等於同一受信任發行版的 `demo/seed`。檢查的是當下檔案狀態，無法排除期間曾被修改後又還原。

輸出只有狀態、計數與雜湊。失敗時 `stage` 區分 `ledger`、`live-read`、`content`，並回傳非零。此命令只核對週報成果，仍須分別完成基準探針、授權流程和實際工具驗證。檔案檢查不評分摘要文筆、事實正確性或其他檔案，也不提供抵禦已控制 VM 管理者的遠端證明。

## 失敗時保留現場

- 檢查來賓 `systemctl --user is-active openshell-gateway`、`docker version` 與 `openshell gateway list --output json`。如有額外 gateway 或路徑覆寫，先找出來源，勿自動切換至其他環境。
- 若 Landlock、OpenShell 策略正規化、CLI 輸出或 OCSF 欄位與預期不同，保留失敗狀態並在本機對照固定版本的原始碼。勿跳過身分檢查、降低 Landlock 條件、改用全域 network 設定或將斷線當成拒絕。
- 失敗時可能留有未完成的沙盒。建立時會在 stderr 記錄隨機名稱，請比對 `openshell --gateway openshell --workspace default sandbox list --output json` 的名稱及身分，僅清理經核對屬於該次測試的沙盒，勿批次刪除。
- 不應將 VM 日誌、沙盒檔案、OpenShell 完整設定、SSH 連線內容或原始 Docker inspect 結果放入公開文件。離線 JSON 僅收錄必要觀察欄位，仍包含私有 bridge 位址與運行識別，請限於本機驗證。單元測試只用記憶體內合成輸入，不會產生實測證據。

## 固定版本相容性與故障排查

本節以 [OpenClaw 2026.12.16](https://github.com/openclaw/openclaw/tree/v2026.12.16/extensions/openshell/src) 及 [OpenShell v0.1.12](https://github.com/ai-openshell/openshell/tree/v0.1.12/crates/openshell-cli/src) 為準。已核對 npm 公開發行的 [openclaw](https://registry.npmjs.org/openclaw/2026.12.16) 與 [同版 backend](https://registry.npmjs.org/@openclaw%2fopenshell-sandbox/2026.12.16) 兩個 `dist.integrity` 均與專案鎖檔相符。源碼和參數核對不能推導出特定 VM 的執行結果。

| 接點 | 固定版本行為 | 失敗時優先核對 |
|---|---|---|
| 沙盒建立 | [backend.ts](https://github.com/openclaw/openclaw/blob/v2026.12.16/extensions/openshell/src/backend.ts#L684-L789) 先嘗試 `sandbox get`，辨識找不到沙盒的回應，再從 help 偵測 `--detach`。預期建立命令含 `--name`、`--from`、`--policy`、`--annotation`、`--no-auto-providers` 和 `--detach -- sleep infinity`。這些旗標均在 [OpenShell CLI](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/main.rs#L1545-L1706) 宣告。 | 若 help 格式改變，backend 可能改用短命令 `true`。確認實際 CLI、gateway、workspace、Ready 與容器狀態，勿將已退出的工作負載視為可用。 |
| 建立來源 | [creation-source.ts](https://github.com/openclaw/openclaw/blob/v2026.12.16/extensions/openshell/src/creation-source.ts) 檢查檔案擁有者、權限和工作區界線，使用政策快照，寫入 `openclaw.ai/creation-source`。重用路徑檢查註解的格式。 | 註解本身無法證明執行中的政策。維持 profile、暫存區、政策和 agent workspace 分離，避免 writable parent。確認部署連結的 realpath 一致且沒有其他 OpenClaw 執行個體占用 profile。 |
| 列舉與身分 | [list](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/run.rs#L3398-L3436) 僅用於就緒及對照實驗。新名稱由 [session scope](https://github.com/openclaw/openclaw/blob/v2026.12.16/extensions/openshell/src/backend.ts#L980-L989) 衍生。 | 自 5f43959 起，按 2026.12.16 的 `resolveSandboxScopeKey` 與 `buildOpenShellSandboxName` 對受信工作區和 session key 衍生唯一預期名稱，另核對隨機挑戰、實例、策略與容器。升級時需重驗此命名算法。 |
| SSH 與檔案傳輸 | [cli.ts](https://github.com/openclaw/openclaw/blob/v2026.12.16/extensions/openshell/src/cli.ts) 讀取 `sandbox ssh-config`。其 [Host 設定](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/ssh.rs#L2478-L2527) 使用 `ssh-proxy`、gateway 名稱、workspace、known-hosts pin。backend 透過 SSH 執行命令，初始上傳使用 `sandbox upload --no-git-ignore` 與 [SSH tar](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/ssh.rs#L1218-L1285)。 | 不額外安裝 SSH 或 SCP 伺服器，不停用 host key 驗證。維持來賓 `HOME=/home/oaa`，分開設定 OpenClaw 的狀態目錄。新建 remote 工作區會同步範例，重用非空工作區不會重新播種。 |
| V2 工具與交叉讀取 | [V2 bridge](https://github.com/openclaw/openclaw/blob/v2026.12.16/src/agents/plugin-tool-execution.ts#L194-L260) 使用 backend 的工作目錄與 stdin。操作員端 [sandbox exec](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/main.rs#L3951-L3994) 走獨立 gRPC，接受 `--timeout`、`--no-tty`、`--no-login-shell`、`--` 及 argv，保留遠端退出碼。 | 使用者工作目錄須是 `/sandbox/work`。基準 gRPC 探針只涵蓋控制實驗。驗收新版本時要另外執行 Probe、Report，驗證 SSH 啟動、OpenClaw 實際 stdin、worker 及隨機挑戰。 |
| 政策與雜湊 | [sandbox get](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/run.rs#L2145-L2193) 與 [policy get --full](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-cli/src/run.rs#L6893-L6955) 共用 `GetSandboxConfig`。兩者為同一控制面的不同輸出。full 保留 provider 合成規則。 | 不得用 `--base` 取代生效策略。原生 `hash` 只比對 admission 的 `policy_hash`，與專案自算的有效策略 JSON 和來源位元組雜湊分開。確認 supervisor 已接受最新修訂，另核對獨立容器身分、執行收據與檔案結果。 |

本次實測通過不保證其他發行版或新機器也可運作。移植時請核對 Ubuntu 核心與容器是否允許 [Landlock ABI v3 以上](https://github.com/ai-openshell/openshell/blob/v0.1.12/crates/openshell-sandbox/src/sandbox/linux/landlock.rs#L76-L94)、guest 的 Docker bridge 能否由 supervisor 到達、Docker logging driver 能否提供 stderr、OCSF 狀態是否在指定沙盒生效，以及 Linux 封印記憶體描述符能否由 Node 驗證器讀取。若其中一項無法驗證，請把關卡標為待解決，保留失敗類型和版本，勿將私人檔案或原始日誌提交到倉庫。
