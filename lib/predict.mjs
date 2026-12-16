import { clamp, fmtPct } from './util.mjs';

export const MIN_DAILY_BARS = 65;

// Weighted technical score in [-1, 1]. Only the daily picker still uses it to
// rank candidates; reports no longer turn it into "up probabilities", because a
// walk-forward check showed those probabilities had no predictive value.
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
  const rocOf = (n) =>
    i >= n && bars[i - n]?.close ? (b.close / bars[i - n].close - 1) * 100 : null;
  return {
    close: b.close,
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
    roc5: rocOf(5),
    roc20: rocOf(20),
  };
}

// Where the price sits against its moving averages. This describes the chart
// as it is; it is not a forecast.
export function trendState(t) {
  const { close, ma5, ma20, ma60 } = t || {};
  if (![close, ma5, ma20].every(Number.isFinite)) return { label: '数据不足', stance: 'neutral' };
  const has60 = Number.isFinite(ma60);
  if (close >= ma20 && ma5 >= ma20 && (!has60 || ma20 >= ma60)) {
    return { label: '均线多头', stance: 'strong' };
  }
  if (close < ma20 && ma5 < ma20 && (!has60 || ma20 < ma60)) {
    return { label: '均线空头', stance: 'weak' };
  }
  return close >= ma20
    ? { label: '20日线上方震荡', stance: 'neutral' }
    : { label: '20日线下方震荡', stance: 'neutral' };
}

export function techSummary(t) {
  if (!t) return '数据不足';
  const parts = [trendState(t).label];
  if (Number.isFinite(t.rsi)) {
    const note = t.rsi >= 75 ? '超买' : t.rsi <= 25 ? '超卖' : '';
    parts.push(`RSI ${t.rsi.toFixed(0)}${note}`);
  }
  if (Number.isFinite(t.macdHist)) parts.push(t.macdHist >= 0 ? 'MACD红柱' : 'MACD绿柱');
  if (Number.isFinite(t.ma20DistPct)) parts.push(`距20日线${fmtPct(t.ma20DistPct, 1)}`);
  return parts.join('，');
}

export function buildDailySignal({ bars, ind, currentIndex }) {
  if (!bars?.length || currentIndex < MIN_DAILY_BARS) return null;
  const tech = techInfo(bars, ind, currentIndex);
  if (!tech || !Number.isFinite(tech.ma20)) return null;
  const state = trendState(tech);
  return {
    trend: state.label,
    stance: state.stance,
    levels: keyLevels(bars, ind, currentIndex),
    tech,
    bars: bars.length,
  };
}
