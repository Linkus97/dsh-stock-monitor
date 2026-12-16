import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {
  ALERT_DEFAULTS,
  alertSettings,
  seedAlertState,
  collectTriggers,
  decidePush,
  applyTriggers,
  triggerLines,
} from '../lib/alerts.mjs';
import { buildAlertMessage } from '../lib/format.mjs';

const NOW = Date.parse('2026-12-16T02:30:00Z'); // 10:30 Beijing time
const MIN = 60000;

function quote(pct, prevClose = 10) {
  return { price: prevClose * (1 + pct / 100), prevClose, pct };
}

function market({
  sh = 0.2,
  cyb = 0.1,
  hs300 = 0.3,
  sector = 0.5,
  holding = 0.5,
  watch = 0.5,
  pick = 0.5,
  upRatio = 0.5,
  news = [],
} = {}) {
  return {
    indices: [
      { key: 'sh', name: '上证指数', quote: quote(sh, 3000) },
      { key: 'cyb', name: '创业板指', quote: quote(cyb, 2000) },
      { key: 'hs300', name: '沪深300', quote: quote(hs300, 4000) },
    ],
    sectors: [{ key: 'bk1', name: '半导体', quote: quote(sector, 1000) }],
    stocks: [
      { key: 'holding_600001', name: '测试持仓', holding: true, quantity: 1000, quote: quote(holding) },
      { key: 'manual_600002', name: '测试关注', holding: false, quote: quote(watch) },
      { key: 'pick_600003', name: '测试精选', holding: false, autoPick: true, quote: quote(pick) },
    ],
    breadth: { up: 2500, down: 2500, flat: 0, total: 5000, upRatio },
    turnover: { amount: 5e11 },
    news,
  };
}

function lastPollOf(snapshot, ts) {
  const pick = (items) =>
    Object.fromEntries(items.map((it) => [it.key, { price: it.quote.price, pct: it.quote.pct }]));
  return { ts, indices: pick(snapshot.indices), sectors: pick(snapshot.sectors), stocks: pick(snapshot.stocks) };
}

function stateFor(seedSnapshot, config = {}, extra = {}) {
  return {
    alerts: seedAlertState(seedSnapshot, config, '2026-12-16', NOW - 30 * MIN),
    lastPoll: null,
    lastPushAt: 0,
    ...extra,
  };
}

test('an unchanged market stays quiet after seeding', () => {
  const snapshot = market({ sh: 1.4, holding: -3.5, upRatio: 0.15 });
  const state = stateFor(snapshot, {}, { lastPoll: lastPollOf(snapshot, NOW - 10 * MIN) });
  assert.deepEqual(collectTriggers(snapshot, state, {}, NOW), []);
});

test('an index alerts once per step, not every time it wiggles', () => {
  const state = stateFor(market({ sh: 0.4 }));
  let triggers = collectTriggers(market({ sh: 1.2 }), state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), ['上证指数 +1.20%（今日涨超1%）']);
  assert.equal(triggers[0].priority, 'normal');
  state.alerts = applyTriggers(state.alerts, triggers, NOW);

  assert.deepEqual(collectTriggers(market({ sh: 0.8 }), state, {}, NOW), []);
  assert.deepEqual(collectTriggers(market({ sh: 1.3 }), state, {}, NOW), []);

  triggers = collectTriggers(market({ sh: 2.05 }), state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), ['上证指数 +2.05%（今日涨超2%）']);
  state.alerts = applyTriggers(state.alerts, triggers, NOW);

  triggers = collectTriggers(market({ sh: -1.1 }), state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), ['上证指数 -1.10%（今日跌超1%）']);
});

test('only the configured indices alert', () => {
  const state = stateFor(market());
  const triggers = collectTriggers(market({ cyb: 1.5, hs300: 1.5 }), state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), ['创业板指 +1.50%（今日涨超1%）']);
});

test('holdings, sectors and watched stocks use their own steps; auto picks are quiet by default', () => {
  const state = stateFor(market());
  const moved = market({ holding: -3.2, sector: 2.4, watch: 4.9, pick: 9 });
  const triggers = collectTriggers(moved, state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), [
    '测试持仓 -3.20%（今日跌超3%）',
    '半导体 +2.40%（今日涨超2%）',
  ]);
  assert.equal(triggers[0].priority, 'high');

  const withPicks = { alerts: { includeAutoPicks: true } };
  const pickState = stateFor(market(), withPicks);
  assert.deepEqual(triggerLines(collectTriggers(market({ pick: 5.5 }), pickState, withPicks, NOW)), [
    '测试精选 +5.50%（今日涨超5%）',
  ]);
});

test('fast moves alert with a cooldown and only against a recent poll', () => {
  const before = market({ holding: 0.5 });
  const after = market({ holding: -1.8 });
  const state = stateFor(before, {}, { lastPoll: lastPollOf(before, NOW - 10 * MIN) });
  const triggers = collectTriggers(after, state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), ['测试持仓 -1.80%（10分钟内急跌2.29%）']);
  state.alerts = applyTriggers(state.alerts, triggers, NOW);

  const later = market({ holding: -4.5 });
  const laterState = { ...state, lastPoll: lastPollOf(after, NOW) };
  assert.deepEqual(triggerLines(collectTriggers(later, laterState, {}, NOW + 10 * MIN)), [
    '测试持仓 -4.50%（今日跌超3%）',
  ]);

  const stale = stateFor(before, {}, { lastPoll: lastPollOf(before, NOW - 90 * MIN) });
  assert.deepEqual(collectTriggers(after, stale, {}, NOW), []);
});

test('only urgent macro news and holding company news alert', () => {
  const fresh = NOW - 5 * MIN;
  const news = [
    { id: 'n1', text: '国家统计局公布11月CPI数据', timeMs: fresh },
    { id: 'n2', text: '中国人民银行宣布降准0.5个百分点', timeMs: fresh },
    { id: 'n3', text: '测试持仓公告：股东拟减持不超过1%', timeMs: fresh, actionHit: '减持' },
    { id: 'n4', text: '测试持仓获评行业标杆', timeMs: fresh },
    { id: 'n5', text: '央行宣布降息', timeMs: NOW - 120 * MIN },
  ];
  const state = stateFor(market());
  const triggers = collectTriggers(market({ news }), state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), [
    '重要消息：中国人民银行宣布降准0.5个百分点',
    '持仓消息：测试持仓公告：股东拟减持不超过1%',
  ]);
  assert.ok(triggers.every((t) => t.priority === 'high'));
  state.alerts = applyTriggers(state.alerts, triggers, NOW);
  assert.deepEqual(collectTriggers(market({ news }), state, {}, NOW), []);
});

test('market breadth alerts once when it turns one-sided', () => {
  const state = stateFor(market());
  const triggers = collectTriggers(market({ upRatio: 0.12 }), state, {}, NOW);
  assert.deepEqual(triggerLines(triggers), ['普跌：上涨家数只占12%']);
  state.alerts = applyTriggers(state.alerts, triggers, NOW);
  assert.deepEqual(collectTriggers(market({ upRatio: 0.1 }), state, {}, NOW), []);
});

test('pushes are spaced out and ordinary ones are capped per day', () => {
  const normal = [{ priority: 'normal', text: 'x', marks: [] }];
  const high = [{ priority: 'high', text: 'y', marks: [] }];
  const state = { lastPushAt: NOW - 10 * MIN, alerts: { pushes: 0 } };
  assert.equal(decidePush(normal, state, {}, NOW).push, false);
  assert.equal(decidePush(high, state, {}, NOW).push, true);
  assert.equal(decidePush(high, { ...state, lastPushAt: NOW - 2 * MIN }, {}, NOW).push, false);

  const capped = { lastPushAt: NOW - 60 * MIN, alerts: { pushes: 6 } };
  assert.deepEqual(decidePush(normal, capped, {}, NOW), {
    push: false,
    reason: '今日普通提醒已达6条上限',
  });
  assert.equal(decidePush(high, capped, {}, NOW).push, true);
  assert.equal(decidePush(normal, capped, { alerts: { maxPushesPerDay: 0 } }, NOW).push, true);
  assert.equal(decidePush([], capped, {}, NOW).push, false);

  assert.equal(applyTriggers({ pushes: 2 }, normal, NOW).pushes, 3);
  assert.equal(applyTriggers({ pushes: 2 }, [...high, ...normal], NOW).pushes, 2);
});

test('alerts can be switched off', () => {
  const config = { alerts: { enabled: false } };
  const state = stateFor(market(), config);
  assert.deepEqual(collectTriggers(market({ sh: 3, holding: -6 }), state, config, NOW), []);
});

test('settings fall back to defaults for missing or invalid values', () => {
  const s = alertSettings({ alerts: { indexStepPct: '1.5', minGapMinutes: 'soon', indices: 'sh', bogus: 1 } });
  assert.equal(s.indexStepPct, 1.5);
  assert.equal(s.minGapMinutes, ALERT_DEFAULTS.minGapMinutes);
  assert.deepEqual(s.indices, ALERT_DEFAULTS.indices);
  assert.equal('bogus' in s, false);
});

test('the example config documents the default alert settings', () => {
  const example = JSON.parse(fs.readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'));
  assert.deepEqual(example.alerts, { ...ALERT_DEFAULTS });
  assert.equal('thresholds' in example, false);
});

test('the alert message is short and has no forecasts', () => {
  const snapshot = market({ sh: 1.2, holding: -3.2 });
  snapshot.indices.push({ key: 'sz', name: '深证成指', quote: quote(0.9, 10000) });
  const body = buildAlertMessage(snapshot, { triggers: ['测试持仓 -3.20%（今日跌超3%）'] });
  assert.equal(
    body,
    [
      '【触发】\n· 测试持仓 -3.20%（今日跌超3%）',
      '【大盘】\n上证指数 3036.0 +1.20%｜深证成指 10090.0 +0.90%｜创业板指 2002.0 +0.10%\n涨 2500 / 跌 2500（上涨占比 50%）｜成交 5000亿',
      '【持仓】\n测试持仓 9.68 -3.20%｜1000股\n今日浮动：-320.00元（-3.20%）',
      '说明：盘中提醒按涨跌幅档位和急涨急跌触发，仅供参考，不构成投资建议。',
    ].join('\n\n')
  );
});
