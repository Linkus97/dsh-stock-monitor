// Finds the A-share stocks a chat message talks about, by full name, 6-digit
// code or a short form such as 茅台, using a local list of every A-share. The
// matching functions are pure; only loadStockNames touches disk and network.
import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR, ensureDirs, log } from './engine.mjs';
import { fetchJson } from './http.mjs';

const NAMES_FILE = path.join(DATA_DIR, 'stock-names.json');
const MAX_AGE_MS = 7 * 86400000;
const SINA_LIST =
  'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData';

// Full-width letters/digits to half-width, upper case: 万科ａ -> 万科A. Spaces
// are dropped unless keepSpaces, which the short-form search uses as separators.
export function normalizeText(text, { keepSpaces = false } = {}) {
  const s = String(text ?? '')
    .replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/\u3000/g, ' ')
    .toUpperCase();
  return keepSpaces ? s.replace(/\s+/g, ' ') : s.replace(/\s+/g, '');
}

// Sina prefixes names on ex-dividend days (XD贵州茅 for 贵州茅台), and cuts them.
function isTemporaryName(name) {
  return /^(XD|XR|DR)/.test(name);
}

function marketOf(code) {
  if (/^(6|9)/.test(code)) return { market: '1', prefix: 'sh' };
  if (/^(4|8)/.test(code)) return { market: '0', prefix: 'bj' };
  return { market: '0', prefix: 'sz' };
}

export function stockEntry(code, name) {
  const { market, prefix } = marketOf(code);
  name = String(name ?? '').replace(/\s+/g, '');
  return { code, name, secid: `${market}.${code}`, symbol: `${prefix}${code}` };
}

// Words that carry intent or filler rather than a stock name. Removed before
// short forms are looked up, longest first.
const FILLER = [
  '帮我看看', '帮我看下', '帮我看一下', '帮我分析', '帮我', '给我', '麻烦', '请问', '请',
  '取消关注', '不再关注', '不关注了', '不用关注', '不要关注', '别关注', '关注一下', '关注下', '关注',
  '取消自选', '加自选', '自选', '移出', '移除', '删除', '删掉', '删了', '去掉', '不用盯了', '别盯了',
  '不用盯', '别盯', '盯一下', '盯着', '盯紧', '盯', '留意', '跟踪', '不用看了', '不看了', '不用看',
  '看看', '看下', '看一下', '分析一下', '分析下', '分析', '怎么样', '咋样', '如何', '怎么看', '怎么了',
  '咋了', '怎么', '能不能', '要不要', '值不值得', '值得', '可以', '还能', '能', '最近', '今天', '现在',
  '目前', '这只', '这个', '那只', '股票', '个股', '走势', '行情', '消息', '资讯', '新闻', '情况',
  '清仓了', '清仓', '全卖了', '卖光了', '卖光', '买了', '买入', '买进', '卖了', '卖出', '卖掉', '加仓',
  '减仓', '建仓', '补仓', '增持', '减持', '上车', '成本价', '成本', '均价', '价格', '持仓', '持有',
  '一下', '我的', '我', '你', '刚刚', '刚', '又', '就', '才', '已经', '先', '准备', '打算', '想', '吗', '呢', '啊', '呀', '吧', '了', '的', '和', '跟', '还有', '也',
  '多少', '有', '在', '把', '将', '再', '还', '都', '股', '手', '元', '块', '买', '卖',
].sort((a, b) => b.length - a.length);

function chunksOf(text) {
  let rest = text.replace(/\d+(?:\.\d+)?/g, ' ');
  for (const word of FILLER) rest = rest.split(word).join(' ');
  return rest
    .split(/[^一-龥A-Z]+/)
    .filter((c) => c.length >= 2 && c.length <= 4);
}

// The stocks a message mentions, in the order it mentions them.
// - entries: [{ code, name }] for the whole market;
// - preferredCodes: the owner's own stocks, which win when a short form is
//   ambiguous (茅台 -> 贵州茅台 if that is on the owner's list).
// Returns { stocks, ambiguous: [{ text, options }], unknown: [text], byAlias };
// each stock carries `matched`, the text of the message that named it.
export function findStockMentions(message, entries, preferredCodes = []) {
  const text = normalizeText(message, { keepSpaces: true });
  const byCode = new Map(entries.map((e) => [e.code, e]));
  const preferred = new Set(preferredCodes.map(String));
  const found = [];

  for (const m of text.matchAll(/(?<!\d)(\d{6})(?!\d)/g)) {
    const e = byCode.get(m[1]);
    if (e) found.push({ entry: e, index: m.index, length: 6, matched: m[1] });
  }
  for (const e of entries) {
    const name = normalizeText(e.name);
    if (name.length < 3) continue;
    let from = 0;
    let at;
    while ((at = text.indexOf(name, from)) >= 0) {
      found.push({ entry: e, index: at, length: name.length, matched: name });
      from = at + name.length;
    }
  }
  // A name inside a longer matched name (中国平安 inside 中国平安银行...) loses.
  const kept = found.filter(
    (f) =>
      !found.some(
        (g) => g !== f && g.length > f.length && g.index <= f.index && g.index + g.length >= f.index + f.length
      )
  );
  const stocks = [];
  const add = (code, name, matched) => {
    const known = stocks.find((s) => s.code === code);
    if (known) known.matched.push(matched);
    else stocks.push({ ...stockEntry(code, name), matched: [matched] });
  };
  let rest = text;
  for (const f of kept.sort((a, b) => a.index - b.index)) {
    add(f.entry.code, f.entry.name, f.matched);
    rest = rest.split(f.matched).join(' ');
  }

  // Short forms in what is left: 茅台 for 贵州茅台, 宁德 for 宁德时代.
  const ambiguous = [];
  const unknown = [];
  let byAlias = false;
  for (const chunk of chunksOf(rest)) {
    const matches = entries.filter((e) => normalizeText(e.name).includes(chunk));
    const mine = matches.filter((e) => preferred.has(String(e.code)));
    const pick = matches.length === 1 ? matches[0] : mine.length === 1 ? mine[0] : null;
    if (pick) {
      add(pick.code, pick.name, chunk);
      byAlias = true;
    } else if (matches.length > 1 && matches.length <= 6) {
      ambiguous.push({ text: chunk, options: matches.slice(0, 4).map((e) => stockEntry(e.code, e.name)) });
    } else if (!matches.length) {
      unknown.push(chunk);
    }
  }
  return { stocks, ambiguous, unknown, byAlias };
}

async function fetchAllNames() {
  const out = [];
  for (let page = 1; page <= 120; page++) {
    const url = `${SINA_LIST}?page=${page}&num=80&sort=symbol&asc=1&node=hs_a&symbol=&_s_r_a=page`;
    const rows = await fetchJson(url, {
      timeoutMs: 15000,
      retries: 1,
      hostGapMs: 250,
      referer: 'https://finance.sina.com.cn/',
    });
    if (!Array.isArray(rows) || !rows.length) break;
    for (const r of rows) {
      const code = String(r.code ?? '');
      const name = String(r.name ?? '').replace(/\s+/g, '');
      if (/^\d{6}$/.test(code) && name) out.push({ code, name });
    }
    if (rows.length < 80) break;
  }
  return out;
}

// The local list of every A-share, refreshed from Sina once a week. Names that
// Sina shows with an ex-dividend prefix keep their previous full name.
export async function loadStockNames({ refresh = false } = {}) {
  let doc = null;
  try {
    doc = JSON.parse(fs.readFileSync(NAMES_FILE, 'utf8'));
  } catch {}
  const stale = !doc || !Array.isArray(doc.stocks) || Date.now() - Number(doc.updatedAt || 0) > MAX_AGE_MS;
  if (!refresh && !stale) return doc.stocks.map((e) => ({ code: e.code, name: String(e.name).replace(/\s+/g, '') }));
  try {
    const fresh = await fetchAllNames();
    if (fresh.length < 1000) throw new Error(`只拿到 ${fresh.length} 只`);
    const old = new Map((doc?.stocks || []).map((e) => [e.code, e.name]));
    const stocks = fresh.map((e) =>
      isTemporaryName(e.name) && old.has(e.code) ? { code: e.code, name: old.get(e.code) } : e
    );
    ensureDirs();
    fs.writeFileSync(NAMES_FILE, JSON.stringify({ updatedAt: Date.now(), stocks }), 'utf8');
    log(`股票名称表已更新：${stocks.length} 只`);
    return stocks;
  } catch (error) {
    log(`股票名称表更新失败：${error?.message || error}`);
    return Array.isArray(doc?.stocks)
      ? doc.stocks.map((e) => ({ code: e.code, name: String(e.name).replace(/\s+/g, '') }))
      : [];
  }
}
