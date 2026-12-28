/*
 * maimai 成績同步書籤小程式（bookmarklet 本體，build 時才包上 javascript: 前綴）
 *
 * 由 GameSync_Share/maimai_sync.py（+ common.py 的登入/驗證碼判斷）移植。
 * 使用方式：在已登入的 https://maimaidx-eng.com/maimai-mobile/ 頁面點書籤，
 * 本程式以 same-origin fetch（credentials: 'include'，只用 GET、唯讀）
 * 依序抓 home（登入檢查，順手解析卡名與 Rating）、六種難度的 MUSIC GENRE genre=99 頁、
 * 五個稀有度的稱號頁，請求間隔至少 700ms（比照 Python REQUEST_INTERVAL=0.7）。
 * 抓完在頁面上顯示中文面板，主按鈕「複製全部」複製單包精簡 TSV，
 * 到 Google 試算表「資料」分頁先清空舊資料，再點 A1 貼上即可；
 * 下方另有「分開複製（詳細版）」逐頁按鈕（基本資料／六難度／稱號），
 * 欄位照正式表分難度頁、方便玩家直接讀表，逐頁貼到同名分頁 A1。
 * 單包依序為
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
  var GSB_VERSION = 'v2026.12.28-1p';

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
  // 分開複製（詳細版）各難度欄位，照正式表分難度頁；分類／版本／定數
  // NET 列表抓不到，留空不捏造，網站目錄可補。單包精簡格式不變。
  var DETAIL_HEADERS = ['歌曲', '分類', '版本', '譜面', '難度', '等級',
    '達成率', 'Rank', 'FC/AP', 'Sync', 'DX ✦', 'DX %', '定數', 'DX 分數'];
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
        var found = /(?:1[0-5]|[1-9])(?:\.\d)?\+?/.exec(textOf(node));
        if (found) return found[0];
      }
    }
    // 先排除百分比與 DX 分數，避免把分數數字誤判成等級。
    var cleaned = rawText.replace(/\d[\d,]*\s*\/\s*\d[\d,]*/g, ' ');
    cleaned = cleaned.replace(/\d{1,3}\.\d{1,4}\s*%/g, ' ');
    var m = /(?<!\d)(1[0-5]|[1-9])(?:\.\d)?\+?(?!\d)/.exec(cleaned);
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
  // 單包精簡組裝（2026-12-27 定案）：全部貼進「資料」分頁 A1，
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
    return [
      score['歌曲'] || '', score['譜面'] || '', score['難度'] || '',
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
    var played = scores.filter(isPlayed).length;
    var who = '';
    if (playerInfo && playerInfo.cardName) who += '卡名：' + playerInfo.cardName + '、';
    if (playerInfo && playerInfo.rating) who += 'Rating ' + playerInfo.rating + '、';
    return '抓取完成：' + who + '譜面 ' + scores.length + ' 張（有成績 ' + played + ' 筆）' +
      (titles ? '、稱號 ' + titles.length + ' 筆' : '') + '。';
  }

  // 基本資料列（單包 [基本資料] 段與分開複製「基本資料」頁共用，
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

  // ------------------------------------------------------------------
  // 分開複製（詳細版）：逐頁 TSV 貼到同名分頁 A1，方便玩家直接讀表。
  // 各難度只含有成績譜面（同單包；未打空白列不輸出，避免 NET 異常
  // 組合的幻影 block 污染分表），分類／版本／定數留空不捏造。
  // 回傳 [{ name, rows }]；titles 為 null 時稱號頁 rows 為 null（面板停用）。
  // ------------------------------------------------------------------
  function detailScoreToRow(score) {
    var rate = score['達成率'] || '';
    return [
      score['歌曲'] || '', '', '', score['譜面'] || '', score['難度'] || '',
      score['等級'] || '', outputRate(rate),
      score['Rank'] || '', score['FC/AP'] || '', score['Sync'] || '',
      score['DX ✦'] || '', score['DX %'] || '', '', score['DX 分數'] || ''
    ];
  }

  function buildDetailPages(scores, titles, syncTime, playerInfo) {
    var pages = [{ name: '基本資料', rows: buildBasicRows(scores, syncTime, playerInfo) }];
    DIFFICULTY_TABS.forEach(function (diff) {
      var rows = [DETAIL_HEADERS.slice()];
      scores.forEach(function (score) {
        if (norm(score['難度']).toUpperCase() === diff.toUpperCase() &&
            isPlayed(score)) {
          rows.push(detailScoreToRow(score));
        }
      });
      pages.push({ name: diff, rows: rows });
    });
    pages.push({
      name: '稱號',
      rows: titles
        ? [TITLE_HEADERS.slice()].concat(titles.map(function (t) {
            return [t['稱號'], t['稀有度']];
          }))
        : null
    });
    return pages;
  }

  /*
   * 防公式（對應 common.safe_cell）：字串以 + 或 = 開頭（如曲名「+♂」）
   * 貼進 Google 試算表會被當公式變 #ERROR!。前置單引號讓 Sheets
   * 以純文字貼上（引號本身不顯示）。Python 是 USER_ENTERED 寫入時加，
   * 這裡是 TSV 複製時加，效果相同。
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
        // TSV 內不能有 tab/換行，否則貼上會錯欄；以空白取代。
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


  // 一鍵傳到網站（postMessage，v-22 MMBL 式真連結）：面板連結
  // 使用者點開小工具，等網站回 gsb-ready 後送單包 TSV（與複製
  // 全部逐字相同），等 gsb-ack 確認。只接受該 origin、game 相符
  // 的訊息並鎖定第一個 ready 來源；數據只在兩視窗之間傳，不上傳
  // 伺服器。逾時退回備援傳輸（網址/複製）或複製貼表。
  var TRANSFER_GAME = 'maimai';
  var TRANSFER_ORIGIN = 'https://hot-ice-cream.github.io';
  var TRANSFER_URL = 'https://hot-ice-cream.github.io/MaimaiListPublic/#gsb-transfer';
  var TRANSFER_TIMEOUT_MS = 60000;
  // 唯一具名分頁：_blank 在現代 Chrome 隱含 noopener（opener=null、
  // 網站 ready 送不回）；固定具名 target 又會重用舊分頁。每次點擊
  // 用 gsb<game><timestamp> 全新名字：不重用、opener 保留。
  function uniqueTransferTarget() { return 'gsb' + TRANSFER_GAME + Date.now(); }

  // 備援傳輸：網址帶壓縮資料同分頁跳轉（見下），不支援/太長
  // 退回複製貼上。v-22 起主流程改真連結 postMessage（手機桌面
  // 統一），此路徑只作面板次要備援。
  var MOBILE_TRANSFER_URL = TRANSFER_URL.replace('#gsb-transfer', '#gsb-paste');
  function isMobileDevice(info) {
    var d = info || {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
      innerWidth: typeof window !== 'undefined' ? window.innerWidth : 0,
      coarsePointer: typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(pointer: coarse)').matches : false
    };
    var ua = String(d.userAgent || '');
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
    if (/Macintosh/i.test(ua) && (d.maxTouchPoints || 0) > 1) return true;
    return (d.innerWidth || 0) > 0 && d.innerWidth <= 820 &&
      ((d.maxTouchPoints || 0) > 0 || !!d.coarsePointer);
  }
    // 手機網址帶資料協定（v-20）：單包 TSV 以 deflate-raw 壓縮、
  // base64url 編碼，同分頁跳轉小工具 '#gsb-data=v1.' + 編碼；
  // 網站解壓解析快取後 history.replaceState 清回乾淨網址。
  // 壓縮不支援或 URL 超過上限，退回複製後開啟 #gsb-paste。
  var MOBILE_DATA_MAX_URL_LENGTH = 100000;
  function gsbBytesToBase64Url(bytes) {
    var binary = '';
    for (var i = 0; i < bytes.length; i += 0x8000) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function gsbBase64UrlToBytes(text) {
    var b64 = String(text).replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    var binary = atob(b64);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  }
  function gsbTransformBytes(bytes, StreamCtor) {
    var stream = new StreamCtor('deflate-raw');
    var writer = stream.writable.getWriter();
    var reader = stream.readable.getReader();
    var chunks = [];
    var total = 0;
    var writing = writer.write(bytes).then(function () { return writer.close(); });
    function read() {
      return reader.read().then(function (result) {
        if (result.done) return null;
        chunks.push(result.value);
        total += result.value.length;
        return read();
      });
    }
    return Promise.all([writing, read()]).then(function () {
      var out = new Uint8Array(total);
      var offset = 0;
      chunks.forEach(function (chunk) { out.set(chunk, offset); offset += chunk.length; });
      return out;
    });
  }
  function encodeGsbData(tsv, env) {
    env = env || {};
    var CS = 'CompressionStream' in env ? env.CompressionStream
      : (typeof CompressionStream !== 'undefined' ? CompressionStream : null);
    if (!CS || typeof TextEncoder === 'undefined' || typeof btoa === 'undefined') {
      return Promise.reject(new Error('compression unsupported'));
    }
    return gsbTransformBytes(new TextEncoder().encode(String(tsv)), CS)
      .then(gsbBytesToBase64Url);
  }
  function decodeGsbData(encoded, env) {
    env = env || {};
    var DS = 'DecompressionStream' in env ? env.DecompressionStream
      : (typeof DecompressionStream !== 'undefined' ? DecompressionStream : null);
    if (!DS || typeof TextDecoder === 'undefined' || typeof atob === 'undefined') {
      return Promise.reject(new Error('decompression unsupported'));
    }
    var text = String(encoded).replace(/^v1\./, '');
    return gsbTransformBytes(gsbBase64UrlToBytes(text), DS)
      .then(function (bytes) { return new TextDecoder().decode(bytes); });
  }
  function buildMobileDataUrl(tsv, env) {
    env = env || {};
    var limit = env.maxUrlLength || MOBILE_DATA_MAX_URL_LENGTH;
    return encodeGsbData(tsv, env).then(function (encoded) {
      var url = TRANSFER_URL.replace('#gsb-transfer', '#gsb-data=v1.' + encoded);
      return url.length > limit ? null : url;
    }, function () { return null; });
  }
  function startMobileTransfer(tsv, onStatus, env) {
    env = env || {};
    var copy = env.copyText || function () { return Promise.resolve(false); };
    var openWindow = env.openWindow || function (u) { return window.open(u, uniqueTransferTarget()); };
    var navigate = env.navigate || function (u) { window.location.href = u; };
    onStatus('準備傳到網站…');
    return buildMobileDataUrl(tsv, env).then(function (url) {
      if (url) {
        onStatus('正在開啟小工具…');
        navigate(url);
        return { mode: 'url', url: url, copied: false, opened: true, popup: null };
      }
      onStatus('網址帶資料不支援或資料太長，改複製全部資料…');
      return Promise.resolve().then(function () { return copy(tsv); })
        .then(function (ok) { return !!ok; }, function () { return false; })
        .then(function (copied) {
          if (!copied) {
            onStatus('複製失敗，未開啟小工具。請按「複製全部」手動複製，' +
              '再開啟小工具按「貼上匯入」。');
            return { mode: 'copy', copied: false, opened: false, popup: null };
          }
          var popup = openWindow(MOBILE_TRANSFER_URL);
          if (!popup) {
            onStatus('已複製全部資料 ✓ 新分頁被擋下了，請手動開啟小工具，' +
              '再按「貼上匯入」長按貼上。');
            return { mode: 'copy', copied: true, opened: false, popup: null };
          }
          onStatus('已複製全部資料 ✓ 已開啟小工具，請在網站按「貼上匯入」，再長按貼上。');
          return { mode: 'copy', copied: true, opened: true, popup: popup };
        });
    });
  }
  // MMBL 式真連結傳輸（v-22）：面板「傳到網站看」是真實
  // <a 唯一具名 target、無 rel>（無 noopener/noreferrer），
  // 使用者點連結開小工具新分頁、opener 保留；點擊 handler 先
  // 註冊 message 監聽（不 preventDefault），網站載入後以
  // window.opener.postMessage 回 gsb-ready，書籤收到才把單包
  // TSV 送給 event.source，等 gsb-ack。手機桌面統一此流程為主；
  // 網址帶資料（startMobileTransfer）與複製全部留備援。
  var activeTransferCleanup = null;
  // v-26 整片重寫（照 CHUNITHM 正常實作移植＋主動重送）：
  // 桌面開窗後不等 ready，書籤直接對 popup 每 700ms 重送 gsb-data
  // 直到收到 ack（網站 listener 掛好前送的會遺失，重送補上；
  // 網站端須去重、每份都回 ack）。ready 收到也立即送一份。
  // 手機真連結無 popup 參照，維持 ready 後送。
  function startTransfer(tsv, onStatus, env) {
    env = env || {};
    var addListener = env.addEventListener || function (t, f) { window.addEventListener(t, f); };
    var removeListener = env.removeEventListener || function (t, f) { window.removeEventListener(t, f); };
    var setTimer = env.setTimeout || setTimeout;
    var clearTimer = env.clearTimeout || clearTimeout;
    var now = env.now || function () { return new Date(); };
    if (activeTransferCleanup) activeTransferCleanup();
    var done = false, timer = null, peer = null, popup = null;
    var pollTimer = null, resendTimer = null, sends = 0;
    function cleanup() {
      removeListener('message', onMessage);
      if (timer !== null) clearTimer(timer);
      if (env.clearInterval) {
        if (pollTimer !== null) env.clearInterval(pollTimer);
        if (resendTimer !== null) env.clearInterval(resendTimer);
      }
      if (activeTransferCleanup === cleanup) activeTransferCleanup = null;
    }
    function finish(message) {
      if (done) return;
      done = true; cleanup(); onStatus(message);
    }
    function sendData(target) {
      sends++;
      target.postMessage({
        type: 'gsb-data', game: TRANSFER_GAME, version: 1,
        format: 'single', tsv: tsv, sentAt: now().toISOString()
      }, TRANSFER_ORIGIN);
      onStatus('數據已送出（第 ' + sends + ' 次），等待網站確認…');
    }
    function onMessage(event) {
      if (!event || event.origin !== TRANSFER_ORIGIN || !event.source ||
          typeof event.source.postMessage !== 'function' || !event.data ||
          (event.data.game && event.data.game !== TRANSFER_GAME)) return;
      if (popup && event.source !== popup) return;
      if (peer && event.source !== peer) return;
      if (event.data.type === 'gsb-ready') {
        peer = event.source;
        if (!popup && sends === 0) sendData(peer);
      } else if (event.data.type === 'gsb-ack') {
        peer = event.source;
        if (event.data.ok) {
          finish('已傳到網站 ✓ 可以在新視窗看成績了。');
        } else {
          var detail = event.data.error || event.data.message || '';
          finish('網站回報傳輸失敗' + (detail ? '：' + detail : '') +
            '，請改用下方「備援傳輸（網址/複製）」或「複製全部」貼試算表。');
        }
      }
    }
    addListener('message', onMessage);
    activeTransferCleanup = cleanup;
    timer = setTimer(function () {
      finish('傳輸未完成（逾時，已送 ' + sends + ' 次），請改用下方' +
        '「備援傳輸（網址/複製）」或「複製全部」貼試算表。');
    }, TRANSFER_TIMEOUT_MS);
    onStatus('等待網站準備好…（新分頁開啟後會自動傳送）');
    if (env.openWindow) {
      try { popup = env.openWindow(TRANSFER_URL); } catch (e) { popup = null; }
      if (!popup) {
        finish('新分頁被擋下了，請允許彈出視窗後再按一次，或改用下方' +
          '「備援傳輸（網址/複製）」或「複製全部」貼試算表。');
        return false;
      }
      peer = popup;
      if (env.setInterval) {
        pollTimer = env.setInterval(function () {
          if (popup.closed && !done) {
            finish('小工具視窗已關閉，傳輸未完成，請再按一次「傳到網站看」。');
          }
        }, 500);
        resendTimer = env.setInterval(function () {
          if (!done && !popup.closed) sendData(popup);
        }, 700);
      }
      sendData(popup);
    }
    return true;
  }

  // ------------------------------------------------------------------
  // 面板 UI（中文 overlay：進度 / 錯誤 / 複製按鈕 / 關閉）
  // ------------------------------------------------------------------
  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      return navigator.clipboard.writeText(text);
    }
    return Promise.reject(new Error('clipboard unavailable'));
  }

  // 手機先同步複製（execCommand 在點擊手勢內），成功後立刻開新分頁
  // 才不會被彈出視窗攔截；同步失敗才退回 Clipboard API。
  function copyTextSync(text) {
    var textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try { textarea.setSelectionRange(0, text.length); } catch (e) { /* 部分瀏覽器不支援 */ }
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(textarea);
    return ok;
  }
  function copyTextForMobile(text) {
    if (copyTextSync(text)) return Promise.resolve(true);
    return copyText(text).then(function () { return true; },
      function () { return false; });
  }

  function copyTextFallback(text) {
    var textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    document.body.removeChild(textarea);
    if (!ok) throw new Error('複製失敗，請再點一次按鈕。');
  }

  function main() {
    var old = document.getElementById('gsb-maimai-panel');
    if (old) old.parentNode.removeChild(old);

    var cancelled = false;
    var panel = document.createElement('div');
    panel.id = 'gsb-maimai-panel';
    panel.style.cssText = [
      'position:fixed', 'top:12px', 'right:12px', 'z-index:2147483647',
      'width:min(340px,calc(100vw - 24px))', 'max-height:calc(100vh - 24px)',
      'overflow:auto', 'background:#fff', 'color:#222', 'border:1px solid #ccc',
      'border-radius:12px', 'box-shadow:0 8px 30px rgba(0,0,0,.25)',
      'padding:14px 16px', 'font:14px/1.6 sans-serif', 'text-align:left'
    ].join(';');

    // Header 用 flex：標題可縮可換行，關閉鈕固定不被壓，
    // 避免標題（含版本號）與右上關閉鈕重疊（手機窄寬亦然）。
    var header = document.createElement('div');
    header.style.cssText = 'display:flex;align-items:flex-start;gap:8px;margin-bottom:6px';
    var title = document.createElement('div');
    title.textContent = 'maimai 成績同步 ' + GSB_VERSION;
    title.style.cssText = 'flex:1 1 auto;min-width:0;font-size:16px;font-weight:bold;overflow-wrap:anywhere';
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

    var status = document.createElement('div');
    status.textContent = '準備中…';
    panel.appendChild(status);

    var barWrap = document.createElement('div');
    barWrap.style.cssText = 'height:8px;background:#eee;border-radius:4px;margin:8px 0;overflow:hidden';
    var bar = document.createElement('div');
    bar.style.cssText = 'height:100%;width:0;background:#f39c12;transition:width .3s';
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
      err.style.cssText = 'color:#c0392b;white-space:pre-wrap';
      err.textContent = '⚠ ' + message;
      body.appendChild(err);
    }

    // 錯誤頁面只給前往按鈕；複製按鈕與貼上說明只在抓取成功後建立。
    if (!isSupportedLocation(window.location)) {
      showError('這個書籤要在 maimai NET 國際版頁面使用喔。\n' +
        '目前頁面不對，未送出任何請求。點下面按鈕前往，登入後再點一次書籤。');
      var go = document.createElement('a');
      go.href = BASE_URL;
      go.textContent = '前往 maimai DX NET 網站';
      go.style.cssText = 'display:inline-block;margin-top:10px;background:#f39c12;' +
        'color:#fff;text-decoration:none;border-radius:8px;padding:8px 14px;font-weight:bold';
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

      var hint = document.createElement('div');
      hint.style.cssText = 'margin:6px 0;color:#555';
      hint.textContent = '使用方式：點下面「複製全部」後，到 Google 試算表開啟「資料」分頁，先清空舊資料，再點選 A1 貼上（Ctrl+V）。' +
        '達成率是純數字四位小數（不帶 %），貼上試算表不會被百分比格式截成兩位，網站直接讀數字。';
      body.appendChild(hint);

      if (result.titleError) {
        var warn = document.createElement('div');
        warn.style.cssText = 'color:#c0392b;margin:6px 0';
        warn.textContent = '⚠ 稱號抓取失敗，本次略過 [稱號] 區段（成績不受影響）：' +
          result.titleError;
        body.appendChild(warn);
      }

      var packTsv = rowsToTsv(result.packRows);
      var copyBtn = document.createElement('button');
      copyBtn.style.cssText = 'display:block;width:100%;margin:6px 0;padding:12px;' +
        'cursor:pointer;border:1px solid #bbb;border-radius:8px;background:#fafafa';
      var copyLabel = '複製全部';
      copyBtn.textContent = copyLabel;
      copyBtn.onclick = function () {
        var tsv = packTsv;
        copyText(tsv).catch(function () { copyTextFallback(tsv); }).then(function () {
          copyBtn.textContent = '已複製全部 ✓ 到試算表「資料」分頁清空舊資料後點 A1 貼上';
          setTimeout(function () { copyBtn.textContent = copyLabel; }, 4000);
        }).catch(function (err) {
          copyBtn.textContent = '複製失敗：' + err.message;
        });
      };
      body.appendChild(copyBtn);

      // 傳到網站看（MMBL 式真連結）：真實 <a 唯一具名 target>、
      // 無 noopener，使用者點開小工具保留 opener；點擊先註冊
      // 監聽（不 preventDefault），網站 ready 後才傳 TSV。
      var transferBtn = document.createElement('a');
      transferBtn.href = TRANSFER_URL;
      transferBtn.target = uniqueTransferTarget();
            transferBtn.style.cssText = 'display:block;width:100%;box-sizing:border-box;' +
        'margin:6px 0;padding:12px;cursor:pointer;border:1px solid #177245;' +
        'border-radius:8px;background:#177245;color:#fff;font-weight:bold;' +
        'text-align:center;text-decoration:none';
      transferBtn.textContent = '傳到網站看';
      var transferStatus = document.createElement('div');
      transferStatus.style.cssText = 'margin:6px 0;color:#555';
      transferStatus.textContent = '點「傳到網站看」開新分頁，網站準備好會自動收到成績。';
      var showTransfer = function (message) { transferStatus.textContent = message; };
      transferBtn.onclick = function (event) {
        if (!isMobileDevice()) {
          // 桌面：恢復 v9-v21 window.open 新分頁，具名 target
          // 會重用已開小工具分頁導致 opener/ready 遺失。
          event.preventDefault();
          startTransfer(packTsv, showTransfer, {
            openWindow: function (u) { return window.open(u, uniqueTransferTarget()); },
            setInterval: function (f, ms) { return window.setInterval(f, ms); },
            clearInterval: function (id) { window.clearInterval(id); }
          });
        } else {
          // 手機真連結：每次點擊前換唯一具名 target，不重用舊分頁。
          transferBtn.target = uniqueTransferTarget();
          startTransfer(packTsv, showTransfer);
        }
      };
      body.appendChild(transferBtn);
      // 備援傳輸：網址帶資料同分頁跳轉，不支援/太長退回複製貼上。
      var fallbackBtn = document.createElement('button');
      fallbackBtn.type = 'button';
      fallbackBtn.style.cssText = 'display:block;width:100%;margin:6px 0;padding:10px;' +
        'cursor:pointer;border:1px solid #bbb;border-radius:8px;background:#fafafa;color:#555';
      fallbackBtn.textContent = '備援傳輸（網址/複製）';
      fallbackBtn.onclick = function () {
        startMobileTransfer(packTsv, showTransfer, { copyText: copyTextForMobile });
      };
      body.appendChild(fallbackBtn);
      body.appendChild(transferStatus);
      // 個人版直接傳試算表：旗標才顯示，公開版不變。
      if (sheetRelayEnabled()) {
        var sheetBtn = document.createElement('button');
        sheetBtn.type = 'button';
        sheetBtn.textContent = '直接傳到試算表';
        sheetBtn.style.cssText = 'display:block;width:100%;margin:6px 0;padding:12px;cursor:pointer;border:none;border-radius:8px;background:#7c3aed;color:#fff;font-weight:bold';
        var sheetForm = document.createElement('form');
        sheetForm.style.cssText = 'display:none;margin:6px 0';
        sheetForm.innerHTML = '<label style="display:block;font-size:13px;color:#555">Apps Script Web App URL' +
          '<input id="gsb-sheet-url" type="url" autocomplete="url" placeholder="https://script.google.com/macros/s/…/exec" style="width:100%;box-sizing:border-box;margin-top:4px;padding:10px;border:1px solid #bbb;border-radius:8px"></label>' +
          '<input type="text" name="username" autocomplete="username" value="maimai-sheet" style="display:none" aria-hidden="true" tabindex="-1">' +
          '<label style="display:block;font-size:13px;color:#555;margin-top:8px">密碼（與妮姬陣容回寫同一組）' +
          '<input id="gsb-sheet-password" name="password" type="password" autocomplete="current-password" style="width:100%;box-sizing:border-box;margin-top:4px;padding:10px;border:1px solid #bbb;border-radius:8px"></label>' +
          '<button type="submit" style="display:block;width:100%;margin-top:10px;padding:12px;cursor:pointer;border:none;border-radius:8px;background:#7c3aed;color:#fff;font-weight:bold">送出到「資料」分頁</button>' +
          '<div style="margin-top:6px;color:#555;font-size:13px">會清空 maimai 試算表「資料」分頁舊內容後整包寫入。URL 只存在這台裝置瀏覽器，密碼不保存（可讓 Chrome 記住）。</div>';
        var sheetUrl = sheetForm.querySelector('#gsb-sheet-url');
        var sheetPw = sheetForm.querySelector('#gsb-sheet-password');
        try { sheetUrl.value = localStorage.getItem(SHEET_RELAY_URL_KEY) || ''; } catch (e) {}
        sheetBtn.onclick = function () {
          sheetForm.style.display = sheetForm.style.display === 'none' ? '' : 'none';
          if (sheetForm.style.display === '') (sheetUrl.value ? sheetPw : sheetUrl).focus();
        };
        sheetForm.onsubmit = function (event) {
          event.preventDefault();
          var url = validateSheetRelayUrl(sheetUrl.value);
          if (!url) { showTransfer('Web App URL 格式不對，應為 https://script.google.com/macros/s/…/exec'); sheetUrl.focus(); return; }
          if (!sheetPw.value) { showTransfer('請輸入密碼（與妮姬陣容回寫同一組）。'); sheetPw.focus(); return; }
          try { localStorage.setItem(SHEET_RELAY_URL_KEY, url); } catch (e) {}
          showTransfer('直接傳到試算表中…');
          sendSheetData(packTsv, sheetPw.value, url).then(function (result) {
            if (result.ok) { showTransfer('已直接傳到試算表 ✓ 「資料」分頁寫入 ' + result.rows + ' 列。'); sheetForm.style.display = 'none'; }
            else showTransfer('直接傳試算表失敗：' + result.error);
          });
        };
        body.appendChild(sheetBtn);
        body.appendChild(sheetForm);
      }

      // 分開複製（詳細版）：逐頁按鈕，貼到同名分頁 A1（先清空舊內容）。
      var detailTitle = document.createElement('div');
      detailTitle.style.cssText = 'margin:12px 0 4px;font-weight:bold';
      detailTitle.textContent = '分開複製（詳細版）';
      body.appendChild(detailTitle);
      var detailHint = document.createElement('div');
      detailHint.style.cssText = 'margin:0 0 6px;color:#555';
      detailHint.textContent = '想直接看試算表的話，逐頁複製貼到同名分頁（先清空舊內容，再點 A1 貼上）。' +
        '各難度含等級／Rank／DX 星星等詳細欄位，分類／版本／定數留空（網站目錄會補）。';
      body.appendChild(detailHint);
      var detailBox = document.createElement('div');
      detailBox.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px';
      buildDetailPages(result.scores, result.titles, result.syncTime, result.playerInfo)
        .forEach(function (page) {
          var btn = document.createElement('button');
          btn.style.cssText = 'padding:10px 12px;cursor:pointer;border:1px solid #bbb;' +
            'border-radius:8px;background:#fafafa';
          if (!page.rows) {
            btn.textContent = page.name + '（抓取失敗）';
            btn.disabled = true;
            btn.style.cursor = 'not-allowed';
            btn.style.color = '#999';
          } else {
            var label = page.name;
            btn.textContent = label;
            btn.onclick = function () {
              var tsv = rowsToTsv(page.rows);
              copyText(tsv).catch(function () { copyTextFallback(tsv); })
                .then(function () {
                  btn.textContent = '已複製「' + page.name + '」✓ 貼到同名分頁 A1';
                  setTimeout(function () { btn.textContent = label; }, 4000);
                }).catch(function (err) {
                  btn.textContent = '複製失敗：' + err.message;
                });
            };
          }
          detailBox.appendChild(btn);
        });
      body.appendChild(detailBox);
    }).catch(function (err) {
      if (cancelled) return;
      showError(err && err.message ? err.message : String(err));
    });
  }


  // 個人版直接傳試算表：同一支 Apps Script、同一組密碼，action
  // 'maimaiData' 分流寫各自試算表「資料」分頁。公開版不顯示按鈕，個人
  // 書籤先設 localStorage 旗標才啟用；公開 src 不寫死 URL/密碼/表 ID，
  // URL 第一次輸入存 localStorage，密碼表單輸入不保存。
  var SHEET_RELAY_ACTION = 'maimaiData';
  var SHEET_RELAY_ENABLED_KEY = 'gsbMaimaiSheetRelayEnabled';
  var SHEET_RELAY_URL_KEY = 'gsbMaimaiSheetRelayUrl';
  function sheetRelayEnabled(env) {
    env = env || {};
    if (env.enabled === false) return false;
    return true; // 個人版預設開啟直接傳試算表
    try {
      var storage = env.localStorage ||
        (typeof localStorage !== 'undefined' ? localStorage : null);
      return !!storage && storage.getItem(SHEET_RELAY_ENABLED_KEY) === '1';
    } catch (e) { return false; }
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
    if (body === 'bad password') return { ok: false, error: '密碼不對（與妮姬陣容回寫同一組密碼）' };
    try {
      var data = JSON.parse(body);
      if (data && data.ok) return { ok: true, rows: data.rows || 0, game: data.game || 'maimai' };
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
        tsv: tsv, sentAt: new Date().toISOString() }),
    }).then(function (res) { return res.text(); })
      .then(parseSheetRelayResponse)
      .catch(function () {
        return { ok: false, unknown: true,
          error: '送出後讀不到回應，資料可能已寫入。請開試算表「資料」分頁確認，不要急著重送；若沒寫入，檢查網路與部署權限後再試。' };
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
    completionText: completionText,
    buildPack: buildPack,
    DETAIL_HEADERS: DETAIL_HEADERS,
    buildBasicRows: buildBasicRows,
    detailScoreToRow: detailScoreToRow,
    buildDetailPages: buildDetailPages,
    safeCell: safeCell,
    rowsToTsv: rowsToTsv,
    createPacer: createPacer,
    formatSyncTime: formatSyncTime,
    runSync: runSync,
    TRANSFER_GAME: TRANSFER_GAME,
    TRANSFER_ORIGIN: TRANSFER_ORIGIN,
    TRANSFER_URL: TRANSFER_URL,
    TRANSFER_TIMEOUT_MS: TRANSFER_TIMEOUT_MS, uniqueTransferTarget: uniqueTransferTarget,
    startTransfer: startTransfer,
    SHEET_RELAY_ACTION: SHEET_RELAY_ACTION, SHEET_RELAY_ENABLED_KEY: SHEET_RELAY_ENABLED_KEY,
    SHEET_RELAY_URL_KEY: SHEET_RELAY_URL_KEY, sheetRelayEnabled: sheetRelayEnabled,
    validateSheetRelayUrl: validateSheetRelayUrl,
    parseSheetRelayResponse: parseSheetRelayResponse, sendSheetData: sendSheetData,
    MOBILE_TRANSFER_URL: MOBILE_TRANSFER_URL,
    MOBILE_DATA_MAX_URL_LENGTH: MOBILE_DATA_MAX_URL_LENGTH,
    encodeGsbData: encodeGsbData,
    decodeGsbData: decodeGsbData,
    buildMobileDataUrl: buildMobileDataUrl,
    isMobileDevice: isMobileDevice,
    startMobileTransfer: startMobileTransfer
  };
  if (typeof window !== 'undefined') window.__GSB_MAIMAI__ = api;
  globalThis.__GSB_MAIMAI__ = api;

  // 測試時設定 globalThis.__GSB_TEST__ 可阻止自動執行
  if (!globalThis.__GSB_TEST__) main();
})();
