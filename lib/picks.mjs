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

function eligible(row, picksCfg, boards) {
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

  // 只选主板 + 创业板，排除科创板/北交所；涨停、跌停当天不追。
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
  };
}

async function fetchSinaPage(picksCfg, sort, page) {
  const base = picksCfg.sinaBase || DEFAULT_SINA_BASE;
  const node = picksCfg.sinaNode || 'hs_a';
  const num = Number(picksCfg.sinaPageSize ?? 80);
  const url =
    `${base}?page=${page}&num=${num}&sort=${encodeURIComponent(sort)}&asc=0` +
    `&node=${encodeURIComponent(node)}&symbol=&_s_r_a=page`;
  const data = await fetchJson(url, {
    timeoutMs: 15000,
    retries: 1,
    hostGapMs: 250,
    referer: 'https://finance.sina.com.cn/',
  });
  return Array.isArray(data) ? data : [];
}

async function fetchSinaKline(symbol, datalen = 160) {
  const url =
    'https://money.finance.sina.com.cn/quotes_service/api/json_v2.php/' +
    `CN_MarketData.getKLineData?symbol=${encodeURIComponent(symbol)}&scale=240&ma=no&datalen=${datalen}`;
  const data = await fetchJson(url, {
    timeoutMs: 15000,
    retries: 1,
    hostGapMs: 250,
    referer: 'https://finance.sina.com.cn/',
  });
  if (!Array.isArray(data)) return [];
  const bars = data.map((x) => ({
    date: String(x.day),
    open: Number(x.open),
    close: Number(x.close),
    high: Number(x.high),
    low: Number(x.low),
    vol: Number(x.volume),
    amount: 0,
    amp: 0,
    pct: 0,
    chg: 0,
    turnover: 0,
  }));
  for (let i = 0; i < bars.length; i++) {
    if (i === 0) continue;
    const prev = bars[i - 1].close;
    if (prev) {
      bars[i].pct = (bars[i].close / prev - 1) * 100;
      bars[i].chg = bars[i].close - prev;
      bars[i].amp = ((bars[i].high - bars[i].low) / prev) * 100;
    }
  }
  return bars.filter((b) => Number.isFinite(b.close));
}

function cachePickBars(r, today) {
  const key = String(r.secid).replace(/[^0-9A-Za-z]/g, '_');
  const file = path.join(DATA_DIR, 'daily', `stock_${key}.json`);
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

async function collectCandidates(picksCfg) {
  const lists = [
    ['changepercent', Number(picksCfg.listPages?.changepercent ?? 6)],
    ['turnoverratio', Number(picksCfg.listPages?.turnoverratio ?? 4)],
    ['amount', Number(picksCfg.listPages?.amount ?? 3)],
  ];
  const perList = Math.max(1, Number(picksCfg.candidatePerList ?? 15));
  const boards = boardsOf(picksCfg);
  const map = new Map();
  let seenRows = 0;
  let eligibleRows = 0;

  for (const [sort, maxPages] of lists) {
    let got = 0;
    for (let page = 1; page <= maxPages && got < perList; page++) {
      let rows = [];
      try {
        rows = await fetchSinaPage(picksCfg, sort, page);
      } catch (error) {
        log(`选股：新浪 ${sort} 第${page}页失败：${error?.message || error}`);
        break;
      }
      if (!rows.length) break;
      for (const row of rows) {
        seenRows += 1;
        const cand = eligible(row, picksCfg, boards);
        if (!cand) continue;
        eligibleRows += 1;
        if (map.has(cand.code)) {
          const existing = map.get(cand.code);
          if (!existing.sources.includes(sort)) existing.sources.push(sort);
        } else {
          map.set(cand.code, { ...cand, sources: [sort] });
        }
        got += 1;
        if (got >= perList) break;
      }
    }
    log(`选股：${sort} 榜取到 ${got} 只候选`);
  }
  return { candidates: [...map.values()], seenRows, eligibleRows };
}

function evaluateCandidate(cand, bars, picksCfg) {
  const debug = (reason) => {
    if (process.env.STOCK_PICKS_DEBUG) {
      console.error(`选股跳过 ${cand.name}(${cand.code})：${reason}`);
    }
  };
  if (!Array.isArray(bars) || bars.length < 75) {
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

export async function runDailyPicks(config) {
  ensureDirs();
  const picksCfg = config.picks || {};
  const boards = boardsOf(picksCfg);
  const today = getCNParts().date;
  const holdings = new Set(
    (config.stocks || []).filter((s) => s.holding).map((s) => String(s.code))
  );

  log(
    `每日选股开始：抓取新浪活跃榜（板块：${Object.entries(boards)
      .filter(([, on]) => on)
      .map(([name]) => name)
      .join('+') || '无'}）`
  );
  const { candidates, seenRows, eligibleRows } = await collectCandidates(picksCfg);
  let filtered = candidates.filter((c) => !holdings.has(c.code));
  const maxFetch = Math.max(1, Number(picksCfg.maxKlineFetch ?? 60));
  if (filtered.length > maxFetch) filtered = filtered.slice(0, maxFetch);
  log(`每日选股：候选 ${candidates.length}，排除持仓后取 ${filtered.length} 只查日K`);
  if (process.env.STOCK_PICKS_DEBUG) {
    console.error(`候选清单：${filtered.map((c) => `${c.name}(${c.code})`).join('、')}`);
  }

  const results = [];
  for (const cand of filtered) {
    let bars = [];
    try {
      bars = await fetchSinaKline(cand.symbol, 160);
    } catch (error) {
      log(`选股：新浪日K失败 ${cand.name}(${cand.code})：${error?.message || error}`);
    }
    if (!bars.length) {
      try {
        bars = await getKline(cand.secid, { klt: 101, lmt: 160, fqt: 1 });
      } catch (error) {
        log(`选股：${cand.name}(${cand.code}) 东财日K失败：${error?.message || error}`);
      }
    }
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

  const doc = {
    version: 1,
    generatedAt: new Date().toISOString(),
    analysisDate: today,
    dataDate: picks[0].dataDate,
    boards,
    universe: {
      seenRows,
      eligibleRows,
      candidates: candidates.length,
      evaluated: results.length,
    },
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
