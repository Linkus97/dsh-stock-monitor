import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../index.js';

test('the plugin entry registers three tools and seeds its data directory', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-stock-monitor-'));
  const tools = new Map();
  const effects = [];
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition);
        return () => tools.delete(definition.name);
      },
    },
    effect(setup) {
      const cleanup = setup();
      if (typeof cleanup === 'function') effects.push(cleanup);
      return cleanup;
    },
  };

  try {
    apply(ctx, { homeDir: home, enableScheduler: false });
    assert.deepEqual([...tools.keys()].sort(), [
      'stock_monitor_manage',
      'stock_monitor_picks',
      'stock_monitor_status',
    ]);
    for (const definition of tools.values()) {
      assert.equal(typeof definition.execute, 'function');
      assert.equal(typeof definition.output.render, 'function');
    }
    assert.ok(fs.existsSync(path.join(home, 'config.json')));
    assert.equal(effects.length, 4);
  } finally {
    for (const cleanup of effects.reverse()) cleanup();
    fs.rmSync(home, { recursive: true, force: true });
  }
});
