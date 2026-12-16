// Understands the owner's everyday QQ messages about stocks with plain rules
// and the list of A-share names; no language model is involved. Everything here
// is pure: the caller loads names and quotes, applies the result and replies.
import { findStockMentions, normalizeText } from './stocknames.mjs';

// How long a question such as "成本多少？" waits for a bare answer like "1500".
export const PENDING_TTL_MS = 10 * 60 * 1000;

export function cleanMessage(raw) {
  return String(raw ?? '')
    .replace(/\[CQ:[^\]]*\]/g, ' ')
    .replace(/^(?:\s*@\S+)+/, ' ')
    .replace(/^\s*[/／]/, '')
    .trim();
}

const CN_DIGITS = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

// 五百 -> 500, 两千 -> 2000, 一千五 -> 1500, 三万 -> 30000, 十 -> 10.
export function chineseNumber(text) {
  let total = 0;
  let section = 0;
  let digit = 0;
  let lastUnit = 0;
  for (const ch of String(text)) {
    if (ch in CN_DIGITS) {
      digit = CN_DIGITS[ch];
    } else if (ch === '万') {
      total += (section + digit) * 10000;
      section = 0;
      digit = 0;
      lastUnit = 10000;
    } else if (ch in CN_UNITS) {
      section += (digit || 1) * CN_UNITS[ch];
      digit = 0;
      lastUnit = CN_UNITS[ch];
    } else {
      return null;
    }
  }
  // A trailing digit after a unit is shorthand for the next unit down.
  const tail = digit && lastUnit >= 10 ? digit * (lastUnit / 10) : digit;
  return total + section + tail;
}

// Quantity and price in what is left of a message once the stock names are
// removed. Quantities need 股 or 手; a price needs a word such as 成本 or 元,
// or the bare-number answer to a question handled in fillPending.
export function extractNumbers(text) {
  let rest = String(text).replace(/([零〇一二两三四五六七八九十百千万]+)(?=\s*(?:股|手))/g, (m) => {
    const n = chineseNumber(m);
    return n == null ? m : String(n);
  });
  let quantity = null;
  rest = rest.replace(/(\d+(?:\.\d+)?)\s*(万)?\s*(股|手)/, (m, n, wan, unit) => {
    let v = Number(n) * (wan ? 10000 : 1) * (unit === '手' ? 100 : 1);
    quantity = Number.isFinite(v) ? Math.round(v) : null;
    return ' ';
  });
  if (quantity == null) {
    // "持仓数量 800", "持仓改成800": a bare whole number right after the word.
    rest = rest.replace(
      /(持仓数量|持股数量|持仓|持股|数量)\s*(?:是|为|改成|改为|调成|变成)?\s*(\d+)(?![\d.]|\s*(?:元|块))/,
      (m, word, n) => {
        quantity = Number(n);
        return ` ${word} `;
      }
    );
  }
  let cost = null;
  let costWord = false;
  // [pattern, names the cost explicitly]; verbs after a price stay in the text.
  const pricePatterns = [
    [/(?:成本价?|均价|买入价)\s*(?:是|为|在|改成|改为|改到|调成|调到|变成|算)?\s*(\d+(?:\.\d+)?)/, true],
    [/(?:成交价|买价|单价|价格|价位)\s*(?:是|为|在)?\s*(\d+(?:\.\d+)?)/, false],
    [/(\d+(?:\.\d+)?)\s*(?:元|块)(?:钱)?(?:\s*(?:一股|每股|\/股))?/, false],
    [/[在以@]\s*(\d+(?:\.\d+)?)\s*(?:的价格|附近|左右|位置)?(?=\s*(?:买|卖|入|进|成交|建仓|加仓|补仓))/, false],
    [/(\d+(?:\.\d+)?)\s*(?=买的|买入的|进的|入的)/, false],
    [/(\d+(?:\.\d+)?)\s*(?:的)?成本/, true],
  ];
  for (const [re, explicit] of pricePatterns) {
    const m = rest.match(re);
    if (m) {
      cost = Number(m[1]);
      costWord = explicit;
      rest = rest.replace(m[0], ' ');
      break;
    }
  }
  // "买了2手 1490": a lone number after a buy is its price.
  if (cost == null && quantity != null && /买|加仓|补仓|建仓|上车/.test(rest)) {
    const m = rest.match(/(?<![\d.])(\d+(?:\.\d+)?)(?![\d.])/);
    if (m) {
      cost = Number(m[1]);
      rest = rest.replace(m[0], ' ');
    }
  }
  return { quantity, cost, costWord, rest };
}

const ADVICE_QUESTION =
  /(?:值得|该不该|要不要|应不应该|应该|可不可以|可以|能不能|还能|能|适合|建议|敢)(?:再)?(?:关注|买|卖|入|上车|加仓|减仓|持有|拿|抄底|补仓|追|出)/;
const INFO =
  /怎么样|咋样|如何|怎么看|怎么了|咋了|咋回事|什么情况|啥情况|情况|走势|行情|消息|资讯|新闻|公告|分析|看看|看下|看一下|瞧瞧|多少钱|什么价|啥价|现价|股价|价格|涨|跌|[?？]|[吗么呢]$/;
const UNWATCH =
  /取消(?:关注|自选|盯)|取关|不再(?:关注|盯|看)|(?<!要)不(?:用|要|想|必|需要)(?:再)?(?:关注|盯|看)|别(?:再)?(?:关注|盯|看)|移出|移除|删除|删掉|删了|去掉|拿掉|踢掉|踢了/;
const SELL_ALL = /清仓|全(?:部)?(?:卖|抛|出)|卖光|抛光|都卖|割了|清掉/;
const SELL = /卖(?:了|出|掉)|减仓|减持|减少持仓|减了|抛(?:了|出|掉)|出了|止损了|止盈了/;
const BUY = /买(?:了|入|进)|加仓|增持|增加持仓|添加持仓|加持仓|建仓|补仓|上车|入了|抄底了|又买|加了/;
const COST_WORD = /成本|均价|买入价/;
const QTY_STATE = /持仓|持股|仓位|现在|目前|还有|还剩|剩下|一共|总共|共有/;
const HOLD = /持有|持仓|拿着|我有|手里有/;
const WATCH = /关注|自选|盯|留意|跟踪|看着点|加入|加到|加进/;
const HELP = /^(?:(?:股票|盯盘|炒股|看盘)(?:助手)?(?:帮助|怎么用|能做什么|会什么|说明)|(?:股票|盯盘)?(?:帮助|help)|指令帮助|指令列表|指令|命令)[?？]?$/i;
const LIST_HOLDINGS = /^(?:(?:请|麻烦)?(?:帮我)?(?:查|查询|看|看看|看下|查看|查查|查下)?(?:一下)?(?:我)?(?:现在|目前|当前|最新)?(?:的)?(?:持仓|仓位)(?:情况|列表|明细|数量|多少|几只|有哪些|有什么|有啥|怎么样|咋样|呢)?(?:股票?)?[?？]?$)|^我(?:现在|目前|当前|最新)?(?:都|还)?(?:持有|拿着|有)(?:哪些|什么|啥|多少|几只)(?:股票?)?(?:呢)?[?？]?$/;
const LIST_WATCH = /^(?:我的|看看|看下|查查|查看)?(?:关注|自选|盯)(?:列表|的股票?|股|了哪些|哪些)?[?？]?$|^我(?:都|现在)?(?:关注|盯)(?:了|着)(?:哪些|什么|啥)(?:股票?)?[?？]?$/;
const CANCEL = /^(?:算了|不用了|取消|没事了?|不记了|先不记)$/;

// The action a message asks for, or null for a plain question about a stock.
export function detectAction(rest, { quantity = null, cost = null, costWord = false } = {}) {
  if (ADVICE_QUESTION.test(rest)) return null;
  if (UNWATCH.test(rest)) return 'unwatch';
  if (WATCH.test(rest) && quantity == null && cost == null && !BUY.test(rest) && !SELL.test(rest)) return 'watch';
  if (SELL_ALL.test(rest)) return 'sell_all';
  if (SELL.test(rest)) return 'sell';
  if (BUY.test(rest)) return 'buy';
  if (quantity != null && (cost != null || COST_WORD.test(rest))) return 'set_position';
  if (quantity != null && (QTY_STATE.test(rest) || HOLD.test(rest))) return 'set_quantity';
  if (costWord || COST_WORD.test(rest)) return 'set_cost';
  if (HOLD.test(rest) && !INFO.test(rest)) return 'hold';
  return null;
}

function stripMatched(text, stocks) {
  let rest = text;
  for (const s of stocks) {
    for (const m of [...s.matched].sort((a, b) => b.length - a.length)) rest = rest.split(m).join(' ');
  }
  return rest;
}

// What a message asks for. Returns null when it is not about stocks, so the
// owner's other chat stays untouched, or one of:
//   { intent: 'help' | 'list_holdings' | 'list_watch' }
//   { intent: 'info', stocks }
//   { intent: <action>, stocks, quantity, cost }   see detectAction
//   { intent: 'ambiguous', text, options } | { intent: 'unknown', text }
export function parseChat(raw, { names = [], ownCodes = [] } = {}) {
  const text = cleanMessage(raw);
  if (!text) return null;
  const flat = normalizeText(text);
  if (HELP.test(flat)) return { intent: 'help' };

  const found = findStockMentions(text, names, ownCodes);
  const stocks = found.stocks;
  if (!stocks.length) {
    if (LIST_HOLDINGS.test(flat)) return { intent: 'list_holdings' };
    if (LIST_WATCH.test(flat)) return { intent: 'list_watch' };
  }

  const spaced = normalizeText(text, { keepSpaces: true });
  const { quantity, cost, costWord, rest: restSpaced } = extractNumbers(stripMatched(spaced, stocks));
  const rest = restSpaced.trim();
  const action = detectAction(rest, { quantity, cost, costWord });
  const asksInfo = INFO.test(rest) || ADVICE_QUESTION.test(rest);

  if (!stocks.length) {
    // Only speak up about a name we could not place when the message clearly
    // asks for something; otherwise it is probably not about stocks at all.
    if (!(action || asksInfo) || flat.length > 30) return null;
    const amb = found.ambiguous[0];
    if (amb) return { intent: 'ambiguous', text: amb.text, options: amb.options };
    if (action && found.unknown.length) return { intent: 'unknown', text: found.unknown[0] };
    return null;
  }

  if (!action) {
    // A stock name inside a longer remark that asks nothing is left alone.
    const leftover = rest.replace(/[\s，,。.!！~～、]/g, '');
    if (!asksInfo && leftover.length > 6) return null;
    return { intent: 'info', stocks: stocks.slice(0, 3) };
  }
  return { intent: action, stocks, quantity, cost };
}

// Turns an action into the stock-list commands applyStockCommand understands,
// or into a question when something is missing. `holding` is the owner's
// current entry for the stock, if any.
export function planAction(intent, stock, holding = null) {
  const label = stock.name;
  const { quantity, cost } = intent;
  const ask = (text, pending) => ({ ask: text, pending: { ...pending, code: stock.code, name: stock.name, secid: stock.secid } });
  switch (intent.intent) {
    case 'watch':
      return { command: { action: 'add_watch' } };
    case 'unwatch':
      return { command: { action: 'remove_watch' } };
    case 'hold':
      if (holding?.holding) return { command: { action: 'set_holding', quantity: null } };
      return {
        command: { action: 'set_holding', quantity: null },
        then: ask(`有多少股、成本多少？直接回我，比如“500股 成本12.5”`, { intent: 'set_position' }),
      };
    case 'buy':
      if (quantity == null && cost == null) {
        return ask(`${label}买了多少股、什么价？比如“500股 12.5”`, { intent: 'buy' });
      }
      if (quantity == null) return ask(`${label}买了多少股？`, { intent: 'buy', cost });
      if (cost == null) return ask(`${label}买入价是多少？直接回数字就行`, { intent: 'buy', quantity });
      return { command: { action: 'increase_holding', quantity, cost } };
    case 'sell':
      if (quantity == null) return ask(`${label}卖了多少股？全卖了就说“清仓”`, { intent: 'sell' });
      return { command: { action: 'decrease_holding', quantity } };
    case 'sell_all':
      return { command: { action: 'clear_holding' } };
    case 'set_cost':
      if (cost == null) return ask(`${label}成本价是多少？直接回数字就行`, { intent: 'set_cost' });
      return { command: { action: 'set_cost', cost } };
    case 'set_quantity':
      return { command: { action: 'set_holding', quantity } };
    case 'set_position':
      if (cost == null) return { command: { action: 'set_holding', quantity } };
      return { command: { action: 'set_position', quantity, cost } };
    default:
      return null;
  }
}

// A short answer to an earlier question ("1500", "500股", "500股 12.5", "算了").
// Returns null when the message is not such an answer.
export function fillPending(pending, raw, now = Date.now()) {
  if (!pending || !(now - Number(pending.at || 0) <= PENDING_TTL_MS)) return null;
  const flat = normalizeText(cleanMessage(raw));
  if (!flat) return null;
  if (CANCEL.test(flat)) return { cancel: true };
  const spaced = normalizeText(cleanMessage(raw), { keepSpaces: true });
  const { quantity, cost, rest } = extractNumbers(spaced);
  const bare = [...rest.matchAll(/\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  const leftover = rest.replace(/\d+(?:\.\d+)?/g, '').replace(/[\s，,。、:：股手元块是的买卖了每一\/]/g, '');
  if (leftover.length > 3) return null;
  if (quantity == null && cost == null && !bare.length) return null;

  const next = { ...pending };
  if (quantity != null) next.quantity = quantity;
  if (cost != null) next.cost = cost;
  const needsQuantity = ['buy', 'sell', 'set_position'].includes(pending.intent) && next.quantity == null;
  const needsCost = ['buy', 'set_cost', 'set_position'].includes(pending.intent) && next.cost == null;
  for (const n of bare) {
    if (needsQuantity && next.quantity == null && Number.isInteger(n) && (!needsCost || bare.length > 1)) {
      next.quantity = n;
    } else if (needsCost && next.cost == null) {
      next.cost = n;
    }
  }
  return { intent: { intent: next.intent, quantity: next.quantity ?? null, cost: next.cost ?? null }, stock: next };
}

export function helpText() {
  return [
    '直接说就行，例如：',
    '· 茅台怎么样 / 600519 —— 行情、技术状态和建议',
    '· 关注宁德时代 / 宁德不用盯了 / 关注列表',
    '· 买了500股茅台，成本1500 / 茅台卖了200股 / 茅台清仓了',
    '· 茅台成本改成1480 / 我的持仓 / 查持仓 / 持仓列表',
    '固定指令也还能用，例如：',
    '· 关注 宁德时代 / 持仓数量 603986 800 / 成本 603986 228.42',
    '· 增加持仓 600519 100股 成本价 1500.25 / 减少持仓 600519 100股',
    '群里主人号和授权成员可以这样问，回执发回当前会话；只处理股票相关，不聊天。',
    '帮助 / help / 指令列表 显示本帮助。',
  ].join('\n');
}
