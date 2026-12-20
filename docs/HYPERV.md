# 專用 Ubuntu 24.04 VM 操作手冊

以下命令均從 `E:\Example\only-as-asked` 執行。Windows 的管理員工作集中在 [Manage.ps1](../infra/hyperv/Manage.ps1)，只由操作者審閱後手動執行。其餘命令使用一般權限 PowerShell 7.4 以上。無需變更執行原則、Hyper-V 功能、Docker Desktop、WSL、防火牆或 Ollama 設定。

## 1　一般視窗備妥磁碟

首次準備需要本機 NTFS E 槽、Node.js 24.16 以上、Git、Windows OpenSSH 用戶端及網路。確認 Hyper-V 已安裝並在執行，主機可供應 16 GiB 記憶體及 8 個虛擬處理器。建立 VM 前 E 槽至少保留 30 GiB，後續須監控容器映像和差異磁碟的成長。

```powershell
Set-Location E:\Example\only-as-asked
.\infra\hyperv\Prepare.ps1
```

若已完成準備，重跑會核對檔案並再次顯示 `Create` 命令，無須再下載。私有目錄 `E:\OAA-Example-Client` 存放準備檔、專用 SSH 身分及後續連線設定。私鑰無通關密語，請保護本機帳戶及該資料夾，勿同步、提交或貼出內容。磁碟準備流程不下載模型。

- [Prepare.ps1](../infra/hyperv/Prepare.ps1) 使用 [Ubuntu 24.04 amd64 官方雲端映像](https://cloud-images.ubuntu.com/releases/noble/release-20261213/) 及固定的 [SHA256SUMS](https://cloud-images.ubuntu.com/releases/noble/release-20261213/SHA256SUMS)。這是下載內容的雜湊比對，未在本機另做 GPG 簽章驗證。若官方撤下該版，須重新審查映像版本、大小、格式及雜湊。
- [image.mjs](../infra/hyperv/image.mjs) 僅處理此版本的 [QCOW2](https://www.qemu.org/docs/master/interop/qcow2.html)，檢查首尾 GPT 標頭後產生暫用的 3.5 GiB 固定 VHD。實際 VM 使用動態 VHDX。
- [iso.mjs](../infra/hyperv/iso.mjs) 將 [seed.yaml](../infra/hyperv/seed.yaml) 和公鑰寫入 [NoCloud](https://cloudinit.readthedocs.io/en/latest/reference/datasources/nocloud.html) 光碟。Ubuntu 只接受 `oaa` 金鑰登入。該帳戶在專用 VM 內有免密 sudo 和 Docker 權限，請勿把登入身分提供給代理或沙盒。

## 2　管理員視窗建立 VM

先檢視 [Manage.ps1](../infra/hyperv/Manage.ps1)，尤其是固定目錄、權限、複製、轉檔和網路設定。手動開啟無設定檔的管理員 Windows PowerShell 5.1 工作階段，執行 `Set-Location E:\Example\only-as-asked`，再貼上步驟 1 最後一行以 `.\infra\hyperv\Manage.ps1 -Action Create` 開頭、含兩個雜湊參數的命令。只使用自己剛核對的準備結果。此處不需輸入任何私鑰或密碼。

| 資源 | 設定 |
| --- | --- |
| VM | `OnlyAsAsked-2404`，第 2 代，Microsoft UEFI CA 安全開機，不自動啟動 |
| 磁碟 | `E:\OAA-Example-VM\Disks\ubuntu.vhdx`，動態上限 80 GiB |
| 設定與分頁 | `E:\OAA-Example-VM\Configuration` 和 `Paging` |
| 檢查點 | `E:\OAA-Example-VM\Checkpoints`，停用自動檢查點，差異磁碟通常位於原 VHDX 旁 |
| 網路 | 僅連接既有的 [Default Switch](https://techcommunity.microsoft.com/blog/Virtualization/hyper-v-virtual-machine-gallery-and-networking-improvements/382375)，驗證其固定 GUID 和 Internal 類型，不配置公網或 Windows 轉發埠 |

腳本先複製兩個準備檔到管理員保護的目錄並檢查大小及 SHA-256，再用 [Convert-VHD](https://learn.microsoft.com/en-us/powershell/module/hyper-v/convert-vhd) 轉檔，確認動態磁碟後才刪除管理員目錄中的暫用 `base.vhd`。不經管理員帳戶執行 Node.js、Git、SSH 或來賓安裝腳本。重跑 `Create` 只核對已建立的 VM。若留下未完成的檔案或同名 VM，腳本會停止，請先查明失敗步驟和目錄擁有者，不要覆寫或刪除現有 VM。

## 3　一般視窗綁定 SSH，部署及驗證

在 Hyper-V 管理員連線到新建的 VM 主控台。等開機完成，直接從主控台讀取 `IPv4` 及 `SSH host fingerprint`。只在本機輸入，指紋含 `SHA256:` 前綴。不需在 VM 主控台輸入密碼。

```powershell
Set-Location E:\Example\only-as-asked
$address = Read-Host 'VM private IPv4'
$fingerprint = Read-Host 'VM SSH host fingerprint'
.\infra\hyperv\Connect.ps1 -Action Trust -Address $address -Fingerprint $fingerprint
```

[Connect.ps1](../infra/hyperv/Connect.ps1) 只接受私有 IPv4，核對 [ssh-keyscan](https://man.openbsd.org/ssh-keyscan.1) 取得的 Ed25519 金鑰與主控台指紋，再用獨立的 `known_hosts` 和 `ssh_config` 嚴格檢查連線。部分 Windows 內建工具存在 [金鑰交換相容問題](https://github.com/PowerShell/Win32-OpenSSH/issues/2140)。未讀到任何金鑰時才會使用已安裝的 Git for Windows 所附 `ssh-keyscan.exe` 再試一次，兩者使用相同指紋檢查。若 DHCP 改變 IP，用相同流程更新，已記錄的主機金鑰必須一致。若指紋不符，停止並查明原因，勿停用檢查。

確認目前提交含完整程式碼，且無任何敏感內容。依序執行以下命令，每步成功後才進到下一步。

```powershell
.\infra\hyperv\Connect.ps1 -Action Deploy
.\infra\hyperv\Connect.ps1 -Action Bootstrap
.\infra\hyperv\Connect.ps1 -Action Verify
```

1. `Deploy` 鎖定當下 `HEAD`，使用 `git archive` 傳送該提交，跳過工作樹、未追蹤檔及 Git 歷史。拒絕連結、子模組與常見敏感檔名。這項檔名檢查無法辨識原始碼內嵌的機密。來賓核對封存檔 SHA-256 後解開到 `/home/oaa/releases/<commit>`，切換 `/home/oaa/only-as-asked` 連結。重跑同一提交會沿用原本的發行目錄，不會還原在 VM 內的修改。
2. `Bootstrap` 在來賓執行 [bootstrap.sh](../infra/guest/bootstrap.sh)，下載並建立專用 Docker、Node.js 和 OpenShell 環境。成功後無需重複安裝。
3. `Verify` 建立新 SSH 工作階段執行 [verify.sh](../infra/guest/verify.sh)。檢視完整輸出及實際執行證據，成功應以 `OAA_GUEST_BASE_VERIFIED` 結尾並回傳 0。任何失敗、驗證中斷、策略不一致或身分不符均須先處理。僅有 VM 開機成功或 SSH 登入成功並不足以建立乾淨基準。

## 4　驗證通過才建立基準

保持 Ollama 通道關閉，確認來賓沒有個人資料、外部服務憑證或額外工作負載。`Verify` 成功且操作者確認證據後，在一般視窗安排來賓於一分鐘後正常關機。

```powershell
.\infra\hyperv\Connect.ps1 -Action Shutdown
```

回到管理員視窗，先執行 `Status`。確認同一 VM 的 `State` 已是 `Off` 才執行其後兩行。

```powershell
.\infra\hyperv\Manage.ps1 -Action Status
.\infra\hyperv\Manage.ps1 -Action Checkpoint -Verified
.\infra\hyperv\Manage.ps1 -Action Start
```

`-Verified` 代表操作者確認剛才的實測結果。管理員腳本不執行一般使用者的 SSH 設定，也不把可修改的成功檔視為獨立驗證。腳本檢查 VM ID、位置、網卡、關機狀態、磁碟與現有檢查點，卸下佈建光碟，再建立唯一的 [標準檢查點](https://learn.microsoft.com/en-us/powershell/module/hyper-v/checkpoint-vm) `OnlyAsAsked-clean-2404`。它保留 VM 內部的主機金鑰與本機執行環境身分，請勿分享檢查點或將它用作可公開發布的映像。

重新啟動後回到一般視窗再跑一次 `Verify`。若連線 IP 改變，先重做 `Trust`。確定一切正常才可選擇清除一般使用者的映像快取，回收約 4 GiB。

```powershell
.\infra\hyperv\Prepare.ps1 -RemoveImageCache
```

清除只處理準備映像、暫用磁碟、光碟、移交摘要及同名暫存檔，保留 SSH 身分、設定及整台 VM。

## 5　選用 Windows Ollama

在完成乾淨基準後，僅在信任此 VM 內當下所有程式時，使用獨立的一般視窗開啟通道。

```powershell
.\infra\hyperv\Connect.ps1 -Action Ollama
```

[臨時轉接程式](../infra/hyperv/ollama-relay.mjs) 在 Windows 的 `127.0.0.1` 取得隨機連接埠，前景 SSH 用 `-R 127.0.0.1:11435:127.0.0.1:<臨時埠>` 連回它。VM 只在回送介面監聽。Windows 維持現有 Ollama 設定，無常駐服務。用另一個一般視窗執行 `.\infra\hyperv\Connect.ps1 -Action Shell`，在 VM 內以 `curl -fsS http://127.0.0.1:11435/api/version` 測試。用完在原視窗按 Ctrl+C 同時關閉通道與轉接程式。

- 只開放 `GET /api/version`、`GET /api/tags`、`POST /api/show`、`POST /api/chat` 及 `POST /v1/chat/completions`。僅允許本機已有的 `qwen3.5:4b`，啟動時記住其 digest，每次列舉或請求模型時重查，若消失、變為遠端或 digest 改變即拒絕。請勿於使用期間重設模型標籤。
- 模型清單及資訊只回傳所需欄位。拒絕管理 API、來源標頭、未列入允許清單的標頭、重新導向、非文字輸入和模糊路徑。轉接程式不把用戶端驗證標頭傳給 Ollama，保留逐段回傳。
- 限制 3 個同時請求、輸入 512 KiB、回應 4 MiB、推論 180 秒。原生聊天 API 的 `keep_alive` 預設 30 秒，上限 2 分鐘。若使用相容 API，`reasoning_effort` 只接受 `"none"` 或省略。VM 內其他能存取回送介面的程式仍可使用模型資源，勿轉接到外部或提供給不受信任工作負載。

SSH 可直接使用 `ssh -F E:\OAA-Example-Client\ssh_config oaa-demo`。若需要介面轉接，來賓只允許 `127.0.0.1:8787` 和 `127.0.0.1:18789` 作為 TCP 本地轉發目的地，請一律將 Windows 監聽位址指定為 `127.0.0.1`。

## 離線檢查與驗收界線

在一般視窗執行 `node --test infra/hyperv/tests.mjs`。這組測試使用合成資料檢查磁碟與 ISO 格式、管理員腳本限制及 SSH 設定。Windows 上另由 `tar.exe` 和 `ssh.exe -G` 解析產物。轉接測試會用已安裝的 OpenClaw Ollama 客戶端及臨時回送介面測試服務，無需管理員權限，不會啟動 SSH 通道或向既有 Ollama 送出請求。實體主機上的 Hyper-V 開機、SSH 信任、OpenShell 隔離及關機檢查點都須依前述步驟實測。實際進度見 [PROJECT_STATUS.md](../PROJECT_STATUS.md)。
