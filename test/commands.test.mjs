import test from 'node:test';
import assert from 'node:assert/strict';
import { applyStockCommand } from '../lib/commands.mjs';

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
  assert.match(result.reply, /没记成本/);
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
  assert.match(rejected.reply, /只是关注/);
});

test('unwatches a watched stock but keeps holdings', () => {
  const raw = { stocks: [{ key: 'manual_000001', ...stockB, holding: false }] };
  let result = applyStockCommand(raw, { action: 'remove_watch' }, stockB);
  assert.equal(result.changed, true);
  assert.equal(raw.stocks.length, 0);
  result = applyStockCommand(raw, { action: 'remove_watch' }, stockB);
  assert.equal(result.changed, false);

  const held = holdingConfig();
  result = applyStockCommand(held, { action: 'remove_watch' }, stockA);
  assert.equal(result.changed, false);
  assert.match(result.reply, /清仓/);
  assert.equal(held.stocks.length, 1);
});

test('clears a holding entirely', () => {
  const raw = holdingConfig();
  const result = applyStockCommand(raw, { action: 'clear_holding' }, stockA);
  assert.equal(result.changed, true);
  assert.equal(raw.stocks.length, 0);
  assert.match(result.reply, /200股/);
  assert.equal(applyStockCommand(raw, { action: 'clear_holding' }, stockA).changed, false);
});

test('sets quantity and cost together', () => {
  const raw = { stocks: [{ key: 'manual_000001', ...stockB, holding: false }] };
  const result = applyStockCommand(raw, { action: 'set_position', quantity: 300, cost: 9.5 }, stockB);
  assert.equal(result.changed, true);
  assert.deepEqual(
    { holding: raw.stocks[0].holding, quantity: raw.stocks[0].quantity, cost: raw.stocks[0].cost },
    { holding: true, quantity: 300, cost: 9.5 }
  );
  assert.equal(applyStockCommand(raw, { action: 'set_position', quantity: 300, cost: 9.5 }, stockB).changed, false);
  assert.equal(applyStockCommand(raw, { action: 'set_position', quantity: -1, cost: 9.5 }, stockB).changed, false);
});
