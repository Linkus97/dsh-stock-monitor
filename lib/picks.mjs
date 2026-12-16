import fs from 'node:fs';
import path from 'node:path';
import {
  DATA_DIR,
  PICKS_FILE,
  ensureDirs,
  log,
} from './engine.mjs';
import { fetchJson } from './http.mjs';
import { getKline } from './eastmoney.mjs';
import { buildIndicators } from './indicators.mjs';
import { dailyScore } from './predict.mjs';
import { clamp, fmtPct, getCNParts } from './util.mjs';

const DEFAULT_SINA_BASE =
  'https://vip.stock.finance.sina.com.cn/quotes_service/api/json_v2.php/Market_Center.getHQNodeData';
const KLINE_DIR = path.join(DATA_DIR, 'kline');
const HISTORY_FILE = path.join(DATA_DIR, 'picks-history.json');
const KEEP_BARS = 160;
const MIN_BARS = 75;
const HISTORY_DAYS = 120;
// A cached series continues only if its last close matches today's previous
// close; anything else (dividend, split, suspension gap) means refetching the
// whole 前复权 series.
const CONTINUITY_TOLERANCE = 0.002;

function boardOfCode(code) {
  if (/^60[0135]\d{3}$/.test(code) || /^(000|001|002|003)\d{3}$/.test(code)) return 'main';
  if (/^(300|301)\d{3}$/.test(code)) return 'chinext';
  if (/^(688|689)\d{3}$/.test(code)) return 'star';
  return null;
}

function boardsOf(picksCfg) {
  const b = picksCfg.boards || {};
  return { main: b.main !== false, chinext: b.chinext === true, star: b.star === true };
}

function is20PctBoard(code) {
  return /^(300|301|688|689)\d{3}$/.test(code);
}

// A row of Sina's market list that the picker may consider today, with today's
// bar. Volumes are kept in lots (手) like the Eastmoney and Tencent K-lines.
export function eligible(row, picksCfg, boards) {
  const code = String(row?.code ?? '').trim();
  const name = String(row?.name ?? '').trim();
  const symbol = String(row?.symbol ?? '').trim().toLowerCase();
  const board = boardOfCode(code);
  if (!board || !boards[board]) return null;
  if (!symbol.startsWith('sh') && !symbol.startsWith('sz')) return null;
  if (/ST|退/i.test(name) || /^[NC]/i.test(name)) return null;

  const price = Number(row.trade);
  const pct = Number(row.changepercent);
  const amount = Number(row.amount);
  const turnover = Number(row.turnoverratio);
  const mktcap = Number(row.mktcap) * 10000;
  if (![price, pct, amount, turnover, mktcap].every(Number.isFinite)) return null;
  if (price < Number(picksCfg.minPrice ?? 2)) return null;
  if (amount < Number(picksCfg.minAmount ?? 1e8)) return null;
  if (mktcap < Number(picksCfg.minMarketCap ?? 3e9)) return null;
  if (mktcap > Number(picksCfg.maxMarketCap ?? 1.5e11)) return null;
  if (turnover < Number(picksCfg.minTurnover ?? 0.8)) return null;
  if (turnover > Number(picksCfg.maxTurnover ?? 30)) return null;

  // 涨停、跌停当天不追。
  const limit = is20PctBoard(code) ? 19.5 : 9.5;
  if (pct >= limit || pct <= -limit) return null;

  const market = symbol.startsWith('sh') ? '1' : '0';
  return {
    code,
    name,
    symbol,
    price,
    pct,
    amount,
    turnover,
    mktcap,
    market,
    secid: `${market}.${code}`,
    board,
    prevClose: Number(row.settlement),
    today: {
      open: Number(row.open),
      close: price,
      high: Number(row.high),
      low: Number(row.low),
      vol: Number(row.volume) / 100,
      amount,
      pct,
    },
  };
}

// Today's bar appended to a cached series, or why the series must be refetched.
export function mergeTodayBar(cachedBars, cand, today) {
  const bars = Array.isArray(cachedBars) ? cachedBars : [];
  if (!bars.length) return { needsFetch: true, reason: 'missing' };
  const last = bars[bars.length - 1];
  if (last.date === today) return { bars };
  if (last.date > today) return { needsFetch: true, reason: 'future' };
  const prev = Number(cand.prevClose);
  if (!(prev > 0) || Math.abs(last.close / prev - 1) > CONTINUITY_TOLERANCE) {
    return { needsFetch: true, reason: 'discontinuous' };
  }
  const t = cand.today;
  if (![t.open, t.close, t.high, t.low].every((v) => Number.isFinite(v) && v > 0)) {
    return { needsFetch: true, reason: 'no-bar' };
  }
  return {
    bars: [...bars, { date: today, ...t, chg: t.close - prev }].slice(-KEEP_BARS),
    appended: true,
  };
}

function klineFile(code) {
  return path.join(KLINE_DIR, `${code}.json`);
}

export function readKlineCache(code) {
  try {
    const doc = JSON.parse(fs.readFileSync(klineFile(code), 'utf8'));
    return Array.isArray(doc?.bars) ? doc.bars : [];
  } catch {
    return [];
  }
}

function writeCache(code, bars) {
  fs.mkdirSync(KLINE_DIR, { recursive: true });
  fs.writeFileSync(klineFile(code), JSON.stringify({ code, bars }), 'utf8');
}

function withPct(bars) {
  for (let i = 1; i < bars.length; i++) {
    const prev = bars[i - 1].close;
    if (prev) {
      bars[i].pct = (bars[i].close / prev - 1) * 100;
      bars[i].chg = bars[i].close - prev;
    }
  }
  return bars;
}

// Tencent serves the same 前复权 K-line from two hosts; when one refuses (they
// throttle by IP), the other often still answers.
const TENCENT_KLINE_URLS = [
  'https://web.ifzq.gtimg.cn/appstock/app/fqkline/get',
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get',
];

export function parseTencentBars(data, symbol) {
  const rows = data?.data?.[symbol]?.qfqday || data?.data?.[symbol]?.day || [];
  return withPct(
    rows
      .map((x) => ({
        date: String(x[0]),
        open: Number(x[1]),
        close: Number(x[2]),
        high: Number(x[3]),
        low: Number(x[4]),
        vol: Number(x[5]),
        amount: Number.isFinite(Number(x[8])) ? Number(x[8]) * 10000 : 0,
        pct: 0,
        chg: 0,
      }))
      .filter((b) => [b.open, b.close, b.high, b.low].every((v) => Number.isFinite(v) && v > 0))
  );
}

async function fetchTencentQfq(symbol, count = KEEP_BARS) {
  let lastError;
  for (const base of TENCENT_KLINE_URLS) {
    try {
      const data = await fetchJson(`${base}?param=${encodeURIComponent(symbol)},day,,,${count},qfq`, {
        timeoutMs: 15000,
        retries: 0,
        hostGapMs: 300,
        referer: 'https://gu.qq.com/',
      });
      const bars = parseTencentBars(data, symbol);
      if (bars.length) return bars;
    } catch (error) {
      lastError = error;
    }
  }
  if (lastError) throw lastError;
  return [];
}

// 前复权 daily bars: Tencent first, Eastmoney as the fallback. Both are adjusted
// the same way, unlike Sina's K-line, which is not adjusted at all.
export async function fetchQfqBars(cand) {
  try {
    const bars = await fetchTencentQfq(cand.symbol);
    if (bars.length) return bars;
  } catch (error) {
    log(`选股：腾讯日K失败 ${cand.name}(${cand.code})：${error?.message || error}`);
  }
  try {
    return await getKline(cand.secid, { klt: 101, lmt: KEEP_BARS, fqt: 1 });
  } catch (error) {
    log(`选股：东财日K失败 ${cand.name}(${cand.code})：${error?.message || error}`);
    return [];
  }
}

async function fetchSinaPage(picksCfg, page) {
  const base = picksCfg.sinaBase || DEFAULT_SINA_BASE;
  const node = picksCfg.sinaNode || 'hs_a';
  const num = Number(picksCfg.sinaPageSize ?? 80);
  const url =
    `${base}?page=${page}&num=${num}&sort=amount&asc=0` +
    `&node=${encodeURIComponent(node)}&symbol=&_s_r_a=page`;
  const data = await fetchJson(url, {
    timeoutMs: 15000,
    retries: 1,
    hostGapMs: 250,
    referer: 'https://finance.sina.com.cn/',
  });
  return Array.isArray(data) ? data : [];
}

// Every stock in the market whose turnover clears the minimum, read from Sina's
// list sorted by turnover so paging can stop at the first page below it.
async function fetchUniverse(picksCfg) {
  const minAmount = Number(picksCfg.minAmount ?? 1e8);
  const maxPages = Number(picksCfg.maxListPages ?? 80);
  const rows = [];
  for (let page = 1; page <= maxPages; page++) {
    const batch = await fetchSinaPage(picksCfg, page);
    if (!batch.length) break;
    rows.push(...batch);
    if (Number(batch[batch.length - 1].amount) < minAmount) break;
  }
  return rows;
}

export function evaluateCandidate(cand, bars, picksCfg) {
  const debug = (reason) => {
    if (process.env.STOCK_PICKS_DEBUG) {
      console.error(`选股跳过 ${cand.name}(${cand.code})：${reason}`);
    }
  };
  if (!Array.isArray(bars) || bars.length < MIN_BARS) {
    debug(`日K不足(${bars?.length ?? 0})`);
    return null;
  }
  const ind = buildIndicators(bars);
  const i = bars.length - 1;
  const score = dailyScore(ind, bars, i);
  if (score === null) {
    debug('信号分不足');
    return null;
  }
  const b = bars[i];
  const close = b.close;
  const ma5 = ind.ma5[i];
  const ma20 = ind.ma20[i];
  const ma60 = ind.ma60[i];
  const rsi = ind.rsi14[i];
  const macdHist = ind.macd.hist[i];
  const atr = ind.atr14[i];
  if (![ma5, ma20, ma60, rsi, macdHist, atr].every(Number.isFinite)) {
    debug('指标不完整');
    return null;
  }

  const roc5 = i >= 5 && bars[i - 5]?.close ? (close / bars[i - 5].close - 1) * 100 : 0;
  const roc20 = i >= 20 && bars[i - 20]?.close ? (close / bars[i - 20].close - 1) * 100 : 0;
  const volPrev = ind.volMa5[i - 1] ?? ind.volMa5[i] ?? b.vol;
  const volRatio = volPrev > 0 ? (b.vol || 0) / volPrev : 1;
  const high20 = Math.max(...bars.slice(Math.max(0, i - 19), i + 1).map((x) => x.high));
  const breakout = clamp(1 - (high20 - close) / (close * 0.15), 0, 1);

  // 排除过度追高、短线过热。
  if (rsi > Number(picksCfg.maxRsi ?? 80)) {
    debug(`RSI ${rsi.toFixed(1)} 超限`);
    return null;
  }
  if (roc5 > Number(picksCfg.maxRoc5 ?? 20)) {
    debug(`5日涨幅 ${roc5.toFixed(1)}% 超限`);
    return null;
  }
  if (roc20 > Number(picksCfg.maxRoc20 ?? 60)) {
    debug(`20日涨幅 ${roc20.toFixed(1)}% 超限`);
    return null;
  }
  if (close > ma20 * (1 + Number(picksCfg.maxAboveMa20Pct ?? 30) / 100)) {
    debug('偏离20日线过大');
    return null;
  }

  const s01 = (score + 1) / 2;
  const volFactor = clamp((volRatio - 0.7) / 2.3, 0, 1);
  const momFactor =
    clamp(roc5 / 12, 0, 1) * 0.6 + clamp(roc20 / 35, 0, 1) * 0.4;
  let rsiFactor;
  if (rsi >= 50 && rsi <= 72) rsiFactor = 1;
  else if (rsi < 50) rsiFactor = clamp((rsi - 30) / 20, 0, 1);
  else rsiFactor = clamp((85 - rsi) / 13, 0, 1);
  const trendFactor = close > ma20 && ma20 > ma60 ? 1 : close > ma20 ? 0.5 : 0;
  const macdFactor = macdHist > 0 ? 1 : 0;
  const potential = clamp(
    0.38 * s01 +
      0.14 * volFactor +
      0.14 * momFactor +
      0.09 * rsiFactor +
      0.09 * trendFactor +
      0.10 * breakout +
      0.06 * macdFactor,
    0,
    1
  );

  const reasonParts = [];
  if (close > ma20 && ma20 > ma60) reasonParts.push('均线多头');
  else if (close > ma20) reasonParts.push('站上20日线');
  else reasonParts.push('20日线下方');
  if (macdHist > 0) reasonParts.push('MACD红柱');
  reasonParts.push(`5日${fmtPct(roc5)}`);
  reasonParts.push(`20日${fmtPct(roc20)}`);
  reasonParts.push(`RSI${rsi.toFixed(0)}`);
  reasonParts.push(`量比${volRatio.toFixed(1)}`);

  return {
    cand,
    secid: `${cand.market}.${cand.code}`,
    bars,
    potential,
    score,
    reason: reasonParts.join(' / '),
    lastDate: b.date,
    rsi,
    roc5,
    roc20,
    volRatio,
  };
}

// How past picks actually did: buy at the open the day after the pick, sell at
// the close `horizon` trading days after the pick, compared with every other
// stock in the cache over its own same window.
export function reviewPicks(history, barsByCode, { horizon = 5, days = 20 } = {}) {
  const windowReturn = (bars, date) => {
    if (!bars) return null;
    const i = bars.findIndex((b) => b.date === date);
    if (i < 0 || i + horizon >= bars.length) return null;
    const entry = bars[i + 1].open;
    const exit = bars[i + horizon].close;
    return entry > 0 && exit > 0 ? exit / entry - 1 : null;
  };
  const completed = [];
  for (const day of [...(history || [])].sort((a, b) => (a.date < b.date ? 1 : -1))) {
    if (completed.length >= days) break;
    const picks = (day.picks || [])
      .map((p) => ({ ...p, ret: windowReturn(barsByCode.get(p.code), day.date) }))
      .filter((p) => p.ret !== null);
    if (!picks.length) continue;
    let sum = 0;
    let count = 0;
    for (const bars of barsByCode.values()) {
      const r = windowReturn(bars, day.date);
      if (r !== null) {
        sum += r;
        count += 1;
      }
    }
    if (count < 20) continue;
    completed.push({ date: day.date, picks, market: sum / count });
  }
  if (!completed.length) return { horizon, days: 0, picks: 0 };
  const all = completed.flatMap((d) => d.picks.map((p) => ({ ret: p.ret, market: d.market })));
  const avg = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;
  return {
    horizon,
    days: completed.length,
    picks: all.length,
    from: completed[completed.length - 1].date,
    to: completed[0].date,
    avgReturnPct: Number((avg(all.map((x) => x.ret)) * 100).toFixed(2)),
    marketReturnPct: Number((avg(completed.map((d) => d.market)) * 100).toFixed(2)),
    beatMarket: all.filter((x) => x.ret > x.market).length,
  };
}

function readHistory() {
  try {
    const doc = JSON.parse(fs.readFileSync(HISTORY_FILE, 'utf8'));
    return Array.isArray(doc?.days) ? doc.days : [];
  } catch {
    return [];
  }
}

function writeHistory(days) {
  fs.writeFileSync(HISTORY_FILE, JSON.stringify({ version: 1, days }, null, 2), 'utf8');
}

// Spreads the first fetches over several days: a different, stable order each day.
function seededShuffle(items, seedText) {
  let seed = 0;
  for (const ch of seedText) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) >>> 0;
    return seed / 4294967296;
  };
  return items
    .map((item) => [rand(), item])
    .sort((a, b) => a[0] - b[0])
    .map(([, item]) => item);
}

// Fetches up to `budget` series, two at a time. Stops early when the sources
// keep failing, which usually means they are throttling this IP: hammering
// them would only prolong the block.
const MAX_CONSECUTIVE_FAILURES = 8;

async function fetchMissing(cands, budget, concurrency = 2) {
  const queue = cands.slice(0, budget);
  const fetched = new Map();
  let failures = 0;
  const worker = async () => {
    while (queue.length && failures < MAX_CONSECUTIVE_FAILURES) {
      const cand = queue.shift();
      const bars = await fetchQfqBars(cand);
      if (bars.length) {
        fetched.set(cand.code, bars.slice(-KEEP_BARS));
        failures = 0;
      } else {
        failures += 1;
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  if (failures >= MAX_CONSECUTIVE_FAILURES) {
    log(`选股：日K接口连续 ${failures} 次失败，可能被限流，本次停止抓取`);
  }
  return fetched;
}

// The engine's daily cache for a pick, so the reports can describe it without
// another K-line request.
function cachePickBars(r, today) {
  const key = String(r.secid).replace(/[^0-9A-Za-z]/g, '_');
  const file = path.join(DATA_DIR, 'daily', `stock_${key}.json`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    JSON.stringify({
      secid: r.secid,
      type: 'stock',
      name: r.cand.name,
      fetchedAt: Date.now(),
      fetchedDate: today,
      bars: r.bars,
    }),
    'utf8'
  );
}

export async function runDailyPicks(config) {
  ensureDirs();
  const picksCfg = config.picks || {};
  const boards = boardsOf(picksCfg);
  const today = getCNParts().date;
  const holdings = new Set(
    (config.stocks || []).filter((s) => s.holding).map((s) => String(s.code))
  );

  log(
    `每日选股开始：扫描全市场（板块：${Object.entries(boards)
      .filter(([, on]) => on)
      .map(([name]) => name)
      .join('+') || '无'}）`
  );
  const rows = await fetchUniverse(picksCfg);
  const universe = [];
  const seenCodes = new Set();
  for (const row of rows) {
    const cand = eligible(row, picksCfg, boards);
    if (!cand || seenCodes.has(cand.code)) continue;
    seenCodes.add(cand.code);
    universe.push(cand);
  }

  // Bring each stock's cached 前复权 series up to today.
  const barsByCode = new Map();
  const toFetch = [];
  let appended = 0;
  for (const cand of universe) {
    const merged = mergeTodayBar(readKlineCache(cand.code), cand, today);
    if (merged.needsFetch) {
      toFetch.push(cand);
      continue;
    }
    barsByCode.set(cand.code, merged.bars);
    if (merged.appended) {
      writeCache(cand.code, merged.bars);
      appended += 1;
    }
  }
  const budget = Math.max(0, Number(picksCfg.maxKlineFetch ?? 100));
  const fetched = await fetchMissing(seededShuffle(toFetch, today), budget);
  for (const [code, bars] of fetched) {
    writeCache(code, bars);
    barsByCode.set(code, bars);
  }
  log(
    `每日选股：可选 ${universe.length} 只，日K缓存续上 ${appended} 只，新抓 ${fetched.size}/${toFetch.length} 只，覆盖 ${barsByCode.size} 只`
  );

  // Past picks may have dropped out of today's universe (limit-up, low
  // turnover...). Keep the ones still inside their holding window current, so
  // the review can finish them; older ones only need what is cached.
  const history = readHistory();
  const horizon = Number(picksCfg.reviewHorizonDays ?? 5);
  const stale = [];
  history.forEach((day, idx) => {
    const open = idx >= history.length - (horizon + 2);
    for (const p of day.picks || []) {
      if (barsByCode.has(p.code) || stale.some((c) => c.code === p.code)) continue;
      const bars = readKlineCache(p.code);
      if (open && bars[bars.length - 1]?.date !== today) {
        const market = /^6/.test(p.code) ? '1' : '0';
        stale.push({
          code: p.code,
          name: p.name,
          symbol: `${market === '1' ? 'sh' : 'sz'}${p.code}`,
          secid: `${market}.${p.code}`,
        });
      } else if (bars.length) {
        barsByCode.set(p.code, bars);
      }
    }
  });
  for (const [code, bars] of await fetchMissing(stale, stale.length)) {
    writeCache(code, bars);
    barsByCode.set(code, bars);
  }

  const results = [];
  for (const cand of universe) {
    if (holdings.has(cand.code)) continue;
    const bars = barsByCode.get(cand.code);
    if (!bars || bars[bars.length - 1].date !== today) continue;
    const evaluated = evaluateCandidate(cand, bars, picksCfg);
    if (evaluated) results.push(evaluated);
  }

  results.sort((a, b) => b.potential - a.potential || b.score - a.score);
  const count = Math.max(1, Number(picksCfg.count ?? 3));
  const top = results.slice(0, count);
  if (!top.length) {
    throw new Error('每日选股没有得到符合条件的股票，保留上一批精选');
  }

  const picks = top.map((r) => ({
    key: `pick_${r.cand.code}`,
    name: r.cand.name,
    code: r.cand.code,
    secid: r.secid,
    autoPick: true,
    pickDate: today,
    dataDate: r.lastDate,
    pickScore: Number(r.potential.toFixed(3)),
    score: Number(r.score.toFixed(3)),
    reason: r.reason,
  }));
  for (const r of top) {
    try {
      cachePickBars(r, today);
    } catch (error) {
      log(`选股：写入 ${r.cand.name} 日K缓存失败：${error?.message || error}`);
    }
  }

  const nextHistory = [
    ...history.filter((d) => d.date !== today),
    { date: today, picks: picks.map((p) => ({ code: p.code, name: p.name })) },
  ]
    .sort((a, b) => (a.date < b.date ? -1 : 1))
    .slice(-HISTORY_DAYS);
  writeHistory(nextHistory);
  const review = reviewPicks(nextHistory, barsByCode, {
    horizon,
    days: Number(picksCfg.reviewDays ?? 20),
  });

  const doc = {
    version: 2,
    generatedAt: new Date().toISOString(),
    analysisDate: today,
    dataDate: picks[0].dataDate,
    boards,
    universe: {
      listed: rows.length,
      eligible: universe.length,
      covered: barsByCode.size,
      evaluated: results.length,
      fetched: fetched.size,
      pendingFetch: toFetch.length - fetched.size,
    },
    review,
    picks,
    topCandidates: results.slice(0, 12).map((r) => ({
      code: r.cand.code,
      name: r.cand.name,
      pickScore: Number(r.potential.toFixed(3)),
      score: Number(r.score.toFixed(3)),
      reason: r.reason,
    })),
  };
  fs.writeFileSync(PICKS_FILE, JSON.stringify(doc, null, 2), 'utf8');
  log(
    `每日选股完成：${picks.map((p) => `${p.name}(${p.code})[${p.pickScore}]`).join('、')}`
  );
  return doc;
}
