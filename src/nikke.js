/*
 * NIKKE（BlaBlaLink Shifty Pad）同步書籤小程式
 * 由 GameSync_Share/nikke_sync.py 移植：唯讀抓取，不改任何設定。
 *
 * 使用方式：在已登入的 blablalink.com Shifty Pad 妮姬清單頁執行本程式，
 * 面板會抓取資料，之後按唯一的「複製全部」按鈕，把單包 TSV 貼到
 * 試算表「資料」分頁的 A1（含 1 列表頭，資料第 2 列起）。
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
 *      指示保留為備案。身份只留記憶體，不顯示、不儲存、不外傳。
 *      注意：重新整理頁面會清掉書籤程式與 hook，請用站內切換頁面觸發。
 */
(() => {
  'use strict';
  // 版本號：與 build.mjs VERSION 一致（build 會檢查），面板標題顯示；
  // 熱更新版載入的即此檔，看到的版本就是實際跑的版本。
  const GSB_VERSION = 'v2026.12.28-1p';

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

  // 單包表頭（24 欄，貼到「資料」分頁 A1）。詞條欄依部位
  // （頭盔／胸甲／護臂／鞋子）× option1–3 原始槽位順序排列。
  const PACK_HEADERS = [
    '角色', '戰力', '突破', '收藏品',
    '頭盔', '胸甲', '護臂', '鞋子',
    '技能1', '技能2', '爆裂技能', '造型編號',
    ...PARTS.flatMap(([, part]) => [1, 2, 3].map((n) => part + '詞條' + n)),
  ];

  // name_code -> 中文名，來自 data/nikke_names.json（193 筆，
  // 已排除「_說明」與範例列），以 "code:名稱|code:名稱" 緊湊內嵌。
  const NAME_MAP_COMPACT = '5185:瑪麗安：女王|5129:拉毗：小紅帽|5066:海倫|5172:敏特|5145:桃樂絲：機緣巧遇|5170:尼恩：透視之眼|5105:紅蓮：暗影|5156:莉貝雷利奧|5135:布蕾德|5088:茨瓦伊|1021:牡丹|5161:白雪公主：重型武裝|5007:普麗瓦蒂|5175:灰姑娘：琉璃波光|5004:愛麗絲|5101:小紅帽|5099:娜嘉|5081:托比|5131:安克：天真的女僕|5169:阿妮斯：超級巨星|5065:皇冠|5011:麗塔|5138:米哈拉：羈絆鎖鏈|5124:灰姑娘|5137:小美人魚|5024:德雷克|5113:索達：閃亮兔女郎|5155:娜由塔|5130:馬斯特：浪漫的女僕|5008:布蘭兒|5043:諾雅|5049:露姬|5097:阿妮斯：閃耀夏日|5077:愛因|5173:普莉卡|5143:蕾雯|5189:布蕾德：聖誕蛋糕|5100:蒂亞|5163:薇爾維特|5176:瑪律恰那：海洋進修|5151:愛德：特務兔女郎|5182:吉爾提：神力兔女郎|5186:紅蓮：弒神|5021:桑迪|5017:米蘭達|5121:坎西：逃生女王|5110:D：殺手妻子|5152:艾達|5126:芙羅拉|1010:拉普拉斯|5122:潘托姆|5045:羅珊娜|5075:沃綸姆|5139:莫莉|5003:艾可希雅|5010:普琳瑪|5098:海倫：海藍寶石|5159:迪塞爾：冬日甜心|5125:格拉維|5009:諾亞爾|5106:普麗瓦蒂：不友善的女僕|5187:長髮公主：聖域|5012:白雪公主|5180:雪子|1022:毒蛇|5016:波莉|5002:舒格|5014:尤莉亞|5040:長髮公主|5127:梅登：冰玫瑰|5136:克勞斯特|5079:馬斯特|5142:伊芙|5033:魯德米拉|5154:德爾塔：怪盜忍者|5036:朵拉|5051:索達|5025:克拉烏|5018:布麗德|5167:阿爾卡娜：命運伴侶|5179:QUEEN（真）|5001:麥斯威爾|5048:瑪律恰那|5032:梅登|5034:露菲|5112:特羅尼|5070:阿莉亞|5102:白雪公主：純真年代|5030:艾德米|5055:吉爾提|5094:2B|5150:米爾克：花漾兔女郎|1012:櫻花|5174:方舟黑色遊俠|5006:尤妮|5168:白鶴|5149:銀華：戰術升級|5041:紅蓮|5054:諾伊斯|5074:餅乾|5144:索拉|5027:佩珀|5107:艾瑪：戰術升級|5147:伊萊格|3004:魯瑪妮|5020:迪塞爾|5117:櫻花：夏日綻放|1019:瑪娜|5153:吉兒|5095:A2|5146:伊萊格：BOOM與驚嚇|5164:千束|5082:基里|5134:特蕾娜|5023:銀華|5005:艾瑪|5162:蕾貝兒|1020:貝伊|5111:豺狼|5038:艾菲涅爾|5068:尼羅|5019:索林|5085:阿爾卡娜|5140:安妮：奇蹟仙女|5160:布麗德：靜默軌道|5078:坎西|5029:尤爾夏|5165:瀧奈|5114:愛麗絲：仙境兔女郎|5061:桃樂絲|5059:露菲：冬日購物狂|5087:森|5157:鐘鳴|5037:諾薇兒|5013:伊莎貝爾|5123:長髮公主：純潔恩典|5028:米爾克|5115:克雷伊|5042:哈蘭|5056:尼希利斯塔|5044:神罰|5069:萊伊|5039:富克旺|5128:吉蘿婷：寒冬殺手|5141:K|5031:吉蘿婷|5046:愛德|5092:萊昂納|5171:阿維斯塔|5071:尼恩：藍色海洋|5116:羅珊娜：高雅海洋|5035:楊|5026:梅里|5064:梅里：海灣女神|5158:索林：霜雪車票|5148:貝斯蒂：戰術升級|5177:拉普拉斯：究極英雄|5183:森：疾速兔女郎|5103:魯德米拉：冬日之主|5015:西格娜|5104:米卡：雪地夥伴|5022:貝斯蒂|5050:可可|1007:E.H.|5166:D|5184:貝洛塔：南瓜女巫|5190:基里：眼花魯道夫|5053:吉洛|3006:米哈拉|3018:胡桃|3017:克蕾兒|5096:帕斯卡|3016:百合|3009:N102|3011:尼夫|3003:德爾塔|3007:貝洛塔|3008:米卡|3002:尼恩|3001:拉毗|5063:安克|3005:阿妮斯|3010:艾瑟兒|3019:埃癸斯|1013:士兵E.G.|1016:產品12|1023:iDoll太陽|1024:產品23|1017:iDoll花|1014:士兵F.A.|1018:iDoll海|1025:士兵O.W.|1015:產品08';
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


  // 一鍵傳到網站（postMessage，v-22 MMBL 式真連結）：面板連結
  // 使用者點開小工具，等網站回 gsb-ready 後送單包 TSV（與複製
  // 全部逐字相同），等 gsb-ack 確認。只接受該 origin、game 相符
  // 的訊息並鎖定第一個 ready 來源；數據只在兩視窗之間傳，不上傳
  // 伺服器。逾時退回備援傳輸（網址/複製）或複製貼表。
  const TRANSFER_GAME = 'nikke';
  const TRANSFER_ORIGIN = 'https://hot-ice-cream.github.io';
  const TRANSFER_URL = 'https://hot-ice-cream.github.io/NikkeListPublic/#gsb-transfer';
  const TRANSFER_TIMEOUT_MS = 60000;
  // 唯一具名分頁：_blank 在現代 Chrome 隱含 noopener（opener=null、
  // 網站 ready 送不回）；固定具名 target 又會重用舊分頁。每次點擊
  // 用 gsb<game><timestamp> 全新名字：不重用、opener 保留。
  function uniqueTransferTarget() { return 'gsb' + TRANSFER_GAME + Date.now(); }

  // 備援傳輸：網址帶壓縮資料同分頁跳轉（見下），不支援/太長
  // 退回複製貼上。v-22 起主流程改真連結 postMessage（手機桌面
  // 統一），此路徑只作面板次要備援。
  const MOBILE_TRANSFER_URL = TRANSFER_URL.replace('#gsb-transfer', '#gsb-paste');
  function isMobileDevice(info) {
    const d = info || {
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : '',
      maxTouchPoints: typeof navigator !== 'undefined' ? navigator.maxTouchPoints : 0,
      innerWidth: typeof window !== 'undefined' ? window.innerWidth : 0,
      coarsePointer: typeof window !== 'undefined' && window.matchMedia
        ? window.matchMedia('(pointer: coarse)').matches : false,
    };
    const ua = String(d.userAgent || '');
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(ua)) return true;
    // iPad Safari 桌面模式 UA 像 Mac，靠觸控點分辨。
    if (/Macintosh/i.test(ua) && (d.maxTouchPoints || 0) > 1) return true;
    return (d.innerWidth || 0) > 0 && d.innerWidth <= 820
      && ((d.maxTouchPoints || 0) > 0 || !!d.coarsePointer);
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
  // <a 唯一具名 target>（無 noopener/noreferrer），
  // 使用者點連結開小工具新分頁、opener 保留；點擊 handler 先
  // 註冊 message 監聽（不 preventDefault），網站載入後以
  // window.opener.postMessage 回 gsb-ready，書籤收到才把單包
  // TSV 送給 event.source，等 gsb-ack。手機桌面統一此流程為主；
  // 網址帶資料（startMobileTransfer）與複製全部留備援。
  var activeTransferCleanup = null;
  function startTransfer(tsv, onStatus, env) {
    env = env || {};
    var addListener = env.addEventListener || function (t, f) { window.addEventListener(t, f); };
    var removeListener = env.removeEventListener || function (t, f) { window.removeEventListener(t, f); };
    var setTimer = env.setTimeout || setTimeout;
    var clearTimer = env.clearTimeout || clearTimeout;
    var now = env.now || function () { return new Date(); };
    if (activeTransferCleanup) activeTransferCleanup();
    var sent = false;
    var done = false;
    var timer = null;
    var peer = null;
    let expectedPeer = null;
    let pollTimer = null;
    function cleanup() {
      removeListener('message', onMessage);
      if (timer !== null) clearTimer(timer);
      if (pollTimer !== null && env.clearInterval) env.clearInterval(pollTimer);
      if (activeTransferCleanup === cleanup) activeTransferCleanup = null;
    }
    function finish(message) {
      if (done) return;
      done = true;
      cleanup();
      onStatus(message);
    }
    function onMessage(event) {
      if (!event || event.origin !== TRANSFER_ORIGIN || !event.source ||
          typeof event.source.postMessage !== 'function' || !event.data ||
          (event.data.game && event.data.game !== TRANSFER_GAME)) return;
      if (expectedPeer && event.source !== expectedPeer) return;
      if (peer && event.source !== peer) return;
      if (event.data.type === 'gsb-ready' && !sent) {
        peer = event.source;
        sent = true;
        peer.postMessage({
          type: 'gsb-data', game: TRANSFER_GAME, version: 1,
          format: 'single', tsv: tsv, sentAt: now().toISOString()
        }, TRANSFER_ORIGIN);
        onStatus('數據已送出，等待網站確認…');
      } else if (event.data.type === 'gsb-ack' && peer) {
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
      finish('傳輸未完成（逾時），請改用下方「備援傳輸（網址/複製）」' +
        '或「複製全部」貼試算表。');
    }, TRANSFER_TIMEOUT_MS);
    onStatus('等待網站準備好…（新分頁開啟後會自動傳送）');
    // 桌面分流（v-24/v-25）：env.openWindow 時在點擊手勢內同步
    // window.open 唯一具名新分頁（_blank 隱含 noopener 會斷 opener，
    // 固定具名 target 會重用舊分頁；唯一名兩者都避開）。
    if (env.openWindow) {
      var popup = null;
      try { popup = env.openWindow(TRANSFER_URL); } catch (e) { popup = null; }
      if (!popup) {
        finish('新分頁被擋下了，請允許彈出視窗後再按一次，或改用下方' +
          '「備援傳輸（網址/複製）」或「複製全部」貼試算表。');
        return false;
      }
      expectedPeer = popup;
      if (env.setInterval) {
        pollTimer = env.setInterval(function () {
          if (popup.closed && !done) {
            finish('小工具視窗已關閉，傳輸未完成，請再按一次「傳到網站看」。');
          }
        }, 500);
      }
    }
    return true;
  }


  // 個人版直接傳試算表（v2026.12.28-1p）：共用妮姬陣容回寫同一支
  // Apps Script 與同一組密碼，新增 action:'nikkeData' 分支寫「資料」
  // 分頁，陣容回寫流程不動。公開版不顯示此按鈕：個人書籤載入器先設
  // localStorage 旗標才啟用；公開 src 不寫死個人 Web App URL 或密碼，
  // URL 由使用者第一次輸入後存 localStorage（blablalink origin），
  // 密碼每次由面板表單輸入（Chrome 密碼管理員可記住），不存 localStorage。
  const SHEET_RELAY_ACTION = 'nikkeData';
  const SHEET_RELAY_ENABLED_KEY = 'gsbNikkeSheetRelayEnabled';
  const SHEET_RELAY_URL_KEY = 'gsbNikkeSheetRelayUrl';
  function sheetRelayEnabled(env) {
    env = env || {};
    if (env.enabled === false) return false;
    return true; // 個人版預設開啟直接傳試算表
    try {
      const storage = env.localStorage ||
        (typeof localStorage !== 'undefined' ? localStorage : null);
      return !!storage && storage.getItem(SHEET_RELAY_ENABLED_KEY) === '1';
    } catch (e) { return false; }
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
      return { ok: false, error: '密碼不對（與陣容回寫同一組密碼）' };
    }
    try {
      const data = JSON.parse(body);
      if (data && data.ok) {
        return { ok: true, rows: data.rows || 0, characters: data.characters || 0 };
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
        sentAt: new Date().toISOString(),
      }),
    }).then(function (res) { return res.text(); })
      .then(parseSheetRelayResponse)
      .catch(function () {
        return { ok: false, unknown: true,
          error: '送出後讀不到回應，資料可能已寫入。請開試算表「資料」分頁確認，不要急著重送；若沒寫入，檢查網路與部署權限後再試。' };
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
    TRANSFER_GAME, TRANSFER_ORIGIN, TRANSFER_URL,
    TRANSFER_TIMEOUT_MS, uniqueTransferTarget, startTransfer,
    SHEET_RELAY_ACTION, SHEET_RELAY_ENABLED_KEY, SHEET_RELAY_URL_KEY,
    sheetRelayEnabled, validateSheetRelayUrl, parseSheetRelayResponse,
    sendSheetData,
    MOBILE_TRANSFER_URL, MOBILE_DATA_MAX_URL_LENGTH, encodeGsbData,
    decodeGsbData, buildMobileDataUrl, isMobileDevice, startMobileTransfer,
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
    'position:fixed', 'top:16px', 'right:16px', 'z-index:2147483647',
    'width:min(92vw,420px)', 'max-height:88vh', 'overflow:auto',
    'background:#1f2430', 'color:#f2f4f8', 'border:1px solid #4a5468',
    'border-radius:12px', 'padding:16px', 'font:14px/1.6 system-ui,sans-serif',
    'box-shadow:0 8px 32px rgba(0,0,0,.45)',
  ].join(';');
  panel.innerHTML =
    // Header flex：標題可縮可換行，關閉鈕（只留 ✕）固定不被壓，
    // 避免標題與關閉鈕重疊（手機窄寬亦然）。
    '<div style="display:flex;justify-content:space-between;align-items:flex-start;gap:8px">' +
    '<strong style="flex:1 1 auto;min-width:0;font-size:16px;overflow-wrap:anywhere">妮姬同步（BlaBlaLink）' + GSB_VERSION + '</strong>' +
    '<button id="gsb-close" style="flex:0 0 auto;white-space:nowrap;background:none;border:none;color:#f2f4f8;' +
    'font-size:18px;line-height:1.2;padding:2px 4px;cursor:pointer" aria-label="關閉" title="關閉">✕</button></div>' +
    '<div id="gsb-status" style="margin:10px 0;white-space:pre-wrap">準備中…</div>' +
    '<div id="gsb-goto" style="margin:8px 0"></div>' +
    '<div id="gsb-popup-action" style="margin:8px 0;display:none">' +
    '<button id="gsb-popup-btn">開新視窗擷取身份</button>' +
    '<div style="margin-top:6px;color:#c6cdd9;font-size:13px">' +
    '會開一個新的妮姬清單視窗，請不要關閉它，擷取到會自動關閉並繼續。' +
    '</div></div>' +
    // 複製區（按鈕＋貼上說明）預設隱藏：錯誤頁面／未登入／抓取中
    // 都不顯示，抓取成功才由 showCopyArea() 顯示（2026-12-27 使用者定）。
    '<div id="gsb-copy-area" style="display:none">' +
    '<div style="display:flex;gap:8px;flex-wrap:wrap">' +
    '<button id="gsb-copy-all" disabled>複製全部</button>' +
    // MMBL 式真連結：真實 <a 唯一具名 target>、無 noopener，
    // 使用者點開小工具保留 opener；成功前 aria-disabled＋不可點。
    '<a id="gsb-transfer" href="' + TRANSFER_URL + '" target="' + uniqueTransferTarget() + '" ' +
    'aria-disabled="true">傳到網站看</a>' +
    '<button id="gsb-transfer-fallback" disabled>備援傳輸（網址/複製）</button>' +
    // 個人版直接傳試算表：預設隱藏，個人書籤設旗標才顯示（公開版不變）。
    '<button id="gsb-sheet-relay" disabled style="display:none">直接傳到試算表</button></div>' +
    '<form id="gsb-sheet-form" style="display:none;margin-top:10px">' +
    '<label style="display:block;font-size:13px;color:#c6cdd9">Apps Script Web App URL' +
    '<input id="gsb-sheet-url" type="url" autocomplete="url" ' +
    'placeholder="https://script.google.com/macros/s/…/exec" ' +
    'style="width:100%;box-sizing:border-box;margin-top:4px;padding:10px;border-radius:8px;' +
    'border:1px solid #4a5468;background:#141a26;color:#f2f4f8"></label>' +
    '<input type="text" name="username" autocomplete="username" value="nikke-sheet" ' +
    'style="display:none" aria-hidden="true" tabindex="-1">' +
    '<label style="display:block;font-size:13px;color:#c6cdd9;margin-top:8px">密碼（與陣容回寫同一組）' +
    '<input id="gsb-sheet-password" name="password" type="password" ' +
    'autocomplete="current-password" ' +
    'style="width:100%;box-sizing:border-box;margin-top:4px;padding:10px;border-radius:8px;' +
    'border:1px solid #4a5468;background:#141a26;color:#f2f4f8"></label>' +
    '<button id="gsb-sheet-submit" type="submit" ' +
    'style="margin-top:10px;background:#7c3aed;color:#fff;border:none;border-radius:8px;' +
    'padding:12px;cursor:pointer;font-size:14px;font-weight:700">送出到「資料」分頁</button>' +
    '<div style="margin-top:6px;color:#c6cdd9;font-size:13px">' +
    '會清空「資料」分頁舊內容後整包寫入，「陣容」分頁不動。' +
    'URL 只存在這台裝置的瀏覽器，密碼不保存（可讓 Chrome 記住）。</div></form>' +
    '<div id="gsb-copy-hint" style="margin-top:10px;color:#c6cdd9;font-size:13px">' +
    '按「傳到網站看」直接把數據傳到公開小工具看，不經試算表；' +
    '或複製後貼到試算表「資料」分頁的 <b>A1</b>（含表頭）。' +
    '單包 A:X 共 24 欄，一名角色一列，含戰力／突破／收藏品／裝備／' +
    '技能／造型編號與 12 欄詞條。本程式只讀取資料，不會更改任何設定。</div></div>' +
    '<div id="gsb-warnings" style="margin-top:10px;color:#ffd479;' +
    'font-size:13px;white-space:pre-wrap"></div>' +
    '<div id="gsb-diag" style="margin-top:10px;color:#8b94a7;' +
    'font-size:12px;white-space:pre-wrap;word-break:break-all"></div>';
  document.body.appendChild(panel);

  const statusEl = panel.querySelector('#gsb-status');
  const warningsEl = panel.querySelector('#gsb-warnings');
  const btnCopyAll = panel.querySelector('#gsb-copy-all');
  const btnTransfer = panel.querySelector('#gsb-transfer');
  const btnTransferFallback = panel.querySelector('#gsb-transfer-fallback');
  const btnSheetRelay = panel.querySelector('#gsb-sheet-relay');
  const sheetForm = panel.querySelector('#gsb-sheet-form');
  const sheetUrlInput = panel.querySelector('#gsb-sheet-url');
  const sheetPasswordInput = panel.querySelector('#gsb-sheet-password');
  const copyAreaEl = panel.querySelector('#gsb-copy-area');
  const popupActionEl = panel.querySelector('#gsb-popup-action');
  const btnPopup = panel.querySelector('#gsb-popup-btn');
  btnPopup.style.cssText = 'background:#3b82f6;color:#fff;border:none;' +
    'border-radius:8px;padding:12px;cursor:pointer;font-size:14px';
  // popup 必須在使用者點擊的 handler 內同步 window.open，
  // await 之後才開會被瀏覽器擋（2026-12-27 15:39 實測 blocked）。
  btnPopup.addEventListener('click', () => {
    openPopupCaptureFromGesture();
  });
  btnCopyAll.style.cssText = 'background:#3b82f6;color:#fff;border:none;' +
    'border-radius:8px;padding:12px;cursor:pointer;font-size:14px';
  btnTransfer.style.cssText = 'display:inline-block;background:#177245;color:#fff;' +
    'border-radius:8px;padding:12px;cursor:pointer;font-size:14px;font-weight:700;' +
    'text-decoration:none;text-align:center;pointer-events:none;opacity:.55';
  btnTransferFallback.style.cssText = 'background:#2a3242;color:#c6cdd9;border:1px solid #4a5468;' +
    'border-radius:8px;padding:12px;cursor:pointer;font-size:13px';
  btnSheetRelay.style.cssText = 'background:#7c3aed;color:#fff;border:none;' +
    'border-radius:8px;padding:12px;cursor:pointer;font-size:14px;font-weight:700';
  if (sheetRelayEnabled()) {
    btnSheetRelay.style.display = '';
    try { sheetUrlInput.value = localStorage.getItem(SHEET_RELAY_URL_KEY) || ''; }
    catch (e) { /* localStorage 不可用時每次手填 */ }
  }
  btnSheetRelay.addEventListener('click', () => {
    sheetForm.style.display = sheetForm.style.display === 'none' ? '' : 'none';
    if (sheetForm.style.display === '') {
      (sheetUrlInput.value ? sheetPasswordInput : sheetUrlInput).focus();
    }
  });
  sheetForm.addEventListener('submit', (event) => {
    event.preventDefault();
    const url = validateSheetRelayUrl(sheetUrlInput.value);
    if (!url) {
      setStatus('Web App URL 格式不對，應為 https://script.google.com/macros/s/…/exec');
      sheetUrlInput.focus();
      return;
    }
    if (!sheetPasswordInput.value) {
      setStatus('請輸入密碼（與陣容回寫同一組）。');
      sheetPasswordInput.focus();
      return;
    }
    try { localStorage.setItem(SHEET_RELAY_URL_KEY, url); } catch (e) { /* 略 */ }
    const submitBtn = panel.querySelector('#gsb-sheet-submit');
    submitBtn.disabled = true;
    setStatus('直接傳到試算表中…');
    sendSheetData(state.packTSV, sheetPasswordInput.value, url,
      { fetch: nativeFetch }).then((result) => {
      submitBtn.disabled = false;
      if (result.ok) {
        setStatus('已直接傳到試算表 ✓ 「資料」分頁寫入 ' + result.rows +
          ' 列（含表頭，角色 ' + result.characters + ' 名），「陣容」分頁未動。');
        sheetForm.style.display = 'none';
      } else {
        setStatus('直接傳試算表失敗：' + result.error);
      }
    });
  });
  // 傳到網站看（MMBL 式真連結）：點擊先註冊監聽（不
  // preventDefault），網站 ready 後才傳 TSV；手機桌面統一。
  // tsv 與複製全部同一份 state.packTSV。
  btnTransfer.addEventListener('click', (event) => {
    if (btnTransfer.getAttribute('aria-disabled') === 'true') {
      event.preventDefault();
      return;
    }
    if (!isMobileDevice()) {
      event.preventDefault();
      startTransfer(state.packTSV, (message) => setStatus(message), {
        openWindow: (u) => window.open(u, uniqueTransferTarget()),
        setInterval: (f, ms) => window.setInterval(f, ms),
        clearInterval: (id) => window.clearInterval(id),
      });
    } else {
      btnTransfer.target = uniqueTransferTarget();
      startTransfer(state.packTSV, (message) => setStatus(message));
    }
  });
  // 備援傳輸：網址帶資料同分頁跳轉，不支援/太長退回複製貼上。
  btnTransferFallback.addEventListener('click', () => {
    startMobileTransfer(state.packTSV, (message) => setStatus(message),
      { copyText: copyTextForMobile });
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
  // 抓取成功才顯示複製按鈕＋貼上說明；錯誤頁面／未登入維持隱藏。
  function showCopyArea() {
    copyAreaEl.style.display = '';
    btnCopyAll.disabled = false;
    btnTransfer.removeAttribute('aria-disabled');
    btnTransfer.style.pointerEvents = '';
    btnTransfer.style.opacity = '';
    btnTransferFallback.disabled = false;
    btnSheetRelay.disabled = false;
  }
  function hideCopyArea() { copyAreaEl.style.display = 'none'; }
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
    hideCopyArea();
    const box = panel.querySelector('#gsb-goto');
    box.innerHTML = '';
    const a = document.createElement('a');
    a.href = SHIFTY_PAD_HOME_URL;
    a.textContent = label || '前往 Shifty Pad 網站';
    a.style.cssText = 'display:inline-block;background:#3b82f6;color:#fff;' +
      'text-decoration:none;border-radius:8px;padding:12px 14px;font-weight:700';
    box.appendChild(a);
    const hint = document.createElement('div');
    hint.style.cssText = 'margin-top:6px;color:#c6cdd9;font-size:13px';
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

  async function copyText(text, label, quiet) {
    try {
      await navigator.clipboard.writeText(text);
      if (!quiet) setStatus(label + '已複製，請貼到試算表「資料」分頁的 A1。');
      return true;
    } catch (e) { /* 改用 fallback */ }
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.cssText = 'position:fixed;opacity:0';
    document.body.appendChild(textarea);
    textarea.select();
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    textarea.remove();
    if (!quiet) {
      setStatus(ok
        ? label + '已複製，請貼到試算表「資料」分頁的 A1。'
        : label + '複製失敗，請確認瀏覽器允許剪貼簿權限後再試一次。');
    }
    return ok;
  }
  // 手機先同步複製（execCommand 在點擊手勢內），成功後立刻開新分頁
  // 才不會被彈出視窗攔截；同步失敗才退回 Clipboard API。
  function copyTextSync(text) {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', '');
    textarea.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
    document.body.appendChild(textarea);
    textarea.focus();
    textarea.select();
    try { textarea.setSelectionRange(0, text.length); } catch (e) { /* 部分瀏覽器不支援 */ }
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    textarea.remove();
    return ok;
  }
  async function copyTextForMobile(text) {
    if (copyTextSync(text)) return true;
    return copyText(text, '全部資料', true);
  }
  btnCopyAll.addEventListener('click', () => copyText(state.packTSV, '全部資料'));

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

    const result = buildPack(characters, details, effects, nameMap);
    state.packTSV = toTSV([PACK_HEADERS, ...result.rows]);
    showCopyArea();
    setStatus('完成：API 角色 ' + nameCodes.length + ' 名，已產生 ' +
      result.rows.length + ' 列。\n' +
      '按「傳到網站看」直接看，或按「複製全部」貼到試算表「資料」分頁的 A1。');
    setWarnings(result.warnings);
    if (state.restoreHooks) state.restoreHooks();
    renderDiag();
  }

  run().catch((err) => {
    if (state.restoreHooks) state.restoreHooks();
    renderDiag();
    if (state.cancelled) return;
    setStatus('失敗：' + (err && err.message ? err.message : String(err)));
  });
})();
