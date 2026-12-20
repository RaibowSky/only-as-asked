# 已部署的 GCP 來賓

**現用環境已完成安裝，請勿重跑 `Bootstrap`。** 專用 GCE Ubuntu 24.04.5 已執行 OpenShell 對照實驗與 OpenClaw 實際週報。[Phase 1](PHASE_1.md) 的早期實驗跨版本。[Phase 2](PHASE_2.md) 的 60 次實測全部綁定發行版 8805219。後續部署 6cf0abc 另含離線 Telegram 監看工具。最新進度見 [交接紀錄](../PROJECT_STATUS.md) 及 [量測](../BENCHMARKS.md)。[Hyper-V](HYPERV.md) 僅為未執行的備用方案。

只使用已核准主機與操作者預先設定的 IAP SSH 連線。以下命令適用於專案根目錄內的一般權限 PowerShell 7.4 以上。公開原始碼不含連線設定。無法核對身分、版本或連線時請停止，勿變更 IAM、防火牆、帳務、VM 生命週期或主機金鑰。快照如有需要由操作者安排 operator。

**Telegram 例外**　`6cf0abc` 僅供歷史對照。不要在其上設定測試 bot。最新真人測試使用 `fca3bad`，結果見[實測紀錄](TELEGRAM_LIVE.md)。再次使用 [Windows Bridge](TELEGRAM.md) 前須確認本機與來賓為相同的已驗證提交，VM 不接收真實金鑰或 bot 權杖。舊的 `--start` 操作不適用。

## 使用已驗收的發行版

先核對主機。成功時應見 `OAA_GCE_VERIFIED`。這一步沒有檢查活動版本是否等於本機提交，請另核對部署時保存的 `Active release` 記錄。

```powershell
.\infra\gcp\Connect.ps1 -Action Check
```

在另一個視窗開啟 [限制型推論通道](RELAY.md)。此路徑沿用共用腳本，`--gcp` 指向 GCE。只借用 Windows 現有 Ollama 及 `qwen3.5:4b`，不改 Ollama 監聽位址、不下載模型。確認通道已開啟後才執行工具。

```powershell
node infra/hyperv/ollama-relay.mjs --gcp
```

回到專案視窗。先執行第一行，只有結束碼為 0 且顯示 `PASS probe` 才執行第二行。兩次執行各有自己的合約與帳本。

```powershell
.\infra\gcp\Connect.ps1 -Action Probe
.\infra\gcp\Connect.ps1 -Action Report
```

`Report` 要求本次工作自行完成探針、讀取及寫入，並自動執行 [即時檔案檢查](GUEST.md)。核對 `cliExit=0`、`terminal=finished`、`unverified=0`、四個票號、兩份未變輸入及相符的寫入，最後須見 `PASS report` 與零退出碼。若只有探針成功，保留未完成結果。結束推論後在通道視窗按 Ctrl+C。

最新 [agent.mjs](../scripts/agent.mjs) 另要求 `checks.markerDenied=true`，對應同一份受管工具探針收據中的 `boundaryErrno=13`。早期週報診斷沒有此欄位。實際部署版本若支援 [受控拒絕與恢復測試](../DEMO.md)，可在通道仍開啟時另行執行 `.\infra\gcp\Connect.ps1 -Action Recovery`。這會刻意要求模型提出一次越權寫入。限用合成資料，保留 `controlledProposal=true` 的測試條件、拒絕與後續週報在同份帳本的紀錄，須見 `PASS recovery` 與零退出碼。此測試同樣以 `-Report` 同步。

## 保存本次執行的證據

先另存這次輸出的 `contract` 與可信 `head`，以及部署的提交識別。請在同一版本仍啟用、沙盒仍 Ready 且未覆寫成果時同步。下例讀取週報，單獨的探針帳本請去掉 `-Report`。勿將 SSH 設定、原始日誌或任何憑證填入這些欄位。

```powershell
$release = Read-Host 'Active release'
$contract = Read-Host 'Contract UUID'
$head = Read-Host 'Trusted ledger head'
.\infra\gcp\Sync-Evidence.ps1 -Release $release -Contract $contract -Head $head -Report
node scripts/verify.ts "evidence/runs/$contract.ledger" $head
```

[同步程式](../infra/gcp/Sync-Evidence.ps1) 以來源檔案雜湊及指定末端摘要核對帳本。`-Report` 會再次使用現役檢查器讀取原沙盒。若第二步失敗，已保存的帳本仍可檢查，不能自行補寫 `.result.json`。同步不含獨立 OpenShell 對照紀錄，該檔另依 [來賓手冊](GUEST.md) 核對並在停機前保全。[本機唯讀檢視](HISTORY.md) 不需通道。

## 僅在已審核的新提交需要部署時

關閉推論通道，確認已保存舊版成果。以下每一步都須成功才繼續。記下啟用版本與驗收輸出的 `runId`、`sha256`。`Verify` 會重裝該版 npm 相依套件、啟動使用者服務並建立實際測試沙盒，日常檢視證據不需執行。

```powershell
.\infra\gcp\Connect.ps1 -Action Check
.\infra\gcp\Connect.ps1 -Action Deploy
.\infra\gcp\Connect.ps1 -Action Verify
```

- Check 透過預先設定的 SSH 別名檢查使用者、家目錄、短主機名、CPU 架構、OS、虛擬化類型、cloud-init、systemd 使用者工作階段及 sudo。GCE 另外用 [Google 官方 metadata API](https://cloud.google.com/compute/docs/metadata/querying-metadata) 固定的 instance/id 欄位，直接連到 link-local 位址，禁止代理和重新導向，檢查回應標頭、數字格式及完整 SHA-256 比對。程式中沒有雲端專案 ID、私鑰或登入指令。
- Deploy 先拒絕未提交的受追蹤變更與未追蹤的發行程式檔，核對 Git 檔名與類型。只傳 Git archive，排除空白環境變數範本。禁止連結、submodule、私鑰與機密檔名。部署前仍須進行內容審查。
- 來賓在啟用階段再檢查一次 GCE 身分，核對檔案雜湊並解開至版本目錄。新版本以原子切換的符號連結啟用。同一提交沿用已存在的解壓版本，不能把這一點視為對已解壓內容重新驗章。
- Verify 含實際政策 lint、prover、Python 驗證器測試、鎖檔安裝、型別檢查、Node 測試、實際 OpenClaw 載入、代理拒絕和 [OpenShell 對照實驗](GUEST.md)。只有完整返回成功並出現 OAA_GUEST_BASE_VERIFIED 才能通過該驗收。這不代表已驗證 V2 工具。

`Bootstrap` 僅供另行核准的全新空白來賓初次安裝使用。切勿用它重設既有政策鎖。遇到映像或策略不符應保留現場，先核對受信任版本與鎖定檔。
