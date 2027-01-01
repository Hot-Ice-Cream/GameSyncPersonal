/*
 * maimai 成績同步書籤小程式（bookmarklet 本體，build 時才包上 javascript: 前綴）
 *
 * 由 GameSync_Share/maimai_sync.py（+ common.py 的登入/驗證碼判斷）移植。
 * 使用方式：在已登入的 https://maimaidx-eng.com/maimai-mobile/ 頁面點書籤，
 * 本程式以 same-origin fetch（credentials: 'include'，只用 GET、唯讀）
 * 依序抓 home（登入檢查，順手解析卡名與 Rating）、六種難度的 MUSIC GENRE genre=99 頁、
 * 五個稀有度的稱號頁，請求間隔至少 700ms（比照 Python REQUEST_INTERVAL=0.7）。
 * 抓完在頁面上顯示中文面板，只留密碼欄與「更新表格並開啟網頁」：
 * 單包精簡 TSV 送中繼解析後對列寫回試算表原本分頁，成功後
 * 開啟 maimai 進度總覽。單包依序為
 * [基本資料]／[全曲成績]／[稱號] 三區段（區段標記在 A 欄、下一列是表頭、
 * 區段之間空一列；稱號抓取失敗時省略 [稱號] 區段，面板會顯示警告）。
 * 全曲成績只含有成績的譜面與精簡欄位（歌曲／譜面／難度／達成率／FC/AP／
 * Sync／DX分數）：分類／版本／等級／定數等靜態資料與 Rank／DX ✦／DX % 等
 * 可推導欄位都不輸出，改由網站的曲目目錄補齊；稱號也只輸出稱號與稀有度。
 *
 * 與 Python 版的已知差異（書籤環境限制，非偷懶）：
 * - 書籤讀不到使用者試算表，且 NET 列表頁本來就抓不到分類／版本／定數，
 *   所以單包直接不輸出這些欄位（見上）；全曲成績只含有成績的譜面
 *   （Python parse_blocks 同樣跳過無達成率者，未打譜面靠網站目錄補齊）。
 * - Python 用 Playwright 捲動頁面並可點 button 型 AJAX 分頁；
 *   fetch 拿到的是伺服器回傳的完整 HTML，無法執行該頁 JS，
 *   因此只跟隨 <a> 型「下一頁」連結（rel=next / aria-label / 連結文字）。
 * - 分頁去重簽名 Python 用 SHA-1，這裡用 djb2（只作去重，足夠）。
 */
(function () {
  'use strict';
  // 版本號：與 build.mjs VERSION 一致（build 會檢查），面板標題顯示；
  // 熱更新版載入的即此檔，看到的版本就是實際跑的版本。
  var GSB_VERSION = 'v2027.01.01-9p';
  var GSB_FONT_CSS = '<style>#gsb-maimai-panel,#gsb-maimai-panel *{font-family:system-ui,-apple-system,"Segoe UI","Microsoft JhengHei",sans-serif!important;letter-spacing:normal!important;word-spacing:normal!important;font-style:normal!important;font-variant:normal!important;font-feature-settings:normal!important;text-transform:none!important;text-indent:0!important;box-sizing:border-box!important}#gsb-maimai-panel{width:400px!important;max-width:calc(100vw - 24px)!important;box-sizing:border-box!important;overflow-x:hidden!important;font-size:14px!important;line-height:1.6!important;font-weight:400!important}#gsb-maimai-panel button,#gsb-maimai-panel input,#gsb-maimai-panel select,#gsb-maimai-panel textarea{font-family:system-ui,-apple-system,"Segoe UI","Microsoft JhengHei",sans-serif!important;letter-spacing:normal!important;max-width:100%!important}#gsb-maimai-panel input{width:100%!important;max-width:100%!important;box-sizing:border-box!important;font-size:14px!important;line-height:1.6!important;font-weight:400!important}</style>';

  // 舊書籤（直接載 src、無新 loader 標記）提示換新版，不擋使用。
  var GSB_OLD_BOOKMARK_NOTICE = globalThis.__GSB_LOADER_V2 ? '' : '<div style="margin:8px 0;padding:8px 10px;border:1px solid #f0b429;border-radius:8px;background:rgba(240,180,41,.15);font-size:13px">書籤有新版，請到<a href="https://hot-ice-cream.github.io/GameSyncPersonal/maimai.html" target="_blank" rel="noopener">安裝頁重新拖一次</a>（手機重新複製）；舊版仍可繼續使用。</div>';

  // ------------------------------------------------------------------
  // 常數（與 maimai_sync.py / config.py 一致）
  // ------------------------------------------------------------------
  var BASE_URL = 'https://maimaidx-eng.com/maimai-mobile/';
  var GENRE_PATH = 'record/musicGenre/search/?genre=99&diff=';
  var DIFFICULTY_DIFFS = [
    ['BASIC', '0'],
    ['ADVANCED', '1'],
    ['EXPERT', '2'],
    ['MASTER', '3'],
    ['Re:MASTER', '4'],
    ['UTAGE', '10']
  ];
  var DIFFICULTY_TABS = DIFFICULTY_DIFFS.map(function (d) { return d[0]; });
  // 同名歌衝突（2026-12-28 使用者定案試行）：同曲名+同譜面+同難度
  // 出現多列（如 Link maimai PLUS / ORANGE 都是 STD MASTER）時，
  // 先看等級：等級不同就標「曲名〈等級〉」區分、不抓版本（如 UTAGE
  // Wonderland Wars 五列 10?~14?）；等級相同/缺失分不出才補抓版本，
  // 標「曲名〈版本・等級〉」（如 Link 兩首同 MASTER 12）。其餘列照舊，
  // 單包幾乎不變大。版本名與試算表難度分頁 C 欄一致、等級比 F 欄，
  // 順序即 NET musicVersion 的 version 編號 0..26。
  var VERSION_PATH = 'record/musicVersion/search/?version=';
  var VERSION_NAMES = ['maimai', 'maimai PLUS', 'GreeN', 'GreeN PLUS',
    'ORANGE', 'ORANGE PLUS', 'PiNK', 'PiNK PLUS', 'MURASAKi',
    'MURASAKi PLUS', 'MiLK', 'MiLK PLUS', 'FiNALE', 'でらっくす',
    'でらっくす PLUS', 'Splash', 'Splash PLUS', 'UNiVERSE',
    'UNiVERSE PLUS', 'FESTiVAL', 'FESTiVAL PLUS', 'BUDDiES',
    'BUDDiES PLUS', 'PRiSM', 'PRiSM PLUS', 'CiRCLE', 'CiRCLE PLUS'];
  // 單包精簡欄位：分類／版本／等級／定數（靜態，網站目錄補）與
  // Rank／DX ✦／DX %（可由達成率／DX分數推導）都不輸出。
  var SCORE_HEADERS = ['歌曲', '譜面', '難度', '達成率', 'FC/AP', 'Sync', 'DX分數'];
  var TROPHY_PATH = 'collection/trophy/?rare=';
  var TROPHY_RARITIES = [
    ['0', 'NORMAL'],
    ['1', 'BRONZE'],
    ['2', 'SILVER'],
    ['3', 'GOLD'],
    ['4', 'RAINBOW']
  ];
  var TITLE_HEADERS = ['稱號', '稀有度'];
  var REQUEST_INTERVAL_MS = 700; // config.py REQUEST_INTERVAL 預設 0.7 秒
  var MAX_RETRIES = 2;           // config.py MAIMAI_MAX_RETRIES 預設 2
  var MAX_PAGES = 50;            // _fetch_page 分頁上限

  var RANKS = [
    [101.0, 'SSS+'], [100.5, 'SSS'], [100.0, 'SS+'], [99.5, 'SS'],
    [99.0, 'S+'], [97.0, 'S'], [94.0, 'AAA'], [90.0, 'AA'],
    [80.0, 'A'], [75.0, 'BBB'], [70.0, 'BB'], [60.0, 'B'],
    [50.0, 'C'], [0.0, 'D']
  ];
  var FC_MAP = {
    'music_icon_app.png': 'AP+', 'music_icon_ap.png': 'AP',
    'music_icon_fcp.png': 'FC+', 'music_icon_fc.png': 'FC'
  };
  var SYNC_MAP = {
    'music_icon_fsdp.png': 'FSD+', 'music_icon_fdxp.png': 'FSD+',
    'music_icon_fsd.png': 'FSD', 'music_icon_fdx.png': 'FSD',
    'music_icon_fsp.png': 'FS+', 'music_icon_fs.png': 'FS',
    'music_icon_sync.png': 'SYNC'
  };

  // ------------------------------------------------------------------
  // 小工具（對應 common.norm / BeautifulSoup stripped_strings / get_text）
  // ------------------------------------------------------------------
  function norm(value) {
    return String(value == null ? '' : value).replace(/\s+/g, ' ').trim();
  }

  // BeautifulSoup 的 stripped_strings：文件順序、逐段 trim、去掉空段。
  function strippedStrings(node, out) {
    out = out || [];
    if (!node) return out;
    var children = node.childNodes || [];
    for (var i = 0; i < children.length; i++) {
      var child = children[i];
      if (child.nodeType === 3) {
        var text = String(child.textContent || '').trim();
        if (text) out.push(text);
      } else if (child.nodeType === 1) {
        strippedStrings(child, out);
      }
    }
    return out;
  }

  function textOf(node) {
    return node ? strippedStrings(node).join(' ') : '';
  }

  function toArray(list) {
    return Array.prototype.slice.call(list || []);
  }

  // home 玩家區塊解析卡名與 Rating（v2026.12.27-10）。
  // 卡名 selector：.name_block 優先，備援 .player_name_block 與
  // [class*='name_block']（排除曲名用的 music_name_block，避免誤抓
  // home 最近遊玩的曲名）。Rating：.rating_block 優先，備援
  // .player_rating_block / [class*='rating_block'] / .rating，取其中
  // 數字（含千分位逗號）原樣輸出，如 16,234。任一抓不到回空字串，
  // 不擋成績；基本資料列恆輸出，抓不到留空。
  function parsePlayerInfo(doc) {
    var info = { cardName: '', rating: '' };
    if (!doc || !doc.querySelector) return info;
    try {
      var nameNode = doc.querySelector('.name_block') ||
        doc.querySelector('.player_name_block');
      if (!nameNode) {
        var candidates = toArray(doc.querySelectorAll("[class*='name_block']"));
        for (var i = 0; i < candidates.length; i++) {
          var classes = classListOf(candidates[i]);
          var isMusic = classes.some(function (c) { return c.indexOf('music_') === 0; });
          if (!isMusic && norm(textOf(candidates[i]))) { nameNode = candidates[i]; break; }
        }
      }
      if (nameNode) {
        var name = norm(textOf(nameNode));
        if (name && name.length <= 50) info.cardName = name;
      }
    } catch (e) { /* 卡名抓不到不擋成績 */ }
    try {
      var ratingNode = doc.querySelector('.rating_block') ||
        doc.querySelector('.player_rating_block') ||
        doc.querySelector("[class*='rating_block']") ||
        doc.querySelector('.rating');
      if (ratingNode) {
        var m = /\d{1,3}(?:,\d{3})+|\d{3,6}/.exec(textOf(ratingNode).replace(/\s+/g, ''));
        if (m) info.rating = m[0];
      }
    } catch (e) { /* Rating 抓不到不擋成績 */ }
    return info;
  }

  function defaultParseHtml(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  // ------------------------------------------------------------------
  // 成績欄位解析（逐函式對應 maimai_sync.py）
  // ------------------------------------------------------------------
  function rankFromRate(rate) {
    var value = parseFloat(String(rate).replace('%', '').trim());
    if (isNaN(value)) return '';
    for (var i = 0; i < RANKS.length; i++) {
      if (value >= RANKS[i][0]) return RANKS[i][1];
    }
    return 'D';
  }

  // 達成率保留小數 4 位（NET 原始精度），不足補 0，不四捨五入。
  function findRate(text) {
    var match = /(?<!\d)(\d{1,3})\.(\d{1,4})\s*%/.exec(text);
    if (!match) return '';
    return match[1] + '.' + (match[2] + '0000').slice(0, 4) + '%';
  }

  function findLevel(block, rawText) {
    var selectors = ['.music_lv_block', '.music_lv', '.music_difficulty', '.music_level'];
    for (var i = 0; i < selectors.length; i++) {
      var node = block.querySelector(selectors[i]);
      if (node) {
        var found = /(?:1[0-5]|[1-9])(?:\.\d)?\+?\??/.exec(textOf(node));
        if (found) return found[0];
      }
    }
    // 先排除百分比與 DX 分數，避免把分數數字誤判成等級。
    var cleaned = rawText.replace(/\d[\d,]*\s*\/\s*\d[\d,]*/g, ' ');
    cleaned = cleaned.replace(/\d{1,3}\.\d{1,4}\s*%/g, ' ');
    var m = /(?<!\d)(1[0-5]|[1-9])(?:\.\d)?\+?\??(?!\d)/.exec(cleaned);
    return m ? m[0] : '';
  }

  function parseSongName(block) {
    var selectors = ['.music_name_block', '.music_title', '.music_name', '.basic_block'];
    for (var i = 0; i < selectors.length; i++) {
      var node = block.querySelector(selectors[i]);
      if (node) {
        var value = textOf(node);
        if (value) return value;
      }
    }
    var lines = strippedStrings(block).map(norm).filter(Boolean);
    for (var j = 0; j < lines.length; j++) {
      var line = lines[j];
      if (line.indexOf('%') === -1 &&
          !/BASIC|ADVANCED|EXPERT|MASTER|Re:MASTER|UTAGE/i.test(line)) {
        if (line.length >= 2 && !/^[0-9.+\-/, ]+$/.test(line)) return line;
      }
    }
    return '';
  }

  function classListOf(el) {
    return String((el && el.getAttribute && el.getAttribute('class')) || '')
      .split(/\s+/).filter(Boolean);
  }

  function isScoreBack(el) {
    return classListOf(el).some(function (c) {
      return /^music_.+_score_back$/.test(c);
    });
  }

  // 解析單一難度 genre 頁（doc 為 DOMParser 文件或測試用假 DOM）。
  // 未打譜面也回傳（達成率空字串）：基本資料的譜面總數與各難度
  // total 要含未打，全曲成績段才只輸出有成績（buildPack 過濾）。
  // 2026-12-27 實測舊版只留有成績，total 變成 played=total 錯誤。
  function parseBlocks(doc, difficulty) {
    var results = [];
    var blocks = toArray(doc.querySelectorAll('div.w_450.m_15.p_r.f_0'));

    // 找不到預期外層結構時，以 score_back 作為備援（排除巢狀內層）。
    if (!blocks.length) {
      toArray(doc.querySelectorAll("div[class*='_score_back']")).forEach(function (block) {
        if (!isScoreBack(block)) return;
        var parent = block.parentElement;
        while (parent) {
          if (parent.tagName && parent.tagName.toLowerCase() === 'div' && isScoreBack(parent)) return;
          parent = parent.parentElement;
        }
        blocks.push(block);
      });
    }

    blocks.forEach(function (block) {
      var nameElem = block.querySelector('.music_name_block');
      var songName = nameElem ? textOf(nameElem) : parseSongName(block);
      // x0o0x_ 曲名是全形空白（無標題），表/網站以 x0o0x_ 為曲名；
      // 曲名欄存在但空白時對應 x0o0x_，避免對不到列。
      if (nameElem && !norm(songName)) songName = 'x0o0x_';
      if (!songName) return;

      var rawText = textOf(block);
      var level = findLevel(block, rawText);

      // 譜面類型：STD / DX / UTAGE / UTAGE Buddy
      var chartType = '';
      var kindImg = block.querySelector('img.music_kind_icon') ||
        block.querySelector(
          "img[src*='music_standard'], img[src*='music_dx'], img[src*='music_utage']");
      if (kindImg) {
        var kindSrc = String(kindImg.getAttribute('src') || '').toLowerCase();
        if (kindSrc.indexOf('music_standard.png') !== -1) chartType = 'STD';
        else if (kindSrc.indexOf('music_dx.png') !== -1) chartType = 'DX';
        else if (kindSrc.indexOf('music_utage_buddy.png') !== -1) chartType = 'UTAGE Buddy';
        else if (kindSrc.indexOf('music_utage.png') !== -1) chartType = 'UTAGE';
      }
      // BUDDY 譜另有 music_utage_buddy.png 徽章（與漢字徽章並存）
      if (chartType === 'UTAGE' && block.querySelector("img[src*='music_utage_buddy']")) {
        chartType = 'UTAGE Buddy';
      }
      // 透過外層 ID 判斷 STD（備援）
      if (!chartType) {
        var blockId = String(block.getAttribute('id') || '').toLowerCase();
        if (blockId.indexOf('sta_') === 0) chartType = 'STD';
      }

      var rate = findRate(rawText); // 未打譜面 rate 為空，仍計入 total
      var rank = rate ? rankFromRate(rate) : '';

      var fc = '';
      var sync = '';
      toArray(block.querySelectorAll('img')).forEach(function (img) {
        var src = String(img.getAttribute('src') || '');
        var filename = src.split('?')[0].split('/').pop().toLowerCase();
        if (FC_MAP[filename]) fc = FC_MAP[filename];
        if (SYNC_MAP[filename]) sync = SYNC_MAP[filename];
      });

      var dxScore = '';
      var scoreBlocks = toArray(block.querySelectorAll('.music_score_block'));
      for (var i = 0; i < scoreBlocks.length; i++) {
        var match = /([\d,]+)\s*\/\s*([\d,]+)/.exec(textOf(scoreBlocks[i]));
        if (match) {
          dxScore = match[1].replace(/,/g, '') + '/' + match[2].replace(/,/g, '');
          break;
        }
      }

      // DX ✦ 與 DX % 由 DX 分數比例計算
      var dxStar = '';
      var dxPct = '';
      if (dxScore) {
        var parts = dxScore.split('/');
        var cur = parseInt(parts[0], 10);
        var total = parseInt(parts[1], 10);
        if (total) {
          var ratio = cur / total * 100;
          dxPct = ratio.toFixed(1) + '%';
          dxStar = '0';
          var thresholds = [[97, 5], [95, 4], [93, 3], [90, 2], [85, 1]];
          for (var t = 0; t < thresholds.length; t++) {
            if (ratio >= thresholds[t][0]) { dxStar = String(thresholds[t][1]); break; }
          }
        }
      }

      results.push({
        '歌曲': songName,
        '譜面': chartType,
        '難度': difficulty,
        '等級': level,
        '達成率': rate,
        'Rank': rank,
        'FC/AP': fc || '-',
        'Sync': sync || '-',
        'DX ✦': dxStar,
        'DX %': dxPct,
        'DX 分數': dxScore
      });
    });

    return results;
  }

  // ------------------------------------------------------------------
  // 稱號解析（對應 parse_trophy_page）
  // 每筆稱號固定三段純文字：稀有度標籤、稱號名稱、取得條件。
  // SETTING TITLE 區塊與列表重複，靠（稀有度, 名稱, 條件）去重；
  // RANDOM 區塊的稀有度標籤不是本頁稀有度，自然被濾掉。
  // ------------------------------------------------------------------
  function parseTrophyPage(doc, rarity) {
    var pageText = strippedStrings(doc).join(' ');
    var ownMatch = new RegExp(rarity + '\\s*\\(You own[：:]\\s*(\\d+)\\)').exec(pageText);
    var youOwn = ownMatch ? parseInt(ownMatch[1], 10) : null;
    var countMatch = /TITLE COUNT[：:]\s*(\d+)/.exec(pageText);
    var titleCount = countMatch ? parseInt(countMatch[1], 10) : null;

    var titles = [];
    var seen = {};
    function add(name, condition) {
      name = name.trim();
      condition = condition.trim();
      if (!name) return;
      var key = rarity + '\u0000' + name + '\u0000' + condition;
      if (seen[key]) return;
      seen[key] = true;
      titles.push({ '稀有度': rarity, '稱號': name, '取得條件': condition });
    }

    // 方法一：找內含恰好三段文字、第一段是本頁稀有度的最小區塊。
    var candidates = [];
    toArray(doc.querySelectorAll('div, li, section, article')).forEach(function (block) {
      var strings = strippedStrings(block).filter(function (s) {
        return s !== 'Using Currently'; // 裝備中稱號多一段徽章文字，先拿掉
      });
      if (strings.length === 3 && strings[0] === rarity) {
        candidates.push({ block: block, strings: strings });
      }
    });
    var candidateSet = new Set(candidates.map(function (c) { return c.block; }));
    candidates.forEach(function (c) {
      var hasCandidateChild = toArray(c.block.querySelectorAll('*')).some(function (child) {
        return candidateSet.has(child);
      });
      if (!hasCandidateChild) add(c.strings[1], c.strings[2]);
    });

    // 方法二（備援）：筆數與 You own 對不上時，改用文字順序解析。
    if (youOwn !== null && titles.length !== youOwn) {
      titles = [];
      seen = {};
      var strings = strippedStrings(doc).filter(function (s) {
        return s !== 'Using Currently';
      });
      var start = -1;
      for (var i = 0; i < strings.length; i++) {
        if (strings[i].indexOf('You own') !== -1) { start = i + 1; break; }
      }
      if (start !== -1) {
        var j = start;
        while (j + 2 < strings.length) {
          if (strings[j] !== rarity) break;
          add(strings[j + 1], strings[j + 2]);
          j += 3;
        }
      }
    }

    return { titles: titles, youOwn: youOwn, titleCount: titleCount };
  }

  // ------------------------------------------------------------------
  // 登入 / 驗證碼判斷（對應 common.is_login_page / is_captcha）
  // ------------------------------------------------------------------
  function bodyTextLower(doc) {
    var body = (doc && doc.body) || doc;
    return String((body && body.textContent) || '').toLowerCase();
  }

  function isLoginPage(doc, url) {
    var u = String(url || '').toLowerCase();
    var markers = ['/login', '/signin', '/sign-in', 'oauth', 'auth/login'];
    for (var i = 0; i < markers.length; i++) {
      if (u.indexOf(markers[i]) !== -1) return true;
    }
    // 只在明確登入表單存在時判斷，避免因頁面出現 Facebook 字樣誤判。
    var hasPassword = doc.querySelectorAll('input[type="password"]').length > 0;
    var text = bodyTextLower(doc);
    var hasLoginWord = ['sign in', 'log in', '登入', 'login'].some(function (w) {
      return text.indexOf(w) !== -1;
    });
    return hasPassword && hasLoginWord;
  }

  function isCaptchaPage(doc) {
    var text = bodyTextLower(doc);
    var markers = ['captcha', '滑動', '拼圖', 'security verification', 'verify you are human', '拖動滑塊'];
    for (var i = 0; i < markers.length; i++) {
      if (text.indexOf(markers[i]) !== -1) return true;
    }
    return doc.querySelectorAll(
      'iframe[src*="captcha"], [class*="captcha"], [id*="captcha"]').length > 0;
  }

  function isSupportedLocation(loc) {
    return !!loc &&
      loc.hostname === 'maimaidx-eng.com' &&
      String(loc.pathname || '').indexOf('/maimai-mobile/') === 0;
  }

  // 下一頁連結（對應 _fetch_page 的 <a> 分頁探索；button 型 AJAX 分頁無法以 fetch 移植）
  function findNextUrl(doc, currentUrl) {
    var href = null;
    var relNext = doc.querySelector('a[rel="next"], a[aria-label*="next" i]');
    if (relNext) href = relNext.getAttribute('href');
    if (!href) {
      var anchors = toArray(doc.querySelectorAll('a[href]'));
      for (var i = 0; i < anchors.length; i++) {
        var label = norm(textOf(anchors[i])).toLowerCase();
        if (label === 'next' || label === '下一頁' || label === '›' || label === '>') {
          href = anchors[i].getAttribute('href');
          break;
        }
      }
    }
    if (!href || /^javascript:/i.test(String(href).trim())) return null;
    try {
      var next = new URL(href, currentUrl);
      if (next.hostname !== 'maimaidx-eng.com') return null; // 只跟隨同站連結
      return next.href;
    } catch (e) {
      return null;
    }
  }

  // ------------------------------------------------------------------
  // 單包精簡組裝（2026-12-27 定案）：送中繼解析寫回原本分頁，
  // 依序 [基本資料]／[全曲成績]／[稱號]，標記在 A 欄、下一列表頭、
  // 區段之間空一列。靜態欄位（分類／版本／等級／定數）與可推導欄位
  // （Rank／DX ✦／DX %）不輸出，網站以曲目目錄補齊。
  // ------------------------------------------------------------------
  function isPlayed(score) {
    return !!norm(score['達成率']);
  }

  // 輸出達成率：純數字四位小數、不帶 %（貼試算表不會被百分比格式
  // 只顯示兩位小數、尾數看起來變 00；網站直接讀數字）。
  // 內部解析 findRate 不變，仍認 NET 的 % 文字。
  function outputRate(rate) {
    return (findRate(rate) || rate || '').replace(/%$/, '');
  }

  function scoreToRow(score) {
    var rate = score['達成率'] || '';
    // 同名衝突列才帶標記（resolveSameNameVersions 標的）：〈等級〉或
    // 〈版本・等級〉。解析端只拆尾端〈已知版本名/等級〉，曲名含括號不誤判。
    var song = score['歌曲'] || '';
    var mark = [score['同名版本'], score['同名等級']]
      .filter(Boolean).join('・');
    if (mark) song += '〈' + mark + '〉';
    return [
      song, score['譜面'] || '', score['難度'] || '',
      outputRate(rate), // 達成率固定四位小數、純數字不帶 %
      score['FC/AP'] || '', score['Sync'] || '', score['DX 分數'] || ''
    ];
  }

  function formatSyncTime(date) {
    function pad(n) { return (n < 10 ? '0' : '') + n; }
    return date.getFullYear() + '-' + pad(date.getMonth() + 1) + '-' + pad(date.getDate()) +
      ' ' + pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds());
  }

  // 面板完成文字：scores 含未打譜面，要區分譜面總數與有成績筆數
  //（舊版寫「成績 6215 筆」把總數誤當成績數，2026-12-27 修正）。
  function completionText(scores, titles, playerInfo) {
    var who = '';
    if (playerInfo && playerInfo.cardName) who += playerInfo.cardName;
    if (playerInfo && playerInfo.rating) who += (who ? ' ' : '') + 'Rating ' + playerInfo.rating;
    return '抓取完成' + (who ? '：' + who : '') + '。';
  }

  // 基本資料列（單包 [基本資料] 段，
  // 兩邊內容一致；分開版只是少了區段標記列）。卡名/Rating 列恆輸出
  // （表頭後、同步時間前），抓不到留空；舊格式沒有這兩列網站也能讀。
  function buildBasicRows(scores, syncTime, playerInfo) {
    var rows = [
      ['項目', '內容'],
      ['卡名', (playerInfo && playerInfo.cardName) || ''],
      ['Rating', (playerInfo && playerInfo.rating) || ''],
      ['同步時間', syncTime],
      ['譜面總數', scores.length],
      ['有成績譜面', scores.filter(isPlayed).length]
    ];
    DIFFICULTY_TABS.forEach(function (diff) {
      var sub = scores.filter(function (s) {
        return norm(s['難度']).toUpperCase() === diff.toUpperCase();
      });
      rows.push([diff, sub.filter(isPlayed).length + '/' + sub.length]);
    });
    return rows;
  }

  // titles 為 null 時省略 [稱號] 區段（同 Python 稱號失敗不影響成績）。
  function buildPack(scores, titles, syncTime, playerInfo) {
    var played = scores.filter(isPlayed);
    var rows = [['[基本資料]']].concat(buildBasicRows(scores, syncTime, playerInfo));

    rows.push([]);
    rows.push(['[全曲成績]']);
    rows.push(SCORE_HEADERS.slice());
    played.forEach(function (score) { rows.push(scoreToRow(score)); });

    if (titles) {
      rows.push([]);
      rows.push(['[稱號]']);
      rows.push(TITLE_HEADERS.slice());
      titles.forEach(function (t) { rows.push([t['稱號'], t['稀有度']]); });
    }

    return rows;
  }

  /*
   * 防公式（對應 common.safe_cell）：字串以 + 或 = 開頭（如曲名「+♂」）
   * 寫進 Google 試算表會被當公式變 #ERROR!。前置單引號讓 Sheets
   * 以純文字寫入（引號本身不顯示）。
   */
  function safeCell(value) {
    if (typeof value === 'string' && (value.charAt(0) === '+' || value.charAt(0) === '=')) {
      return "'" + value;
    }
    return value;
  }

  function rowsToTsv(rows) {
    return rows.map(function (row) {
      return row.map(function (cell) {
        // TSV 內不能有 tab/換行，否則寫入會錯欄；以空白取代。
        return String(safeCell(cell == null ? '' : cell)).replace(/[\t\r\n]+/g, ' ');
      }).join('\t');
    }).join('\n');
  }

  // ------------------------------------------------------------------
  // 請求節奏：任兩次請求之間至少間隔 intervalMs（預設 700ms）
  // ------------------------------------------------------------------
  function createPacer(options) {
    options = options || {};
    var intervalMs = options.intervalMs == null ? REQUEST_INTERVAL_MS : options.intervalMs;
    var now = options.now || function () { return Date.now(); };
    var sleep = options.sleep || function (ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    };
    var lastEnd = null;
    return {
      before: function () {
        if (lastEnd === null) return Promise.resolve();
        var wait = intervalMs - (now() - lastEnd);
        return wait > 0 ? sleep(wait) : Promise.resolve();
      },
      after: function () { lastEnd = now(); }
    };
  }

  function signatureOf(html) {
    var hash = 5381;
    for (var i = 0; i < html.length; i++) {
      hash = ((hash << 5) + hash + html.charCodeAt(i)) | 0;
    }
    return html.length + ':' + (hash >>> 0).toString(16);
  }

  function fatalError(message) {
    var err = new Error(message);
    err.fatal = true; // 登入失效/驗證碼：同 Python，不重試、直接停止
    return err;
  }

  // 同名衝突偵測：同曲名+同譜面+同難度多列、且至少一列有成績
  // （只有一列有成績也要標，否則對列會撞到另一首同名歌）。
  // 回傳 { 難度: [衝突列...] }，無衝突回空物件、不發任何追加請求。
  function findSameNameConflicts(scores) {
    var groups = {};
    scores.forEach(function (score) {
      var key = norm(score['歌曲']) + '|' + norm(score['譜面']) + '|' +
        norm(score['難度']).toUpperCase();
      (groups[key] = groups[key] || []).push(score);
    });
    var byDiff = {};
    Object.keys(groups).forEach(function (key) {
      var rows = groups[key];
      if (rows.length < 2 || !rows.some(isPlayed)) return;
      var diff = norm(rows[0]['難度']).toUpperCase();
      byDiff[diff] = (byDiff[diff] || []).concat(rows);
    });
    return byDiff;
  }

  function sameNameSignature(score) {
    return [norm(score['達成率']), norm(score['DX 分數']),
      norm(score['等級']), norm(score['FC/AP']), norm(score['Sync'])]
      .join('|');
  }

  // 同名衝突先看等級（2026-12-29 使用者定）：組內等級全不同且
  // 非空就標等級區分、零追加請求（UTAGE Wonderland 10?~14? 不再
  // 掃滿 27 版卡住）；等級相同或缺失分不出，才對該難度逐版掃
  // musicVersion 頁（version=0..26）以曲名+譜面+成績簽名配版本，
  // 全部配到就停（Link PLUS=1、ORANGE=4，MASTER 掃 0..4 共 5 請求）。
  // 掃完仍配不到、但等級在組內唯一者退回標等級；其餘不標記不捏造，
  // 單版失敗跳過不擋成績。回傳追加請求數。
  function resolveSameNameVersions(scores, fetchPage, baseUrl, progress) {
    var byDiff = findSameNameConflicts(scores);
    var diffs = Object.keys(byDiff);
    if (!diffs.length) return Promise.resolve(0);
    var requests = 0;
    var chain = Promise.resolve();
    diffs.forEach(function (diff) {
      chain = chain.then(function () {
        // 依同名組分組：等級能分就標等級，只有分不出的組才掃版本。
        var groups = {};
        byDiff[diff].forEach(function (score) {
          var key = norm(score['歌曲']) + '|' + norm(score['譜面']);
          (groups[key] = groups[key] || []).push(score);
        });
        var pending = [];
        Object.keys(groups).forEach(function (key) {
          var rows = groups[key];
          var levels = rows.map(function (r) { return norm(r['等級']); });
          var distinct = levels.every(Boolean) &&
            new Set(levels).size === levels.length;
          if (distinct) {
            rows.forEach(function (r) { r['同名等級'] = norm(r['等級']); });
          } else {
            pending = pending.concat(rows);
          }
        });
        if (!pending.length) return null;
        var diffValue = null;
        DIFFICULTY_DIFFS.forEach(function (pair) {
          if (pair[0].toUpperCase() === diff) diffValue = pair[1];
        });
        if (diffValue === null) return null;
        progress('同名歌衝突，補抓 ' + diff + ' 版本…');
        function scan(versionIdx) {
          if (!pending.length || versionIdx >= VERSION_NAMES.length) {
            return Promise.resolve();
          }
          var url = new URL(VERSION_PATH + versionIdx + '&diff=' +
            diffValue, baseUrl).href;
          requests += 1;
          return fetchPage(url).then(function (page) {
            var rows = parseBlocks(page.doc, diff);
            pending = pending.filter(function (target) {
              var hit = rows.some(function (row) {
                return norm(row['歌曲']) === norm(target['歌曲']) &&
                  norm(row['譜面']) === norm(target['譜面']) &&
                  sameNameSignature(row) === sameNameSignature(target);
              });
              if (hit) {
                target['同名版本'] = VERSION_NAMES[versionIdx];
                if (norm(target['等級']))
                  target['同名等級'] = norm(target['等級']);
              }
              return !hit;
            });
            return scan(versionIdx + 1);
          }, function (err) {
            if (err && err.fatal) throw err;
            return scan(versionIdx + 1); // 單版失敗跳過，不擋成績
          });
        }
        return scan(0).then(function () {
          // 版本配不到但等級組內唯一：退回只標等級，至少分得開。
          pending.forEach(function (target) {
            var key = norm(target['歌曲']) + '|' + norm(target['譜面']);
            var same = groups[key].filter(function (r) {
              return norm(r['等級']) === norm(target['等級']);
            });
            if (norm(target['等級']) && same.length === 1)
              target['同名等級'] = norm(target['等級']);
          });
        });
      });
    });
    return chain.then(function () { return requests; });
  }

  /*
   * 主抓取流程（可注入 fetch/parseHtml/sleep 供測試）。
   * 回傳 { scores, titles, titleError, syncTime, playerInfo, packRows }；
   * 稱號失敗只記 titleError，不擋成績（同 Python）。
   */
  function runSync(options) {
    options = options || {};
    var fetchFn = options.fetchFn || function (url) {
      return fetch(url, { credentials: 'include', headers: { 'Accept': 'text/html' } });
    };
    var parseHtml = options.parseHtml || defaultParseHtml;
    var baseUrl = options.baseUrl || BASE_URL;
    var sleep = options.sleep || function (ms) {
      return new Promise(function (resolve) { setTimeout(resolve, ms); });
    };
    var onProgress = options.onProgress || function () {};
    var isCancelled = options.isCancelled || function () { return false; };
    var pacer = createPacer({
      intervalMs: options.intervalMs, now: options.now, sleep: sleep
    });
    var totalSteps = 1 + DIFFICULTY_DIFFS.length + TROPHY_RARITIES.length;
    var doneSteps = 0;

    function progress(message) {
      onProgress({ message: message, done: doneSteps, total: totalSteps });
    }
    function checkCancelled() {
      if (isCancelled()) throw fatalError('已取消');
    }

    // 單次 GET + 登入/驗證碼檢查（每頁都查，同 Python）
    function fetchPage(url) {
      checkCancelled();
      return pacer.before().then(function () {
        checkCancelled();
        return fetchFn(url);
      }).then(function (res) {
        return Promise.resolve(res.text()).then(function (html) {
          pacer.after();
          var finalUrl = res.url || url;
          if (!res.ok) throw new Error('請求失敗（HTTP ' + res.status + '）：' + url);
          var doc = parseHtml(html);
          var finalHost = '';
          try { finalHost = new URL(finalUrl).hostname; } catch (e) { /* 忽略 */ }
          if (finalHost && finalHost !== 'maimaidx-eng.com') {
            throw fatalError('maimai NET 尚未登入（被轉到登入頁），請先登入後再點一次書籤。');
          }
          if (isCaptchaPage(doc)) {
            throw fatalError('maimai NET 出現驗證碼／安全檢查，已停止抓取，請手動完成驗證後再試。');
          }
          if (isLoginPage(doc, finalUrl)) {
            throw fatalError('maimai NET 尚未登入，請先登入（Facebook 或 SEGA ID）後再點一次書籤。');
          }
          return { doc: doc, html: html, url: finalUrl };
        }, function (err) {
          pacer.after();
          throw err;
        });
      }, function (err) {
        pacer.after();
        throw err;
      });
    }

    // 單一難度：跟隨下一頁連結（上限 50 頁、URL 與內容簽名去重），失敗重試。
    function fetchDifficulty(difficulty, diffValue) {
      var startUrl = new URL(GENRE_PATH + diffValue, baseUrl).href;
      function attemptOnce() {
        var rows = [];
        var visitedUrls = {};
        var visitedPages = {};
        var pageCount = 0;
        function nextPage(url) {
          if (!url || pageCount >= MAX_PAGES || visitedUrls[url]) {
            return Promise.resolve(rows);
          }
          visitedUrls[url] = true;
          return fetchPage(url).then(function (page) {
            var signature = signatureOf(page.html);
            if (visitedPages[signature]) return rows;
            visitedPages[signature] = true;
            rows = rows.concat(parseBlocks(page.doc, difficulty));
            pageCount += 1;
            return nextPage(findNextUrl(page.doc, page.url));
          });
        }
        return nextPage(startUrl);
      }
      function attempt(n) {
        return attemptOnce().catch(function (err) {
          if (err.fatal || n >= MAX_RETRIES) throw err;
          // 同 Python：polite_sleep(REQUEST_INTERVAL * (attempt + 1))
          return sleep(REQUEST_INTERVAL_MS * (n + 1)).then(function () {
            return attempt(n + 1);
          });
        });
      }
      return attempt(0);
    }

    // 稱號：rare=0..4 逐頁抓，筆數對照 You own / TITLE COUNT（同 _fetch_titles）
    function fetchTitles() {
      var allTitles = [];
      var titleCount = null;
      var chain = Promise.resolve();
      TROPHY_RARITIES.forEach(function (pair) {
        chain = chain.then(function () {
          progress('抓取稱號（' + pair[1] + '）…');
          var url = new URL(TROPHY_PATH + pair[0], baseUrl).href;
          return fetchPage(url).then(function (page) {
            var parsed = parseTrophyPage(page.doc, pair[1]);
            if (parsed.titleCount !== null) titleCount = parsed.titleCount;
            if (parsed.youOwn === null) {
              throw new Error(pair[1] + ' 稱號頁找不到 You own 筆數，停止抓稱號');
            }
            if (parsed.titles.length !== parsed.youOwn) {
              throw new Error(pair[1] + ' 稱號解析 ' + parsed.titles.length +
                ' 筆與 You own ' + parsed.youOwn + ' 不符，停止抓稱號');
            }
            allTitles = allTitles.concat(parsed.titles);
            doneSteps += 1;
            progress(pair[1] + ' 稱號：' + parsed.titles.length + ' 筆');
          });
        });
      });
      return chain.then(function () {
        if (titleCount !== null && allTitles.length !== titleCount) {
          throw new Error('稱號總數 ' + allTitles.length +
            ' 與 TITLE COUNT ' + titleCount + ' 不符，停止抓稱號');
        }
        return allTitles;
      });
    }

    var scores = [];
    var playerInfo = { cardName: '', rating: '' };
    progress('檢查登入狀態…');
    return fetchPage(new URL('home/', baseUrl).href)
      .then(function (homePage) {
        playerInfo = parsePlayerInfo(homePage.doc);
        doneSteps += 1;
        var chain = Promise.resolve();
        DIFFICULTY_DIFFS.forEach(function (pair) {
          chain = chain.then(function () {
            progress('抓取 ' + pair[0] + ' 成績…');
            return fetchDifficulty(pair[0], pair[1]).then(function (rows) {
              scores = scores.concat(rows);
              doneSteps += 1;
              progress(pair[0] + ' 解析完成：' + rows.length + ' 筆');
            });
          });
        });
        return chain;
      })
      .then(function () {
        return resolveSameNameVersions(scores, fetchPage, baseUrl, progress);
      })
      .then(function () {
        if (!scores.some(isPlayed)) {
          throw fatalError('六種難度均未解析出任何有成績的譜面，已停止（避免誤貼空資料蓋掉試算表）。');
        }
        return fetchTitles().then(
          function (titles) { return { titles: titles, titleError: null }; },
          function (err) {
            if (err.fatal) throw err; // 登入/驗證碼問題仍整體停止
            doneSteps = totalSteps;
            return { titles: null, titleError: err.message };
          }
        );
      })
      .then(function (titleResult) {
        var syncTime = options.syncTime || formatSyncTime(new Date());
        return {
          scores: scores,
          titles: titleResult.titles,
          titleError: titleResult.titleError,
          syncTime: syncTime,
          playerInfo: playerInfo,
          packRows: buildPack(scores, titleResult.titles, syncTime, playerInfo)
        };
      });
  }


  // ------------------------------------------------------------------
  // 面板 UI（中文 overlay：進度 / 錯誤 / 更新表格 / 關閉）
  // ------------------------------------------------------------------
  function main() {
    var old = document.getElementById('gsb-maimai-panel');
    if (old) old.parentNode.removeChild(old);

    var cancelled = false;
    var panel = document.createElement('div');
    panel.id = 'gsb-maimai-panel';
    panel.style.cssText = [
      'position:fixed', 'top:12px', 'right:12px', 'z-index:2147483647',
      'width:min(400px,calc(100vw - 24px))', 'max-height:calc(100vh - 24px)',
      'overflow:auto', 'background:#1f2430', 'color:#f2f4f8', 'border:1px solid #4a5468',
      'border-radius:12px', 'box-shadow:0 8px 32px rgba(0,0,0,.45)',
      'padding:14px 16px', 'font:14px/1.6 system-ui,-apple-system,\"Segoe UI\",\"Microsoft JhengHei\",sans-serif', 'text-align:left', 'box-sizing:border-box'
    ].join(';');
    panel.innerHTML = GSB_FONT_CSS;

    // Header 用 flex：標題可縮可換行，關閉鈕固定不被壓，
    // 避免標題（含版本號）與右上關閉鈕重疊（手機窄寬亦然）。
    var header = document.createElement('div');
    header.style.cssText = 'display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px';
    var title = document.createElement('div');
    title.textContent = 'maimai 抓取 ' + GSB_VERSION;
    title.style.cssText = 'flex:1 1 auto;min-width:0;font-size:16px;font-weight:700;overflow-wrap:anywhere';
    header.appendChild(title);

    var closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.textContent = '✕';
    closeBtn.setAttribute('aria-label', '關閉');
    closeBtn.title = '關閉';
    closeBtn.style.cssText = 'flex:0 0 auto;white-space:nowrap;background:none;border:none;'
      + 'color:inherit;font-size:18px;line-height:1.2;padding:2px 4px;cursor:pointer';
    closeBtn.onclick = function () {
      cancelled = true;
      if (panel.parentNode) panel.parentNode.removeChild(panel);
    };
    header.appendChild(closeBtn);
    panel.appendChild(header);
    if (GSB_OLD_BOOKMARK_NOTICE) { var nb = document.createElement('div'); nb.innerHTML = GSB_OLD_BOOKMARK_NOTICE; panel.appendChild(nb); }

    var status = document.createElement('div');
    status.style.cssText = 'margin:0;color:#c9cedb;white-space:pre-wrap';
    status.textContent = '準備中…';
    panel.appendChild(status);

    var barWrap = document.createElement('div');
    barWrap.style.cssText = 'height:8px;background:#2a3242;border-radius:4px;margin:8px 0;overflow:hidden';
    var bar = document.createElement('div');
    bar.style.cssText = 'height:100%;width:0;background:#3b82f6;transition:width .3s';
    barWrap.appendChild(bar);
    panel.appendChild(barWrap);

    var body = document.createElement('div');
    panel.appendChild(body);
    document.body.appendChild(panel);

    function showError(message) {
      status.textContent = '';
      bar.style.width = '0';
      body.innerHTML = '';
      var err = document.createElement('div');
      err.style.cssText = 'color:#ff9d9d;white-space:pre-wrap';
      err.textContent = '⚠ ' + message;
      body.appendChild(err);
    }

    // 錯誤頁面只給前往按鈕；更新表格表單只在抓取成功後建立。
    if (!isSupportedLocation(window.location)) {
      showError('這個書籤要在 maimai NET 國際版頁面使用喔。\n' +
        '目前頁面不對，未送出任何請求。點下面按鈕前往，登入後再點一次書籤。');
      var go = document.createElement('a');
      go.href = BASE_URL;
      go.textContent = '前往 maimai DX NET 網站';
      go.style.cssText = 'display:inline-block;margin-top:10px;background:#3b82f6;' +
        'color:#fff;text-decoration:none;border-radius:8px;padding:12px 14px;font-size:14px;font-weight:700';
      body.appendChild(go);
      return;
    }

    runSync({
      isCancelled: function () { return cancelled; },
      onProgress: function (p) {
        status.textContent = p.message;
        bar.style.width = Math.round(p.done / p.total * 100) + '%';
      }
    }).then(function (result) {
      if (cancelled) return;
      status.textContent = completionText(result.scores, result.titles, result.playerInfo);
      bar.style.width = '100%';
      body.innerHTML = '';

      if (result.titleError) {
        var warn = document.createElement('div');
        warn.style.cssText = 'color:#ff9d9d;margin:6px 0';
        warn.textContent = '⚠ 稱號抓取失敗，本次略過 [稱號] 區段（成績不受影響）：' +
          result.titleError;
        body.appendChild(warn);
      }

      var packTsv = rowsToTsv(result.packRows);
      var sheetForm = document.createElement('form');
      sheetForm.style.cssText = 'margin:6px 0';
      sheetForm.innerHTML = '<input type="text" name="username" autocomplete="username" value="maimai-sheet" style="display:none" aria-hidden="true" tabindex="-1">'
        + '<label style="display:block;font-size:13px;color:#9aa3b5">密碼'
        + '<input id="gsb-sheet-password" name="password" type="password" autocomplete="current-password" style="width:100%;box-sizing:border-box;margin-top:4px;padding:10px;border:1px solid #4a5468;border-radius:8px;background:#141a26;color:#f2f4f8"></label>'
        + '<button type="submit" style="display:block;width:100%;margin-top:10px;padding:12px;cursor:pointer;border:none;border-radius:8px;background:#7c3aed;color:#fff;font-size:14px;font-weight:700">更新表格並開啟網頁</button>'
        + '<div data-gsb-update-status style="margin-top:8px;color:#9aa3b5;font-size:13px"></div>'
        + '<a data-gsb-overview-link href="' + OVERVIEW_URL + '" target="_blank" rel="noopener" style="display:none;margin-top:8px;font-weight:700">開啟 maimai 進度總覽 →</a>';
      var sheetPw = sheetForm.querySelector('#gsb-sheet-password');
      var submitBtn = sheetForm.querySelector('button[type="submit"]');
      var updateStatus = sheetForm.querySelector('[data-gsb-update-status]');
      var overviewLink = sheetForm.querySelector('[data-gsb-overview-link]');
      sheetForm.onsubmit = function (event) {
        event.preventDefault();
        if (!sheetPw.value) { updateStatus.textContent = '請輸入密碼。'; sheetPw.focus(); return; }
        submitBtn.disabled = true;
        overviewLink.style.display = 'none';
        updateStatus.textContent = '更新表格中…';
        updateSheetAndOpenOverview(packTsv, sheetPw.value).then(function (res) {
          submitBtn.disabled = false;
          if (res.ok) {
            updateStatus.textContent = '已更新表格 ✓ 寫回原本分頁，更新 ' + (res.updated || 0) + ' 筆'
              + (res.added ? '、新增稱號 ' + res.added + ' 筆' : '')
              + (res.skipped ? '、跳過 ' + res.skipped + ' 筆（' +
                  (res.skippedNames || []).slice(0, 5).join('、') +
                  (res.skipped > 5 ? '…' : '') + '）' : '') + '。'
              + (res.logError ? '（' + res.logError + '，資料已寫入）' : '')
              + (res.opened ? '已開啟 maimai 進度總覽。' : '新分頁被擋下了，請點下方連結開啟總覽。');
            if (!res.opened) overviewLink.style.display = 'inline-block';
          } else {
            updateStatus.textContent = '更新表格失敗：' + res.error;
          }
        });
      };
      body.appendChild(sheetForm);
    }).catch(function (err) {
      if (cancelled) return;
      showError(err && err.message ? err.message : String(err));
    });
  }


  // 個人版更新表格：同一支 Apps Script、同一組密碼，action
  // 'maimaiData' 分流解析單包寫回各自試算表原本分頁。Web App URL 已
  // 內建（使用者要求；倉庫公開、URL 可見，仍需密碼才能寫入），
  // 密碼由面板表單輸入，不保存。
  var SHEET_RELAY_ACTION = 'maimaiData';
  var SHEET_RELAY_URL = 'https://script.google.com/macros/s/AKfycbyAYTGEnJKPSN74SeL3NQXq9aflZDc7vedKFeN1finEtdoTGEG0c6Mp-0BnAooxF-E/exec';
  var OVERVIEW_URL = 'https://hot-ice-cream.github.io/MaimaiList/';
  function sheetRelayEnabled(env) {
    return !env || env.enabled !== false; // 個人版預設開啟
  }
  function validateSheetRelayUrl(url) {
    var text = String(url || '').trim();
    var parsed;
    try { parsed = new URL(text); } catch (e) { return null; }
    if (parsed.protocol !== 'https:' ||
        parsed.hostname !== 'script.google.com' ||
        !/^\/macros\/s\/[^/]+\/(exec|dev)$/.test(parsed.pathname)) return null;
    return text;
  }
  function parseSheetRelayResponse(text) {
    var body = String(text || '').trim();
    if (body === 'bad password') return { ok: false, error: '密碼不對' };
    try {
      var data = JSON.parse(body);
      if (data && data.ok) return { ok: true, rows: data.rows || 0, updated: data.updated || 0, skipped: data.skipped || 0, skippedNames: data.skippedNames || [], added: data.added || 0, logError: data.logError || '', game: data.game || 'maimai' };
      return { ok: false, error: (data && (data.error || data.message)) || 'Apps Script 回報失敗' };
    } catch (e) {
      return { ok: false, error: 'Apps Script 回應無法解析' +
        (body ? '：' + body.slice(0, 80) : '（空回應）') +
        '。請確認已貼上三遊戲合併版程式碼並重新部署新版本。' };
    }
  }
  function sendSheetData(tsv, password, url, env) {
    env = env || {};
    var fetchFn = env.fetch || (typeof fetch !== 'undefined' ? fetch : null);
    var validUrl = validateSheetRelayUrl(url);
    if (!validUrl) return Promise.resolve({ ok: false, error: 'Web App URL 格式不對，應為 https://script.google.com/macros/s/…/exec' });
    if (!password) return Promise.resolve({ ok: false, error: '請輸入密碼' });
    if (!fetchFn) return Promise.resolve({ ok: false, error: '此瀏覽器不支援 fetch' });
    return fetchFn(validUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: SHEET_RELAY_ACTION, password: password,
        tsv: tsv, version: GSB_VERSION, sentAt: new Date().toISOString() }),
    }).then(function (res) { return res.text(); })
      .then(parseSheetRelayResponse)
      .catch(function () {
        return { ok: false, unknown: true,
          error: '送出後讀不到回應，資料可能已寫入。請開試算表原本分頁確認，不要急著重送；若沒寫入，檢查網路與部署權限後再試。' };
      });
  }


  // 更新表格並開啟網頁：點擊當下同步預開分頁（避免非同步送出後被
  // popup 阻擋），成功才導向個人進度總覽；失敗關掉預開分頁，不假裝
  // 成功。預開被擋時回 opened:false，面板顯示可點的總覽連結。
  // 密碼只由面板表單傳入，不內建、不保存。
  function updateSheetAndOpenOverview(tsv, password, env) {
    env = env || {};
    if (!password) return Promise.resolve({ ok: false, error: '請輸入密碼' });
    var openWindow = env.openWindow || function (u) { return window.open(u, '_blank'); };
    var send = env.sendSheetData || sendSheetData;
    var win = null;
    try { win = openWindow('about:blank'); } catch (e) { win = null; }
    return send(tsv, password, SHEET_RELAY_URL, env).then(function (result) {
      if (result.ok) {
        if (win && !win.closed) {
          win.location.href = OVERVIEW_URL;
          result.opened = true;
        } else {
          result.opened = false;
        }
      } else if (win && !win.closed) {
        win.close();
      }
      return result;
    });
  }

  // 供測試取用純解析函式（瀏覽器上即 window.__GSB_MAIMAI__）
  var api = {
    SCORE_HEADERS: SCORE_HEADERS,
    TITLE_HEADERS: TITLE_HEADERS,
    DIFFICULTY_DIFFS: DIFFICULTY_DIFFS,
    TROPHY_RARITIES: TROPHY_RARITIES,
    REQUEST_INTERVAL_MS: REQUEST_INTERVAL_MS,
    norm: norm,
    strippedStrings: strippedStrings,
    rankFromRate: rankFromRate,
    findRate: findRate,
    outputRate: outputRate,
    findLevel: findLevel,
    parseSongName: parseSongName,
    parsePlayerInfo: parsePlayerInfo,
    parseBlocks: parseBlocks,
    parseTrophyPage: parseTrophyPage,
    isLoginPage: isLoginPage,
    isCaptchaPage: isCaptchaPage,
    isSupportedLocation: isSupportedLocation,
    findNextUrl: findNextUrl,
    scoreToRow: scoreToRow,
    VERSION_NAMES: VERSION_NAMES,
    findSameNameConflicts: findSameNameConflicts,
    resolveSameNameVersions: resolveSameNameVersions,
    completionText: completionText,
    buildPack: buildPack,
    buildBasicRows: buildBasicRows,
    safeCell: safeCell,
    rowsToTsv: rowsToTsv,
    createPacer: createPacer,
    formatSyncTime: formatSyncTime,
    runSync: runSync,
    SHEET_RELAY_URL: SHEET_RELAY_URL, OVERVIEW_URL: OVERVIEW_URL,
    validateSheetRelayUrl: validateSheetRelayUrl,
    parseSheetRelayResponse: parseSheetRelayResponse, sendSheetData: sendSheetData,
    updateSheetAndOpenOverview: updateSheetAndOpenOverview,
  };
  if (typeof window !== 'undefined') window.__GSB_MAIMAI__ = api;
  globalThis.__GSB_MAIMAI__ = api;

  // 測試時設定 globalThis.__GSB_TEST__ 可阻止自動執行
  if (!globalThis.__GSB_TEST__) main();
})();
