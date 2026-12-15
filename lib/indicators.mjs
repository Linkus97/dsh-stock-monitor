export function sma(values, n) {
  const out = new Array(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = Number(values[i]);
    if (!Number.isFinite(v)) {
      sum = 0;
      continue;
    }
    sum += v;
    if (i >= n) sum -= Number(values[i - n]) || 0;
    if (i >= n - 1) out[i] = sum / n;
  }
  return out;
}

export function ema(values, n) {
  const out = new Array(values.length).fill(null);
  const k = 2 / (n + 1);
  let prev = null;
  let seedSum = 0;
  for (let i = 0; i < values.length; i++) {
    const v = Number(values[i]);
    if (!Number.isFinite(v)) continue;
    if (prev === null) {
      seedSum += v;
      if (i >= n - 1) {
        prev = seedSum / n;
        out[i] = prev;
      }
    } else {
      prev = v * k + prev * (1 - k);
      out[i] = prev;
    }
  }
  return out;
}

export function rsi(values, period = 14) {
  const out = new Array(values.length).fill(null);
  let avgGain = 0;
  let avgLoss = 0;
  let seedGain = 0;
  let seedLoss = 0;
  for (let i = 1; i < values.length; i++) {
    const diff = Number(values[i]) - Number(values[i - 1]);
    if (!Number.isFinite(diff)) continue;
    const gain = Math.max(diff, 0);
    const loss = Math.max(-diff, 0);
    if (i <= period) {
      seedGain += gain;
      seedLoss += loss;
      if (i === period) {
        avgGain = seedGain / period;
        avgLoss = seedLoss / period;
        out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
      }
    } else {
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
      out[i] = avgLoss === 0 ? (avgGain === 0 ? 50 : 100) : 100 - 100 / (1 + avgGain / avgLoss);
    }
  }
  return out;
}

export function macd(values, fast = 12, slow = 26, signal = 9) {
  const e1 = ema(values, fast);
  const e2 = ema(values, slow);
  const dif = values.map((_, i) =>
    e1[i] !== null && e2[i] !== null ? e1[i] - e2[i] : null
  );
  const dea = new Array(values.length).fill(null);
  const k = 2 / (signal + 1);
  let prev = null;
  let seed = [];
  for (let i = 0; i < dif.length; i++) {
    if (dif[i] === null) continue;
    seed.push(dif[i]);
    if (seed.length === signal) {
      prev = seed.reduce((a, b) => a + b, 0) / signal;
      dea[i] = prev;
    } else if (seed.length > signal) {
      prev = dif[i] * k + prev * (1 - k);
      dea[i] = prev;
    }
  }
  const hist = dif.map((d, i) =>
    d !== null && dea[i] !== null ? (d - dea[i]) * 2 : null
  );
  return { dif, dea, hist };
}

export function atr(bars, period = 14) {
  const out = new Array(bars.length).fill(null);
  const tr = bars.map((b, i) => {
    if (i === 0) return b.high - b.low;
    const pc = bars[i - 1].close;
    return Math.max(b.high - b.low, Math.abs(b.high - pc), Math.abs(b.low - pc));
  });
  let prev = null;
  let sum = 0;
  for (let i = 0; i < tr.length; i++) {
    if (i < period) {
      sum += tr[i];
      if (i === period - 1) {
        prev = sum / period;
        out[i] = prev;
      }
    } else {
      prev = (prev * (period - 1) + tr[i]) / period;
      out[i] = prev;
    }
  }
  return out;
}

export function buildIndicators(bars) {
  const closes = bars.map((b) => Number(b.close));
  const vols = bars.map((b) => Number(b.vol) || 0);
  return {
    ma5: sma(closes, 5),
    ma10: sma(closes, 10),
    ma20: sma(closes, 20),
    ma60: sma(closes, 60),
    volMa5: sma(vols, 5),
    volMa20: sma(vols, 20),
    rsi14: rsi(closes, 14),
    macd: macd(closes, 12, 26, 9),
    atr14: atr(bars, 14),
  };
}
