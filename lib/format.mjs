import {
  fmtAmount,
  fmtFlow,
  fmtNum,
  fmtPct,
  fmtPrice,
} from './util.mjs';
import { selectTopNews, shortNewsText } from './news.mjs';
import { readDailyBars } from './engine.mjs';

function byKey(items, key) {
  return items.find((x) => x.key === key);
}

function prob(est) {
  if (!est || !est.sample) return '样本不足';
  return `${Math.round(est.pUp * 100)}%（样本${est.sample}）`;
}

function probDetail(est) {
  if (!est || !est.sample) return '样本不足';
  return `${Math.round(est.pUp * 100)}%（样本${est.sample}，均值${fmtPct(est.avg * 100)}，区间${fmtPct(est.q25 * 100)}~${fmtPct(est.q75 * 100)}）`;
}

export function directionFromProb(p) {
  if (!Number.isFinite(p)) return '数据不足';
  if (p >= 0.58) return '偏多';
  if (p >= 0.53) return '震荡偏多';
  if (p <= 0.42) return '偏空';
  if (p <= 0.47) return '震荡偏空';
  return '震荡';
}

function quoteText(item) {
  const q = item.quote;
  if (!q || q.price == null) return `${item.name} --`;
  return `${item.name} ${fmtPrice(q.price)} ${fmtPct(q.pct)}`;
}

export function indicesLine(snapshot) {
  const keys = ['sh', 'sz', 'cyb', 'kc50', 'hs300', 'zz1000', 'bz50'];
  return keys
    .map((key) => byKey(snapshot.indices, key))
    .filter(Boolean)
    .map(quoteText)
    .join('｜');
}

export function globalsLine(snapshot) {
  const keys = ['dji', 'ixic', 'spx', 'hsi', 'hstech', 'n225', 'sx5e'];
  return keys
    .map((key) => byKey(snapshot.globalIndices, key))
    .filter(Boolean)
    .map((item) => `${item.name} ${fmtPct(item.quote?.pct)}`)
    .join('｜');
}

export function breadthLine(snapshot) {
  const b = snapshot.breadth || {};
  const t = snapshot.turnover || {};
  const mode = snapshot.mode;
  const label = mode === 'preopen' ? '昨日成交' : '今日成交';
  let out = `${label} ${fmtAmount(t.amount)}`;
  if (mode !== 'preopen' && t.ratioPct !== null && t.ratioPct !== undefined) {
    const compare = mode === 'close' ? '较昨日' : '较昨日同期约';
    out += `（${compare} ${t.ratioPct >= 0 ? '+' : ''}${t.ratioPct.toFixed(1)}%）`;
  }
  if (b.total) {
    out += `｜涨 ${b.up} 跌 ${b.down} 平 ${b.flat}｜上涨占比 ${Math.round((b.upRatio || 0) * 100)}%`;
  }
  if (snapshot.limit && snapshot.limit.up !== null && snapshot.limit.up !== undefined) {
    out += `｜涨停 ${snapshot.limit.up} 跌停 ${snapshot.limit.down ?? '--'}`;
  }
  return out;
}

export function sectorsLine(snapshot, { withFlow = true } = {}) {
  const rows = snapshot.sectors.filter((s) => s.quote && s.quote.pct != null);
  const sorted = [...rows].sort((a, b) => b.quote.pct - a.quote.pct);
  const top = new Set(sorted.slice(0, 2).map((x) => x.key));
  const bottom = new Set(sorted.slice(-1).map((x) => x.key));
  return snapshot.sectors
    .filter((s) => s.quote && s.quote.pct != null)
    .map((s) => {
      let text = `${s.name} ${fmtPct(s.quote.pct)}`;
      if (withFlow && (top.has(s.key) || bottom.has(s.key))) {
        text += `（主力${fmtFlow(s.quote.mainInflow)}）`;
      }
      return text;
    })
    .join('｜');
}

function stockText(s, mode) {
  const q = s.quote;
  if (!q || q.price == null) return `${s.name} --`;
  const qty =
    s.holding && Number.isFinite(Number(s.quantity)) && Number(s.quantity) > 0
      ? `｜持仓${Math.round(Number(s.quantity))}股`
      : '';
  if (mode === 'preopen') return `${s.name} ${fmtPrice(q.price)} ${fmtPct(q.pct)}（竞价）${qty}`;
  if (s.autoPick) {
    const trend = s.signal?.trend ? ` 波段${s.signal.trend}` : '';
    return `${s.name} ${fmtPrice(q.price)} ${fmtPct(q.pct)} 量比${fmtNum(q.volRatio, 2)}${trend}`;
  }
  const trend = s.signal ? ` 次日${directionFromProb(s.signal.nextClose?.pUp)}` : '';
  return `${s.name} ${fmtPrice(q.price)} ${fmtPct(q.pct)} 量比${fmtNum(q.volRatio, 2)}${trend}${qty}`;
}

export function stocksLine(snapshot, mode) {
  return snapshot.stocks.map((s) => stockText(s, mode)).join('｜');
}

export function holdingsLine(snapshot, mode) {
  return snapshot.stocks
    .filter((s) => s.holding)
    .map((s) => stockText(s, mode))
    .join('｜');
}

export function watchStocksLine(snapshot, mode) {
  return snapshot.stocks
    .filter((s) => !s.holding)
    .map((s) => stockText(s, mode))
    .join('｜');
}

function adviceContext(s) {
  const q = s.quote;
  const sig = s.signal;
  if (!q || !sig) return null;
  const t = sig.tech || {};
  const price = q.price;
  if (!Number.isFinite(price)) return null;
  const atr = Number.isFinite(t.atr) && t.atr > 0 ? t.atr : price * 0.02;
  const minGap = price * 0.008;
  const candidates = [
    sig.levels?.support,
    sig.levels?.resistance,
    sig.levels?.low20,
    sig.levels?.high20,
    sig.levels?.pivot,
    t.ma5,
    t.ma10,
    t.ma20,
    t.ma60,
  ].filter((v) => Number.isFinite(v) && v > 0);
  const below = candidates.filter((v) => v <= price - minGap);
  const above = candidates.filter((v) => v >= price + minGap);
  const cap = price * 0.08;
  let support = below.length ? Math.max(...below) : price - Math.min(1.5 * atr, cap);
  let resistance = above.length ? Math.min(...above) : price + Math.min(1.5 * atr, cap);
  if (price - support > cap) support = price - cap;
  if (resistance - price > cap) resistance = price + cap;
  const supText = fmtPrice(support);
  const resText = fmtPrice(resistance);
  const pUp = sig.nextClose?.pUp ?? 0.5;
  const score = sig.score ?? 0;
  const strong = score >= 0.22 && pUp >= 0.55 && t.aboveMa20 === true;
  const weak = score <= -0.22 || (pUp <= 0.44 && t.aboveMa20 === false);

  const notes = [];
  if (Number.isFinite(t.rsi) && t.rsi >= 75) notes.push(`RSI ${t.rsi.toFixed(0)} 超买，别追高`);
  if (Number.isFinite(t.rsi) && t.rsi <= 25) notes.push(`RSI ${t.rsi.toFixed(0)} 超卖，等企稳`);
  if (Number.isFinite(q.volRatio) && q.volRatio >= 1.8 && (q.pct ?? 0) < 0) {
    notes.push('放量下跌，注意风险');
  }
  if (Number.isFinite(q.volRatio) && q.volRatio < 0.6) {
    notes.push('量能偏弱，反弹持续性存疑');
  }
  return { q, sig, t, supText, resText, strong, weak, notes };
}

function stockAdvice(s) {
  const ctx = adviceContext(s);
  if (!ctx) return `${s.name}：数据不足，暂不给出技术建议`;
  const { strong, weak, supText, resText, notes } = ctx;
  let stance;
  let plan;
  if (strong) {
    stance = '偏强，持有为主';
    plan = `回踩 ${supText} 不破可继续持有；跌破 ${supText} 减仓，放量站稳 ${resText} 再看高`;
  } else if (weak) {
    stance = '偏弱，控制仓位';
    plan = `跌破 ${supText} 考虑减仓/止损；反弹到 ${resText} 不能放量站上则以减仓为主`;
  } else {
    stance = '震荡，持有观察';
    plan = `守住 ${supText} 继续观察；跌破 ${supText} 减仓，放量突破 ${resText} 再转强`;
  }
  return `${s.name}：${stance}｜${plan}${notes.length ? '｜' + notes.join('；') : ''}`;
}

export function watchAdviceText(s) {
  const ctx = adviceContext(s);
  if (!ctx) return `${s.name}：数据不足，暂不给出技术建议`;
  const { supText, resText, notes, sig, t } = ctx;
  const score = sig?.score ?? 0;
  const pUp = sig?.nextClose?.pUp ?? 0.5;
  const strong = score >= 0.22 && t?.aboveMa20 === true;
  const weak = score <= -0.22 || (pUp <= 0.44 && t?.aboveMa20 === false);
  let stance;
  let plan;
  if (strong) {
    stance = '偏强，可关注';
    plan = `回踩 ${supText} 不破再考虑关注；跌破 ${supText} 放弃，放量站稳 ${resText} 再看高`;
  } else if (weak) {
    stance = '偏弱，暂回避';
    plan = `跌破 ${supText} 回避；反弹 ${resText} 不过继续观望`;
  } else {
    stance = '震荡，先观察';
    plan = `守住 ${supText} 后再关注；跌破 ${supText} 放弃，放量突破 ${resText} 再转强`;
  }
  const reason = s.autoPick && s.reason ? `｜入选：${s.reason}` : '';
  return `${s.name}：${stance}｜${plan}${notes.length ? '｜' + notes.join('；') : ''}${reason}`;
}

export function holdingsAdviceLines(snapshot) {
  return snapshot.stocks
    .filter((s) => s.holding)
    .map((s) => `· ${stockAdvice(s)}`);
}

export function watchAdviceLines(snapshot) {
  return snapshot.stocks
    .filter((s) => !s.holding)
    .map((s) => `· ${watchAdviceText(s)}`);
}

function fmtSignedYuan(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '--';
  const abs = Math.abs(n).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const sign = n > 0 ? '+' : n < 0 ? '-' : '';
  return `${sign}${abs}元`;
}

export function holdingPnlLines(snapshot) {
  const holdings = snapshot.stocks.filter((s) => s.holding);
  const lines = [];
  const missing = [];
  let totalPnl = 0;
  let totalPrevValue = 0;
  let counted = 0;

  for (const s of holdings) {
    const q = s.quote;
    const qty = Number(s.quantity);
    if (!(qty > 0)) {
      missing.push(s.name);
      continue;
    }
    if (!q || q.price == null || q.prevClose == null) {
      missing.push(`${s.name}(缺行情)`);
      continue;
    }
    const pnl = qty * (q.price - q.prevClose);
    const pct = q.prevClose > 0 ? (q.price / q.prevClose - 1) * 100 : null;
    totalPnl += pnl;
    totalPrevValue += qty * q.prevClose;
    counted += 1;
    lines.push(`· ${s.name} ${qty}股：${fmtSignedYuan(pnl)}（${fmtPct(pct)}）`);
  }

  if (counted) {
    const pct = totalPrevValue > 0 ? (totalPnl / totalPrevValue) * 100 : null;
    lines.push(`合计：${fmtSignedYuan(totalPnl)}（${fmtPct(pct)}）`);
  }
  if (!counted) {
    lines.push('还没有设置持仓数量；在 QQ 私聊发“持仓数量 代码 股数”后，这里会按昨收计算当天盈亏。');
  } else if (missing.length) {
    lines.push(`未计入：${missing.join('、')}`);
  }
  return lines;
}

export function holdingCumulativePnlLines(snapshot) {
  const holdings = snapshot.stocks.filter((s) => s.holding);
  const lines = [];
  const missing = [];
  let totalPnl = 0;
  let totalCost = 0;
  let counted = 0;

  for (const s of holdings) {
    const q = s.quote;
    const qty = Number(s.quantity);
    const cost = Number(s.cost);
    if (!(qty > 0)) continue;
    if (!(cost > 0) || !q || q.price == null) {
      missing.push(cost > 0 ? `${s.name}(缺行情)` : s.name);
      continue;
    }
    const pnl = qty * (q.price - cost);
    const pct = cost > 0 ? (q.price / cost - 1) * 100 : null;
    totalPnl += pnl;
    totalCost += qty * cost;
    counted += 1;
    lines.push(`· ${s.name} ${qty}股：${fmtSignedYuan(pnl)}（${fmtPct(pct)}）`);
  }

  if (!counted) return [];
  const pct = totalCost > 0 ? (totalPnl / totalCost) * 100 : null;
  lines.push(`合计：${fmtSignedYuan(totalPnl)}（${fmtPct(pct)}）`);
  if (missing.length) lines.push(`未计入：${missing.join('、')}`);
  return lines;
}

function marketComposite(snapshot) {
  const keys = ['sh', 'sz', 'cyb', 'hs300', 'zz1000'];
  const probs = keys
    .map((k) => byKey(snapshot.indices, k)?.signal?.nextClose?.pUp)
    .filter((v) => Number.isFinite(v));
  if (!probs.length) return { pUp: 0.5, trend: '数据不足' };
  const pUp = probs.reduce((a, b) => a + b, 0) / probs.length;
  return { pUp, trend: directionFromProb(pUp) };
}

export function predictionLine(snapshot, mode) {
  const composite = marketComposite(snapshot);
  const keys = ['sh', 'cyb', 'hs300'];
  const parts = [];
  for (const key of keys) {
    const item = byKey(snapshot.indices, key);
    const sig = item?.signal;
    if (!sig) {
      parts.push(`${item?.name || key} 数据不足`);
      continue;
    }
    if (mode === 'preopen') {
      parts.push(
        `${item.name} ${directionFromProb(sig.nextClose?.pUp)}｜高开概率 ${prob(sig.nextOpen)}｜收盘上涨概率 ${prob(sig.nextClose)}`
      );
    } else if (mode === 'close') {
      parts.push(
        `${item.name} ${directionFromProb(sig.nextClose?.pUp)}｜明日高开概率 ${prob(sig.nextOpen)}｜明日收盘上涨概率 ${prob(sig.nextClose)}｜5日 ${prob(sig.next5)}`
      );
    } else {
      parts.push(
        `${item.name} ${directionFromProb(sig.nextClose?.pUp)}｜按当前形态推算次日上涨概率 ${prob(sig.nextClose)}`
      );
    }
  }
  return `大盘综合：${composite.trend}｜${parts.join('｜')}`;
}

export function globalForecastLine(snapshot) {
  const keys = ['hstech', 'hsi', 'ixic', 'spx'];
  return keys
    .map((key) => {
      const item = byKey(snapshot.globalIndices, key);
      if (!item) return null;
      const sig = item.signal;
      if (!sig) return `${item.name} 数据不足`;
      return `${item.name} ${directionFromProb(sig.nextClose?.pUp)}（下次收盘上涨 ${prob(sig.nextClose)}）`;
    })
    .filter(Boolean)
    .join('｜');
}

export function intradayLine(snapshot) {
  const keys = ['sh', 'sz', 'cyb'];
  const parts = [];
  for (const key of keys) {
    const item = byKey(snapshot.indices, key);
    const sig = item?.intradaySignal;
    if (!sig) continue;
    parts.push(`${item.name} ${directionFromProb(sig.next1h?.pUp)}（1小时上行概率 ${prob(sig.next1h)}，15分钟 ${prob(sig.next15m)}）`);
  }
  return parts.join('｜');
}

export function keyLine(snapshot) {
  const keys = ['sh', 'cyb', 'hs300'];
  return keys
    .map((key) => {
      const item = byKey(snapshot.indices, key);
      const lv = item?.signal?.levels;
      if (!item || !lv) return null;
      return `${item.name} 支撑 ${fmtPrice(lv.support)} / 压力 ${fmtPrice(lv.resistance)}`;
    })
    .filter(Boolean)
    .join('｜');
}

export function techLine(snapshot) {
  const parts = [];
  for (const key of ['sh', 'cyb']) {
    const item = byKey(snapshot.indices, key);
    const t = item?.signal?.tech;
    if (!item || !t) continue;
    const bits = [];
    if (t.aboveMa20 === true) bits.push('在20日线上方');
    else if (t.aboveMa20 === false) bits.push('在20日线下方');
    if (t.aboveMa5 === true) bits.push('站上5日线');
    else if (t.aboveMa5 === false) bits.push('跌破5日线');
    if (Number.isFinite(t.rsi)) bits.push(`RSI ${t.rsi.toFixed(0)}`);
    if (Number.isFinite(t.volRatio5)) bits.push(`量能/5日均量 ${t.volRatio5.toFixed(2)}`);
    parts.push(`${item.name} ${bits.join('，')}`);
  }
  return parts.join('｜');
}

function chunk(items, perLine = 1) {
  const n = Math.max(1, Number(perLine) || 1);
  const out = [];
  for (let i = 0; i < items.length; i += n) out.push(items.slice(i, i + n).join('｜'));
  return out;
}

const GLOBAL_SHORT = {
  dji: '道指',
  ixic: '纳指',
  spx: '标普500',
  hsi: '恒指',
  hstech: '恒生科技',
  n225: '日经225',
  sx5e: '欧股50',
};

export function globalsBlock(snapshot) {
  const keys = ['dji', 'ixic', 'spx', 'hsi', 'hstech', 'n225', 'sx5e'];
  const items = keys
    .map((key) => {
      const item = byKey(snapshot.globalIndices, key);
      if (!item) return null;
      return `${GLOBAL_SHORT[key] || item.name} ${fmtPct(item.quote?.pct)}`;
    })
    .filter(Boolean);
  return chunk(items, 3).join('\n');
}

function indexItems(snapshot, keys = null) {
  const wanted = keys || ['sh', 'sz', 'cyb', 'kc50', 'hs300', 'zz1000', 'bz50'];
  return wanted
    .map((key) => {
      const item = byKey(snapshot.indices, key);
      if (!item) return null;
      return quoteText(item);
    })
    .filter(Boolean);
}

export function indicesBlock(snapshot, keys = null, perLine = 1) {
  return chunk(indexItems(snapshot, keys), perLine).join('\n');
}

export function breadthBlock(snapshot) {
  const b = snapshot.breadth || {};
  const t = snapshot.turnover || {};
  const mode = snapshot.mode;
  const label = mode === 'preopen' ? '昨日成交' : '今日成交';
  let line1 = `${label} ${fmtAmount(t.amount)}`;
  if (mode !== 'preopen' && t.ratioPct !== null && t.ratioPct !== undefined) {
    const compare = mode === 'close' ? '较昨日' : '较昨日同期约';
    line1 += `（${compare} ${t.ratioPct >= 0 ? '+' : ''}${t.ratioPct.toFixed(1)}%）`;
  }
  const lines = [line1];
  if (b.total) {
    lines.push(`涨 ${b.up} / 跌 ${b.down} / 平 ${b.flat}（上涨占比 ${Math.round((b.upRatio || 0) * 100)}%）`);
  }
  if (snapshot.limit && snapshot.limit.up !== null && snapshot.limit.up !== undefined) {
    lines.push(`涨停 ${snapshot.limit.up} / 跌停 ${snapshot.limit.down ?? '--'}`);
  }
  return lines.join('\n');
}

function sectorItems(snapshot, withFlow = true) {
  const rows = snapshot.sectors.filter((s) => s.quote && s.quote.pct != null);
  const sorted = [...rows].sort((a, b) => b.quote.pct - a.quote.pct);
  const top = new Set(sorted.slice(0, 2).map((x) => x.key));
  const bottom = new Set(sorted.slice(-1).map((x) => x.key));
  return snapshot.sectors
    .filter((s) => s.quote && s.quote.pct != null)
    .map((s) => {
      let text = `${s.name} ${fmtPct(s.quote.pct)}`;
      if (withFlow && (top.has(s.key) || bottom.has(s.key))) {
        text += `（主力${fmtFlow(s.quote.mainInflow)}）`;
      }
      return text;
    });
}

export function sectorsBlock(snapshot, { withFlow = true, perLine = 3 } = {}) {
  return chunk(sectorItems(snapshot, withFlow), perLine).join('\n');
}

export function sectorMoverBlock(snapshot) {
  const rows = snapshot.sectors
    .filter((s) => s.quote && s.quote.pct != null)
    .sort((a, b) => b.quote.pct - a.quote.pct);
  if (!rows.length) return '';
  const fmt = (s) => `${s.name} ${fmtPct(s.quote.pct)}（主力${fmtFlow(s.quote.mainInflow)}）`;
  const top = rows.slice(0, 2).map(fmt);
  const bottom = rows.slice(-2).reverse().map(fmt);
  return [`涨幅居前：${top.join('｜')}`, `跌幅居前：${bottom.join('｜')}`].join('\n');
}

function stockItems(snapshot, mode, holding = null) {
  return snapshot.stocks
    .filter((s) => holding === null || Boolean(s.holding) === holding)
    .map((s) => stockText(s, mode));
}

export function stocksBlock(snapshot, mode, { holding = null, perLine = 1 } = {}) {
  return chunk(stockItems(snapshot, mode, holding), perLine).join('\n');
}

export function watchMoversBlock(snapshot) {
  const items = snapshot.stocks
    .filter((s) => !s.holding && s.quote && Math.abs(s.quote.pct ?? 0) >= 1)
    .sort((a, b) => Math.abs(b.quote.pct ?? 0) - Math.abs(a.quote.pct ?? 0))
    .slice(0, 3)
    .map((s) => stockText(s, 'intraday'));
  return items.join('｜');
}

export function boardsLabel(boards) {
  if (!boards) return '';
  const parts = [];
  if (boards.main !== false) parts.push('主板');
  if (boards.chinext === true) parts.push('创业板');
  if (boards.star === true) parts.push('科创板');
  return parts.join('+');
}

function watchSectionTitle(snapshot) {
  const hasAuto = snapshot.stocks.some((s) => !s.holding && s.autoPick);
  if (!hasAuto) return '【关注个股】';
  const label = boardsLabel(snapshot.picksBoards);
  return label ? `【关注个股·每日精选】（${label}）` : '【关注个股·每日精选】';
}

export function predictionLines(snapshot, mode) {
  const composite = marketComposite(snapshot);
  const lines = [`大盘综合：${composite.trend}`];
  for (const key of ['sh', 'cyb', 'hs300']) {
    const item = byKey(snapshot.indices, key);
    const sig = item?.signal;
    if (!item) continue;
    if (!sig) {
      lines.push(`${item.name} 数据不足`);
      continue;
    }
    if (mode === 'preopen') {
      lines.push(
        `${item.name} ${directionFromProb(sig.nextClose?.pUp)}｜高开概率 ${prob(sig.nextOpen)}｜收盘上涨概率 ${prob(sig.nextClose)}`
      );
    } else if (mode === 'close') {
      lines.push(
        `${item.name} ${directionFromProb(sig.nextClose?.pUp)}｜明日高开 ${prob(sig.nextOpen)}｜明日收盘上涨 ${prob(sig.nextClose)}｜5日 ${prob(sig.next5)}`
      );
    } else {
      lines.push(
        `${item.name} ${directionFromProb(sig.nextClose?.pUp)}｜按当前形态推算次日收盘上涨 ${prob(sig.nextClose)}`
      );
    }
  }
  return lines;
}

export function globalForecastLines(snapshot) {
  const keys = ['hstech', 'hsi', 'ixic', 'spx'];
  return keys
    .map((key) => {
      const item = byKey(snapshot.globalIndices, key);
      if (!item) return null;
      const sig = item.signal;
      if (!sig) return `${item.name} 数据不足`;
      return `${item.name} ${directionFromProb(sig.nextClose?.pUp)}｜下次收盘上涨 ${prob(sig.nextClose)}`;
    })
    .filter(Boolean);
}

export function intradaySignalLines(snapshot) {
  const keys = ['sh', 'sz', 'cyb'];
  return keys
    .map((key) => {
      const item = byKey(snapshot.indices, key);
      const sig = item?.intradaySignal;
      if (!sig) return null;
      return `${item.name} ${directionFromProb(sig.next1h?.pUp)}｜1小时上涨 ${prob(sig.next1h)}｜15分钟 ${prob(sig.next15m)}`;
    })
    .filter(Boolean);
}

export function keyLines(snapshot) {
  const keys = ['sh', 'cyb', 'hs300'];
  return keys
    .map((key) => {
      const item = byKey(snapshot.indices, key);
      const lv = item?.signal?.levels;
      if (!item || !lv) return null;
      return `${item.name} 支撑 ${fmtPrice(lv.support)} / 压力 ${fmtPrice(lv.resistance)}`;
    })
    .filter(Boolean);
}

export function techLines(snapshot) {
  const lines = [];
  for (const key of ['sh', 'cyb']) {
    const item = byKey(snapshot.indices, key);
    const t = item?.signal?.tech;
    if (!item || !t) continue;
    const bits = [];
    if (t.aboveMa20 === true) bits.push('在20日线上方');
    else if (t.aboveMa20 === false) bits.push('在20日线下方');
    if (t.aboveMa5 === true) bits.push('站上5日线');
    else if (t.aboveMa5 === false) bits.push('跌破5日线');
    if (Number.isFinite(t.rsi)) bits.push(`RSI ${t.rsi.toFixed(0)}`);
    if (Number.isFinite(t.volRatio5)) bits.push(`量能/5日均量 ${t.volRatio5.toFixed(2)}`);
    lines.push(`${item.name} ${bits.join('，')}`);
  }
  return lines;
}

function newsLines(snapshot, mode, max) {
  let items = selectTopNews(snapshot.news, max, mode === 'preopen' ? 18 : 12);
  if (!items.length) items = selectTopNews(snapshot.news, max, 24);
  return items.map((x) => {
    const hhmm = String(x.time || '').slice(11, 16);
    return `· ${hhmm} ${shortNewsText(x.text, 96)}`;
  });
}

function announcementLines(announcements, max = 3) {
  return (announcements || [])
    .slice(0, max)
    .map((x) => `· ${String(x.date || '').slice(5)} ${shortNewsText(x.title, 88)}`);
}

function footer(mode) {
  if (mode === 'preopen') {
    return '说明：概率为历史相似形态统计（量化模型），未计入隔夜突发消息；仅供参考，不构成投资建议。';
  }
  return '说明：概率为历史相似形态统计（量化模型），仅供参考，不构成投资建议。';
}

export function buildPreopenMessage(snapshot, { announcements = [] } = {}) {
  const sections = [];
  const gb = globalsBlock(snapshot);
  if (gb) sections.push(`【外围市场】\n${gb}`);
  const gfl = globalForecastLines(snapshot);
  if (gfl.length) sections.push(`【外围信号】\n${gfl.join('\n')}`);
  sections.push(`【A股昨收】\n${indicesBlock(snapshot)}`);
  sections.push(`【量能】\n${breadthBlock(snapshot)}`);
  sections.push(`【今日推演】\n${predictionLines(snapshot, 'preopen').join('\n')}`);
  const kl = keyLines(snapshot);
  if (kl.length) sections.push(`【关键位】\n${kl.join('\n')}`);
  const auction = snapshot.stocks
    .filter((s) => s.quote && Math.abs(s.quote.pct ?? 0) >= 1)
    .sort((a, b) => Math.abs(b.quote.pct) - Math.abs(a.quote.pct))
    .slice(0, 3);
  if (auction.length) {
    sections.push(`【竞价】\n${auction.map((s) => `${s.name} ${fmtPct(s.quote.pct)}`).join('｜')}`);
  }
  sections.push(`【关注板块】\n${sectorsBlock(snapshot, { withFlow: false, perLine: 3 })}`);
  const holdingItems = stockItems(snapshot, 'preopen', true);
  if (holdingItems.length) sections.push(`【持仓个股】\n${holdingItems.join('\n')}`);
  const adviceLines = holdingsAdviceLines(snapshot);
  if (adviceLines.length) {
    sections.push(`【持仓操作建议】（技术面规则，仅供参考）\n${adviceLines.join('\n')}`);
  }
  const watchItems = stockItems(snapshot, 'preopen', false);
  if (watchItems.length) {
    sections.push(`${watchSectionTitle(snapshot)}\n${watchItems.join('\n')}`);
    const watchAdvice = watchAdviceLines(snapshot);
    if (watchAdvice.length) {
      sections.push(`【关注个股操作建议】（技术面规则，仅供参考）\n${watchAdvice.join('\n')}`);
    }
  }
  const nl = newsLines(snapshot, 'preopen', 3);
  if (nl.length) sections.push(`【消息】\n${nl.join('\n')}`);
  const al = announcementLines(announcements, 3);
  if (al.length) sections.push(`【公告】\n${al.join('\n')}`);
  sections.push(footer('preopen'));
  return sections.join('\n\n');
}

export function buildIntradayMessage(snapshot, { triggers = [] } = {}) {
  const sections = [];
  if (triggers.length) {
    sections.push(`【触发】\n${triggers.map((t) => `· ${t}`).join('\n')}`);
  }
  sections.push(`【大盘】\n${indicesBlock(snapshot, ['sh', 'sz', 'cyb', 'kc50', 'hs300'], 2)}`);
  sections.push(`【量能】\n${breadthBlock(snapshot)}`);
  sections.push(`【日线倾向】\n${predictionLines(snapshot, 'intraday').join('\n')}`);
  const intra = intradaySignalLines(snapshot);
  if (intra.length) sections.push(`【短线走势】\n${intra.join('\n')}`);
  const kl = keyLines(snapshot);
  if (kl.length) sections.push(`【关键位】\n${kl.join('\n')}`);
  const movers = sectorMoverBlock(snapshot);
  if (movers) sections.push(`【板块】\n${movers}`);
  const holdingItems = stockItems(snapshot, 'intraday', true);
  if (holdingItems.length) sections.push(`【持仓个股】\n${holdingItems.join('\n')}`);
  const adviceLines = holdingsAdviceLines(snapshot);
  if (adviceLines.length) {
    sections.push(`【持仓操作建议】（技术面规则，仅供参考）\n${adviceLines.join('\n')}`);
  }
  const watchItems = stockItems(snapshot, 'intraday', false);
  if (watchItems.length) {
    sections.push(`${watchSectionTitle(snapshot)}\n${watchItems.join('\n')}`);
    const watchAdvice = watchAdviceLines(snapshot);
    if (watchAdvice.length) {
      sections.push(`【关注个股操作建议】（技术面规则，仅供参考）\n${watchAdvice.join('\n')}`);
    }
  }
  const nl = newsLines(snapshot, 'intraday', 2);
  if (nl.length) sections.push(`【消息】\n${nl.join('\n')}`);
  sections.push(footer('intraday'));
  return sections.join('\n\n');
}

// A short intraday alert: what fired, the market in two lines and the holdings.
// The full report is still available with alerts.style = "full".
export function buildAlertMessage(snapshot, { triggers = [], indexKeys = ['sh', 'sz', 'cyb'] } = {}) {
  const sections = [`【触发】\n${triggers.map((t) => `· ${t}`).join('\n')}`];

  const market = [];
  const idx = indicesBlock(snapshot, indexKeys, 3);
  if (idx) market.push(idx);
  const b = snapshot.breadth || {};
  const breadth = [];
  if (b.total) breadth.push(`涨 ${b.up} / 跌 ${b.down}（上涨占比 ${Math.round((b.upRatio || 0) * 100)}%）`);
  if (snapshot.turnover?.amount) breadth.push(`成交 ${fmtAmount(snapshot.turnover.amount)}`);
  if (breadth.length) market.push(breadth.join('｜'));
  if (market.length) sections.push(`【大盘】\n${market.join('\n')}`);

  const holdings = (snapshot.stocks || []).filter((s) => s.holding);
  if (holdings.length) {
    const lines = holdings.map((s) => {
      const qty = Number(s.quantity) > 0 ? `｜${Math.round(Number(s.quantity))}股` : '';
      return `${quoteText(s)}${qty}`;
    });
    const total = holdingPnlLines(snapshot).find((line) => line.startsWith('合计：'));
    if (total) lines.push(`今日浮动：${total.slice('合计：'.length)}`);
    sections.push(`【持仓】\n${lines.join('\n')}`);
  }

  sections.push('说明：盘中提醒按涨跌幅档位和急涨急跌触发，仅供参考，不构成投资建议。');
  return sections.join('\n\n');
}

export function buildCloseMessage(snapshot, { announcements = [] } = {}) {
  const sections = [];
  sections.push(`【指数收盘】\n${indicesBlock(snapshot)}`);
  sections.push(`【量能】\n${breadthBlock(snapshot)}`);
  const gb = globalsBlock(snapshot);
  if (gb) sections.push(`【外围市场】\n${gb}`);
  const gfl = globalForecastLines(snapshot);
  if (gfl.length) sections.push(`【外围信号】\n${gfl.join('\n')}`);
  sections.push(`【关注板块】\n${sectorsBlock(snapshot, { withFlow: true, perLine: 3 })}`);
  const holdingItems = stockItems(snapshot, 'close', true);
  if (holdingItems.length) sections.push(`【持仓个股】\n${holdingItems.join('\n')}`);
  const adviceLines = holdingsAdviceLines(snapshot);
  if (adviceLines.length) {
    sections.push(`【持仓操作建议】（技术面规则，仅供参考）\n${adviceLines.join('\n')}`);
  }
  if (snapshot.stocks.some((s) => s.holding)) {
    sections.push(
      `【持仓今日盈亏（按昨收，不含手续费）】\n${holdingPnlLines(snapshot).join('\n')}`
    );
    const cumulative = holdingCumulativePnlLines(snapshot);
    if (cumulative.length) {
      sections.push(
        `【持仓累计盈亏（按成本价，不含手续费）】\n${cumulative.join('\n')}`
      );
    }
  }
  const watchItems = stockItems(snapshot, 'close', false);
  if (watchItems.length) {
    sections.push(`${watchSectionTitle(snapshot)}\n${watchItems.join('\n')}`);
    const watchAdvice = watchAdviceLines(snapshot);
    if (watchAdvice.length) {
      sections.push(`【关注个股操作建议】（技术面规则，仅供参考）\n${watchAdvice.join('\n')}`);
    }
  }
  const tl = techLines(snapshot);
  if (tl.length) sections.push(`【技术面】\n${tl.join('\n')}`);
  sections.push(`【明日预测】\n${predictionLines(snapshot, 'close').join('\n')}`);
  const kl = keyLines(snapshot);
  if (kl.length) sections.push(`【关键位】\n${kl.join('\n')}`);
  const nl = newsLines(snapshot, 'close', 3);
  if (nl.length) sections.push(`【消息】\n${nl.join('\n')}`);
  const al = announcementLines(announcements, 3);
  if (al.length) sections.push(`【公告】\n${al.join('\n')}`);
  sections.push('AI深度复盘稍后单独推送。');
  sections.push(footer('close'));
  return sections.join('\n\n');
}

function signalDetail(sig, nextLabel = '次日') {
  if (!sig) return '数据不足';
  const parts = [
    `技术面 ${sig.trend}`,
    `信号分 ${sig.score.toFixed(2)}`,
    `${nextLabel}高开概率 ${probDetail(sig.nextOpen)}`,
    `${nextLabel}收盘上涨概率 ${probDetail(sig.nextClose)}`,
    `5日上涨概率 ${probDetail(sig.next5)}`,
    `支撑 ${fmtPrice(sig.levels.support)} / 压力 ${fmtPrice(sig.levels.resistance)}`,
  ];
  if (sig.tech) {
    if (Number.isFinite(sig.tech.rsi)) parts.push(`RSI ${sig.tech.rsi.toFixed(1)}`);
    if (sig.tech.ma20DistPct !== null) parts.push(`距20日线 ${fmtPct(sig.tech.ma20DistPct)}`);
    if (Number.isFinite(sig.tech.volRatio5)) parts.push(`量/5日均量 ${sig.tech.volRatio5.toFixed(2)}`);
  }
  return parts.join('；');
}

function quoteDetail(item) {
  const q = item.quote;
  if (!q) return '--';
  return [
    `${fmtPrice(q.price)}`,
    `${fmtPct(q.pct)}`,
    `开${fmtPrice(q.open)}`,
    `高${fmtPrice(q.high)}`,
    `低${fmtPrice(q.low)}`,
    `昨收${fmtPrice(q.prevClose)}`,
    `额${fmtAmount(q.amount)}`,
    `量比${fmtNum(q.volRatio, 2)}`,
    `换手${fmtNum(q.turnover, 2)}%`,
  ].join(`｜`);
}

export function buildAiInput(snapshot, { announcements = [] } = {}) {
  const lines = [];
  lines.push('# A股收盘复盘输入');
  lines.push(`日期：${snapshot.now.date}（${snapshot.now.time}）`);
  lines.push(`是否交易日：${snapshot.isTradingDay ? '是' : '否'}`);
  lines.push('');
  lines.push('## 一、大盘指数');
  for (const it of snapshot.indices) {
    lines.push(`- ${it.name}：${quoteDetail(it)}`);
    lines.push(`  - 量化信号：${signalDetail(it.signal)}`);
  }
  lines.push('');
  lines.push('## 二、外围市场');
  for (const it of snapshot.globalIndices) {
    lines.push(`- ${it.name}：${fmtPrice(it.quote?.price)} ${fmtPct(it.quote?.pct)}`);
    if (it.signal) lines.push(`  - 量化信号（最新完整日线）：${signalDetail(it.signal, '下次')}`);
  }
  lines.push('');
  lines.push('## 三、市场宽度与量能');
  lines.push(`- ${breadthLine(snapshot)}`);
  lines.push(`- 历史相似统计说明：概率=历史上与当前信号分接近的交易日/15分钟K线中，目标方向上涨的比例；样本数为参与统计的相似样本数。`);
  lines.push('');
  lines.push('## 四、关注板块');
  for (const it of snapshot.sectors) {
    const q = it.quote;
    if (!q) {
      lines.push(`- ${it.name}：暂无行情`);
      continue;
    }
    lines.push(
      `- ${it.name}：${quoteDetail(it)}｜主力净流入 ${fmtFlow(q.mainInflow)}｜涨${q.upCount ?? '--'}/跌${q.downCount ?? '--'}｜领涨 ${q.leader || '--'} ${fmtPct(q.leaderPct)}`
    );
    lines.push(`  - 量化信号：${signalDetail(it.signal)}`);
  }
  lines.push('');
  lines.push('## 五、个股');
  const addStock = (it) => {
    const q = it.quote;
    if (!q) {
      lines.push(`- ${it.name}：暂无行情`);
      return;
    }
    lines.push(`- ${it.name}：${quoteDetail(it)}`);
    lines.push(`  - 量化信号：${signalDetail(it.signal)}`);
    if (it.autoPick && it.reason) lines.push(`  - 每日精选入选理由：${it.reason}`);
    if (it.holding && Number.isFinite(Number(it.quantity))) {
      lines.push(`  - 持仓数量：${Number(it.quantity)} 股`);
    }
    if (it.holding && Number.isFinite(Number(it.cost))) {
      lines.push(`  - 持仓成本：${Number(it.cost).toFixed(4)} 元/股`);
    }
  };
  const holdings = snapshot.stocks.filter((s) => s.holding);
  const watched = snapshot.stocks.filter((s) => !s.holding);
  if (holdings.length) {
    lines.push('### 持仓个股');
    for (const it of holdings) addStock(it);
    lines.push('### 持仓操作建议（量化规则，仅供参考）');
    for (const it of holdings) lines.push(`- ${stockAdvice(it)}`);
    lines.push('### 持仓今日盈亏（按昨收，不含手续费）');
    for (const line of holdingPnlLines(snapshot)) {
      lines.push(`- ${line.replace(/^·\s*/, '')}`);
    }
    const cumulative = holdingCumulativePnlLines(snapshot);
    if (cumulative.length) {
      lines.push('### 持仓累计盈亏（按成本价，不含手续费）');
      for (const line of cumulative) {
        lines.push(`- ${line.replace(/^·\s*/, '')}`);
      }
    }
  }
  if (watched.length) {
    const pickLabel = boardsLabel(snapshot.picksBoards);
    lines.push(
      watched.some((s) => s.autoPick)
        ? `### 关注个股（每日自动筛选：${pickLabel || '按配置'}）`
        : '### 关注个股'
    );
    for (const it of watched) addStock(it);
    const watchAdvice = watchAdviceLines(snapshot);
    if (watchAdvice.length) {
      lines.push('### 关注个股操作建议（量化规则，仅供参考）');
      for (const line of watchAdvice) lines.push(`- ${line.replace(/^·\s*/, '')}`);
    }
  }
  lines.push('');
  lines.push('## 六、量化模型详情');
  for (const it of snapshot.indices) {
    const sig = it.signal;
    if (!sig) continue;
    lines.push(
      `- ${it.name}：${sig.trend}｜开盘${probDetail(sig.nextOpen)}｜收盘${probDetail(sig.nextClose)}｜5日${probDetail(sig.next5)}｜支撑${fmtPrice(sig.levels.support)}/压力${fmtPrice(sig.levels.resistance)}`
    );
  }
  lines.push('');
  lines.push('## 七、新闻（自动筛选，近24小时，按重要性排序）');
  const news = (snapshot.news || []).slice(0, 12);
  if (!news.length) lines.push('- 暂无相关新闻');
  for (const x of news) {
    lines.push(`- [${x.time}] ${x.text}${x.url ? ` (${x.url})` : ''}`);
  }
  lines.push('');
  lines.push('## 八、关注个股公告');
  if (!announcements.length) lines.push('- 暂无近期公告');
  for (const x of announcements.slice(0, 12)) {
    lines.push(`- [${x.date}] ${x.title}`);
  }
  lines.push('');
  lines.push('## 九、最近8个交易日（不含今日）');
  for (const key of ['sh', 'hs300', 'cyb']) {
    const it = byKey(snapshot.indices, key);
    if (!it) continue;
    const bars = readDailyBars('index', it.secid).slice(-9, -1);
    lines.push(`### ${it.name}`);
    lines.push('日期 开盘 收盘 最高 最低 涨跌幅 成交额');
    for (const b of bars) {
      lines.push(
        `${b.date} ${fmtPrice(b.open)} ${fmtPrice(b.close)} ${fmtPrice(b.high)} ${fmtPrice(b.low)} ${fmtPct(b.pct)} ${fmtAmount(b.amount)}`
      );
    }
  }
  lines.push('');
  lines.push('## 十、模型说明');
  lines.push(
    '- 日线信号由 MA5/10/20/60、趋势、RSI、MACD、5日动量、量价关系、收盘位置等加权打分。'
  );
  lines.push(
    '- 概率统计使用过去约260个交易日中信号分相近的样本，分别统计次日开盘（高开/低开）、次日收盘与5日后收盘的上涨比例。'
  );
  lines.push(
    '- 15分钟信号使用最近约600根15分钟K线，统计未来1小时与15分钟的涨跌比例。'
  );
  lines.push('- 该模型只基于历史统计，不含突发消息、公司基本面变化、隔夜外盘大幅波动等；仅供研究参考，不构成投资建议。');
  return lines.join('\n');
}
