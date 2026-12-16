import test from 'node:test';
import assert from 'node:assert/strict';
import { trendState, techSummary } from '../lib/predict.mjs';
import { holdingsAdviceLines, buildCloseMessage, buildPreopenMessage } from '../lib/format.mjs';

const tech = (over = {}) => ({
  close: 11,
  ma5: 10.8,
  ma10: 10.6,
  ma20: 10.5,
  ma60: 10,
  rsi: 62,
  macdHist: 0.05,
  atr: 0.3,
  ma20DistPct: 4.76,
  aboveMa20: true,
  ...over,
});

test('trend state describes the moving averages', () => {
  assert.deepEqual(trendState(tech()), { label: '均线多头', stance: 'strong' });
  assert.deepEqual(trendState(tech({ close: 9, ma5: 9.4, ma20: 9.8, ma60: 10.5 })), {
    label: '均线空头',
    stance: 'weak',
  });
  assert.deepEqual(trendState(tech({ ma60: 11 })), { label: '20日线上方震荡', stance: 'neutral' });
  assert.deepEqual(trendState(tech({ close: 10.4, ma5: 10.6 })), {
    label: '20日线下方震荡',
    stance: 'neutral',
  });
  assert.deepEqual(trendState({ close: 10 }), { label: '数据不足', stance: 'neutral' });
});

test('the technical summary states facts and flags extremes', () => {
  assert.equal(techSummary(tech()), '均线多头，RSI 62，MACD红柱，距20日线+4.8%');
  assert.equal(
    techSummary(tech({ rsi: 81, macdHist: -0.01 })),
    '均线多头，RSI 81超买，MACD绿柱，距20日线+4.8%'
  );
  assert.equal(techSummary(null), '数据不足');
});

function signalOf(t) {
  const state = trendState(t);
  return {
    trend: state.label,
    stance: state.stance,
    tech: t,
    levels: { support: 10.5, resistance: 11.6, low20: 9.8, high20: 11.6, pivot: 10.9 },
  };
}

test('trading notes follow the trend state', () => {
  const stock = (name, t) => ({
    name,
    holding: true,
    quote: { price: t.close, pct: 1, volRatio: 1 },
    signal: signalOf(t),
  });
  const lines = holdingsAdviceLines({
    stocks: [
      stock('甲', tech()),
      stock('乙', tech({ close: 9, ma5: 9.4, ma20: 9.8, ma60: 10.5, aboveMa20: false })),
      stock('丙', tech({ ma60: 11 })),
    ],
  });
  assert.match(lines[0], /^· 甲：偏强，持有为主｜/);
  assert.match(lines[1], /^· 乙：偏弱，控制仓位｜/);
  assert.match(lines[2], /^· 丙：震荡，持有观察｜/);
});

test('reports carry no up/down probabilities', () => {
  const index = (key, name) => ({
    key,
    name,
    secid: `1.${key}`,
    quote: { price: 3000, pct: 0.5, prevClose: 2985 },
    signal: signalOf(tech({ close: 3000, ma5: 2990, ma20: 2950, ma60: 2900 })),
  });
  const snapshot = {
    mode: 'close',
    now: { date: '2026-12-16', time: '15:06', month: '12', day: '16' },
    indices: [index('sh', '上证指数'), index('cyb', '创业板指'), index('hs300', '沪深300')],
    globalIndices: [],
    sectors: [],
    stocks: [
      {
        name: '测试持仓',
        holding: true,
        quantity: 100,
        quote: { price: 11, pct: 1, prevClose: 10.89, volRatio: 1 },
        signal: signalOf(tech()),
      },
    ],
    breadth: { up: 3000, down: 2000, flat: 100, total: 5100, upRatio: 0.59 },
    turnover: { amount: 1e12 },
    news: [],
  };
  for (const body of [buildCloseMessage(snapshot), buildPreopenMessage({ ...snapshot, mode: 'preopen' })]) {
    assert.match(body, /【技术状态】\n上证指数：均线多头/);
    assert.doesNotMatch(body, /概率|次日偏|明日预测|今日推演/);
  }
});
