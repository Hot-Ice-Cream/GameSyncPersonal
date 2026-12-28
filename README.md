# GameSync 個人版

三遊戲（maimai / CHUNITHM / 妮姬）個人書籤，只留「更新表格並開啟網頁」：
抓完打密碼，單包 TSV 寫入自己試算表「資料」分頁（整頁覆蓋），
成功後開啟對應個人進度總覽。公開版 GameSyncBookmarklet 不含此功能、
維持原樣；個人版另外開在這裡。

網站：https://hot-ice-cream.github.io/GameSyncPersonal/ （v2026.12.28-2p）

## 檔案

- `index.html` / `install.html`：入口（三張卡）
- `maimai.html` / `chunithm.html` / `nikke.html`：各遊戲安裝頁（書籤＋手機安裝）
- `src/maimai.js` / `src/chunithm.js` / `src/nikke.js`：書籤本體
  （面板只有密碼欄＋「更新表格並開啟網頁」；Apps Script Web App URL
  已內建，倉庫公開所以 URL 可見，仍需密碼才能寫入；密碼不內建、不保存）
- `apps-script/sheet-relay.gs`：同一支 Apps Script、同一組密碼，
  妮姬陣容回寫保留，另加 maimaiData / chunithmData / nikkeData
  分流寫各自試算表「資料」分頁（整頁覆蓋，其他分頁不動）。
  此檔不推 GitHub。
- `build.mjs`：重建入口與遊戲頁；
  `PERSONAL_BASE=https://hot-ice-cream.github.io/GameSyncPersonal/ node build.mjs`
- `test/`：個人版測試（`node --test test/*.test.mjs`）

## 使用

1. 開個人網站入口，拖三支書籤到書籤列（手機照各遊戲頁教學，
   手機書籤是短碼載入器）。
2. 登入遊戲頁按書籤，等抓完。
3. 輸入密碼（與妮姬陣容回寫同一組，可讓 Chrome 記住），
   按「更新表格並開啟網頁」。
4. 成功後自動開啟對應進度總覽（maimai / CHUNITHM / 妮姬）；
   新分頁被擋時面板會顯示總覽連結。失敗（密碼錯、舊版
   Apps Script、讀不到回應）不開總覽，面板顯示原因；
   讀不到回應時先開試算表確認，不要急著重送。

## Apps Script 部署（改版時）

開「冰淇淋妮姬列表」→ 擴充功能 → Apps Script，把
`apps-script/sheet-relay.gs` 全文貼上取代舊碼；`PASSWORD`
保持原本那組密碼，`SPREADSHEET_IDS` 已填三張表 ID。
部署 → 管理部署作業 → 編輯 → 版本選「新版本」→ 部署，
部署 ID 與 Web App URL 不變，陣容回寫照常。
