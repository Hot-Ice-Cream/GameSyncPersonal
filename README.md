# GameSync 個人版（專用網站，不公開）

三遊戲（maimai / CHUNITHM / 妮姬）個人書籤，含「直接傳到試算表」。
公開版 GameSyncBookmarklet 已退回 v2026.12.28-1，不含此功能；
個人版另外開在這裡，不進公開 hub、不進 publish。

## 檔案

- `index.html` / `install.html`：入口（三張卡）
- `maimai.html` / `chunithm.html` / `nikke.html`：各遊戲安裝頁（書籤＋手機安裝）
- `src/maimai.js` / `src/chunithm.js` / `src/nikke.js`：書籤本體
  （v2026.12.28-1p，直接傳試算表預設開啟）
- `apps-script/sheet-relay.gs`：同一支 Apps Script、同一組密碼，
  妮姬陣容回寫保留，另加 maimaiData / chunithmData / nikkeData
  分流寫各自試算表「資料」分頁（整頁覆蓋，其他分頁不動）
- `build.mjs`：重建入口與遊戲頁；`PERSONAL_BASE` 環境變數填部署網址
- `test/`：個人版測試（`node --test test/*.test.mjs`）

## 部署步驟

1. Apps Script：開「冰淇淋妮姬列表」→ 擴充功能 → Apps Script，
   把 `apps-script/sheet-relay.gs` 全文貼上取代舊碼。
   - `PASSWORD` 保持原本那組密碼（與陣容回寫同一組），不要改範例文字。
   - `SPREADSHEET_IDS` 填 maimai / CHUNITHM 試算表 ID（網址 /d/ 後那串）；
     nikke 留空 = 本專案綁定的妮姬表。
   - 部署 → 管理部署作業 → 編輯 → 版本選「新版本」→ 部署。
     部署 ID 不變、Web App URL 不用換，陣容回寫照常。
     首次 openById 可能要求授權，照畫面允許。
2. 個人網站部署（擇一，見下方選項），拿到網址後重建：
   `PERSONAL_BASE=https://你的網址/ node build.mjs`
   （書籤載入器會從該網址載 `src/*.js`；未填時是 example.invalid 佔位）
3. 開個人網站入口，拖三支書籤到書籤列（手機照各遊戲頁教學）。
4. 遊戲頁抓完按「直接傳到試算表」，第一次填 Web App URL
   （陣容回寫那個，之後存瀏覽器），輸入同一組密碼送出。
   成功面板顯示寫入列數；開試算表確認「資料」更新、其他分頁未動，
   再測一次妮姬陣容儲存確認沒壞。

## 部署位置選項（待定）

- A. 本機檔案：只在自己電腦開 index.html 裝書籤；
  但書籤載入器需要線上 src 網址，本機檔案無法供手機/其他裝置載入，
  需另外把 src 放到可連的網址。
- B. 專用 GitHub 倉庫 + Pages：比照公開 hub，網址好記、熱更新；
  免費 Pages 倉庫需公開（程式碼看得到，但不含密碼/URL/試算表 ID，
  那些都在 Apps Script 與瀏覽器裡）。
- C. 私密 gist / 其他靜態託管放 src，入口頁本機開：
  載入器指向 gist raw 網址；更新要手動同步 gist。

未實測：真實 Apps Script 部署與跨域讀回 JSON 需部署後實測；
讀不到回應時面板會提示先開試算表確認（整頁覆蓋、冪等，不自動重送）。
