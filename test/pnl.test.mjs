import test from 'node:test';
import assert from 'node:assert/strict';
import { holdingPnlLines, holdingCumulativePnlLines } from '../lib/format.mjs';

test('formats daily and cumulative holding P&L', () => {
  const snapshot = {
    stocks: [
      {
        name: '测试甲',
        holding: true,
        quantity: 1000,
        cost: 9,
        quote: { price: 11, prevClose: 10 },
      },
      {
        name: '测试乙',
        holding: true,
        quantity: 200,
        quote: { price: 12, prevClose: 11 },
      },
      {
        name: '测试丙',
        holding: true,
        cost: 5,
        quote: { price: 7, prevClose: 6 },
      },
    ],
  };

  assert.deepEqual(holdingPnlLines(snapshot), [
    '· 测试甲 1000股：+1,000.00元（+10.00%）',
    '· 测试乙 200股：+200.00元（+9.09%）',
    '合计：+1,200.00元（+9.84%）',
    '未计入：测试丙',
  ]);
  assert.deepEqual(holdingCumulativePnlLines(snapshot), [
    '· 测试甲 1000股：+2,000.00元（+22.22%）',
    '合计：+2,000.00元（+22.22%）',
    '未计入：测试乙',
  ]);
});

test('prompts for quantities and hides cumulative P&L without costs', () => {
  const snapshot = {
    stocks: [
      {
        name: '测试丙',
        holding: true,
        quote: { price: 7, prevClose: 6 },
      },
    ],
  };
  assert.deepEqual(holdingPnlLines(snapshot), [
    '还没有设置持仓数量；在 QQ 私聊发“持仓数量 代码 股数”后，这里会按昨收计算当天盈亏。',
  ]);
  assert.deepEqual(holdingCumulativePnlLines(snapshot), []);
});
