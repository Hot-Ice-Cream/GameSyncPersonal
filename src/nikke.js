/*
 * NIKKE（BlaBlaLink Shifty Pad）同步書籤小程式
 * 由 GameSync_Share/nikke_sync.py 移植：唯讀抓取，不改任何設定。
 *
 * 使用方式：在已登入的 blablalink.com Shifty Pad 妮姬清單頁執行本程式，
 * 面板會抓取資料，只留密碼欄與「更新表格並開啟網頁」：單包 TSV
 * 送中繼解析後對列寫回試算表「角色一覽／詞條」分頁，成功後
 * 開啟妮姬進度總覽。
 *   - 單包瘦身格式（2026-12-27 定案）：A:X 共 24 欄，一名角色一列；
 *     前 12 欄為角色／戰力／突破／收藏品／四部位裝備／三技能／造型編號，
 *     後 12 欄為四部位 × option1–3 詞條（原始槽位順序，每格「名稱 數值%」）。
 *     不含定位／評價／爆裂代碼／武器／類型／企業／部隊。
 *
 * API（與 Python browser_post 相同）：
 *   POST https://api.blablalink.com/api/game/proxy/Game/GetUserCharacters
 *   POST https://api.blablalink.com/api/game/proxy/Game/GetUserCharacterDetails
 *   headers 只有 Content-Type: application/json，credentials:'include'
 *   （登入 cookie 由瀏覽器自動帶上，本程式不讀取、不保存 cookie）。
 *   payload 需要玩家身份參數 {intl_open_id, nikke_area_id}，
 *   Details 再加 name_codes 陣列（一次全抓）。
 *
 * 身份參數的取得（Python 是用 Playwright 在頁面載入前掛監聽，攔截
 * 頁面自己發出的 GetUserCharacters 請求 body；payload 只有
 * intl_open_id + nikke_area_id 兩欄。書籤程式執行時該請求早已發出）：
 *   1. 掃 localStorage / sessionStorage / 非 HttpOnly cookie /
 *      頁面內嵌 JSON（如 __NEXT_DATA__），找 intl_open_id + nikke_area_id；
 *      同時收集不同欄位名的候選（li_openid / openid / li_uid /
 *      intl_ubid / uid…，nikke_area_id / area_id / region…，排除
 *      *_uuid 與 compareAge 等雜訊），全部納入交叉組合並加型別變體
 *      （純數字字串↔數字），上限 24 組逐一以 GetUserCharacters 唯讀
 *      驗證、已試過的 payload 全程去重不重試。已知正確型態：
 *      intl_open_id 是字串、nikke_area_id 是整數，排序優先此型態。
 *      2026-12-27 15:30 真實登入實測：舊版只試 open 前 3 × area 前 3
 *      共 9 組全回 1301000 InvalidUid；自動點重新整理觸發 14 個 API
 *      請求但沒有 GetUserCharacters（清單可能快取），攔不到本名請求。
 *   2. 一開始就掛 fetch / XHR / sendBeacon hook：任何 api POST 都收集
 *      候選欄位與 endpoint 名稱。等待期間（自動觸發／popup／手動
 *      操作）只要收集到新的候選值，debounce 後就自動試新出現的
 *      未試組合（總上限 40 組、700ms 間隔），成功自動繼續；
 *      15:39 實測手動操作後其他 endpoint 帶來 nikke_area_id 等
 *      新 area 候選，舊流程只等 exact 從未試這些新組合。body 含
 *      本名 intl_open_id + nikke_area_id（exact）時優先試它。
 *   3. 候選驗證與自動觸發都失敗後，面板顯示「開新視窗擷取身份」
 *      按鈕，使用者點擊的 handler 內同步 window.open 同源清單頁
 *      （自動開不在使用者手勢內會被擋，15:39 實測 popup=blocked），
 *      再輪詢在 popup 文件上掛 hook 攔它載入時的 exact 身份；
 *      擷取到就關 popup 繼續，逾時約 15 秒可再按一次。手動操作
 *      指示保留為備案。身份不顯示、不外傳；個人版成功驗證後把
 *      {intl_open_id, nikke_area_id} 存本機 localStorage，下次優先
 *      使用，身份失效才清掉重擷取（公開版不存）。
 *      注意：重新整理頁面會清掉書籤程式與 hook，請用站內切換頁面觸發。
 */
(() => {
  'use strict';
  // 版本號：與 build.mjs VERSION 一致（build 會檢查），面板標題顯示；
  // 熱更新版載入的即此檔，看到的版本就是實際跑的版本。
  const GSB_VERSION = 'v2027.01.01-9p';
  var GSB_FONT_CSS = '<style>#gsb-nikke-panel,#gsb-nikke-panel *{font-family:system-ui,-apple-system,"Segoe UI","Microsoft JhengHei",sans-serif!important;letter-spacing:normal!important;word-spacing:normal!important;font-style:normal!important;font-variant:normal!important;font-feature-settings:normal!important;text-transform:none!important;text-indent:0!important;box-sizing:border-box!important}#gsb-nikke-panel{width:400px!important;max-width:calc(100vw - 24px)!important;box-sizing:border-box!important;overflow-x:hidden!important;font-size:14px!important;line-height:1.6!important;font-weight:400!important}#gsb-nikke-panel button,#gsb-nikke-panel input,#gsb-nikke-panel select,#gsb-nikke-panel textarea{font-family:system-ui,-apple-system,"Segoe UI","Microsoft JhengHei",sans-serif!important;letter-spacing:normal!important;max-width:100%!important}#gsb-nikke-panel input{width:100%!important;max-width:100%!important;box-sizing:border-box!important;font-size:14px!important;line-height:1.6!important;font-weight:400!important}</style>';

  // 舊書籤（直接載 src、無新 loader 標記）提示換新版，不擋使用。
  var GSB_OLD_BOOKMARK_NOTICE = globalThis.__GSB_LOADER_V2 ? '' : '<div style="margin:8px 0;padding:8px 10px;border:1px solid #f0b429;border-radius:8px;background:rgba(240,180,41,.15);font-size:13px">書籤有新版，請到<a href="https://hot-ice-cream.github.io/GameSyncPersonal/nikke.html" target="_blank" rel="noopener">安裝頁重新拖一次</a>（手機重新複製）；舊版仍可繼續使用。</div>';

  const API_BASE = 'https://api.blablalink.com';
  const CHARACTERS_URL = API_BASE + '/api/game/proxy/Game/GetUserCharacters';
  const DETAILS_URL = API_BASE + '/api/game/proxy/Game/GetUserCharacterDetails';
  const REQUEST_INTERVAL_MS = 700; // 對齊 Python REQUEST_INTERVAL 預設 0.7 秒

  const PARTS = [
    ['head', '頭盔'],
    ['torso', '胸甲'],
    ['arm', '護臂'],
    ['leg', '鞋子'],
  ];
  const SKILL_FIELDS = ['skill1_lv', 'skill2_lv', 'ulti_skill_lv'];
  // nikke_option_types.json 只有範例佔位內容，實際對照就是 Python 的
  // DEFAULT_OPTION_MAP；nikke_equipment.json 同樣只有範例，程式未使用。
  const OPTION_MAP = {
    IncElementDmg: '優越',
    StatAccuracyCircle: '命中',
    StatAmmoLoad: '彈匣',
    StatAtk: '攻擊',
    StatChargeDamage: '蓄傷',
    StatChargeTime: '蓄速',
    StatCritical: '爆率',
    StatCriticalDamage: '爆傷',
    StatDef: '防禦',
  };

  // 單包表頭（24 欄，中繼解析後寫回角色一覽／詞條）。詞條欄依部位
  // （頭盔／胸甲／護臂／鞋子）× option1–3 原始槽位順序排列。
  const PACK_HEADERS = [
    '角色', '戰力', '突破', '收藏品',
    '頭盔', '胸甲', '護臂', '鞋子',
    '技能1', '技能2', '爆裂技能', '造型編號',
    ...PARTS.flatMap(([, part]) => [1, 2, 3].map((n) => part + '詞條' + n)),
  ];

  // name_code -> 中文名，來自 data/nikke_names.json（194 筆，
  // 已排除「_說明」與範例列），以 "code:名稱|code:名稱" 緊湊內嵌。
  const NAME_MAP_COMPACT = '5185:瑪麗安：女王|5129:拉毗：小紅帽|5066:海倫|5172:敏特|5145:桃樂絲：機緣巧遇|5170:尼恩：透視之眼|5105:紅蓮：暗影|5156:莉貝雷利奧|5135:布蕾德|5088:茨瓦伊|1021:牡丹|5161:白雪公主：重型武裝|5007:普麗瓦蒂|5175:灰姑娘：琉璃波光|5004:愛麗絲|5101:小紅帽|5099:娜嘉|5081:托比|5131:安克：天真的女僕|5169:阿妮斯：超級巨星|5065:皇冠|5011:麗塔|5138:米哈拉：羈絆鎖鏈|5124:灰姑娘|5137:小美人魚|5024:德雷克|5113:索達：閃亮兔女郎|5155:娜由塔|5130:馬斯特：浪漫的女僕|5008:布蘭兒|5043:諾雅|5049:露姬|5097:阿妮斯：閃耀夏日|5077:愛因|5173:普莉卡|5143:蕾雯|5189:布蕾德：聖誕蛋糕|5100:蒂亞|5163:薇爾維特|5176:瑪律恰那：海洋進修|5151:愛德：特務兔女郎|5182:吉爾提：神力兔女郎|5186:紅蓮：弒神|5021:桑迪|5017:米蘭達|5121:坎西：逃生女王|5110:D：殺手妻子|5152:艾達|5126:芙羅拉|1010:拉普拉斯|5122:潘托姆|5045:羅珊娜|5075:沃綸姆|5139:莫莉|5003:艾可希雅|5010:普琳瑪|5098:海倫：海藍寶石|5159:迪塞爾：冬日甜心|5125:格拉維|5009:諾亞爾|5106:普麗瓦蒂：不友善的女僕|5187:長髮公主：聖域|5012:白雪公主|5180:雪子|1022:毒蛇|5016:波莉|5002:舒格|5014:尤莉亞|5040:長髮公主|5127:梅登：冰玫瑰|5136:克勞斯特|5079:馬斯特|5142:伊芙|5033:魯德米拉|5154:德爾塔：怪盜忍者|5036:朵拉|5051:索達|5025:克拉烏|5018:布麗德|5167:阿爾卡娜：命運伴侶|5179:QUEEN（真）|5001:麥斯威爾|5048:瑪律恰那|5032:梅登|5034:露菲|5112:特羅尼|5070:阿莉亞|5102:白雪公主：純真年代|5030:艾德米|5055:吉爾提|5094:2B|5150:米爾克：花漾兔女郎|1012:櫻花|5174:方舟黑色遊俠|5006:尤妮|5168:白鶴|5149:銀華：戰術升級|5041:紅蓮|5054:諾伊斯|5074:餅乾|5144:索拉|5027:佩珀|5107:艾瑪：戰術升級|5147:伊萊格|3004:魯瑪妮|5020:迪塞爾|5117:櫻花：夏日綻放|1019:瑪娜|5153:吉兒|5095:A2|5146:伊萊格：BOOM與驚嚇|5164:千束|5082:基里|5134:特蕾娜|5023:銀華|5005:艾瑪|5162:蕾貝兒|1020:貝伊|5111:豺狼|5038:艾菲涅爾|5068:尼羅|5019:索林|5085:阿爾卡娜|5140:安妮：奇蹟仙女|5160:布麗德：靜默軌道|5078:坎西|5029:尤爾夏|5165:瀧奈|5114:愛麗絲：仙境兔女郎|5061:桃樂絲|5059:露菲：冬日購物狂|5087:森|5157:鐘鳴|5037:諾薇兒|5013:伊莎貝爾|5123:長髮公主：純潔恩典|5028:米爾克|5115:克雷伊|5042:哈蘭|5056:尼希利斯塔|5044:神罰|5069:萊伊|5039:富克旺|5128:吉蘿婷：寒冬殺手|5141:K|5031:吉蘿婷|5046:愛德|5092:萊昂納|5171:阿維斯塔|5071:尼恩：藍色海洋|5116:羅珊娜：高雅海洋|5035:楊|5026:梅里|5064:梅里：海灣女神|5158:索林：霜雪車票|5148:貝斯蒂：戰術升級|5177:拉普拉斯：究極英雄|5183:森：疾速兔女郎|5103:魯德米拉：冬日之主|5015:西格娜|5104:米卡：雪地夥伴|5022:貝斯蒂|5050:可可|1007:E.H.|5166:D|5184:貝洛塔：南瓜女巫|5190:基里：眼花魯道夫|5191:桃樂絲：女神|5053:吉洛|3006:米哈拉|3018:胡桃|3017:克蕾兒|5096:帕斯卡|3016:百合|3009:N102|3011:尼夫|3003:德爾塔|3007:貝洛塔|3008:米卡|3002:尼恩|3001:拉毗|5063:安克|3005:阿妮斯|3010:艾瑟兒|3019:埃癸斯|1013:士兵E.G.|1016:產品12|1023:iDoll太陽|1024:產品23|1017:iDoll花|1014:士兵F.A.|1018:iDoll海|1025:士兵O.W.|1015:產品08';
  const NAME_MAP = {};
  for (const pair of NAME_MAP_COMPACT.split('|')) {
    const idx = pair.indexOf(':');
    if (idx > 0) NAME_MAP[pair.slice(0, idx)] = pair.slice(idx + 1);
  }

  // ---------- 純函式（與 Python transform 對齊） ----------

  function toInt(value) {
    const n = parseInt(value, 10);
    return Number.isFinite(n) ? n : 0;
  }

  function checkApiResult(response, label) {
    if (!response || typeof response !== 'object' || Array.isArray(response)) {
      throw new Error(label + ' 回傳格式不是 JSON 物件');
    }
    if ('code' in response && String(response.code) !== '0') {
      throw new Error(label + ' API code 非 0：' + response.code +
        '；message=' + (response.message || response.msg || ''));
    }
    if (!('code' in response)) {
      throw new Error(label + ' API 回應缺少 code 欄位，為安全起見停止更新。');
    }
    const data = response.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new Error(label + ' API 的 data 欄位不是 JSON 物件');
    }
    return data;
  }

  // 裝備：tid=0 寫「無」；tier>=10 改造裝寫 Lv.0~Lv.5；其餘企業裝寫「穿戴」。
  // 注意 corporation_type 對部分角色（如朝聖者、改造裝）回 0，
  // 不能拿來判斷有無裝備，所以完全不看它（與 Python 相同）。
  function equipmentText(detail, prefix) {
    const tid = toInt(detail[prefix + '_equip_tid']);
    const level = toInt(detail[prefix + '_equip_lv']);
    const tier = toInt(detail[prefix + '_equip_tier']);
    if (tid === 0) return '無';
    if (tier >= 10) return 'Lv.' + level;
    return '穿戴';
  }

  // 突破：core>=7 寫 MAX；core 1~6 寫 x01~x06；否則依 grade 寫星星。
  function breakthroughText(char) {
    const grade = Math.max(0, toInt(char.grade));
    const core = Math.max(0, toInt(char.core));
    if (core >= 7) return 'MAX';
    if (core > 0) return 'x' + String(core).padStart(2, '0');
    const g = Math.min(grade, 3);
    return '★'.repeat(g) + '☆'.repeat(3 - g);
  }

  // 收藏品／珍藏品（寫入 D 欄）：tid 100xxx 為收藏品（尾數 01=R、其餘 SR），
  // 每 5 級一星；其餘 tid 為專屬珍藏品，lv 0/1/2 對應 1/2/3 星。無則空字串。
  function favoriteText(detail) {
    const favTid = toInt(detail.favorite_item_tid);
    const favLv = toInt(detail.favorite_item_lv);
    if (!favTid) return '';
    let kind;
    if (favTid >= 100000 && favTid < 101000) {
      kind = favTid % 100 === 1 ? 'R' : 'SR';
    } else {
      kind = '珍藏品';
    }
    const stars = kind === '珍藏品'
      ? Math.min(favLv + 1, 3)
      : Math.min(Math.floor(favLv / 5), 3);
    const s = Math.max(0, stars);
    return kind + ' ' + '★'.repeat(s) + '☆'.repeat(3 - s);
  }

  // 詞條：每部位 option1~3 依原始槽位順序輸出 12 格（頭盔 1-3、
  // 胸甲 1-3、護臂 1-3、鞋子 1-3），經 state_effects 對照
  // function_type，每格「名稱 數值%」（數值 = abs(function_value)/100，
  // 兩位小數），無詞條為空字串。同部位重複名稱各占一格、不互相覆蓋
  // （舊版依名稱分組會覆蓋）。未知 function_type 保留原始類型名與
  // 數值，不丟棄，並記錄警告。
  function getOptionCells(detail, effects, characterName, warnings) {
    const byId = {};
    for (const item of effects || []) {
      if (item && typeof item === 'object' && item.id != null) {
        byId[String(item.id)] = item;
      }
    }
    const cells = [];
    for (const [prefix, partName] of PARTS) {
      for (let index = 1; index <= 3; index++) {
        const optionId = detail[prefix + '_equip_option' + index + '_id'];
        if (!optionId) { cells.push(''); continue; }
        const effect = byId[String(optionId)];
        if (!effect) {
          warnings.push('詞條 ID=' + optionId + ' 找不到 state_effects 對照；角色=' +
            characterName + '、部位=' + partName);
          cells.push('');
          continue;
        }
        const functionDetails = effect.function_details || [];
        if (!functionDetails.length) {
          warnings.push('詞條 ID=' + optionId + ' 沒有 function_details；角色=' +
            characterName + '、部位=' + partName);
          cells.push('');
          continue;
        }
        const fd = functionDetails[0] || {};
        const functionType = String(fd.function_type == null ? '' : fd.function_type).trim();
        const functionValue = fd.function_value == null ? '' : fd.function_value;
        const label = OPTION_MAP[functionType];
        if (!label) {
          warnings.push('未知 function_type=' + functionType + '、範例數值=' +
            functionValue + '；角色=' + characterName + '、部位=' + partName);
        }
        const numeric = parseFloat(functionValue);
        const valueText = Number.isFinite(numeric)
          ? (Math.abs(numeric) / 100).toFixed(2)
          : String(functionValue);
        const name = label || functionType;
        cells.push((name ? name + ' ' : '') + valueText + '%');
      }
    }
    return cells;
  }

  // 從清單頁 DOM 文字解析 (名稱, 等級, 核心)，與 Python
  // _get_visible_character_names 相同：LV. / 數字 / [核心或 MAX] / 名稱。
  function parseVisibleCharacters(text) {
    const lines = String(text || '').split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const result = [];
    let i = 0;
    while (i < lines.length) {
      if (lines[i] === 'LV.' && i + 2 < lines.length && /^\d+$/.test(lines[i + 1])) {
        const lv = parseInt(lines[i + 1], 10);
        let j = i + 2;
        let core = 0;
        if (lines[j] === 'MAX' || /^\d+$/.test(lines[j])) {
          core = lines[j] === 'MAX' ? 7 : parseInt(lines[j], 10);
          j += 1;
        }
        if (j < lines.length) result.push({ name: lines[j], lv, core });
        i = j + 1;
      } else {
        i += 1;
      }
    }
    return result;
  }

  // 畫面清單（戰力降冪）與 API characters 逐列對齊建名稱映射，
  // 等級與核心序列完全一致才採用，避免錯配（與 Python 相同）。
  function buildNameMapFromVisible(characters, visible) {
    const ordered = [...characters].sort(
      (a, b) => (b.combat || 0) - (a.combat || 0));
    if (visible.length !== ordered.length) return {};
    if (!visible.every((v, i) => v.lv === toInt(ordered[i].lv))) return {};
    if (!visible.every((v, i) => v.core === toInt(ordered[i].core))) return {};
    const map = {};
    ordered.forEach((c, i) => { map[String(c.name_code)] = visible[i].name; });
    return map;
  }

  // 組出單包資料列（不含表頭）：一名角色一列、24 欄。順序照 API
  // characters 順序；對照不到中文名的 name_code 略過並回報。
  function buildPack(characters, details, effects, nameMap) {
    const map = nameMap || NAME_MAP;
    const detailByCode = {};
    for (const item of details || []) {
      if (item && item.name_code != null) detailByCode[String(item.name_code)] = item;
    }
    const rows = [];
    const warnings = [];
    const unknownCodes = [];

    for (const char of characters || []) {
      if (!char || char.name_code == null) continue;
      const code = String(char.name_code);
      const characterName = String(map[code] || '').trim();
      if (!characterName) {
        unknownCodes.push(code);
        warnings.push('角色 name_code 對照不到中文名稱：' + code);
        continue;
      }
      const detail = detailByCode[code] || {};
      const costumeId = toInt(char.costume_id);
      rows.push([
        characterName,
        toInt(char.combat),
        breakthroughText(char),
        favoriteText(detail),
        ...PARTS.map(([prefix]) => equipmentText(detail, prefix)),
        ...SKILL_FIELDS.map((field) => (detail[field] == null ? '' : detail[field])),
        costumeId || '',
        ...getOptionCells(detail, effects, characterName, warnings),
      ]);
    }
    return { rows, warnings, unknownCodes };
  }

  // 防公式：字串以 + 或 = 開頭時前置單引號（與 Python safe_cell 相同）。
  function safeCell(value) {
    if (typeof value === 'string' && (value[0] === '+' || value[0] === '=')) {
      return "'" + value;
    }
    return value;
  }

  function toTSV(rows) {
    return rows.map((row) => row.map((cell) => {
      const text = cell == null ? '' : String(cell);
      return safeCell(text.replace(/[\t\r\n]+/g, ' '));
    }).join('\t')).join('\n');
  }

  // ---------- 身份參數探索（純函式部分） ----------

  const OPEN_ID_KEYS = ['intl_open_id', 'intlOpenId', 'open_id', 'openid', 'openId'];
  const AREA_ID_KEYS = ['nikke_area_id', 'nikkeAreaId', 'area_id', 'areaId'];
  // 前往按鈕用 Shifty Pad 首頁（實際路徑 /shiftyspad/，舊硬寫
  // 舊錯誤清單路徑 會 404，2026-12-27 實測）；進去後點妮姬圖鑑。
  const SHIFTY_PAD_HOME_URL = 'https://www.blablalink.com/shiftyspad/home';

  function isSupportedLocation(loc) {
    if (!loc) return false;
    const host = String(loc.hostname || '').toLowerCase();
    const path = String(loc.pathname || '').toLowerCase();
    // /shiftyspad 本身（無尾斜線）也要認，不能只認 /shiftyspad/home
    // 等子路徑；舊拼法 shiftypad 同樣放寬相容。
    const inPad = (base) => path === base || path.startsWith(base + '/');
    return (host === 'blablalink.com' || host.endsWith('.blablalink.com')) &&
      (inPad('/shiftypad') || inPad('/shiftyspad'));
  }

  function normalizeIdentityValue(value) {
    if (value == null) return null;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value === 'string') {
      const v = value.trim();
      if (!v || ['null', 'undefined', 'false'].includes(v.toLowerCase())) return null;
      return v;
    }
    return null;
  }

  function mergeIdentity(a, b) {
    if (!a) return b || null;
    if (!b) return a;
    return {
      intl_open_id: a.intl_open_id != null ? a.intl_open_id : b.intl_open_id,
      nikke_area_id: a.nikke_area_id != null ? a.nikke_area_id : b.nikke_area_id,
    };
  }

  function pickIdentity(obj) {
    if (!obj || typeof obj !== 'object') return null;
    let openId = null;
    let areaId = null;
    // 大小寫不敏感比對 key（不同來源可能寫法不同）
    const byLower = {};
    for (const key of Object.keys(obj)) byLower[key.toLowerCase()] = obj[key];
    for (const key of OPEN_ID_KEYS) {
      const v = normalizeIdentityValue(byLower[key.toLowerCase()]);
      if (v != null) { openId = v; break; }
    }
    for (const key of AREA_ID_KEYS) {
      const v = normalizeIdentityValue(byLower[key.toLowerCase()]);
      if (v != null) { areaId = v; break; }
    }
    if (openId == null && areaId == null) return null;
    return { intl_open_id: openId, nikke_area_id: areaId };
  }

  function isCompleteIdentity(identity) {
    return !!(identity && normalizeIdentityValue(identity.intl_open_id) != null &&
      normalizeIdentityValue(identity.nikke_area_id) != null);
  }

  // 個人版身份快取：成功驗證後只存兩欄到本機 localStorage，下次
  // 優先試；不顯示值、不上傳。讀寫全包 try/catch，隱私模式或被擋
  // 時回 null/false，退回原本擷取流程。
  const IDENTITY_CACHE_KEY = 'gsb-personal-nikke-identity-v1';
  function readIdentityCache(storage) {
    try {
      const raw = storage && storage.getItem(IDENTITY_CACHE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!isCompleteIdentity(parsed)) return null;
      return {
        intl_open_id: normalizeIdentityValue(parsed.intl_open_id),
        nikke_area_id: normalizeIdentityValue(parsed.nikke_area_id),
      };
    } catch (e) { return null; }
  }
  function writeIdentityCache(storage, identity) {
    if (!isCompleteIdentity(identity)) return false;
    try {
      storage.setItem(IDENTITY_CACHE_KEY, JSON.stringify({
        intl_open_id: identity.intl_open_id,
        nikke_area_id: identity.nikke_area_id,
      }));
      return true;
    } catch (e) { return false; }
  }
  function clearIdentityCache(storage) {
    try { storage.removeItem(IDENTITY_CACHE_KEY); return true; }
    catch (e) { return false; }
  }
  // 身份類錯誤（參數不對/失效）才清快取；網路、非 JSON、HTTP 異常、
  // authError（登入 session）都不清，保守保留。
  function isIdentityError(err) {
    if (!err || err.authError) return false;
    const msg = String(err.message || err);
    return /InvalidUid|param invalid|1301000|1303001/i.test(msg);
  }
  // 快取優先嘗試（供測試注入 storage/apiPost）：成功回 hit 並覆寫
  // 快取；身份錯誤清快取回 null；其他錯誤保留快取回 null 並把錯誤
  // 放在 result.error 供呼叫端判斷（authError 照樣往外丟）。
  async function tryCachedIdentity(storage, apiPostFn, url) {
    const cached = readIdentityCache(storage);
    if (!cached) return { hit: null, cached: null, cleared: false };
    try {
      const data = await apiPostFn(url, cached, 'GetUserCharacters');
      writeIdentityCache(storage, cached);
      return { hit: { data, identity: cached, fromCache: true },
        cached, cleared: false };
    } catch (err) {
      if (err && err.authError) throw err;
      if (isIdentityError(err)) {
        clearIdentityCache(storage);
        return { hit: null, cached, cleared: true, error: err };
      }
      return { hit: null, cached, cleared: false, error: err };
    }
  }

  // 從原始文字（storage 值、cookie、內嵌 JSON、請求 body）以 regex 找身份參數。
  // 處理跳脫引號（zustand persist 常把 JSON 再 stringify 一層）與 &quot;。
  function extractIdentityFromText(text) {
    if (!text || typeof text !== 'string') return null;
    const cleaned = text.replace(/\\"/g, '"').replace(/&quot;/g, '"');
    const grab = (keys) => {
      for (const key of keys) {
        const re = new RegExp('["\']?' + key +
          '["\']?\\s*[:=]\\s*("[^"]*"|\'[^\']*\'|-?\\d+|[A-Za-z0-9._~%+-]+)', 'i');
        const m = cleaned.match(re);
        if (m) {
          const raw = m[1];
          if (raw[0] === '"' || raw[0] === "'") {
            const v = normalizeIdentityValue(raw.slice(1, -1));
            if (v != null) return v;
          } else if (/^-?\d+$/.test(raw)) {
            return parseInt(raw, 10);
          } else {
            const v = normalizeIdentityValue(raw);
            if (v != null) return v;
          }
        }
      }
      return null;
    };
    const openId = grab(OPEN_ID_KEYS);
    const areaId = grab(AREA_ID_KEYS);
    if (openId == null && areaId == null) return null;
    return { intl_open_id: openId, nikke_area_id: areaId };
  }

  // 遞迴在任意值裡找身份參數：物件、陣列、JSON 字串（可多層巢狀）、
  // URL 編碼字串、key 本身就是 intl_open_id 而值是純量等情況都處理。
  // 找到部分候選不提早回傳，繼續找完整的（舊版 bug：第一個部分候選
  // 會擋住後面完整的）。
  function findIdentityInValue(value, depth) {
    const d = depth || 0;
    if (value == null || d > 8) return null;
    if (typeof value === 'string') {
      const text = value.trim();
      if (!text) return null;
      let best = extractIdentityFromText(text);
      if (isCompleteIdentity(best)) return best;
      const candidates = [text];
      try {
        const decoded = decodeURIComponent(text);
        if (decoded !== text) candidates.push(decoded);
      } catch (e) { /* 不是合法 URL 編碼 */ }
      for (const candidate of candidates) {
        if (/^[{[]/.test(candidate.trim())) {
          try {
            const parsed = JSON.parse(candidate);
            if (parsed !== value) {
              best = mergeIdentity(best, findIdentityInValue(parsed, d + 1));
              if (isCompleteIdentity(best)) return best;
            }
          } catch (e) { /* 非 JSON，regex 結果已在 best */ }
        }
      }
      return best;
    }
    if (typeof value !== 'object') return null;
    let best = pickIdentity(value);
    if (isCompleteIdentity(best)) return best;
    const entries = Array.isArray(value)
      ? value.map((v, i) => [String(i), v])
      : Object.entries(value);
    for (const [key, child] of entries) {
      // key 本身是身份欄位名、值是純量（storage key=value 形式）
      const fromKey = pickIdentity({ [key]: child });
      best = mergeIdentity(best, fromKey);
      if (isCompleteIdentity(best)) return best;
      if (child && typeof child === 'object') {
        best = mergeIdentity(best, findIdentityInValue(child, d + 1));
      } else if (typeof child === 'string' && child.length > 2) {
        best = mergeIdentity(best, findIdentityInValue(child, d + 1));
      }
      if (isCompleteIdentity(best)) return best;
    }
    return best;
  }

  // ---------- 身份候選欄位（不同欄位名版本） ----------
  // 2026-12-27 實測：storage 有 lip-user-info / logined_account_cache_key /
  // intl_ubid / __ss_storage_ls_cache_login_meta__，但掃不到
  // intl_open_id / nikke_area_id 本名。身份值很可能藏在這些 key 的
  // 巢狀 JSON 裡、欄位名不同，所以遞迴收集候選欄位再逐一以
  // GetUserCharacters（唯讀）驗證。診斷只顯示欄位名，不顯示值。
  const OPEN_CANDIDATE_RE =
    /(intl[_-]?open[_-]?id|open[_-]?id|intl[_-]?ubid|ubid|uid|user[_-]?id|player[_-]?id|role[_-]?id|account)/i;
  const AREA_CANDIDATE_RE = /(nikke[_-]?area|area|region|server|zone)/i;
  // 排除雜訊：*_uuid / guid 不是玩家 id（reddot_uuid、guild_card_uuid
  // 還會因含 "uid" 子字串誤中 open 候選）；compareAge 因含 "area"
  // 子字串（comp-area-ge）誤中 area 候選，也排除。
  const CANDIDATE_EXCLUDE_RE =
    /(token|password|passwd|secret|email|avatar|nickname|user[_-]?name|lang|language|game[_-]?id|hint|uuid|guid|compareage)/i;

  function openFieldRank(field) {
    const f = String(field).toLowerCase();
    if (/intl[_-]?open[_-]?id/.test(f)) return 0;
    if (/li[_-]?open[_-]?id/.test(f)) return 1;
    if (/open[_-]?id/.test(f)) return 2;
    if (/li[_-]?uid/.test(f)) return 3;
    if (/uid/.test(f)) return 4;
    if (/intl[_-]?ubid/.test(f)) return 5;
    if (/ubid/.test(f)) return 6;
    if (/user[_-]?id/.test(f)) return 7;
    if (/(player|role)[_-]?id/.test(f)) return 8;
    return 9; // account 類
  }

  function areaFieldRank(field) {
    const f = String(field).toLowerCase();
    if (f === 'nikke_area_id' || f === 'nikkeareaid') return 0;
    if (f === 'area_id' || f === 'areaid') return 1;
    if (/^target[_-]/.test(f)) return 4; // target_* 是目標區、降權
    if (/nikke[_-]?area/.test(f)) return 2;
    if (/area/.test(f)) return 3;
    if (/region/.test(f)) return 5;
    if (/server/.test(f)) return 6;
    return 7; // zone
  }

  // open id 形狀：夠長、無空白、不是 URL/email/小整數。
  function validOpenValue(value) {
    if (typeof value === 'number') {
      return Number.isFinite(value) && Math.abs(value) >= 1000000;
    }
    if (typeof value !== 'string') return false;
    const v = value.trim();
    if (v.length < 6 || v.length > 160) return false;
    if (/\s/.test(v) || v.includes('@') || /^(https?:)?\/\//i.test(v)) return false;
    if (/^\d+$/.test(v)) return v.length >= 7; // 純數字要夠長才像 id
    return /^[A-Za-z0-9._~%+\-/=:]+$/.test(v);
  }

  // area id 形狀：小整數，或 TW/HK/MC/global 這類短字串。
  function validAreaValue(value) {
    if (typeof value === 'number') {
      return Number.isInteger(value) && value >= 0 && value <= 999;
    }
    if (typeof value !== 'string') return false;
    const v = value.trim();
    if (/^\d{1,3}$/.test(v)) return true;
    return /^[A-Za-z]{2,12}([_-][A-Za-z]{2,12})?$/.test(v);
  }

  function emptyCandidates() {
    return { openIds: [], areaIds: [], fieldNames: [] };
  }

  function addCandidate(list, field, value, rank) {
    // 型別也算不同候選：nikke_area_id 整數 3 與字串 "3" 都要留，
    // 已知正確型態是整數，字串先被收集時不能把整數擋掉（反之亦然）。
    const key = typeof value + ':' + String(value);
    if (list.some((c) => typeof c.value + ':' + String(c.value) === key)) {
      return false;
    }
    list.push({ field: String(field), value, rank });
    return true;
  }

  // 遞迴收集候選：物件/陣列/JSON 字串（多層）/storage key=value 都處理。
  function collectIdentityCandidates(value, depth, out) {
    const result = out || emptyCandidates();
    const d = depth || 0;
    if (value == null || d > 8) return result;
    if (typeof value === 'string') {
      const text = value.trim();
      if (!text || text.length > 2000000) return result;
      const candidates = [text];
      try {
        const decoded = decodeURIComponent(text);
        if (decoded !== text) candidates.push(decoded);
      } catch (e) { /* 非 URL 編碼 */ }
      for (const candidate of candidates) {
        if (/^[{[]/.test(candidate.trim())) {
          try {
            collectIdentityCandidates(JSON.parse(candidate), d + 1, result);
          } catch (e) { /* 非 JSON 就不硬解析 */ }
        }
      }
      return result;
    }
    if (typeof value !== 'object') return result;
    const entries = Array.isArray(value)
      ? value.map((v, i) => [String(i), v])
      : Object.entries(value);
    for (const [key, child] of entries) {
      const scalar = child == null ||
        ['string', 'number'].includes(typeof child);
      if (scalar && !CANDIDATE_EXCLUDE_RE.test(key)) {
        if (OPEN_CANDIDATE_RE.test(key) && validOpenValue(child)) {
          addCandidate(result.openIds, key, child, openFieldRank(key));
          if (!result.fieldNames.includes(key)) result.fieldNames.push(key);
        } else if (AREA_CANDIDATE_RE.test(key) && validAreaValue(child)) {
          addCandidate(result.areaIds, key, child, areaFieldRank(key));
          if (!result.fieldNames.includes(key)) result.fieldNames.push(key);
        }
      }
      if (child && typeof child === 'object') {
        collectIdentityCandidates(child, d + 1, result);
      } else if (typeof child === 'string' && child.length > 2) {
        collectIdentityCandidates(child, d + 1, result);
      }
    }
    result.openIds.sort((a, b) => a.rank - b.rank);
    result.areaIds.sort((a, b) => a.rank - b.rank);
    return result;
  }

  // 回傳新增候選值個數：hook 靠它判斷「有新候選」要自動試新組合。
  function mergeCandidates(target, source) {
    if (!source) return 0;
    let added = 0;
    for (const c of source.openIds || []) {
      if (addCandidate(target.openIds, c.field, c.value, c.rank)) added += 1;
    }
    for (const c of source.areaIds || []) {
      if (addCandidate(target.areaIds, c.field, c.value, c.rank)) added += 1;
    }
    for (const name of source.fieldNames || []) {
      if (!target.fieldNames.includes(name)) target.fieldNames.push(name);
    }
    target.openIds.sort((a, b) => a.rank - b.rank);
    target.areaIds.sort((a, b) => a.rank - b.rank);
    return added;
  }

  // 型別變體：純數字字串→數字、整數→字串（API 可能嚴格比對型別）。
  // 超過安全整數範圍的長數字字串不轉，避免精度遺失改到值本身。
  function typeVariantValue(value) {
    if (typeof value === 'string' && /^-?\d+$/.test(value.trim())) {
      const n = Number(value.trim());
      return Number.isSafeInteger(n) ? n : null;
    }
    if (typeof value === 'number' && Number.isInteger(value)) {
      return String(value);
    }
    return null;
  }

  function identityPayloadKey(payload) {
    return JSON.stringify({
      intl_open_id: payload && payload.intl_open_id,
      nikke_area_id: payload && payload.nikke_area_id,
    });
  }

  // 只認本名 exact 欄位（intl_open_id + nikke_area_id 同一物件、大小寫
  // 完全一致、值為純量）——Python 攔到的頁面請求 body 就是這形狀。
  // 別名欄位（openid / area_id…）只進候選池，不算擷取成功。
  function exactIdentityFromValue(value, depth) {
    const d = depth || 0;
    if (value == null || d > 8) return null;
    if (typeof value === 'string') {
      const text = value.trim();
      if (/^[{[]/.test(text)) {
        try { return exactIdentityFromValue(JSON.parse(text), d + 1); }
        catch (e) { return null; }
      }
      if (text.includes('intl_open_id=') && text.includes('nikke_area_id=')) {
        try {
          const params = new URLSearchParams(text);
          const openId = normalizeIdentityValue(params.get('intl_open_id'));
          const areaId = normalizeIdentityValue(params.get('nikke_area_id'));
          if (openId != null && areaId != null) {
            return { intl_open_id: openId, nikke_area_id: areaId };
          }
        } catch (e) { /* 非 urlencoded */ }
      }
      return null;
    }
    if (typeof value !== 'object') return null;
    const openId = normalizeIdentityValue(value.intl_open_id);
    const areaId = normalizeIdentityValue(value.nikke_area_id);
    if (openId != null && areaId != null) {
      return { intl_open_id: openId, nikke_area_id: areaId };
    }
    for (const child of Object.values(value)) {
      if (child && typeof child === 'object') {
        const found = exactIdentityFromValue(child, d + 1);
        if (found) return found;
      } else if (typeof child === 'string' && child.length > 2) {
        const found = exactIdentityFromValue(child, d + 1);
        if (found) return found;
      }
    }
    return null;
  }

  // 診斷用 endpoint 名稱：URL 最後一段（去 query），只留安全字元。
  function endpointName(url) {
    const clean = String(url || '').split(/[?#]/)[0].replace(/\/+$/, '');
    const last = clean.split('/').pop() || '';
    try {
      return decodeURIComponent(last).replace(/[^A-Za-z0-9._-]/g, '') || '(root)';
    } catch (e) {
      return last.replace(/[^A-Za-z0-9._-]/g, '') || '(root)';
    }
  }

  // 組驗證用 payload 清單（唯讀 GetUserCharacters 逐一試、間隔 700ms）：
  // - open / area 候選全部納入（舊版只取前 3×3，正確值在後面就全滅），
  //   依 rank 總和排序。
  // - 已知正確型態 intl_open_id=str、nikke_area_id=int（2026-12-17
  //   Python log），型態不符加重罰分：area 字串（如 region "HMT"）
  //   排在所有整數 area 之後、open 數字排在字串之後；型別變體因此
  //   會比原值先試到正確型態那組。
  // - 沒有 area 候選時，對每個 open 候選試小整數 area 1–5 與 TW
  //   （Python config 只有地區代碼 TW、無 numeric 對照表，這是文件化
  //   fallback 試序，試錯只會回 param invalid，不改任何資料）。
  // - 初始清單上限 24 組；等待期間新候選觸發的後續嘗試總上限 40 組
  //   （buildUntriedIdentityAttempts 過濾已試、只回未試的新組合）。
  const AREA_FALLBACKS = [1, 2, 3, 4, 5, 'TW'];
  const MAX_IDENTITY_ATTEMPTS = 24;
  const MAX_TOTAL_IDENTITY_ATTEMPTS = 40;
  function buildIdentityAttempts(candidates, maxAttempts) {
    const limit = maxAttempts == null
      ? MAX_IDENTITY_ATTEMPTS : maxAttempts;
    const opens = (candidates && candidates.openIds) || [];
    const areas = (candidates && candidates.areaIds) || [];
    if (!opens.length || limit <= 0) return [];
    const areaList = areas.length
      ? areas
      : AREA_FALLBACKS.map((value, i) => ({ field: '(fallback)', value, rank: i }));
    const entries = [];
    let seq = 0;
    const pushEntry = (o, a, openId, areaId) => {
      const score = (o.rank + a.rank) * 4 +
        (typeof openId === 'string' ? 0 : 15) +
        (typeof areaId === 'number' ? 0 : 30);
      entries.push({ openId, areaId, score, seq: seq++ });
    };
    for (const o of opens) {
      for (const a of areaList) {
        const openVariant = typeVariantValue(o.value);
        const areaVariant = typeVariantValue(a.value);
        pushEntry(o, a, o.value, a.value);
        if (openVariant != null) pushEntry(o, a, openVariant, a.value);
        if (areaVariant != null) pushEntry(o, a, o.value, areaVariant);
        if (openVariant != null && areaVariant != null) {
          pushEntry(o, a, openVariant, areaVariant);
        }
      }
    }
    entries.sort((x, y) => (x.score - y.score) || (x.seq - y.seq));
    const attempts = [];
    const seen = new Set();
    for (const entry of entries) {
      const payload = { intl_open_id: entry.openId, nikke_area_id: entry.areaId };
      const key = identityPayloadKey(payload);
      if (seen.has(key)) continue;
      seen.add(key);
      attempts.push(payload);
      if (attempts.length >= limit) break;
    }
    return attempts;
  }

  // 等待期間收集到新候選時要試的清單：全部組合扣掉已試過的，
  // 只留未試、最多 limit 組（呼叫端以總上限 40 扣已試數算 limit）。
  function buildUntriedIdentityAttempts(candidates, triedKeys, limit) {
    if (limit != null && limit <= 0) return [];
    const tried = triedKeys || new Set();
    return buildIdentityAttempts(candidates, 400)
      .filter((payload) => !tried.has(identityPayloadKey(payload)))
      .slice(0, limit == null ? MAX_TOTAL_IDENTITY_ATTEMPTS : limit);
  }

  // API POST（與 Python browser_post 相同）：JSON body、credentials include。
  // 抽成 makeApiPost 供測試注入假 fetch；瀏覽器版綁 nativeFetch，
  // 避免被自己的 hook 計數/攔截。
  function makeApiPost(fetchFn) {
    return async function apiPost(url, payload, label) {
      const response = await fetchFn(url, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
      });
      if (response.status === 401 || response.status === 403) {
        const err = new Error(label + ' HTTP ' + response.status +
          '，登入 Session 失效或權限不足；停止更新。');
        err.authError = true;
        throw err;
      }
      const text = await response.text();
      let body;
      try { body = JSON.parse(text); } catch (e) {
        throw new Error(label + ' API 非 JSON：' + text.slice(0, 300));
      }
      if (response.status < 200 || response.status >= 300) {
        throw new Error(label + ' HTTP 狀態異常：' + response.status +
          '；message=' + (body.message || body.msg || ''));
      }
      return checkApiResult(body, label);
    };
  }

  // 解析請求 body 的各種型別（fetch/XHR/axios 都可能）：
  // string（JSON 或 urlencoded）、URLSearchParams、FormData、
  // ArrayBuffer/TypedArray、純物件。Blob 需 async 版。
  function parseRequestBody(body) {
    if (body == null) return null;
    if (typeof body === 'string') return findIdentityInValue(body);
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      return pickIdentity(Object.fromEntries(body.entries()));
    }
    if (typeof FormData !== 'undefined' && body instanceof FormData) {
      const obj = {};
      for (const [k, v] of body.entries()) if (typeof v === 'string') obj[k] = v;
      return pickIdentity(obj);
    }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
      try {
        const text = new TextDecoder().decode(body);
        return findIdentityInValue(text);
      } catch (e) { return null; }
    }
    if (typeof body === 'object') return findIdentityInValue(body);
    return null;
  }

  async function parseRequestBodyAsync(body) {
    if (typeof Blob !== 'undefined' && body instanceof Blob) {
      try { return findIdentityInValue(await body.text()); } catch (e) { return null; }
    }
    return parseRequestBody(body);
  }

  function bodyTypeName(body) {
    if (body == null) return 'null';
    if (typeof body === 'string') return 'string';
    if (typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams) {
      return 'URLSearchParams';
    }
    if (typeof FormData !== 'undefined' && body instanceof FormData) return 'FormData';
    if (typeof Blob !== 'undefined' && body instanceof Blob) return 'Blob';
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return 'ArrayBuffer';
    return typeof body;
  }


  // 個人版更新表格：共用妮姬陣容回寫同一支 Apps Script 與同一組
  // 密碼，action:'nikkeData' 分支寫回角色一覽／詞條，陣容回寫不動。
  // Web App URL 已內建（使用者要求；倉庫公開、URL 可見，仍需密碼
  // 才能寫入），密碼每次由面板表單輸入，不保存。
  const SHEET_RELAY_ACTION = 'nikkeData';
  const SHEET_RELAY_URL = 'https://script.google.com/macros/s/AKfycbyAYTGEnJKPSN74SeL3NQXq9aflZDc7vedKFeN1finEtdoTGEG0c6Mp-0BnAooxF-E/exec';
  const OVERVIEW_URL = 'https://hot-ice-cream.github.io/NikkeList/';
  function sheetRelayEnabled(env) {
    return !env || env.enabled !== false; // 個人版預設開啟
  }
  function validateSheetRelayUrl(url) {
    const text = String(url || '').trim();
    let parsed;
    try { parsed = new URL(text); } catch (e) { return null; }
    if (parsed.protocol !== 'https:' ||
        parsed.hostname !== 'script.google.com' ||
        !/^\/macros\/s\/[^/]+\/(exec|dev)$/.test(parsed.pathname)) return null;
    return text;
  }
  function parseSheetRelayResponse(text) {
    const body = String(text || '').trim();
    if (body === 'bad password') {
      return { ok: false, error: '密碼不對' };
    }
    try {
      const data = JSON.parse(body);
      if (data && data.ok) {
        return { ok: true, rows: data.rows || 0, updated: data.updated || 0, skipped: data.skipped || 0, skippedNames: data.skippedNames || [], added: data.added || 0, moved: data.moved || [], logError: data.logError || '', sortError: data.sortError || '' };
      }
      return { ok: false, error: (data && (data.error || data.message)) || 'Apps Script 回報失敗' };
    } catch (e) {
      return { ok: false, error: 'Apps Script 回應無法解析' +
        (body ? '：' + body.slice(0, 80) : '（空回應）') +
        '。請確認已貼上含 nikkeData 的新版程式碼並重新部署新版本。' };
    }
  }
  // fetch 以 text/plain 送 JSON（同陣容回寫，免 CORS preflight）；
  // 嘗試讀回 JSON 確認列數。讀不到回應時不自動重送（伺服器可能已寫入），
  // 提示開試算表確認，避免重複寫入疑慮（寫入本身是整頁覆蓋、冪等）。
  function sendSheetData(tsv, password, url, env) {
    env = env || {};
    const fetchFn = env.fetch || (typeof fetch !== 'undefined' ? fetch : null);
    const validUrl = validateSheetRelayUrl(url);
    if (!validUrl) {
      return Promise.resolve({ ok: false, error: 'Web App URL 格式不對，應為 https://script.google.com/macros/s/…/exec' });
    }
    if (!password) return Promise.resolve({ ok: false, error: '請輸入密碼' });
    if (!fetchFn) return Promise.resolve({ ok: false, error: '此瀏覽器不支援 fetch' });
    return fetchFn(validUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        password: password, action: SHEET_RELAY_ACTION, tsv: tsv,
        version: GSB_VERSION, sentAt: new Date().toISOString(),
      }),
    }).then(function (res) { return res.text(); })
      .then(parseSheetRelayResponse)
      .catch(function () {
        return { ok: false, unknown: true,
          error: '送出後讀不到回應，資料可能已寫入。請開試算表「角色一覽」分頁確認，不要急著重送；若沒寫入，檢查網路與部署權限後再試。' };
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

  // 暴露純函式供 node 測試（及除錯）；不含任何身份資料。
  const api = {
    NAME_MAP,
    PACK_HEADERS,
    checkApiResult,
    equipmentText,
    breakthroughText,
    favoriteText,
    getOptionCells,
    parseVisibleCharacters,
    buildNameMapFromVisible,
    buildPack,
    safeCell,
    toTSV,
    findIdentityInValue,
    extractIdentityFromText,
    isCompleteIdentity,
    IDENTITY_CACHE_KEY, readIdentityCache, writeIdentityCache,
    clearIdentityCache, isIdentityError, tryCachedIdentity,
    pickIdentity,
    parseRequestBody,
    parseRequestBodyAsync,
    bodyTypeName,
    collectIdentityCandidates,
    mergeCandidates,
    buildIdentityAttempts,
    buildUntriedIdentityAttempts,
    typeVariantValue,
    identityPayloadKey,
    exactIdentityFromValue,
    endpointName,
    openFieldRank,
    areaFieldRank,
    MAX_IDENTITY_ATTEMPTS,
    MAX_TOTAL_IDENTITY_ATTEMPTS,
    validOpenValue,
    validAreaValue,
    makeApiPost,
    isSupportedLocation,
    SHIFTY_PAD_HOME_URL,
    SHEET_RELAY_URL, OVERVIEW_URL, sheetRelayEnabled, validateSheetRelayUrl,
    parseSheetRelayResponse, sendSheetData, updateSheetAndOpenOverview,
  };
  if (typeof window !== 'undefined') window.__GSB_NIKKE__ = api;
  if (globalThis.__GSB_TEST__) return;

  // ---------- 以下為瀏覽器執行部分 ----------

  const state = {
    cancelled: false,
    restoreHooks: null,
    packTSV: '',
    capturedIdentity: null,
    candidates: emptyCandidates(),
    identityWaiters: [],
    triedPayloadKeys: new Set(), // 已驗證過的 payload 全程去重、不重試
    popupWindow: null,
    // 身份嘗試引擎：新候選/exact 進來就排程自動試（debounce＋佇列，
    // 旗標防併發重入）；成功後 identitySuccess 解除所有等待。
    attemptsEnabled: false,
    attemptLimit: MAX_IDENTITY_ATTEMPTS, // 初始 24，等待期放寬到總上限 40
    attemptRunning: false,
    attemptQueued: false,
    attemptPromise: null,
    attemptDebounceTimer: null,
    lastAttemptAt: 0,
    lastError: null,
    priorityPayloads: [], // exact / 掃描到的完整身份，優先試
    identitySuccess: null, // {data, identity}
    identityNote: '', // 快取狀態短句（不含參數值），完成訊息顯示
    identityFatalError: null, // authError 等不可繼續的錯誤
    successWaiters: [],
    waitingForUser: false, // popup 按鈕＋手動指示階段
    popupBlockedHint: false,
    // 診斷資訊（只記 key 名稱、endpoint 名稱與計數，絕不顯示身份值）
    diag: {
      storageKeys: [], cookieNames: [], idbNames: [], sources: [],
      hookInstalled: false, hookEverInstalled: false,
      apiSeen: 0, charSeen: 0, bodyTypes: [], endpoints: {},
      autoClicks: [], candidateFields: [], popup: '',
    },
  };
  const nativeFetch = window.fetch.bind(window);
  const apiPost = makeApiPost(nativeFetch);

  function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  // 面板 UI
  const panel = document.createElement('div');
  panel.id = 'gsb-nikke-panel';
  panel.style.cssText = [
    'position:fixed', 'top:12px', 'right:12px', 'z-index:2147483647',
    'width:min(400px,calc(100vw - 24px))', 'max-height:calc(100vh - 24px)', 'overflow:auto',
    'background:#1f2430', 'color:#f2f4f8', 'border:1px solid #4a5468',
    'border-radius:12px', 'padding:14px 16px', 'font:14px/1.6 system-ui,-apple-system,\"Segoe UI\",\"Microsoft JhengHei\",sans-serif',
    'box-shadow:0 8px 32px rgba(0,0,0,.45)', 'text-align:left', 'box-sizing:border-box',
  ].join(';');
  panel.innerHTML =
    GSB_FONT_CSS +
    // Header flex：標題可縮可換行，關閉鈕（只留 ✕）固定不被壓，
    // 避免標題與關閉鈕重疊（手機窄寬亦然）。
    '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px;margin-bottom:6px">' +
    '<strong style="flex:1 1 auto;min-width:0;font-size:16px;font-weight:700;overflow-wrap:anywhere">妮姬抓取 ' + GSB_VERSION + '</strong>' +
    '<button id="gsb-close" style="flex:0 0 auto;white-space:nowrap;background:none;border:none;color:#f2f4f8;' +
    'font-size:18px;line-height:1.2;padding:2px 4px;cursor:pointer" aria-label="關閉" title="關閉">✕</button></div>' + GSB_OLD_BOOKMARK_NOTICE +
    '<div id="gsb-status" style="margin:0;color:#c9cedb;white-space:pre-wrap">準備中…</div>' +
    '<div style="height:8px;background:#2a3242;border-radius:4px;margin:8px 0;overflow:hidden"><div id="gsb-bar" style="height:100%;width:0;background:#3b82f6;transition:width .3s"></div></div>' +
    '<div id="gsb-goto" style="margin:8px 0"></div>' +
    '<div id="gsb-popup-action" style="margin:8px 0;display:none">' +
    '<button id="gsb-popup-btn">開新視窗擷取身份</button>' +
    '<div style="margin-top:6px;color:#9aa3b5;font-size:13px">' +
    '會開一個新的妮姬清單視窗，請不要關閉它，擷取到會自動關閉並繼續。' +
    '</div></div>' +
    // 更新區（密碼欄＋主按鈕）預設隱藏：錯誤頁面／未登入／抓取中
    // 都不顯示，抓取成功才由 showUpdateArea() 顯示。
    '<div id="gsb-update-area" style="display:none">' +
    '<form id="gsb-sheet-form">' +
    '<input type="text" name="username" autocomplete="username" value="nikke-sheet" ' +
    'style="display:none" aria-hidden="true" tabindex="-1">' +
    '<label style="display:block;font-size:13px;color:#9aa3b5">密碼' +
    '<input id="gsb-sheet-password" name="password" type="password" ' +
    'autocomplete="current-password" ' +
    'style="width:100%;box-sizing:border-box;margin-top:4px;padding:10px;border-radius:8px;' +
    'border:1px solid #4a5468;background:#141a26;color:#f2f4f8"></label>' +
    '<button id="gsb-sheet-submit" type="submit" disabled ' +
    'style="display:block;width:100%;margin-top:10px;background:#7c3aed;color:#fff;border:none;border-radius:8px;' +
    'padding:12px;cursor:pointer;font-size:14px;font-weight:700">更新表格並開啟網頁</button>' +
    '<div id="gsb-update-status" style="margin-top:8px;color:#9aa3b5;font-size:13px"></div>' +
    '<a id="gsb-overview-link" href="' + OVERVIEW_URL + '" target="_blank" rel="noopener" ' +
    'style="display:none;margin-top:8px;color:#8ec5ff;font-weight:700">開啟妮姬進度總覽 →</a>' +
    '</form></div>' +
    '<div id="gsb-warnings" style="margin-top:10px;color:#ffd479;' +
    'font-size:13px;white-space:pre-wrap"></div>' +
    '<div id="gsb-diag" style="margin-top:10px;color:#9aa3b5;' +
    'font-size:13px;white-space:pre-wrap;word-break:break-all"></div>';
  document.body.appendChild(panel);

  const statusEl = panel.querySelector('#gsb-status');
  const warningsEl = panel.querySelector('#gsb-warnings');
  const sheetForm = panel.querySelector('#gsb-sheet-form');
  const sheetPasswordInput = panel.querySelector('#gsb-sheet-password');
  const submitBtn = panel.querySelector('#gsb-sheet-submit');
  const updateStatusEl = panel.querySelector('#gsb-update-status');
  const overviewLinkEl = panel.querySelector('#gsb-overview-link');
  const updateAreaEl = panel.querySelector('#gsb-update-area');
  const popupActionEl = panel.querySelector('#gsb-popup-action');
  const btnPopup = panel.querySelector('#gsb-popup-btn');
  btnPopup.style.cssText = 'background:#3b82f6;color:#fff;border:none;' +
    'border-radius:8px;padding:12px 14px;cursor:pointer;font-size:14px;font-weight:700';
  // popup 必須在使用者點擊的 handler 內同步 window.open，
  // await 之後才開會被瀏覽器擋（2026-12-27 15:39 實測 blocked）。
  btnPopup.addEventListener('click', () => {
    openPopupCaptureFromGesture();
  });
  sheetForm.addEventListener('submit', (event) => {
    event.preventDefault();
    if (!sheetPasswordInput.value) {
      updateStatusEl.textContent = '請輸入密碼。';
      sheetPasswordInput.focus();
      return;
    }
    submitBtn.disabled = true;
    overviewLinkEl.style.display = 'none';
    updateStatusEl.textContent = '更新表格中…';
    updateSheetAndOpenOverview(state.packTSV, sheetPasswordInput.value,
      { fetch: nativeFetch }).then((result) => {
      submitBtn.disabled = false;
      if (result.ok) {
        updateStatusEl.textContent = '已更新表格 ✓ 寫回「角色一覽／詞條」分頁，更新 ' + (result.updated || 0) + ' 名'
          + ((result.moved || []).length ? '、新取得：' + result.moved.join('、') : '')
          + (result.skipped ? '、跳過 ' + result.skipped + ' 名（' +
              (result.skippedNames || []).slice(0, 5).join('、') +
              (result.skipped > 5 ? '…' : '') + '）' : '')
          + '，「陣容」分頁未動。'
          + (result.logError ? '（' + result.logError + '，資料已寫入）' : '')
          + (result.sortError ? '（' + result.sortError + '，資料已寫入、順序未排）' : '')
          + (result.opened ? '已開啟妮姬進度總覽。' : '新分頁被擋下了，請點下方連結開啟總覽。');
        if (!result.opened) overviewLinkEl.style.display = 'inline-block';
      } else {
        updateStatusEl.textContent = '更新表格失敗：' + result.error;
      }
    });
  });
  panel.querySelector('#gsb-close').addEventListener('click', () => {
    state.cancelled = true;
    if (state.attemptDebounceTimer) {
      clearTimeout(state.attemptDebounceTimer);
      state.attemptDebounceTimer = null;
    }
    const successWaiters = state.successWaiters.splice(0);
    for (const resolve of successWaiters) resolve(null);
    if (state.popupWindow) {
      try { state.popupWindow.close(); } catch (e) { /* 已關閉 */ }
      state.popupWindow = null;
    }
    if (state.restoreHooks) state.restoreHooks();
    panel.remove();
  });

  function setStatus(text) { statusEl.textContent = text; }
  // maimai 同款進度條：依抓取步驟推進，完成滿格。
  function setProgress(done, total) {
    const el = panel.querySelector('#gsb-bar');
    if (el) el.style.width = Math.round(done / total * 100) + '%';
  }
  function hideDiag() {
    const el = panel.querySelector('#gsb-diag');
    if (el) el.textContent = '';
  }
  // 抓取成功才顯示更新區；錯誤頁面／未登入維持隱藏。
  function showUpdateArea() {
    updateAreaEl.style.display = '';
    submitBtn.disabled = false;
  }
  function hideUpdateArea() { updateAreaEl.style.display = 'none'; }
  function showPopupButton() { popupActionEl.style.display = ''; }
  function hidePopupButton() { popupActionEl.style.display = 'none'; }
  // 等待階段（popup 按鈕＋手動指示）的狀態文案；嘗試進行中不覆蓋進度。
  function renderWaitingStatus() {
    if (!state.waitingForUser || state.identitySuccess ||
        state.cancelled || state.attemptRunning) return;
    setStatus('還沒取得玩家身份參數（intl_open_id / nikke_area_id）。\n' +
      '可以按上方「開新視窗擷取身份」，或依序手動試' +
      '（不要重新整理頁面，重新整理會清掉本程式）：\n' +
      '1. 點篩選列「III」右邊的循環箭頭（重新整理圖示）\n' +
      '2. 點任一妮姬卡片進詳情，再點左上「<」回清單\n' +
      '3. 點左下房子圖示回首頁，再進「妮姬圖鑑」清單\n' +
      '操作後若出現新的候選欄位，會自動嘗試新組合，不用再按什麼；' +
      '成功會自動繼續。' +
      (state.popupBlockedHint
        ? '\n新視窗被瀏覽器擋下了，請允許 blablalink.com 的彈出視窗後再按一次按鈕。'
        : '') +
      (state.lastError
        ? '\n（上一次嘗試結果：' + state.lastError.message + '）' : ''));
    renderDiag();
  }
  function showGotoLink(label) {
    hideUpdateArea();
    const box = panel.querySelector('#gsb-goto');
    box.innerHTML = '';
    const a = document.createElement('a');
    a.href = SHIFTY_PAD_HOME_URL;
    a.textContent = label || '前往 Shifty Pad 網站';
    a.style.cssText = 'display:inline-block;background:#3b82f6;color:#fff;' +
      'text-decoration:none;border-radius:8px;padding:12px 14px;font-size:14px;font-weight:700';
    box.appendChild(a);
    const hint = document.createElement('div');
    hint.style.cssText = 'margin-top:6px;color:#9aa3b5;font-size:13px';
    hint.textContent = '進去後點「妮姬圖鑑」到妮姬清單頁登入、看得到角色後，再按一次書籤。';
    box.appendChild(hint);
  }
  function renderDiag() {
    const d = state.diag;
    const el = panel.querySelector('#gsb-diag');
    if (!el) return;
    const hookText = d.hookInstalled ? '已安裝'
      : (d.hookEverInstalled ? '曾安裝（已移除）' : '未安裝');
    const endpointText = Object.entries(d.endpoints)
      .sort((a, b) => b[1] - a[1]).slice(0, 12)
      .map(([name, count]) => name + '×' + count).join(',');
    el.textContent = '診斷（不含身份值）：hook=' + hookText +
      '；頁面 API 請求=' + d.apiSeen + '；角色清單請求=' + d.charSeen +
      '；body 型別=' + (d.bodyTypes.join(',') || '無') +
      '；自動點擊=' + (d.autoClicks.join(',') || '無') +
      (d.popup ? '；popup=' + d.popup : '') +
      (d.popupTarget ? '；popup目標=' + d.popupTarget : '') + '\n' +
      'endpoints=' + (endpointText || '無') + '\n' +
      '候選欄位=' + (d.candidateFields.join(',') || '無') + '\n' +
      'storage keys=' + (d.storageKeys.join(',') || '無') + '\n' +
      'cookie 名稱=' + (d.cookieNames.join(',') || '無') +
      (d.idbNames.length ? '\nIndexedDB=' + d.idbNames.join(',') : '') +
      (d.sources.length ? '\n掃描來源=' + d.sources.join(',') : '');
  }
  function setWarnings(lines) {
    if (!lines.length) { warningsEl.textContent = ''; return; }
    const shown = lines.slice(0, 20);
    warningsEl.textContent = '提醒：\n' + shown.join('\n') +
      (lines.length > shown.length ? '\n…等共 ' + lines.length + ' 項' : '');
  }

  function isLoginOrCaptchaPage() {
    const url = location.href.toLowerCase();
    if (/\/(login|signin|sign-in)/.test(url) || url.includes('oauth')) return 'login';
    const text = (document.body.innerText || '').toLowerCase();
    const captchaMarkers = ['captcha', '滑動', '拼圖', 'security verification',
      'verify you are human', '拖動滑塊'];
    if (captchaMarkers.some((m) => text.includes(m)) ||
        document.querySelector('iframe[src*="captcha"], [class*="captcha"], [id*="captcha"]')) {
      return 'captcha';
    }
    const hasPassword = !!document.querySelector('input[type="password"]');
    const hasLoginWord = ['sign in', 'log in', '登入', 'login']
      .some((w) => text.includes(w));
    if (hasPassword && hasLoginWord) return 'login';
    return null;
  }

  // 掃頁面可讀位置找身份參數：storage（key+value 都掃）、cookie、
  // 內嵌 JSON、window 全域、IndexedDB。診斷只記 key 名稱。
  async function scanPageForIdentity() {
    const d = state.diag;
    let best = null;
    const consider = (found, source, raw) => {
      if (raw !== undefined) {
        mergeCandidates(state.candidates, collectIdentityCandidates(raw));
        d.candidateFields = state.candidates.fieldNames.slice(0, 40);
      }
      if (!found) return false;
      best = mergeIdentity(best, found);
      if (!d.sources.includes(source)) d.sources.push(source);
      return isCompleteIdentity(best);
    };

    for (const [label, storage] of [['localStorage', localStorage],
                                    ['sessionStorage', sessionStorage]]) {
      try {
        for (let i = 0; i < storage.length; i++) {
          const key = storage.key(i);
          if (!key) continue;
          if (/user|auth|player|nikke|shifty|account|intl|open|area|game|token|login/i
              .test(key) && d.storageKeys.length < 40) {
            d.storageKeys.push(label + ':' + key);
          }
          const value = storage.getItem(key);
          // key 本身可能是欄位名、value 是純量；也可能是巢狀 JSON 字串
          if (consider(findIdentityInValue({ [key]: value }), label, { [key]: value })) return best;
          if (value && consider(findIdentityInValue(value), label, value)) return best;
        }
      } catch (e) { /* storage 不可讀就跳過 */ }
    }

    try {
      for (const pair of (document.cookie || '').split(';')) {
        const eq = pair.indexOf('=');
        if (eq < 0) continue;
        const name = pair.slice(0, eq).trim();
        let value = pair.slice(eq + 1).trim();
        if (name && d.cookieNames.length < 40) d.cookieNames.push(name);
        try { value = decodeURIComponent(value); } catch (e) { /* 原值 */ }
        if (consider(findIdentityInValue({ [name]: value }), 'cookie', { [name]: value })) return best;
        if (consider(findIdentityInValue(value), 'cookie', value)) return best;
      }
    } catch (e) { /* cookie 不可讀 */ }

    for (const script of document.querySelectorAll(
        'script[type="application/json"], script#__NEXT_DATA__')) {
      if (script.textContent && script.textContent.length < 2000000) {
        if (consider(findIdentityInValue(script.textContent), 'inline-json', script.textContent)) {
          return best;
        }
      }
    }

    // window 全域：只看名稱像使用者/遊戲狀態的，深度有限、跳過函式
    try {
      for (const name of Object.getOwnPropertyNames(window)) {
        if (!/user|auth|player|nikke|shifty|account|intl|game|store|state/i
            .test(name)) continue;
        let value;
        try { value = window[name]; } catch (e) { continue; }
        if (!value || typeof value === 'function') continue;
        if (consider(findIdentityInValue(value), 'window.' + name, value)) return best;
      }
    } catch (e) { /* 全域掃描失敗不影響 */ }

    // IndexedDB：列出既有資料庫並唯讀掃描（逾時就放棄）
    try {
      if (window.indexedDB && indexedDB.databases) {
        const scanIdb = async () => {
          const dbs = await indexedDB.databases();
          for (const info of dbs || []) {
            if (!info.name) continue;
            d.idbNames.push(info.name);
            const db = await new Promise((resolve) => {
              const req = indexedDB.open(info.name);
              req.onsuccess = () => resolve(req.result);
              req.onerror = () => resolve(null);
              req.onblocked = () => resolve(null);
            });
            if (!db) continue;
            for (const storeName of Array.from(db.objectStoreNames || [])) {
              const rows = await new Promise((resolve) => {
                try {
                  const tx = db.transaction(storeName, 'readonly');
                  const req = tx.objectStore(storeName).getAll();
                  req.onsuccess = () => resolve(req.result || []);
                  req.onerror = () => resolve([]);
                } catch (e) { resolve([]); }
              });
              for (const row of rows.slice(0, 200)) {
                if (consider(findIdentityInValue(row), 'indexedDB', row)) {
                  db.close();
                  return best;
                }
              }
            }
            db.close();
          }
          return best;
        };
        const raced = await Promise.race([
          scanIdb(),
          sleep(2500).then(() => best),
        ]);
        if (isCompleteIdentity(raced)) return raced;
        best = mergeIdentity(best, raced);
      }
    } catch (e) { /* IndexedDB 不可用 */ }

    renderDiag();
    return best;
  }

  // 擷取到 exact 身份（主頁 hook 與 popup hook 共用）：排進優先嘗試，
  // 引擎立刻試它，成功才解除等待。已擷取且尚未試過的不覆蓋。
  function noteCapturedIdentity(identity) {
    if (!isCompleteIdentity(identity)) return false;
    const key = identityPayloadKey(identity);
    if (state.capturedIdentity &&
        identityPayloadKey(state.capturedIdentity) === key) return false;
    if (state.capturedIdentity &&
        !state.triedPayloadKeys.has(
          identityPayloadKey(state.capturedIdentity))) return false;
    state.capturedIdentity = {
      intl_open_id: identity.intl_open_id,
      nikke_area_id: identity.nikke_area_id,
    };
    if (!state.triedPayloadKeys.has(key)) {
      state.priorityPayloads.push(state.capturedIdentity);
    }
    const waiters = state.identityWaiters.splice(0);
    for (const resolve of waiters) resolve(state.capturedIdentity);
    scheduleCandidateAttempts(0);
    return true;
  }

  function notifyIdentitySuccess(hit) {
    if (!hit || state.identitySuccess) return;
    state.identitySuccess = hit;
    // 成功驗證就存快取（快取命中也覆寫同一份）；存不進去不影響流程
    const saved = writeIdentityCache(localStorage, hit.identity);
    state.identityNote = hit.fromCache
      ? '使用已存身份。'
      : (saved ? '身份已存，下次直接用。' : '');
    if (state.identityNote) setStatus(state.identityNote + '抓取中…');
    hidePopupButton();
    const waiters = state.successWaiters.splice(0);
    for (const resolve of waiters) resolve(hit);
  }

  function waitForIdentitySuccess(timeoutMs) {
    if (state.identitySuccess) return Promise.resolve(state.identitySuccess);
    if (state.cancelled || state.identityFatalError) {
      return Promise.resolve(null);
    }
    return new Promise((resolve) => {
      let timer = null;
      const waiter = (hit) => {
        if (timer) clearTimeout(timer);
        resolve(hit);
      };
      state.successWaiters.push(waiter);
      if (timeoutMs) {
        timer = setTimeout(() => {
          const idx = state.successWaiters.indexOf(waiter);
          if (idx >= 0) state.successWaiters.splice(idx, 1);
          resolve(state.identitySuccess);
        }, timeoutMs);
      }
    });
  }

  // 單組 payload 驗證：全程去重、700ms 間隔（全域節流）、
  // param invalid / InvalidUid 都只記錄 lastError 繼續下一組，
  // authError 才停（identityFatalError）。
  async function tryPayload(payload) {
    if (!isCompleteIdentity(payload)) return null;
    const key = identityPayloadKey(payload);
    if (state.triedPayloadKeys.has(key)) return null;
    state.triedPayloadKeys.add(key);
    const waitMs = state.lastAttemptAt
      ? REQUEST_INTERVAL_MS - (Date.now() - state.lastAttemptAt) : 0;
    if (waitMs > 0) await sleep(waitMs);
    if (state.cancelled) return null;
    state.lastAttemptAt = Date.now();
    setStatus('嘗試以候選身份參數抓取角色清單中…（已試 ' +
      state.triedPayloadKeys.size + '/' + MAX_TOTAL_IDENTITY_ATTEMPTS + '）');
    try {
      const data = await apiPost(CHARACTERS_URL, payload,
        'GetUserCharacters');
      return { data, identity: payload };
    } catch (err) {
      if (err.authError) {
        state.identityFatalError = err;
        const waiters = state.successWaiters.splice(0);
        for (const resolve of waiters) resolve(null);
        throw err;
      }
      state.lastError = err;
      // exact 試過失敗就清掉，之後新的 exact 擷取才進得來
      if (state.capturedIdentity &&
          identityPayloadKey(state.capturedIdentity) === key) {
        state.capturedIdentity = null;
      }
      return null;
    }
  }

  // 嘗試引擎：優先 payload（exact/掃描）先試，再試未試候選組合
  // （上限 attemptLimit）。執行中又有新候選進來只設 queued，
  // 本輪結束自動再算未試組合，不併發重入。
  function runCandidateAttempts() {
    if (state.attemptRunning) {
      state.attemptQueued = true;
      return state.attemptPromise;
    }
    if (state.cancelled || state.identitySuccess ||
        state.identityFatalError) return Promise.resolve(null);
    state.attemptRunning = true;
    state.attemptPromise = (async () => {
      try {
        while (!state.cancelled && !state.identitySuccess &&
               !state.identityFatalError) {
          state.attemptQueued = false;
          let payloads = [];
          while (state.priorityPayloads.length) {
            const payload = state.priorityPayloads.shift();
            if (!state.triedPayloadKeys.has(identityPayloadKey(payload))) {
              payloads.push(payload);
            }
          }
          if (!payloads.length) {
            const remaining = state.attemptLimit -
              state.triedPayloadKeys.size;
            payloads = buildUntriedIdentityAttempts(
              state.candidates, state.triedPayloadKeys, remaining);
          }
          if (!payloads.length) break;
          for (const payload of payloads) {
            if (state.cancelled || state.identitySuccess) break;
            const hit = await tryPayload(payload);
            if (hit) {
              notifyIdentitySuccess(hit);
              return hit;
            }
          }
          // 本輪試完；若期間有新候選（queued）或還有未試組合，續跑
          const remaining = state.attemptLimit -
            state.triedPayloadKeys.size;
          const more = buildUntriedIdentityAttempts(
            state.candidates, state.triedPayloadKeys, remaining);
          if (!state.attemptQueued && !state.priorityPayloads.length &&
              !more.length) break;
          if (!more.length && !state.priorityPayloads.length) break;
        }
        return state.identitySuccess;
      } catch (err) {
        // authError 已記在 identityFatalError；其他錯誤不讓排程爆掉
        if (!state.identityFatalError) state.lastError = err;
        return null;
      } finally {
        state.attemptRunning = false;
        state.attemptPromise = null;
        renderWaitingStatus();
      }
    })();
    return state.attemptPromise;
  }

  // 新候選進來時 debounce 排程自動試（endpoint 連發時合併成一輪）。
  function scheduleCandidateAttempts(delayMs) {
    if (!state.attemptsEnabled || state.cancelled ||
        state.identitySuccess || state.identityFatalError) return;
    if (state.attemptDebounceTimer) {
      clearTimeout(state.attemptDebounceTimer);
    }
    state.attemptDebounceTimer = setTimeout(() => {
      state.attemptDebounceTimer = null;
      runCandidateAttempts();
    }, delayMs == null ? 600 : delayMs);
  }

  // 檢查一個 api POST：記 endpoint 名稱與次數、收集候選欄位；
  // 只有 body 含本名 intl_open_id + nikke_area_id（exact）才解除等待。
  // 別名欄位或猜測組合都不冒充擷取結果（舊版拿最佳組合 noteIdentity，
  // 會浪費手動等待輪次重試同一組錯的）。
  function inspectApiRequest(url, method, body) {
    try {
      const u = String(url || '').toLowerCase();
      if (!u.includes('api.blablalink.com') &&
          !u.includes('/api/game/proxy/')) return;
      if (String(method || 'GET').toUpperCase() !== 'POST') return;
      state.diag.apiSeen += 1;
      const name = endpointName(url);
      state.diag.endpoints[name] = (state.diag.endpoints[name] || 0) + 1;
      if (u.includes('getusercharacters') ||
          u.includes('getusercharacterdetails')) {
        state.diag.charSeen += 1;
      }
      const type = bodyTypeName(body);
      if (!state.diag.bodyTypes.includes(type)) state.diag.bodyTypes.push(type);
      renderDiag();
      (async () => {
        let raw = body;
        if (typeof Blob !== 'undefined' && body instanceof Blob) {
          raw = await body.text();
        } else if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) {
          raw = new TextDecoder().decode(body);
        } else if (typeof URLSearchParams !== 'undefined' &&
                   body instanceof URLSearchParams) {
          raw = Object.fromEntries(body.entries());
        } else if (typeof FormData !== 'undefined' && body instanceof FormData) {
          raw = {};
          for (const [k, v] of body.entries()) {
            if (typeof v === 'string') raw[k] = v;
          }
        }
        const added = mergeCandidates(
          state.candidates, collectIdentityCandidates(raw));
        state.diag.candidateFields =
          state.candidates.fieldNames.slice(0, 40);
        renderDiag();
        const exact = exactIdentityFromValue(raw);
        if (exact) noteCapturedIdentity(exact);
        // 等待期間其他 endpoint 帶來新候選值（如 nikke_area_id）：
        // 自動試新出現的未試組合，不再只等 exact（15:39 實測缺口）
        if (added > 0) scheduleCandidateAttempts();
      })().catch(() => {});
    } catch (e) { /* hook 失敗不影響頁面原請求 */ }
  }

  // 在一個 window（主頁或 popup）上掛 fetch / XHR / sendBeacon hook。
  // 回傳 restore 函式；同一文件只掛一次由呼叫端保證。
  function hookWindow(win) {
    const originalFetch = win.fetch;
    const XHR = win.XMLHttpRequest;
    const originalOpen = XHR && XHR.prototype.open;
    const originalSend = XHR && XHR.prototype.send;
    const originalBeacon = win.navigator && win.navigator.sendBeacon
      ? win.navigator.sendBeacon.bind(win.navigator) : null;

    if (typeof originalFetch === 'function') {
      win.fetch = function (input, init) {
        try {
          const url = typeof input === 'string' ? input : (input && input.url);
          const method = (init && init.method) ||
            (input && typeof input === 'object' && input.method) || 'GET';
          if (init && init.body != null) {
            inspectApiRequest(url, method, init.body);
          } else if (input && typeof input === 'object' &&
                     typeof input.clone === 'function') {
            input.clone().text()
              .then((t) => inspectApiRequest(url, method, t)).catch(() => {});
          } else {
            inspectApiRequest(url, method, null);
          }
        } catch (e) { /* 不影響原請求 */ }
        return originalFetch.apply(this, arguments);
      };
    }
    if (XHR) {
      XHR.prototype.open = function (method, url) {
        this.__gsbMethod = method;
        this.__gsbUrl = url;
        return originalOpen.apply(this, arguments);
      };
      XHR.prototype.send = function (body) {
        inspectApiRequest(this.__gsbUrl, this.__gsbMethod, body);
        return originalSend.apply(this, arguments);
      };
    }
    if (originalBeacon) {
      win.navigator.sendBeacon = function (url, data) {
        inspectApiRequest(url, 'POST', data);
        return originalBeacon(url, data);
      };
    }
    return function restoreWindowHooks() {
      try { if (typeof originalFetch === 'function') win.fetch = originalFetch; }
      catch (e) { /* 視窗已關閉 */ }
      try {
        if (XHR) {
          XHR.prototype.open = originalOpen;
          XHR.prototype.send = originalSend;
        }
      } catch (e) { /* 視窗已關閉 */ }
      try { if (originalBeacon) win.navigator.sendBeacon = originalBeacon; }
      catch (e) { /* 視窗已關閉 */ }
    };
  }

  // 一開始就掛 hook（舊版等嘗試失敗才掛，使用者期間的點擊全漏掉）。
  function installIdentityHook() {
    if (state.diag.hookInstalled) return;
    state.diag.hookInstalled = true;
    state.diag.hookEverInstalled = true;
    const restoreWindowHooks = hookWindow(window);
    state.restoreHooks = function restoreAndCancel() {
      restoreWindowHooks();
      state.diag.hookInstalled = false;
      const waiters = state.identityWaiters.splice(0);
      for (const resolve of waiters) resolve(null);
      const successWaiters = state.successWaiters.splice(0);
      for (const resolve of successWaiters) resolve(null);
    };
    renderDiag();
  }

  // 程式化觸發清單重抓（唯讀操作）：先點重新整理圖示（篩選列 III 右邊
  // 的循環箭頭），再切換篩選 I → ALL。2026-12-27 實測自動點擊=無：
  // 篩選列元素不是 button/btn/icon class，所以改掃全部元素、
  // 以精確文字與幾何位置找最小的可見元素。
  function visibleRect(el) {
    try {
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return null;
      const style = window.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return null;
      return r;
    } catch (e) { return null; }
  }

  function findByExactText(text) {
    let bestEl = null;
    let bestArea = Infinity;
    for (const el of document.querySelectorAll('body *')) {
      if (panel.contains(el)) continue;
      if ((el.textContent || '').trim() !== text) continue;
      const r = visibleRect(el);
      if (!r) continue;
      const area = r.width * r.height;
      if (area < bestArea) { bestArea = area; bestEl = el; }
    }
    return bestEl;
  }

  function findRefreshIcon() {
    // 1) aria/title/class 有 refresh 語意者（掃全部元素）
    for (const el of document.querySelectorAll('body *')) {
      if (panel.contains(el)) continue;
      const hint = ((el.getAttribute && (el.getAttribute('aria-label') || '')) +
        ' ' + (el.title || '') + ' ' +
        (typeof el.className === 'string' ? el.className : '')).toLowerCase();
      if (/refresh|reload|重新整理|刷新/.test(hint) && visibleRect(el)) return el;
    }
    // 2) 幾何：篩選列 ALL/III 同一列、III 右邊第一個含 svg/img 的小元素
    const allBtn = findByExactText('ALL');
    const iiiBtn = findByExactText('III');
    const anchor = iiiBtn || allBtn;
    if (!anchor) return null;
    const ar = visibleRect(anchor);
    if (!ar) return null;
    let bestEl = null;
    let bestScore = Infinity;
    for (const el of document.querySelectorAll('body *')) {
      if (panel.contains(el) || el === anchor) continue;
      if (!el.querySelector || !el.querySelector('svg, img')) continue;
      const r = visibleRect(el);
      if (!r || r.width > 80 || r.height > 80) continue;
      if (Math.abs((r.top + r.bottom) / 2 - (ar.top + ar.bottom) / 2) > 40) continue;
      if (r.left < ar.right - 4) continue;
      const score = (r.left - ar.right) + r.width * r.height / 1000;
      if (score < bestScore) { bestScore = score; bestEl = el; }
    }
    return bestEl;
  }

  function clickEl(el, label) {
    if (!el) {
      state.diag.autoClicks.push(label + '-not-found');
      renderDiag();
      return false;
    }
    try {
      for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
        el.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true }));
      }
      el.click();
      state.diag.autoClicks.push(label);
      renderDiag();
      return true;
    } catch (e) {
      state.diag.autoClicks.push(label + '-error');
      renderDiag();
      return false;
    }
  }

  // 自動點重新整理/篩選觸發頁面請求；新候選與 exact 都由引擎自動試，
  // 這裡只等成功（或逾時進等待階段，背景嘗試繼續）。
  async function autoTriggerRefetch() {
    if (clickEl(findRefreshIcon(), 'refresh')) {
      const hit = await waitForIdentitySuccess(3500);
      if (hit) return hit;
    }
    const btnI = findByExactText('I');
    const btnAll = findByExactText('ALL');
    if (btnI && btnAll && clickEl(btnI, 'filter-I')) {
      await sleep(800);
      clickEl(btnAll, 'filter-ALL');
      const hit = await waitForIdentitySuccess(3500);
      if (hit) return hit;
    } else if (!btnI || !btnAll) {
      state.diag.autoClicks.push('filter-not-found');
      renderDiag();
    }
    return state.identitySuccess;
  }

  // Popup 擷取 fallback：使用者按面板按鈕，handler 內同步
  // window.open 目前頁面網址 location.href 新視窗（使用者本來就在
  // 妮姬清單頁，開同網址觸發載入請求；不要硬寫清單路徑，舊路徑
  // 舊錯誤清單路徑 實測 404。自動開不在手勢內會被擋），
  // 再輪詢在 popup 文件上掛 hook，攔它載入時自己發出的
  // GetUserCharacters exact 身份（比照 Python 載入前監聽）與新候選。
  // 同源才存取得到 popup 文件；about:blank 過渡期與每次換文件都
  // 重試、每份文件只掛一次。擷取成功自動關 popup；逾時約 15 秒、
  // 被擋、被使用者關掉都可再按一次。唯讀：不改 popup 設定、不點
  // popup 裡的任何東西。
  function openPopupCaptureFromGesture() {
    if (state.cancelled || state.identitySuccess) return;
    if (state.popupWindow) {
      try { state.popupWindow.focus(); } catch (e) { /* 不強制聚焦 */ }
      return;
    }
    let popup = null;
    try {
      state.diag.popupTarget = location.pathname;
      popup = window.open(location.href, 'gsb-nikke-capture',
        'width=1100,height=800');
    } catch (e) { popup = null; }
    if (!popup) {
      state.diag.popup = 'blocked';
      state.popupBlockedHint = true;
      renderDiag();
      renderWaitingStatus();
      return;
    }
    state.popupBlockedHint = false;
    state.popupWindow = popup;
    state.diag.popup = 'opened';
    btnPopup.disabled = true;
    btnPopup.textContent = '新視窗擷取中…（不要關閉）';
    renderDiag();
    try { popup.focus(); } catch (e) { /* 不強制聚焦 */ }
    monitorPopupCapture(popup, 15000);
  }

  async function monitorPopupCapture(popup, timeoutMs) {
    const hookedDocs = new WeakSet();
    const deadline = Date.now() + (timeoutMs || 15000);
    try {
      while (Date.now() < deadline) {
        if (state.cancelled) {
          state.diag.popup = 'cancelled';
          return;
        }
        if (state.identitySuccess) {
          state.diag.popup = 'captured';
          return;
        }
        if (state.identityFatalError) {
          state.diag.popup = 'error';
          return;
        }
        let closed = false;
        try { closed = popup.closed; } catch (e) { closed = true; }
        if (closed) {
          state.diag.popup = 'closed';
          return;
        }
        try {
          const doc = popup.document;
          if (doc && !hookedDocs.has(doc)) {
            hookedDocs.add(doc);
            hookWindow(popup);
          }
        } catch (e) { /* 過渡期或跨源瞬間存取不到，下一輪再試 */ }
        await sleep(25);
      }
      state.diag.popup = state.identitySuccess ? 'captured' : 'timeout';
    } finally {
      try { if (!popup.closed) popup.close(); } catch (e) { /* 已關閉 */ }
      if (state.popupWindow === popup) state.popupWindow = null;
      btnPopup.disabled = false;
      btnPopup.textContent = '開新視窗擷取身份';
      renderDiag();
      renderWaitingStatus();
    }
  }

  async function fetchCharacters() {
    installIdentityHook();
    // 先試已存身份：成功直接抓，不走掃描/候選/popup；身份失效
    // 清快取退回完整擷取，新成功後由 notifyIdentitySuccess 覆寫。
    const cachedTry = await tryCachedIdentity(
      localStorage, apiPost, CHARACTERS_URL);
    if (cachedTry.hit) {
      state.triedPayloadKeys.add(
        identityPayloadKey(cachedTry.hit.identity));
      notifyIdentitySuccess(cachedTry.hit);
      return state.identitySuccess;
    }
    if (cachedTry.cached) {
      state.triedPayloadKeys.add(identityPayloadKey(cachedTry.cached));
      if (cachedTry.error) state.lastError = cachedTry.error;
      setStatus(cachedTry.cleared
        ? '已存身份失效，重新擷取身份中…'
        : '已存身份這次沒通，改走擷取流程…');
    }
    const scanned = await scanPageForIdentity();
    renderDiag();

    // 啟用嘗試引擎：exact/掃描完整身份優先，候選組合初始上限 24 組。
    // 之後 hook 收集到新候選或 exact 都會自動排程試（總上限 40 組），
    // 成功由 identitySuccess 解除各階段等待。
    state.attemptsEnabled = true;
    state.attemptLimit = MAX_IDENTITY_ATTEMPTS;
    if (state.capturedIdentity) {
      state.priorityPayloads.push(state.capturedIdentity);
    }
    if (isCompleteIdentity(scanned)) {
      state.priorityPayloads.push({
        intl_open_id: scanned.intl_open_id,
        nikke_area_id: scanned.nikke_area_id,
      });
    }
    await runCandidateAttempts();
    if (state.identitySuccess) return state.identitySuccess;
    if (state.identityFatalError) throw state.identityFatalError;
    if (state.cancelled) throw new Error('已取消。');

    // 放寬到總上限：初始嘗試期間或之後進來的新候選都試得到
    state.attemptLimit = MAX_TOTAL_IDENTITY_ATTEMPTS;
    scheduleCandidateAttempts(0);

    // 自動觸發頁面重抓清單，hook 收集新候選/exact 由引擎自動試
    setStatus('還沒取得玩家身份參數，正在自動觸發清單重新載入…');
    await autoTriggerRefetch();
    if (state.identitySuccess) return state.identitySuccess;
    if (state.identityFatalError) throw state.identityFatalError;
    if (state.cancelled) throw new Error('已取消。');

    // 等待階段：popup 按鈕（使用者手勢開窗）＋手動操作指示並行。
    // 期間新候選自動試、exact 自動試，成功自動繼續，不再限輪次。
    state.waitingForUser = true;
    showPopupButton();
    renderWaitingStatus();
    const hit = await waitForIdentitySuccess(0);
    state.waitingForUser = false;
    hidePopupButton();
    if (hit) return hit;
    if (state.identityFatalError) throw state.identityFatalError;
    throw new Error(state.cancelled ? '已取消等待。' :
      (state.lastError ? state.lastError.message : '無法取得玩家身份參數。'));
  }

  async function run() {
    if (!isSupportedLocation(location)) {
      setStatus('這個書籤要在 BlaBlaLink 的 Shifty Pad 妮姬清單頁使用喔。\n' +
        '目前頁面不對，未送出任何請求。點下面按鈕前往，登入後再按一次書籤。');
      showGotoLink('前往 Shifty Pad 網站');
      return;
    }
    const gate = isLoginOrCaptchaPage();
    if (gate === 'captcha') {
      setStatus('Shifty Pad 出現滑動拼圖／驗證，請先手動完成驗證，' +
        '回到妮姬清單後再執行一次。本程式不會破解驗證。');
      showGotoLink('前往 Shifty Pad 網站');
      return;
    }
    if (gate === 'login') {
      setStatus('尚未登入 BlaBlaLink。請先用 Email／密碼登入' +
        '（地區選 HK／MC／TW），進入 Shifty Pad 妮姬清單後再執行一次。');
      showGotoLink('前往 Shifty Pad 網站');
      return;
    }

    setProgress(1, 4);
    const { data, identity } = await fetchCharacters();
    const characters = data.characters;
    if (!Array.isArray(characters) || !characters.length) {
      throw new Error('GetUserCharacters 沒有回傳角色；' +
        '為避免錯誤清空資料，停止更新。請確認已登入且清單有角色。');
    }
    const nameCodes = characters
      .filter((c) => c && c.name_code != null)
      .map((c) => c.name_code);

    // 有對照不到的新角色時，試著用畫面清單補名稱映射（內嵌對照優先）。
    let nameMap = NAME_MAP;
    const hasUnknown = nameCodes.some((code) => !NAME_MAP[String(code)]);
    if (hasUnknown) {
      const visible = parseVisibleCharacters(document.body.innerText || '');
      const built = buildNameMapFromVisible(characters, visible);
      if (Object.keys(built).length) nameMap = { ...built, ...NAME_MAP };
    }

    setProgress(2, 4);
    setStatus('已取得 ' + nameCodes.length + ' 名角色，抓取詳細資料中…');
    await sleep(REQUEST_INTERVAL_MS);
    if (state.cancelled) throw new Error('已取消。');
    const data2 = await apiPost(DETAILS_URL,
      { ...identity, name_codes: nameCodes }, 'GetUserCharacterDetails');
    const details = data2.character_details;
    const effects = data2.state_effects || [];
    if (!Array.isArray(details)) {
      throw new Error('GetUserCharacterDetails 的 character_details 格式異常。');
    }

    setProgress(3, 4);
    const result = buildPack(characters, details, effects, nameMap);
    state.packTSV = toTSV([PACK_HEADERS, ...result.rows]);
    showUpdateArea();
    setProgress(4, 4);
    hideDiag();
    setStatus('抓取完成：角色 ' + result.rows.length + ' 名。');
    setWarnings(result.warnings);
    if (state.restoreHooks) state.restoreHooks();
  }

  run().catch((err) => {
    if (state.restoreHooks) state.restoreHooks();
    renderDiag();
    if (state.cancelled) return;
    setStatus('失敗：' + (err && err.message ? err.message : String(err)));
  });
})();
