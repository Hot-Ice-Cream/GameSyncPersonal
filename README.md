# GameSync 個人版

三遊戲（maimai / CHUNITHM / 妮姬）個人書籤，只留「更新表格並開啟網頁」：
抓完打密碼，單包 TSV 送 Apps Script 中繼解析後對列寫回自己試算表
原本分頁（不再寫「資料」分頁），成功後開啟對應個人進度總覽。
公開版 GameSyncBookmarklet 不含此功能、維持原樣；個人版另外開在這裡。

網站：https://hot-ice-cream.github.io/GameSyncPersonal/ （v2027.01.01-3p）

## 寫回規則

- 只更新動態欄位、對列更新；公式欄與靜態欄（分類／版本／定數／
  珍藏品名稱／評價等）不碰，妮姬「陣容」不碰。
- 找不到對應列的（新歌、妮姬 SR/R 本體等）跳過，面板回報
  updated / skipped 與跳過名稱（前幾個）；不自動新增列，
  等目錄補齊後下次更新就對得到。
- 例外：新稱號 append 進稱號分頁（maimai「已取得稱號」、
  CHUNITHM「稱號」），不 append 永遠進不來，計入 added。
- 妮姬合併表（v2027.01.01-2p）：已取得/未取得合併同一分頁
  「角色一覽」（未取得角色戰力 0/技能 0/極限突破「未取得」），
  中繼寫入角色一覽（相容舊名「已取得」），找到列直接寫動態欄，
  突破欄由單包覆寫；寫入前突破=未取得、寫入後變已取得的
  計入 added，面板顯示「新取得：名稱」。舊未取得搬移邏輯
  保留相容（合併後未取得分頁已刪、不會觸發）。陣容新增組別
  公式改抓角色一覽（舊名相容）。不在目錄的 SR/R 本體照舊跳過。
- 妮姬自動排序（v2027.01.01-3p）：寫入完成後「角色一覽」
  資料列（第 2 列到最後一列，A:U 全欄）照戰力降序排序，
  新取得角色排到戰力位置、未取得戰力 0 沉底；整列一起動，
  公式欄/下拉/格式跟著列走。詞條分頁靠名稱對列，不排序。
  排序失敗不擋更新，面板提示 sortError。
- 妮姬身份（intl_open_id / nikke_area_id）成功驗證後存本機
  localStorage，下次優先使用；身份失效清掉重擷取，網路錯誤不清。
  只存這兩欄、不上傳；清瀏覽器資料或換帳號會重新擷取。
- 每次更新成功在該表「紀錄版本」分頁 append 一列：時間
  （Asia/Taipei）、來源（書籤）、更新筆數、跳過筆數、新增筆數、
  版本（書籤版號）；分頁不存在自動建立並寫表頭。本機腳本之後
  可照同格式記，來源寫「本機腳本」。紀錄寫入失敗不影響更新
  成功，面板會提示；防呆拒寫、密碼錯誤、陣容回寫不記列。
- 防呆：資料列太少（maimai 成績 <100、CHUNITHM 成績 <50、
  妮姬角色 <50）整包拒寫，避免截斷資料覆蓋正式表。
- loader 先擋網域（v2026.12.28-7p）：書籤本體先比對 hostname
  （maimaidx-eng.com／chunithm-net-eng.com／www.blablalink.com，
  妮姬 /shiftyspad 路徑檢查維持 src 內），網域不對直接顯示導向
  面板、不載 src（FB 等站 CSP 擋 script 時 src 錯頁面板出不來）；
  手機短碼錯網域 confirm 後導向。載入失敗面板除「開啟安裝頁」
  外另有「前往官網」連結。已裝舊書籤要重新拖一次（手機
  重新複製）才有新 loader，面板熱更新不含 loader 本體。
- maimai 同名歌衝突（v2026.12.28-6p、-9p 改先看等級）：
  同曲名+同譜面+同難度多列先看等級，等級不同標「曲名〈等級〉」
  不抓版本（如 UTAGE Wonderland Wars 五列 10?~14?，零追加請求、
  不再掃滿 27 版卡住）；等級相同/缺失才補抓 musicVersion 版本頁，
  標「曲名〈版本・等級〉」（如 Link 兩首同 MASTER 12）。中繼只拆
  尾端〈已知版本名/等級〉，對列有版本比 C 欄、有等級比 F 欄，
  找不到跳過回報；舊〈版本〉標記與無標記舊單包相容。
  公開小工具解析同規則：拆版本/等級、還原曲名、區分同名列。
  x0o0x_ 曲名為全形空白，書籤輸出 x0o0x_，中繼遇空白曲名
  亦對到 x0o0x_ 列（舊單包相容）。
- maimai 基本資料譜面總數不覆蓋（單包總數 ≠ 目錄總數），
  各難度保留分母只換分子；CHUNITHM LinkedGate「待確認」
  不覆蓋人工維護狀態，單曲 Rating 分數 <925000 時不寫
  （bonus 分段無正式表資料可驗，寧可不寫也不要寫錯）。

## 檔案

- `index.html` / `install.html`：入口（三張卡）
- `maimai.html` / `chunithm.html` / `nikke.html`：各遊戲安裝頁（書籤＋手機安裝）
- `src/maimai.js` / `src/chunithm.js` / `src/nikke.js`：書籤本體
  （面板只有密碼欄＋「更新表格並開啟網頁」；Apps Script Web App URL
  已內建，倉庫公開所以 URL 可見，仍需密碼才能寫入；密碼不內建、不保存）
- `apps-script/sheet-relay.gs`：同一支 Apps Script、同一組密碼，
  妮姬陣容回寫保留，另加 maimaiData / chunithmData / nikkeData
  分流解析單包寫回各自試算表原本分頁。此檔不推 GitHub。
- `build.mjs`：重建入口與遊戲頁；
  `PERSONAL_BASE=https://hot-ice-cream.github.io/GameSyncPersonal/ node build.mjs`
- `test/`：個人版測試（`node --test test/*.test.mjs`）

## 使用

1. 開個人網站入口，拖三支書籤到書籤列（手機照各遊戲頁教學，
   手機書籤是短碼載入器）。
2. 登入遊戲頁按書籤，等抓完。
3. 輸入密碼（與妮姬陣容回寫同一組，可讓 Chrome 記住），
   按「更新表格並開啟網頁」。
4. 成功後自動開啟對應進度總覽（maimai / CHUNITHM / 妮姬），
   面板顯示更新／跳過筆數；新分頁被擋時面板會顯示總覽連結。
   失敗（密碼錯、舊版 Apps Script、讀不到回應）不開總覽，
   面板顯示原因；讀不到回應時先開試算表確認，不要急著重送。

## Apps Script 部署（改版時）

開「冰淇淋妮姬列表」→ 擴充功能 → Apps Script，把
`apps-script/sheet-relay.gs` 全文貼上取代舊碼；`PASSWORD`
保持原本那組密碼（只換 PASSWORD 那行），`SPREADSHEET_IDS`
已填三張表 ID。部署 → 管理部署作業 → 編輯 → 版本選
「新版本」→ 部署，部署 ID 與 Web App URL 不變，陣容回寫照常。
