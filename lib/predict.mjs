import { clamp } from './util.mjs';

export const MIN_DAILY_BARS = 65;
export const MIN_INTRADAY_BARS = 45;

export function trendLabel(score) {
  if (score === null || score === undefined || !Number.isFinite(score)) return '数据不足';
  if (score >= 0.35) return '强势偏多';
  if (score >= 0.12) return '偏多';
  if (score <= -0.35) return '弱势偏空';
  if (score <= -0.12) return '偏空';
  return '震荡';
}

export function dailyScore(ind, bars, i) {
  if (!Number.isFinite(bars?.[i]?.close)) return null;
  const b = bars[i];
  const ma5 = ind.ma5[i];
  const ma10 = ind.ma10[i];
  const ma20 = ind.ma20[i];
  const ma60 = ind.ma60[i];
  const r = ind.rsi14[i];
  const h = ind.macd.hist[i];
  const a = ind.atr14[i];
  if (![ma5, ma10, ma20, ma60, r, h, a].every(Number.isFinite)) return null;

  const atr = Math.max(a, b.close * 0.005);
  const trend5 = Math.tanh((b.close - ma5) / (1.5 * atr));
  const trend20 = Math.tanh((b.close - ma20) / (2.5 * atr));
  const maCross =
    0.5 * Math.tanh((ma5 - ma10) / (1.5 * atr)) +
    0.5 * Math.tanh((ma10 - ma20) / (2 * atr));
  const trend60 = Math.tanh((ma20 - ma60) / (3 * atr));

  let rsiC = clamp((r - 50) / 50, -1, 1);
  if (r > 75) rsiC -= (r - 75) / 50;
  if (r < 25) rsiC += (25 - r) / 50;
  rsiC = clamp(rsiC, -1, 1);

  const macdC = Math.tanh(h / (0.8 * atr));
  let roc = 0;
  if (i >= 5 && Number.isFinite(bars[i - 5]?.close)) {
    roc = (b.close / bars[i - 5].close - 1) * 100;
  }
  const rocC = Math.tanh(roc / 5);

  const volPrev = ind.volMa5[i - 1] ?? ind.volMa5[i] ?? b.vol;
  const vRatio = volPrev > 0 ? (b.vol || 0) / volPrev : 1;
  const pct = Number.isFinite(b.pct)
    ? b.pct
    : i > 0 && bars[i - 1].close
      ? (b.close / bars[i - 1].close - 1) * 100
      : 0;
  const dir = pct >= 0 ? 1 : -1;
  let volC = 0;
  if (vRatio > 1.15) volC = dir * clamp((vRatio - 1) / 1.5, 0, 1);
  else if (vRatio < 0.7) volC = dir * 0.2;

  const span = b.high - b.low || 1e-9;
  const posC = clamp(((b.close - b.low) / span) * 2 - 1, -1, 1);

  const score =
    0.16 * trend5 +
    0.14 * trend20 +
    0.12 * maCross +
    0.08 * trend60 +
    0.14 * rsiC +
    0.14 * macdC +
    0.12 * rocC +
    0.08 * volC +
    0.02 * posC;
  return clamp(score, -1, 1);
}

export function intradayScore(ind, bars, i) {
  if (!Number.isFinite(bars?.[i]?.close)) return null;
  const b = bars[i];
  const ma5 = ind.ma5[i];
  const ma20 = ind.ma20[i];
  const r = ind.rsi14[i];
  const h = ind.macd.hist[i];
  const a = ind.atr14[i];
  if (![ma5, ma20, r, h, a].every(Number.isFinite)) return null;

  const atr = Math.max(a, b.close * 0.003);
  const trend5 = Math.tanh((b.close - ma5) / (1.5 * atr));
  const trend20 = Math.tanh((b.close - ma20) / (2.5 * atr));
  const maCross = Math.tanh((ma5 - ma20) / (2 * atr));

  let rsiC = clamp((r - 50) / 50, -1, 1);
  if (r > 75) rsiC -= (r - 75) / 50;
  if (r < 25) rsiC += (25 - r) / 50;
  rsiC = clamp(rsiC, -1, 1);

  const macdC = Math.tanh(h / (0.8 * atr));
  let roc = 0;
  if (i >= 4 && Number.isFinite(bars[i - 4]?.close)) {
    roc = (b.close / bars[i - 4].close - 1) * 100;
  }
  const rocC = Math.tanh(roc / 2);

  const volPrev = ind.volMa5[i - 1] ?? ind.volMa5[i] ?? b.vol;
  const vRatio = volPrev > 0 ? (b.vol || 0) / volPrev : 1;
  const dir = b.close >= (bars[i - 1]?.close ?? b.close) ? 1 : -1;
  let volC = 0;
  if (vRatio > 1.3) volC = dir * clamp((vRatio - 1) / 1.5, 0, 1);
  else if (vRatio < 0.6) volC = dir * 0.2;

  const span = b.high - b.low || 1e-9;
  const posC = clamp(((b.close - b.low) / span) * 2 - 1, -1, 1);

  const score =
    0.22 * trend5 +
    0.14 * trend20 +
    0.10 * maCross +
    0.14 * rsiC +
    0.14 * macdC +
    0.12 * rocC +
    0.08 * volC +
    0.06 * posC;
  return clamp(score, -1, 1);
}

export function forwardPairs({
  bars,
  ind,
  scoreFn,
  kind = 'close',
  horizon = 1,
  completeCount,
  lookback = 260,
  minIndex = 60,
}) {
  const pairs = [];
  const maxI = kind === 'open' ? completeCount - 2 : completeCount - 1 - horizon;
  const start = Math.max(minIndex, maxI - lookback + 1);
  for (let i = start; i <= maxI; i++) {
    const score = scoreFn(ind, bars, i);
    if (score === null) continue;
    let fwd = null;
    if (kind === 'open') {
      const open = bars[i + 1]?.open;
      if (Number.isFinite(open) && bars[i].close) fwd = open / bars[i].close - 1;
    } else {
      const close = bars[i + horizon]?.close;
      if (Number.isFinite(close) && bars[i].close) fwd = close / bars[i].close - 1;
    }
    if (Number.isFinite(fwd)) pairs.push({ s: score, fwd });
  }
  return pairs;
}

export function estimate(pairs, score, minSample = 15) {
  if (!Number.isFinite(score) || !Array.isArray(pairs) || pairs.length === 0) {
    return {
      pUp: 0.5,
      sample: 0,
      avg: 0,
      median: 0,
      q25: 0,
      q75: 0,
      confidence: '低',
      tol: null,
    };
  }
  let chosen = [];
  let tolUsed = null;
  for (const tol of [0.12, 0.2, 0.3, 0.45]) {
    const sel = pairs.filter((p) => Math.abs(p.s - score) <= tol);
    if (sel.length >= minSample || tol === 0.45) {
      chosen = sel;
      tolUsed = tol;
      break;
    }
  }
  if (!chosen.length) {
    chosen = pairs;
    tolUsed = null;
  }
  const fwds = chosen.map((p) => p.fwd).sort((a, b) => a - b);
  const up = chosen.filter((p) => p.fwd > 0).length;
  const avg = fwds.reduce((a, b) => a + b, 0) / fwds.length;
  const median = fwds[Math.floor(fwds.length / 2)];
  const q25 = fwds[Math.floor(fwds.length * 0.25)];
  const q75 = fwds[Math.floor(fwds.length * 0.75)];
  const confidence = chosen.length >= 30 ? '中高' : chosen.length >= 15 ? '中' : '低';
  return {
    pUp: up / chosen.length,
    sample: chosen.length,
    avg,
    median,
    q25,
    q75,
    confidence,
    tol: tolUsed,
  };
}

export function keyLevels(bars, ind, i) {
  const b = bars[i];
  if (!b) return { support: null, resistance: null, low20: null, high20: null, pivot: null };
  const close = b.close;
  const recent = bars.slice(Math.max(0, i - 19), i + 1);
  const low20 = Math.min(...recent.map((x) => x.low));
  const high20 = Math.max(...recent.map((x) => x.high));
  const prev = bars[i - 1] || bars[i];
  const pivot = (prev.high + prev.low + prev.close) / 3;
  const candidates = [
    low20,
    high20,
    pivot,
    2 * pivot - prev.high,
    2 * pivot - prev.low,
    ind.ma5[i],
    ind.ma10?.[i],
    ind.ma20[i],
    ind.ma60?.[i],
  ].filter((v) => typeof v === 'number' && Number.isFinite(v));
  let support = null;
  let resistance = null;
  for (const v of candidates) {
    if (v <= close && (support === null || v > support)) support = v;
    if (v >= close && (resistance === null || v < resistance)) resistance = v;
  }
  return { support, resistance, low20, high20, pivot };
}

export function techInfo(bars, ind, i) {
  const b = bars[i];
  if (!b) return null;
  const ma5 = ind.ma5[i];
  const ma20 = ind.ma20[i];
  const ma60 = ind.ma60[i];
  const volPrev = ind.volMa5[i - 1] ?? ind.volMa5[i] ?? b.vol;
  return {
    rsi: ind.rsi14[i],
    macdHist: ind.macd.hist[i],
    ma5,
    ma10: ind.ma10?.[i],
    ma20,
    ma60,
    atr: ind.atr14?.[i],
    aboveMa5: Number.isFinite(ma5) ? b.close >= ma5 : null,
    aboveMa20: Number.isFinite(ma20) ? b.close >= ma20 : null,
    aboveMa60: Number.isFinite(ma60) ? b.close >= ma60 : null,
    ma20DistPct: Number.isFinite(ma20) && ma20 ? (b.close / ma20 - 1) * 100 : null,
    volRatio5: volPrev > 0 ? (b.vol || 0) / volPrev : null,
  };
}

export function buildDailySignal({ bars, ind, currentIndex, completeCount }) {
  if (!bars?.length || currentIndex < MIN_DAILY_BARS) return null;
  const score = dailyScore(ind, bars, currentIndex);
  if (score === null) return null;
  const pairsOpen = forwardPairs({
    bars, ind, scoreFn: dailyScore, kind: 'open', horizon: 1, completeCount,
  });
  const pairsNext = forwardPairs({
    bars, ind, scoreFn: dailyScore, kind: 'close', horizon: 1, completeCount,
  });
  const pairs5 = forwardPairs({
    bars, ind, scoreFn: dailyScore, kind: 'close', horizon: 5, completeCount,
  });
  return {
    score,
    trend: trendLabel(score),
    nextOpen: estimate(pairsOpen, score),
    nextClose: estimate(pairsNext, score),
    next5: estimate(pairs5, score),
    levels: keyLevels(bars, ind, currentIndex),
    tech: techInfo(bars, ind, currentIndex),
    bars: bars.length,
  };
}

export function buildIntradaySignal({ bars, ind, currentIndex, completeCount }) {
  if (!bars?.length || currentIndex < MIN_INTRADAY_BARS) return null;
  const score = intradayScore(ind, bars, currentIndex);
  if (score === null) return null;
  const pairs1 = forwardPairs({
    bars, ind, scoreFn: intradayScore, kind: 'close', horizon: 1, completeCount,
    lookback: 400, minIndex: 45,
  });
  const pairs4 = forwardPairs({
    bars, ind, scoreFn: intradayScore, kind: 'close', horizon: 4, completeCount,
    lookback: 400, minIndex: 45,
  });
  return {
    score,
    trend: trendLabel(score),
    next15m: estimate(pairs1, score, 12),
    next1h: estimate(pairs4, score, 12),
    levels: keyLevels(bars, ind, currentIndex),
    tech: techInfo(bars, ind, currentIndex),
    bars: bars.length,
  };
}
