import test from 'node:test';
import assert from 'node:assert/strict';
import { parseChat, planAction, fillPending, chineseNumber, PENDING_TTL_MS } from '../lib/chat.mjs';
import { findStockMentions } from '../lib/stocknames.mjs';
import { stockChatReply, holdingsChatReply } from '../lib/format.mjs';

const names = [
  { code: '600519', name: '贵州茅台' },
  { code: '000858', name: '五 粮 液' },
  { code: '300750', name: '宁德时代' },
  { code: '601318', name: '中国平安' },
  { code: '000001', name: '平安银行' },
  { code: '600036', name: '招商银行' },
  { code: '002594', name: '比亚迪' },
  { code: '600000', name: '浦发银行' },
];

const read = (text, ownCodes = []) => {
  const r = parseChat(text, { names, ownCodes });
  if (!r) return null;
  const out = { intent: r.intent };
  if (r.stocks) out.codes = r.stocks.map((s) => s.code);
  if (r.quantity != null) out.quantity = r.quantity;
  if (r.cost != null) out.cost = r.cost;
  if (r.text) out.text = r.text;
  return out;
};

test('reads stock questions by full name, short form and code', () => {
  assert.deepEqual(read('茅台怎么样'), { intent: 'info', codes: ['600519'] });
  assert.deepEqual(read('600519'), { intent: 'info', codes: ['600519'] });
  assert.deepEqual(read('宁德时代最近咋样？'), { intent: 'info', codes: ['300750'] });
  assert.deepEqual(read('茅台能买吗'), { intent: 'info', codes: ['600519'] });
  assert.deepEqual(read('要不要关注茅台'), { intent: 'info', codes: ['600519'] });
  assert.deepEqual(read('中国平安 招商银行 怎么看'), { intent: 'info', codes: ['601318', '600036'] });
});

test('reads watch and unwatch in everyday phrasing', () => {
  assert.deepEqual(read('关注一下宁德时代'), { intent: 'watch', codes: ['300750'] });
  assert.deepEqual(read('帮我盯着比亚迪'), { intent: 'watch', codes: ['002594'] });
  assert.deepEqual(read('关注茅台和五粮液').codes.sort(), ['000858', '600519']);
  assert.deepEqual(read('宁德不用盯了'), { intent: 'unwatch', codes: ['300750'] });
  assert.deepEqual(read('取消关注比亚迪'), { intent: 'unwatch', codes: ['002594'] });
  assert.deepEqual(read('别盯五粮液了'), { intent: 'unwatch', codes: ['000858'] });
});

test('reads trades, costs and quantities', () => {
  assert.deepEqual(read('我买了500股茅台，成本1500'), { intent: 'buy', codes: ['600519'], quantity: 500, cost: 1500 });
  assert.deepEqual(read('茅台又买了2手 1490'), { intent: 'buy', codes: ['600519'], quantity: 200, cost: 1490 });
  assert.deepEqual(read('在1500买了五百股茅台'), { intent: 'buy', codes: ['600519'], quantity: 500, cost: 1500 });
  assert.deepEqual(read('茅台卖了200股'), { intent: 'sell', codes: ['600519'], quantity: 200 });
  assert.deepEqual(read('茅台清仓了'), { intent: 'sell_all', codes: ['600519'] });
  assert.deepEqual(read('茅台成本改成1480'), { intent: 'set_cost', codes: ['600519'], cost: 1480 });
  assert.deepEqual(read('茅台现在300股'), { intent: 'set_quantity', codes: ['600519'], quantity: 300 });
  assert.deepEqual(read('我持有招商银行'), { intent: 'hold', codes: ['600036'] });
  // The old command wording still works.
  assert.deepEqual(read('增加持仓 600000 100股 成本价 12.34'), { intent: 'buy', codes: ['600000'], quantity: 100, cost: 12.34 });
  assert.deepEqual(read('成本 600000 12.34'), { intent: 'set_cost', codes: ['600000'], cost: 12.34 });
});

test('stays quiet on chat that is not about stocks', () => {
  for (const text of ['今天天气不错', '晚上吃什么', '我很关注这个新闻', '昨天喝了瓶茅台', '哈哈哈', '好的谢谢', '我们明天去南京银行办卡吧']) {
    assert.equal(read(text), null, text);
  }
});

test('lists, help, and names that need more detail', () => {
  assert.deepEqual(read('我的持仓'), { intent: 'list_holdings' });
  assert.deepEqual(read('查持仓'), { intent: 'list_holdings' });
  assert.deepEqual(read('持仓列表'), { intent: 'list_holdings' });
  assert.deepEqual(read('当前持仓'), { intent: 'list_holdings' });
  assert.deepEqual(read('查一下我现在的持仓'), { intent: 'list_holdings' });
  assert.deepEqual(read('查一下我现在持仓'), { intent: 'list_holdings' });
  assert.deepEqual(read('帮我查一下我的持仓'), { intent: 'list_holdings' });
  assert.deepEqual(read('我现在持仓多少'), { intent: 'list_holdings' });
  assert.deepEqual(read('我现在有哪些股票'), { intent: 'list_holdings' });
  assert.deepEqual(read('我还持有啥'), { intent: 'list_holdings' });
  assert.deepEqual(read('关注列表'), { intent: 'list_watch' });
  assert.deepEqual(read('股票帮助'), { intent: 'help' });
  assert.deepEqual(read('帮助'), { intent: 'help' });
  assert.deepEqual(read('指令列表'), { intent: 'help' });
  assert.deepEqual(read('命令'), { intent: 'help' });
  assert.deepEqual(read('平安怎么样'), { intent: 'ambiguous', text: '平安' });
  // The owner's own stock wins an ambiguous short form.
  assert.deepEqual(read('平安怎么样', ['000001']), { intent: 'info', codes: ['000001'] });
  assert.deepEqual(read('关注一下星辰大海'), { intent: 'unknown', text: '星辰大海' });
});

test('keeps the old fixed command wording working', () => {
  assert.deepEqual(read('关注 宁德时代'), { intent: 'watch', codes: ['300750'] });
  assert.deepEqual(read('持仓数量 600519 800'), {
    intent: 'set_quantity',
    codes: ['600519'],
    quantity: 800,
  });
  assert.deepEqual(read('成本 600519 1500.25'), {
    intent: 'set_cost',
    codes: ['600519'],
    cost: 1500.25,
  });
  assert.deepEqual(read('增加持仓 600519 100股 成本价 1500.25'), {
    intent: 'buy',
    codes: ['600519'],
    quantity: 100,
    cost: 1500.25,
  });
  assert.deepEqual(read('减少持仓 600519 100股'), {
    intent: 'sell',
    codes: ['600519'],
    quantity: 100,
  });
});

test('converts Chinese numerals', () => {
  assert.equal(chineseNumber('五百'), 500);
  assert.equal(chineseNumber('两千'), 2000);
  assert.equal(chineseNumber('一千五'), 1500);
  assert.equal(chineseNumber('三万'), 30000);
  assert.equal(chineseNumber('十'), 10);
});

test('asks for what is missing and takes a short answer', () => {
  const maotai = findStockMentions('茅台', names).stocks[0];
  let plan = planAction({ intent: 'buy', quantity: 500, cost: null }, maotai);
  assert.match(plan.ask, /买入价/);
  const pending = { ...plan.pending, at: 1000 };

  assert.equal(fillPending(pending, '今天天气不错', 2000), null);
  assert.equal(fillPending(pending, '1500', 1000 + PENDING_TTL_MS + 1), null);
  assert.deepEqual(fillPending(pending, '算了', 2000), { cancel: true });
  const filled = fillPending(pending, '1500', 2000);
  assert.deepEqual(filled.intent, { intent: 'buy', quantity: 500, cost: 1500 });
  plan = planAction(filled.intent, filled.stock);
  assert.deepEqual(plan.command, { action: 'increase_holding', quantity: 500, cost: 1500 });

  const both = { ...planAction({ intent: 'buy', quantity: null, cost: null }, maotai).pending, at: 1000 };
  assert.deepEqual(fillPending(both, '500股 1500', 2000).intent, { intent: 'buy', quantity: 500, cost: 1500 });
  assert.deepEqual(fillPending(both, '500 1500', 2000).intent, { intent: 'buy', quantity: 500, cost: 1500 });

  const sell = { ...planAction({ intent: 'sell', quantity: null, cost: null }, maotai).pending, at: 1000 };
  assert.deepEqual(fillPending(sell, '200', 2000).intent, { intent: 'sell', quantity: 200, cost: null });
});

const bars = { trend: '均线多头', stance: 'strong', levels: { support: 98, resistance: 106 } };
const view = (overrides = {}) => ({
  item: {
    name: '测试甲',
    code: '600000',
    holding: false,
    quote: { price: 100, pct: 1.5, prevClose: 98.52, volRatio: 1.2, turnover: 2.3 },
    signal: { ...bars, tech: { close: 100, ma5: 99, ma10: 98.5, ma20: 97, ma60: 95, rsi: 61, macdHist: 0.4, atr: 2, ma20DistPct: 3.1 } },
    ...overrides,
  },
  announcements: [{ date: '2026-12-15', title: '测试甲:关于回购股份的公告' }],
  news: [],
});

test('stock reply stays short and carries price, state, advice and news', () => {
  const text = stockChatReply(view());
  const lines = text.split('\n');
  assert.ok(lines.length <= 5, text);
  assert.match(lines[0], /^测试甲\(600000\) 100\.0+ \+1\.50%/);
  assert.match(text, /技术：均线多头，RSI 61，MACD红柱/);
  assert.match(text, /建议：偏强，可关注/);
  assert.match(text, /公告：12-15 关于回购股份的公告/);
  assert.doesNotMatch(text, /概率/);

  const held = stockChatReply(view({ holding: true, quantity: 500, cost: 90 }));
  assert.match(held, /建议：偏强，持有为主/);
  assert.match(held, /持仓：500股，成本90.*浮盈\+5,000\.00元/);
});

test('holdings reply sums today and cost-based P&L', () => {
  const text = holdingsChatReply([
    { name: '测试甲', holding: true, quantity: 100, cost: 90, quote: { price: 100, pct: 1, prevClose: 99 } },
    { name: '测试乙', holding: false, quote: { price: 5, pct: 0, prevClose: 5 } },
  ]);
  assert.match(text, /^持仓 1 只：/);
  assert.match(text, /今日 \+100\.00元；按成本累计 \+1,000\.00元/);
  assert.match(holdingsChatReply([]), /还没有记录持仓/);
});

test('keeps the old command phrasing working', () => {
  assert.deepEqual(read('关注 300750'), { intent: 'watch', codes: ['300750'] });
  assert.deepEqual(read('持仓 贵州茅台 500股'), { intent: 'set_quantity', codes: ['600519'], quantity: 500 });
  assert.deepEqual(read('持仓数量 600519 800'), { intent: 'set_quantity', codes: ['600519'], quantity: 800 });
  assert.deepEqual(read('持仓成本 贵州茅台 1500.25'), { intent: 'set_cost', codes: ['600519'], cost: 1500.25 });
  assert.deepEqual(read('减少持仓 600519 100股'), { intent: 'sell', codes: ['600519'], quantity: 100 });
  assert.deepEqual(read('持仓 600519'), { intent: 'hold', codes: ['600519'] });
});
