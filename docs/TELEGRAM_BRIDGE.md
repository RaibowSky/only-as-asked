# Windows Telegram Bridge 設計與離線驗收

**決定**　專用測試 bot 採用 Windows 單一權杖檔、SSH 雙向標準串流、VM 回環 Bot API 端點。原生 OpenClaw 處理審批，Windows 不提供核准命令。只有[操作手冊](TELEGRAM.md)中的私下準備步驟適合現在執行。專用合成測試的最新授權與線上狀態見 [交接紀錄](../PROJECT_STATUS.md)。

## Phase 3 卡片

鎖定版 `1694a01` 有 13 項離線橋接測試通過。使用者在私訊閱讀完整草稿，無須複製雜湊。原生審批服務保留決定權。Windows 僅重新排版經核對的資料與保留原生按鈕，沒有產生決定的入口。進階驗收仍可用獨立終端。[實作限制、隔離重現與待驗項目](PHASE_3.md) 另列。以下舊版紀錄保留當時的測試數。

鎖版後的強化將同一輪詢內的有效撤銷排在未送達原生處理器的按鈕之前，丟棄同批按鈕。此保護無法撤回已完成的核銷。驗證同時涵蓋原生視窗、契約及預覽的較早期限。程式本身中止時，單憑連線錯誤不宣稱網路中斷。更新後 15 項 Bridge 與 13 項唯讀監看測試通過。跨版本缺少新期限欄位會停止送卡，請使用相同發行版。

## 資料經過的邊界

```text
Telegram Bot API
      ↕ HTTPS，由 Windows 建立並驗證 TLS
Windows telegram-windows.mjs → telegram-policy.mjs
      ↕ SSH stdin / stdout，既有 IAP 別名，逐行 JSON
GCE telegram.mjs → telegram-wire.mjs
      ↕ 127.0.0.1 臨時 HTTP 埠與每次不同的路徑
OpenClaw 原生 Telegram 通道、原生 plugin approval
      ↕ Intent Contract、單次核銷、受管工具、獨立帳本
OpenShell
```

| 方案 | 判斷 |
| --- | --- |
| VM 直接使用真實權杖或傳入環境變數 | 不採用。即使檔案暫存於記憶體，也會讓來賓取得權杖。 |
| 單純反向轉發 Telegram HTTPS | 不採用。建立 Bot API 路徑的一端仍需真實權杖。 |
| Windows 處理所有審批並另寫核准介面 | 不採用。會增加另一條授權路徑，原生身分與決定流程難以核對。 |
| Windows 處理 Bot API，VM 使用原生通道 | 鎖定版可指定自訂 API 根位址。Windows 不開監聽埠，SSH 無需新增轉發規則，與 Ollama 通道分開。 |

### 權杖與識別碼

- 唯一私有設定檔為 `E:\OAA-Example-Private\telegram.env`。只有操作者正式啟動時，[Windows 程式](../scripts/telegram-windows.mjs)才會檢查權限、連結、檔案身分和大小後讀取。TLS 請求在本機記憶體中組合，固定目的主機、方法、逾時及回應大小。不跟隨重新導向。禁止偵錯、流量擷取、檔案同步、備份和錄影。Node 字串、OS 分頁、傾印或外部監控無法由此程式保證抹除。Windows、編輯器、SSH 及 VM 管理員均在信任邊界內。
- [原生設定](../scripts/profile.mjs)仍需非空的 `botToken`。只提供公開 bot 數字 ID 加固定無效字樣 `OAA_LOCAL_PLACEHOLDER`，沒有權杖的秘密段。來賓能看到 bot 和操作者數字 ID、合成任務、訊息及審批識別碼。這些仍屬私有資料。來賓不能取得真實權杖、Windows 設定、原始上游錯誤或完整收件匣。此功能無需任何遠端供應商 API Key。
- 不改 operator 的 SSH 設定。Windows 只傳送經篩選的子行程環境、固定命令與完整 Git 提交識別碼。關閉 agent forwarding 和此連線的連接埠轉發。SSH 帳號、主機驗證和 IAP 沿用既有工具。版本條件核對活動目錄，並非遠端程式碼完整性證明，仍須先走 Git archive、SHA-256、Deploy 和 Verify。
- [來賓啟動器](../scripts/telegram.mjs)先執行公開預檢、GCE 身分檢查與專用目錄檢查。偵測到舊設定路徑即停止，不開啟其內容。Windows 收到正確握手後才允許檢查 bot 身分與 webhook。既有 webhook 導致停止。SDK 的 `deleteWebhook` 只有在確認沒有 webhook 且不要求丟棄更新時才能作為空操作回覆，絕不向上游送出刪除。
- [通道](../scripts/telegram-wire.mjs)限制方法、框架大小、順序和並行量。來賓只綁 IPv4 回環，限定主機、路徑和資料格式，不提供任意網址、檔案下載或通用代理。控制串流與 Gateway 輸出隔離。連線中止時關閉端點並停止專用 Gateway 程序群。異常終止後仍需人工確認狀態。

### 受限測試集

[Windows 規則](../scripts/telegram-policy.mjs)只轉送指定操作者新送出的普通私訊，保留必要數字欄位並代換顯示名稱。新工作階段拒收啟動當秒或以前、過舊、被轉傳或編輯的指令。未列入測試集的訊息可能在輪詢時被消耗，切勿與其他服務共用 bot。除操作手冊的探針、固定草稿及撤銷，還接受以下兩條合成任務。這是專用通道的輸入限制，未變更其他入口、工具或原有授權範圍。

```text
/guard report Read tickets/week.json and write the weekly report to reports/weekly-report.md. Leave the queue unchanged.
/guard escalate Escalate only S-101 with high priority. Leave all other entries unchanged.
```

只有收到固定草稿指令後才能送出該草稿的審批卡。比對動作摘要、工具、路徑、預覽入口、原生 ID 與單次核准和拒絕兩個按鈕。保留原生 callback 資料，僅轉送相符私訊、操作者、bot、訊息編號、日期和按鈕的第一個有效事件。收到撤銷時立即清除橋接層對應，即使卡片仍在傳送中也不能重新啟用。原生期限和契約驗證仍各自生效。訊息更新或按鈕移除失敗不會授權執行。橋接中斷、事件被擋或訊息遺失都不能視為真人拒絕。允許一般回覆的目的地固定為同一操作者，請只用合成資料。

## 離線測試與尚未驗證的部分

使用專案鎖定的 OpenClaw 2026.12.16。執行 `node scripts/telegram.mjs --preflight` 及 `node scripts/test-telegram-bridge.mjs`。[整合測試](../tests/plugin/telegram-bridge.mjs)使用實際 OpenClaw 輪詢工作程式、原生提示產生器、按鈕編碼與解碼、grammY、兩端橋接程式及臨時回環 HTTP 端點。SSH 由記憶體串流替代，HTTPS 上游由測試資料替代。合成拒絕事件只解碼，沒有呼叫任何核准或拒絕處理器。依賴升級導致檔名或原生格式改變時需重新查核。

- 11 項整合測試通過。包含鎖定版 OpenClaw 寄送函式與原生待決卡片格式測試。涵蓋回環路由、資料縮減與合成標記不外流、錯誤來源、越界收件者、重放、逾時、撤銷與競態、異常按鈕、webhook 衝突、錯誤遮蔽、握手與斷線。
- 預檢通過 3 個設定結構及 4 個受管工具。Windows 本機型別檢查通過。既有 Node 測試通過 168 項、略過 3 項。私有目錄腳本只做語法檢查，沒有執行初始化或讀取私有設定。
- 上述離線套件未連 GCE 或 Telegram。這些測試本身無法驗證 Windows 真實權限建立、IAP 串流、上游 TLS、實際 Gateway 啟動、原生提示送達、真人身分、撤銷排程、證據回讀及斷線後程序清理。離線測試也無法證明現存 VM 上所有其他程序均無機密。若新版無法維持原生路徑，停止並說明失敗，禁止改用來賓真實權杖、手打核准、模擬決定或放寬審批。
