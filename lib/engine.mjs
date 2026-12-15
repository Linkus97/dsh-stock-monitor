import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getCNParts, hmToMinutes } from './util.mjs';
import {
  getQuotes,
  getBreadth,
  getKline,
  getLimitPools,
  getAnnouncements,
} from './eastmoney.mjs';
import { fetchNews, selectTopNews } from './news.mjs';
import { buildIndicators } from './indicators.mjs';
import {
  buildDailySignal,
  buildIntradaySignal,
  MIN_DAILY_BARS,
  MIN_INTRADAY_BARS,
} from './predict.mjs';

export const SOURCE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Standalone use keeps config/data beside the source; a DSH plugin sets
// STOCK_MONITOR_HOME so the package stays read-only and each user has their own data.
export const ROOT = process.env.STOCK_MONITOR_HOME
  ? path.resolve(process.env.STOCK_MONITOR_HOME)
  : SOURCE_ROOT;
export const CONFIG_FILE = path.join(ROOT, 'config.json');
export const DATA_DIR = path.join(ROOT, 'data');
export const OUT_DIR = path.join(ROOT, 'out');
export const LOG_DIR = path.join(ROOT, 'logs');

const SNAPSHOT_DIR = path.join(DATA_DIR, 'snapshots');
const DAILY_DIR = path.join(DATA_DIR, 'daily');
const INTRADAY_DIR = path.join(DATA_DIR, 'intraday');
export const PICKS_FILE = path.join(DATA_DIR, 'picks.json');

export function ensureDirs() {
  for (const dir of [DATA_DIR, DAILY_DIR, INTRADAY_DIR, SNAPSHOT_DIR, OUT_DIR, LOG_DIR]) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

export function log(message) {
  try {
    ensureDirs();
    const line = `[${new Date().toISOString()}] ${message}\n`;
    fs.appendFileSync(path.join(LOG_DIR, 'monitor.log'), line);
    if (process.env.STOCK_MONITOR_DEBUG) console.error(line.trim());
  } catch {}
}

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function picksAreFresh(cfg, doc = readJson(PICKS_FILE, null)) {
  if (!doc || !Array.isArray(doc.picks) || !doc.picks.length) return false;
  const ts = Date.parse(doc.generatedAt || '');
  if (!Number.isFinite(ts)) return false;
  const maxAgeMs = Number(cfg.picks?.maxAgeDays ?? 7) * 86400000;
  const age = Date.now() - ts;
  return age >= -3600000 && age <= maxAgeMs;
}

export function loadConfig() {
  const cfg = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'));
  const picksDoc = readJson(PICKS_FILE, null);
  if (picksAreFresh(cfg, picksDoc)) {
    const base = Array.isArray(cfg.stocks) ? cfg.stocks.slice() : [];
    const known = new Set(base.map((s) => s.code));
    for (const p of picksDoc.picks) {
      if (!p?.code || known.has(p.code)) continue;
      known.add(p.code);
      base.push({ ...p, holding: false, autoPick: true });
    }
    cfg.stocks = base;
    cfg.dailyPicks = picksDoc;
  }
  return cfg;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(value), 'utf8');
}

function symKey(secid) {
  return String(secid).replace(/[^0-9A-Za-z]/g, '_');
}

function dailyFile(type, secid) {
  return path.join(DAILY_DIR, `${type}_${symKey(secid)}.json`);
}

function intradayFile(secid) {
  return path.join(INTRADAY_DIR, `m15_${symKey(secid)}.json`);
}

export function resolveMode(parts) {
  if (parts.minutes < 9 * 60 + 30) return 'preopen';
  if (parts.minutes <= 15 * 60 + 5) return 'intraday';
  return 'close';
}

export function quoteDate(quote) {
  if (!quote?.updatedAt) return null;
  return getCNParts(new Date(quote.updatedAt * 1000)).date;
}

function allDailySymbols(config) {
  return [
    ...config.indices.map((x) => ({ ...x, type: 'index', fqt: x.fqt ?? 0 })),
    ...config.globalIndices.map((x) => ({ ...x, type: 'global', fqt: 0 })),
    ...config.sectors.map((x) => ({ ...x, type: 'board', fqt: 0 })),
    ...config.stocks.map((x) => ({ ...x, type: 'stock', fqt: 1 })),
  ];
}

export async function ensureDaily(config, { force = false } = {}) {
  ensureDirs();
  const today = getCNParts().date;
  const refreshed = [];
  for (const s of allDailySymbols(config)) {
    const file = dailyFile(s.type, s.secid);
    const cache = readJson(file);
    const now = Date.now();
    let need = force || !cache || !Array.isArray(cache.bars) || cache.bars.length === 0;
    if (!need) {
      const ageHours = (now - Number(cache.fetchedAt || 0)) / 3600000;
      if (ageHours > 30) need = true;
    }
    if (!need) continue;
    try {
      const bars = await getKline(s.secid, { klt: 101, lmt: 320, fqt: s.fqt });
      if (bars.length) {
        writeJson(file, {
          secid: s.secid,
          type: s.type,
          name: s.name,
          fetchedAt: now,
          fetchedDate: today,
          bars,
        });
        refreshed.push(s.secid);
      }
    } catch (error) {
      log(`日K抓取失败 ${s.secid} ${s.name}: ${error?.message || error}`);
    }
  }
  if (refreshed.length) log(`日K已刷新 ${refreshed.length} 个标的`);
  return refreshed;
}

export async function ensureIntraday15(config, { force = false, ttlMinutes = 15 } = {}) {
  ensureDirs();
  const keys = ['sh', 'sz', 'cyb'];
  const out = {};
  for (const key of keys) {
    const item = config.indices.find((x) => x.key === key);
    if (!item) continue;
    const file = intradayFile(item.secid);
    const cache = readJson(file);
    const ageMs = Date.now() - Number(cache?.fetchedAt || 0);
    let bars = cache?.bars;
    if (force || !Array.isArray(bars) || bars.length < 80 || ageMs > ttlMinutes * 60000) {
      try {
        const fetched = await getKline(item.secid, { klt: 15, lmt: 600, fqt: 0 });
        if (fetched.length) {
          bars = fetched;
          writeJson(file, {
            secid: item.secid,
            key,
            fetchedAt: Date.now(),
            bars,
          });
        }
      } catch (error) {
        log(`15分钟K抓取失败 ${item.secid}: ${error?.message || error}`);
      }
    }
    out[key] = Array.isArray(bars) ? bars : [];
  }
  return out;
}

export function readDailyBars(type, secid) {
  const cache = readJson(dailyFile(type, secid));
  return Array.isArray(cache?.bars) ? cache.bars : [];
}

function liveBarFromQuote(quote, date) {
  const price = quote.price;
  return {
    date,
    open: quote.open ?? price,
    close: price,
    high: quote.high ?? price,
    low: quote.low ?? price,
    vol: quote.vol ?? 0,
    amount: quote.amount ?? 0,
    amp: quote.amp ?? 0,
    pct: quote.pct ?? 0,
    chg: quote.chg ?? 0,
    turnover: quote.turnover ?? 0,
  };
}

export function prepareDailyBars(cacheBars, quote, parts, mode) {
  let bars = Array.isArray(cacheBars) ? cacheBars.map((b) => ({ ...b })) : [];
  const today = parts.date;

  if (mode === 'preopen') {
    bars = bars.filter((b) => b.date < today);
    return { bars, completeCount: bars.length, currentIndex: bars.length - 1 };
  }

  if (mode === 'intraday') {
    if (bars.length && bars[bars.length - 1].date === today) bars.pop();
    const qd = quoteDate(quote);
    if (quote && qd === today && parts.minutes >= 9 * 60 + 30 && quote.price != null) {
      bars.push(liveBarFromQuote(quote, today));
    }
    const hasToday = bars.length > 0 && bars[bars.length - 1].date === today;
    return {
      bars,
      completeCount: bars.length - (hasToday ? 1 : 0),
      currentIndex: bars.length - 1,
    };
  }

  // close 模式：日K若已包含今天就用今天，否则用收盘报价补一根
  if (quote && quote.price != null) {
    const lastDate = bars.length ? bars[bars.length - 1].date : null;
    if (lastDate === today) bars[bars.length - 1] = liveBarFromQuote(quote, today);
    else if (lastDate == null || lastDate < today) bars.push(liveBarFromQuote(quote, today));
  }
  return { bars, completeCount: bars.length, currentIndex: bars.length - 1 };
}

export function elapsedTradingMinutes(parts) {
  const m = parts.minutes;
  const amStart = 9 * 60 + 30;
  const amEnd = 11 * 60 + 30;
  const pmStart = 13 * 60;
  const pmEnd = 15 * 60;
  if (m <= amStart) return 0;
  if (m <= amEnd) return m - amStart;
  if (m < pmStart) return 120;
  if (m <= pmEnd) return 120 + (m - pmStart);
  return 240;
}

// A股日内成交额大致呈 U 型：开盘、尾盘占比高。用经验曲线估“截至当前时间应完成的成交比例”，
// 比按时间线性外推更接近真实，避免早盘量能比较被夸大。
function volumeProgress(elapsedMinutes) {
  const anchors = [
    [0, 0],
    [15, 0.13],
    [30, 0.24],
    [60, 0.38],
    [120, 0.55],
    [150, 0.67],
    [180, 0.79],
    [210, 0.9],
    [240, 1],
  ];
  const m = Math.max(0, Math.min(240, elapsedMinutes));
  for (let i = 1; i < anchors.length; i++) {
    const [x1, y1] = anchors[i];
    const [x0, y0] = anchors[i - 1];
    if (m <= x1) {
      const t = x1 === x0 ? 1 : (m - x0) / (x1 - x0);
      return y0 + (y1 - y0) * t;
    }
  }
  return 1;
}

export function dateMinus(date, days) {
  const ms = Date.parse(`${date}T12:00:00+08:00`) - days * 86400000;
  return getCNParts(new Date(ms)).date;
}

export async function loadAnnouncements(config, parts, { force = false, ttlHours = 3 } = {}) {
  ensureDirs();
  const file = path.join(DATA_DIR, `announcements_${parts.date}.json`);
  const cache = readJson(file);
  const ageHours = (Date.now() - Number(cache?.fetchedAt || 0)) / 3600000;
  if (!force && cache && ageHours < ttlHours) return cache.items || [];
  const codes = config.stocks.map((s) => s.code).filter(Boolean);
  try {
    const list = await getAnnouncements(codes);
    const cutoff = dateMinus(parts.date, 2);
    const seen = new Set();
    const items = [];
    for (const x of list) {
      if (!x.title || x.date < cutoff) continue;
      const key = x.title.slice(0, 80);
      if (seen.has(key)) continue;
      seen.add(key);
      items.push(x);
    }
    items.sort((a, b) => String(b.date).localeCompare(String(a.date)));
    const trimmed = items.slice(0, 20);
    writeJson(file, { fetchedAt: Date.now(), date: parts.date, items: trimmed });
    return trimmed;
  } catch (error) {
    log(`公告抓取失败: ${error?.message || error}`);
    return cache?.items || [];
  }
}

async function loadLimitPools(parts) {
  ensureDirs();
  const file = path.join(DATA_DIR, `limit_${parts.date}.json`);
  const cache = readJson(file);
  const ageMs = Date.now() - Number(cache?.fetchedAt || 0);
  if (cache && ageMs < 10 * 60000) return { up: cache.up, down: cache.down };
  const pools = await getLimitPools(parts.date.replace(/-/g, ''));
  writeJson(file, { fetchedAt: Date.now(), date: parts.date, ...pools });
  return pools;
}

function pickQuote(item, quotes, bySecid) {
  return (
    bySecid.get(item.secid) ||
    quotes.find((q) => q.code === (item.code || item.secid.split('.')[1])) ||
    quotes.find((q) => q.name === item.name) ||
    null
  );
}

function attachQuote(item, quotes, bySecid) {
  const quote = pickQuote(item, quotes, bySecid);
  return { ...item, quote };
}

export async function buildSnapshot(config, { mode, includeIntraday = true } = {}) {
  ensureDirs();
  const parts = getCNParts();
  const resolvedMode = mode || resolveMode(parts);
  await ensureDaily(config);

  const allItems = [
    ...config.indices,
    ...config.globalIndices,
    ...config.sectors,
    ...config.stocks,
  ];
  const secids = allItems.map((x) => x.secid);

  const [quotesRes, breadthRes, newsRes] = await Promise.allSettled([
    getQuotes(secids),
    getBreadth(),
    fetchNews(config),
  ]);

  const quotes = quotesRes.status === 'fulfilled' ? quotesRes.value : [];
  if (!quotes.length) {
    throw new Error(
      `行情抓取失败: ${quotesRes.status === 'rejected' ? quotesRes.reason?.message : '空响应'}`
    );
  }
  const breadthRaw = breadthRes.status === 'fulfilled' ? breadthRes.value : null;
  const news = newsRes.status === 'fulfilled' ? newsRes.value : [];
  if (breadthRes.status === 'rejected') log(`涨跌家数抓取失败: ${breadthRes.reason?.message}`);
  if (newsRes.status === 'rejected') log(`新闻抓取失败: ${newsRes.reason?.message}`);

  const bySecid = new Map(quotes.map((q) => [q.secid, q]));
  const indices = config.indices.map((it) => attachQuote(it, quotes, bySecid));
  const globalIndices = config.globalIndices.map((it) => attachQuote(it, quotes, bySecid));
  const sectors = config.sectors.map((it) => attachQuote(it, quotes, bySecid));
  const stocks = config.stocks.map((it) => attachQuote(it, quotes, bySecid));

  const aItems = [...indices, ...sectors, ...stocks];
  const isTradingDay = aItems.some((it) => quoteDate(it.quote) === parts.date);

  for (const [items, type] of [
    [indices, 'index'],
    [sectors, 'board'],
    [stocks, 'stock'],
  ]) {
    for (const item of items) {
      const cache = readDailyBars(type, item.secid);
      const prep = prepareDailyBars(cache, item.quote, parts, resolvedMode);
      const { bars, completeCount, currentIndex } = prep;
      let signal = null;
      if (bars.length >= MIN_DAILY_BARS + 1 && currentIndex >= MIN_DAILY_BARS) {
        const ind = buildIndicators(bars);
        signal = buildDailySignal({ bars, ind, currentIndex, completeCount });
      }
      item.signal = signal;
      item.bars = bars.length;
      if (type === 'index') item.intradaySignal = null;
    }
  }

  // 港股/美股等外围指数：只用“最新完整日线”算技术面与历史概率，不拼接盘中未完成K线。
  for (const item of globalIndices) {
    const cache = readDailyBars('global', item.secid);
    const bars = cache.filter((b) => b.date < parts.date);
    item.bars = bars.length;
    let signal = null;
    if (bars.length >= MIN_DAILY_BARS + 1) {
      const ind = buildIndicators(bars);
      signal = buildDailySignal({
        bars,
        ind,
        currentIndex: bars.length - 1,
        completeCount: bars.length,
      });
    }
    item.signal = signal;
  }

  let intradayBars = {};
  if (resolvedMode === 'intraday' && includeIntraday) {
    intradayBars = await ensureIntraday15(config);
    for (const item of indices) {
      if (!['sh', 'sz', 'cyb'].includes(item.key)) continue;
      const bars = intradayBars[item.key] || [];
      if (bars.length >= MIN_INTRADAY_BARS + 6) {
        const ind = buildIndicators(bars);
        item.intradaySignal = buildIntradaySignal({
          bars,
          ind,
          currentIndex: bars.length - 1,
          completeCount: Math.max(1, bars.length - 1),
        });
      }
    }
  }

  let breadth = breadthRaw;
  if (!breadth || !breadth.total) {
    const sumOf = (key) => {
      const it = indices.find((x) => x.key === key);
      return it?.quote || null;
    };
    const rows = [sumOf('sh'), sumOf('sz'), sumOf('bz50')].filter(Boolean);
    if (rows.length) {
      const up = rows.reduce((a, r) => a + (r.upCount || 0), 0);
      const down = rows.reduce((a, r) => a + (r.downCount || 0), 0);
      const flat = rows.reduce((a, r) => a + (r.flatCount || 0), 0);
      const total = up + down + flat;
      breadth = {
        up,
        down,
        flat,
        total,
        upRatio: total ? up / total : 0.5,
        amount: rows.reduce((a, r) => a + (r.amount || 0), 0),
        asOf: Math.max(...rows.map((r) => r.updatedAt || 0)),
      };
    } else {
      breadth = { up: 0, down: 0, flat: 0, total: 0, upRatio: 0.5, amount: 0, asOf: 0 };
    }
  }

  const qByKey = Object.fromEntries(indices.map((it) => [it.key, it.quote]));
  const amountNow =
    ['sh', 'sz', 'bz50']
      .map((k) => qByKey[k]?.amount)
      .filter((v) => Number.isFinite(v))
      .reduce((a, b) => a + b, 0) || breadth.amount || 0;

  const prevAmounts = ['sh', 'sz', 'bz50'].map((k) => {
    const item = indices.find((x) => x.key === k);
    if (!item) return 0;
    const bars = readDailyBars('index', item.secid);
    for (let i = bars.length - 1; i >= 0; i--) {
      if (bars[i].date < parts.date) return bars[i].amount || 0;
    }
    return 0;
  });
  const prevDayAmount = prevAmounts.reduce((a, b) => a + b, 0);
  const elapsedMinutes = elapsedTradingMinutes(parts);
  const progress = volumeProgress(elapsedMinutes);
  const expectedAmount = prevDayAmount * progress;
  const ratioPct =
    resolvedMode !== 'preopen' && expectedAmount > 0 && amountNow > 0
      ? (amountNow / expectedAmount - 1) * 100
      : null;

  let limit = { up: null, down: null };
  if (resolvedMode !== 'preopen' && isTradingDay) {
    try {
      limit = await loadLimitPools(parts);
    } catch (error) {
      log(`涨跌停池抓取失败: ${error?.message || error}`);
    }
  }

  const topNews = selectTopNews(news, Number(config.news?.maxItems || 3), 24);
  const snapshot = {
    generatedAt: new Date().toISOString(),
    now: parts,
    mode: resolvedMode,
    isTradingDay,
    picksBoards: config.picks?.boards || null,
    indices,
    globalIndices,
    sectors,
    stocks,
    breadth,
    turnover: {
      amount: amountNow,
      prevDayAmount,
      elapsedMinutes,
      progress,
      ratioPct,
    },
    limit,
    news,
    topNews,
  };
  return snapshot;
}
