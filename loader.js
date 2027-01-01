// GameSync 載入器（第二層）：書籤載入本檔，本檔載入 src 主程式。
// 改這裡不用重拖書籤；書籤只認網域＋本檔網址。
(function () {
  var GAMES = {
    maimai: ['maimaidx-eng.com', 'maimai DX NET', 'https://maimaidx-eng.com/maimai-mobile/'],
    chunithm: ['chunithm-net-eng.com', 'CHUNITHM NET', 'https://chunithm-net-eng.com/'],
    nikke: ['www.blablalink.com', 'BlaBlaLink Shifty Pad', 'https://www.blablalink.com/shiftyspad/home'],
  };
  var me = (document.currentScript && document.currentScript.src) || '';
  var base = me.replace(/loader\.js.*$/, '');
  var g = (me.match(/[?&]g=(\w+)/) || [])[1];
  var cfg = GAMES[g];
  if (!cfg) return;
  globalThis.__GSB_LOADER_V2 = 1; // 新版書籤標記：src 偵測不到代表舊書籤
  function panel(h) {
    var d = document.createElement('div');
    d.id = 'gsb-loader-panel';
    d.style.cssText = 'position:fixed;top:12px;right:12px;z-index:2147483647;'
      + 'width:min(400px,calc(100vw - 24px));background:#1f2430;color:#f2f4f8;box-sizing:border-box;'
      + 'border:1px solid #4a5468;border-radius:12px;box-shadow:0 8px 32px rgba(0,0,0,.45);'
      + 'padding:14px 16px;font:14px/1.6 system-ui,-apple-system,"Segoe UI","Microsoft JhengHei",sans-serif;text-align:left';
    d.innerHTML = '<style>#gsb-loader-panel,#gsb-loader-panel *{font-family:system-ui,-apple-system,"Segoe UI","Microsoft JhengHei",sans-serif!important;letter-spacing:normal!important;word-spacing:normal!important;font-style:normal!important;font-variant:normal!important;font-feature-settings:normal!important;text-transform:none!important;text-indent:0!important;box-sizing:border-box!important}#gsb-loader-panel{width:400px!important;max-width:calc(100vw - 24px)!important;box-sizing:border-box!important;overflow-x:hidden!important;font-size:14px!important;line-height:1.6!important;font-weight:400!important}#gsb-loader-panel button,#gsb-loader-panel input,#gsb-loader-panel select,#gsb-loader-panel textarea{font-family:system-ui,-apple-system,"Segoe UI","Microsoft JhengHei",sans-serif!important;letter-spacing:normal!important;max-width:100%!important}#gsb-loader-panel input{width:100%!important;max-width:100%!important;box-sizing:border-box!important;font-size:14px!important;line-height:1.6!important;font-weight:400!important}</style>' + h + ' <button type="button">關閉</button>';
    d.querySelector('button').onclick = function () { d.remove(); };
    document.body.appendChild(d);
  }
  if (location.hostname !== cfg[0]) {
    panel('這支書籤要在 ' + cfg[1] + ' 網站使用。<br>'
      + '<a href="' + cfg[2] + '" target="_blank" rel="noopener">前往 ' + cfg[1] + '</a>');
    return;
  }
  var u = base + 'src/' + g + '.js?t=' + Date.now();
  var done = false;
  function fail() {
    panel('⚠ 書籤載入失敗。請確認網路連線、允許彈出視窗，或稍後再試。<br>'
      + '<a href="' + cfg[2] + '" target="_blank" rel="noopener">前往官網</a> '
      + '<a href="' + base + '" target="_blank" rel="noopener">開啟安裝頁</a>');
  }
  function viaFetch() {
    fetch(u).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
      .then(function (t) { (0, eval)(t); }).catch(fail);
  }
  var s = document.createElement('script');
  s.src = u;
  s.onload = function () { done = true; s.remove(); };
  s.onerror = function () { if (!done) { done = true; s.remove(); viaFetch(); } };
  setTimeout(function () { if (!done) { done = true; s.remove(); viaFetch(); } }, 5000);
  (document.head || document.documentElement).appendChild(s);
})();
