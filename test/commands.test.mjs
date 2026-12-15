import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommands, applyStockCommand } from '../lib/commands.mjs';

const stockA = { name: '测试甲', code: '600000', secid: '1.600000' };
const stockB = { name: '测试乙', code: '000001', secid: '0.000001' };

const emptyConfig = () => ({ stocks: [] });
const holdingConfig = (overrides = {}) => ({
  stocks: [
    {
      key: 'holding_600000',
      name: '测试甲',
      code: '600000',
      secid: '1.600000',
      holding: true,
      quantity: 200,
      cost: 10,
      ...overrides,
    },
  ],
});

test('parses increase, reduce and cost commands', () => {
  assert.deepEqual(parseCommands('增加持仓 600000 100股 成本价 12.34')[0], {
    action: 'increase_holding',
    query: '600000',
    quantity: 100,
    cost: 12.34,
  });
  assert.deepEqual(parseCommands('加仓 测试甲 1手 成本价 12.34元/股')[0], {
    action: 'increase_holding',
    query: '测试甲',
    quantity: 100,
    cost: 12.34,
  });
  assert.deepEqual(parseCommands('减少持仓 600000 1手')[0], {
    action: 'decrease_holding',
    query: '600000',
    quantity: 100,
  });
  assert.deepEqual(parseCommands('成本 600000 12.34')[0], {
    action: 'set_cost',
    query: '600000',
    cost: 12.34,
  });
  assert.deepEqual(parseCommands('持仓数量 600000 100股')[0], {
    action: 'set_holding',
    query: '600000',
    quantity: 100,
  });
  assert.equal(parseCommands('增加持仓 600000 100股')[0].action, 'ask_increase_holding');
  assert.equal(parseCommands('减少持仓 600000')[0].action, 'ask_decrease_holding');
});

test('adds a new holding with quantity and cost', () => {
  const raw = emptyConfig();
  const result = applyStockCommand(
    raw,
    { action: 'increase_holding', quantity: 100, cost: 20.5 },
    stockA
  );
  assert.equal(result.changed, true);
  assert.equal(raw.stocks.length, 1);
  assert.deepEqual(raw.stocks[0], {
    key: 'holding_600000',
    name: '测试甲',
    code: '600000',
    secid: '1.600000',
    holding: true,
    quantity: 100,
    cost: 20.5,
  });
});

test('increases an existing holding with a weighted average cost', () => {
  const raw = holdingConfig();
  const result = applyStockCommand(
    raw,
    { action: 'increase_holding', quantity: 100, cost: 13 },
    stockA
  );
  assert.equal(result.changed, true);
  assert.equal(raw.stocks[0].quantity, 300);
  assert.equal(raw.stocks[0].cost, 11);
});

test('rejects adding shares when the existing holding has no cost', () => {
  const raw = holdingConfig({ cost: undefined });
  const result = applyStockCommand(
    raw,
    { action: 'increase_holding', quantity: 100, cost: 13 },
    stockA
  );
  assert.equal(result.changed, false);
  assert.equal(raw.stocks[0].quantity, 200);
  assert.match(result.reply, /没有成本价/);
});

test('converts a watchlist entry when increasing it as a holding', () => {
  const raw = {
    stocks: [
      {
        key: 'manual_600000',
        name: '测试甲',
        code: '600000',
        secid: '1.600000',
        holding: false,
      },
    ],
  };
  const result = applyStockCommand(
    raw,
    { action: 'increase_holding', quantity: 100, cost: 30 },
    stockA
  );
  assert.equal(result.changed, true);
  assert.equal(raw.stocks[0].holding, true);
  assert.equal(raw.stocks[0].quantity, 100);
  assert.equal(raw.stocks[0].cost, 30);
});

test('reduces a holding and removes it when it reaches zero', () => {
  const partialRaw = holdingConfig();
  const partial = applyStockCommand(
    partialRaw,
    { action: 'decrease_holding', quantity: 150 },
    stockA
  );
  assert.equal(partial.changed, true);
  assert.equal(partialRaw.stocks[0].quantity, 50);
  assert.equal(partialRaw.stocks[0].cost, 10);

  const fullRaw = holdingConfig();
  const full = applyStockCommand(
    fullRaw,
    { action: 'decrease_holding', quantity: 200 },
    stockA
  );
  assert.equal(full.changed, true);
  assert.equal(fullRaw.stocks.length, 0);
});

test('rejects reducing more than the current quantity', () => {
  const raw = holdingConfig();
  const result = applyStockCommand(
    raw,
    { action: 'decrease_holding', quantity: 300 },
    stockA
  );
  assert.equal(result.changed, false);
  assert.equal(raw.stocks[0].quantity, 200);
  assert.match(result.reply, /超过当前持仓/);
});

test('sets cost only for existing holdings', () => {
  const raw = holdingConfig();
  const result = applyStockCommand(
    raw,
    { action: 'set_cost', cost: 12.5 },
    stockA
  );
  assert.equal(result.changed, true);
  assert.equal(raw.stocks[0].cost, 12.5);

  const watch = {
    stocks: [
      {
        key: 'manual_000001',
        name: '测试乙',
        code: '000001',
        secid: '0.000001',
        holding: false,
      },
    ],
  };
  const rejected = applyStockCommand(
    watch,
    { action: 'set_cost', cost: 5 },
    stockB
  );
  assert.equal(rejected.changed, false);
  assert.match(rejected.reply, /关注中/);
});
