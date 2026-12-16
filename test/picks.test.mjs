import test from 'node:test';
import assert from 'node:assert/strict';
import { eligible, mergeTodayBar, reviewPicks } from '../lib/picks.mjs';
import { picksReviewLine } from '../lib/format.mjs';

const BOARDS = { main: true, chinext: false, star: false };

function row(over = {}) {
  return {
    symbol: 'sh600001',
    code: '600001',
    name: '测试股份',
    trade: '10.50',
    changepercent: 2.1,
    settlement: '10.28',
    open: '10.30',
    high: '10.60',
    low: '10.25',
    volume: 12345600,
    amount: 129000000,
    turnoverratio: 2.5,
    mktcap: 1200000,
    ...over,
  };
}

test('the market list is filtered by board, name, liquidity and daily limit', () => {
  const cand = eligible(row(), {}, BOARDS);
  assert.equal(cand.secid, '1.600001');
  assert.equal(cand.prevClose, 10.28);
  assert.deepEqual(cand.today, {
    open: 10.3,
    close: 10.5,
    high: 10.6,
    low: 10.25,
    vol: 123456,
    amount: 129000000,
    pct: 2.1,
  });
  assert.equal(eligible(row({ code: '300750', symbol: 'sz300750' }), {}, BOARDS), null);
  assert.equal(eligible(row({ name: '*ST测试' }), {}, BOARDS), null);
  assert.equal(eligible(row({ amount: 90000000 }), {}, BOARDS), null);
  assert.equal(eligible(row({ changepercent: 9.98 }), {}, BOARDS), null);
  assert.equal(eligible(row({ mktcap: 200000 }), {}, BOARDS), null);
});

test('a cached series continues only when the previous close matches', () => {
  const cand = eligible(row(), {}, BOARDS);
  const cached = [
    { date: '2026-12-14', open: 10, close: 10.1, high: 10.2, low: 9.9, vol: 1000 },
    { date: '2026-12-15', open: 10.1, close: 10.28, high: 10.3, low: 10, vol: 1100 },
  ];
  const merged = mergeTodayBar(cached, cand, '2026-12-16');
  assert.equal(merged.appended, true);
  assert.equal(merged.bars.length, 3);
  assert.deepEqual(merged.bars[2], {
    date: '2026-12-16',
    ...cand.today,
    chg: 10.5 - 10.28,
  });

  assert.deepEqual(mergeTodayBar(merged.bars, cand, '2026-12-16'), { bars: merged.bars });
  const exDividend = [...cached.slice(0, 1), { ...cached[1], close: 10.6 }];
  assert.deepEqual(mergeTodayBar(exDividend, cand, '2026-12-16'), {
    needsFetch: true,
    reason: 'discontinuous',
  });
  assert.deepEqual(mergeTodayBar([], cand, '2026-12-16'), { needsFetch: true, reason: 'missing' });
});

function series(closes, start = 1) {
  return closes.map((close, i) => ({
    date: `2026-12-${String(start + i).padStart(2, '0')}`,
    open: close,
    close,
    high: close,
    low: close,
  }));
}

test('picks are reviewed against the market over the same window', () => {
  const barsByCode = new Map();
  // The pick: bought at 10 (next open), sold at 11 five days after the pick.
  barsByCode.set('600001', series([9, 10, 10, 10, 10, 11, 12]));
  // 25 other stocks that go nowhere and one that drops 10%.
  for (let k = 0; k < 25; k++) barsByCode.set(`6000${10 + k}`, series([10, 10, 10, 10, 10, 10, 10]));
  barsByCode.set('600099', series([10, 10, 10, 10, 10, 9, 9]));

  const history = [
    { date: '2026-12-01', picks: [{ code: '600001', name: '测试股份' }] },
    { date: '2026-12-05', picks: [{ code: '600001', name: '测试股份' }] },
  ];
  const review = reviewPicks(history, barsByCode, { horizon: 5, days: 20 });
  assert.equal(review.days, 1, 'the second pick has not finished its window');
  assert.equal(review.picks, 1);
  assert.equal(review.avgReturnPct, 10);
  // Market average includes the pick: (+10% + 25 × 0% − 10%) / 27 = 0.
  assert.equal(review.marketReturnPct, 0);
  assert.equal(review.beatMarket, 1);
  assert.equal(
    picksReviewLine(review),
    '精选回顾（近1期共1只，次日开盘买入持有5天）：平均 +10.00%，同期全市场 +0.00%，跑赢 1/1'
  );

  assert.deepEqual(reviewPicks([], barsByCode), { horizon: 5, days: 0, picks: 0 });
  assert.match(picksReviewLine({ horizon: 5, days: 0, picks: 0 }), /^精选回顾：还在积累/);
  assert.equal(picksReviewLine(null), null);
});
