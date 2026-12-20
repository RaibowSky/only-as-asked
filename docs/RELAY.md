# Windows Ollama 限制型 SSH 通道

用途是讓專用 VM 在工作階段內使用 Windows 已有的 `qwen3.5:4b`。Windows 端以一般帳戶執行，保留 Ollama 的回送介面設定。通道不會下載模型、建立 VM、變更防火牆或安裝常駐服務。

## 開啟前

確認專用 VM 已部署受信任的程式碼與新版 [guard.sh](../infra/guest/guard.sh)，SSH 主機金鑰已從可信來源核對並固定，且 SSH 設定檔只允許操作者修改。專用設定檔不得另含連接埠轉發、執行本機命令或轉交代理身分的設定。來賓 SSH 伺服器須使用 `GatewayPorts no` 並限制 `PermitListen 127.0.0.1:11435`。

切換到 `E:\Example\only-as-asked`，依目標只選一個入口。

| 目標 | Windows 一般帳戶命令 | 固定 SSH 別名及設定 |
| --- | --- | --- |
| GCP Compute Engine | `node infra/hyperv/ollama-relay.mjs --gcp` | `oaa-example`，`E:\OAA-Example-IAP\ssh_config` |
| [Hyper-V](HYPERV.md) | `.\infra\hyperv\Connect.ps1 -Action Ollama` | `oaa-demo`，`E:\OAA-Example-Client\ssh_config` |

## GCP 的兩次驗證

1. 程式先以 `C:\Windows\System32\OpenSSH\ssh.exe` 連到固定別名，關閉所有轉發，執行下方來賓檢查。要求正常退出且標準輸出只有成功標記。此時尚未連線至本機 Ollama。
2. 第一次通過後，程式核對本機模型並在 Windows 的 `127.0.0.1` 取得隨機埠。正式 SSH 連線要求 `ExitOnForwardFailure=yes`，使用 `-R 127.0.0.1:11435:127.0.0.1:<隨機埠>`，並在同一條連線再次執行檢查。確認前，轉接程式會拒絕所有請求。驗證逾時、輸出不符或連線結束會關閉通道。

```bash
test -f /home/oaa/only-as-asked/infra/guest/identity.sh && cd /home/oaa/only-as-asked && OAA_EXPECT_VM=google bash infra/guest/guard.sh && echo OAA_GCE_VERIFIED
```

兩次檢查各限 45 秒。必須先部署支援 `OAA_EXPECT_VM=google` 的版本。成功標記來自受信任來賓腳本，其可信度依賴已核對的 SSH 主機金鑰、來賓系統及程式碼完整性。它無法單獨證明 OpenShell 後端、沙盒身分或生效策略。

## 使用與關閉

待前景視窗顯示通道已開啟，從 VM 的另一個登入工作階段確認可用性。

```bash
curl -fsS http://127.0.0.1:11435/api/version
```

- 只允許 `GET /api/version`、`GET /api/tags`、`POST /api/show`、`POST /api/chat` 及 `POST /v1/chat/completions`。模型清單僅顯示 `qwen3.5:4b`。每次模型請求前會重查本機標籤及啟動時固定的摘要，拒絕遠端模型及摘要異動，請勿在使用期間替換該標籤。
- 僅轉送經驗證的文字請求，保留串流。拒絕管理操作、非預期標頭、瀏覽器來源、重新導向及重複 JSON 欄位，不傳送用戶端的授權標頭。每次輸入上限 512 KiB，回應上限 4 MiB，最多 3 個並行請求，推論限 180 秒。原生聊天的 `keep_alive` 預設 30 秒、最多 2 分鐘。
- VM 內能使用回送介面的程式仍可能消耗本機資源。不要把通道轉給其他使用者、容器或公網。來賓提交的內容會傳回 Windows，請只使用核准的測試資料。
- 在原 Windows 視窗按 Ctrl+C 即可關閉通道。這不會停止既有 Ollama，也不會停止或刪除雲端 VM。若出現主機金鑰、來賓身分或模型錯誤，請查明原因後再試，勿降低驗證要求。

## 驗證範圍

執行 `node --test infra/hyperv/tests.mjs`，以本機臨時回送介面測試雙重驗證、轉發參數、限制條件及官方 OpenClaw 串流客戶端。單元測試未使用實際 SSH 連線、雲端主機或既有模型。真實 GCP 與 Windows 回送通道的實驗另見 [量測](../BENCHMARKS.md)。

從 `fe64ffbf` 起，通道僅對含非空工具清單的原生 `/api/chat` 請求，在檢查原始欄位與上限之後套用 `temperature=0`、`seed=42` 和 `think=false`。這是為了降低固定工具流程的取樣差異。保留原始訊息、工具與已通過檢查的大小限制。沒有工具的審核請求和相容 API 不套用此設定。這不會變更 Ollama 的持久設定，也不保證每次輸出完全相同。
