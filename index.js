import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { resolveStock, applyStockCommand } from './lib/commands.mjs';

export const name = 'dsh-stock-monitor';
export const inject = ['tools'];

const PACKAGE_ROOT = path.dirname(fileURLToPath(import.meta.url));
const PREFIX = '[dsh-stock-monitor]';

function resolveHome(config) {
  const raw = String(config?.homeDir || process.env.STOCK_MONITOR_HOME || '').trim();
  const expanded = raw.startsWith('~')
    ? path.join(os.homedir(), raw.slice(1))
    : raw;
  return expanded
    ? path.resolve(expanded)
    : path.join(os.homedir(), '.dsh', 'stock-monitor');
}

function ensureConfig(home) {
  fs.mkdirSync(home, { recursive: true });
  const target = path.join(home, 'config.json');
  if (!fs.existsSync(target)) {
    const example = path.join(PACKAGE_ROOT, 'config.example.json');
    if (fs.existsSync(example)) {
      fs.copyFileSync(example, target);
      console.warn(`${PREFIX} Config created at ${target}; edit it before enabling pushes.`);
    }
  }
  return target;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function writeJsonAtomic(file, value) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function runScript(home, script, args = [], { signal, timeoutMs = 180000, children } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env, STOCK_MONITOR_HOME: home };
    if (process.versions.electron) env.ELECTRON_RUN_AS_NODE = '1';
    let child;
    try {
      child = spawn(process.execPath, [path.join(PACKAGE_ROOT, script), ...args], {
        cwd: home,
        env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      reject(error);
      return;
    }
    children?.add(child);
    let stdout = '';
    let stderr = '';
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      children?.delete(child);
      if (error) reject(error);
      else resolve(result);
    };
    const abort = (reason) => {
      try {
        child.kill();
      } catch {}
      finish(new Error(reason));
    };
    const onAbort = () => abort('Aborted');
    const timer = setTimeout(() => abort(`Timed out after ${timeoutMs} ms`), timeoutMs);
    signal?.addEventListener?.('abort', onAbort, { once: true });
    if (signal?.aborted) onAbort();
    child.stdout.on('data', (chunk) => {
      if (stdout.length < 200000) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      if (stderr.length < 50000) stderr += chunk.toString('utf8');
    });
    child.on('error', (error) => finish(error));
    child.on('close', (code) => {
      if (code === 0) {
        finish(null, { code, stdout: stdout.trim(), stderr: stderr.trim() });
      } else {
        finish(
          new Error(
            `${script} exited with code ${code}${stderr || stdout ? `: ${(stderr || stdout).slice(-800)}` : ''}`
          )
        );
      }
    });
  });
}

const statusTool = (home, children) => ({
  name: 'stock_monitor_status',
  description:
    'Build the current A-share stock-monitor snapshot from the configured daily data: index quotes, breadth, watchlist sectors, holdings, daily picks and their technical signals. This does not send a QQ message.',
  parameters: {
    type: 'object',
    properties: {
      mode: {
        type: 'string',
        enum: ['auto', 'preopen', 'intraday', 'close'],
        description: 'Report mode. Omit or use auto to choose from the current Beijing time.',
      },
    },
    additionalProperties: false,
  },
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  },
  timeoutMs: 180000,
  async execute(args = {}, exec = {}) {
    const mode = args.mode && args.mode !== 'auto' ? ['--mode', args.mode] : [];
    const result = await runScript(home, 'monitor.mjs', ['snapshot', ...mode], {
      signal: exec.signal,
      timeoutMs: 180000,
      children,
    });
    return result.stdout;
  },
});

const picksTool = (home, children) => ({
  name: 'stock_monitor_picks',
  description:
    'Re-run the daily watchlist picker immediately. It scans the configured boards (main board by default, ChiNext and STAR optional), fetches daily K-lines, writes data/picks.json and returns the selected stocks with their reasons. This does not send a QQ message.',
  parameters: {
    type: 'object',
    properties: {},
    additionalProperties: false,
  },
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  },
  timeoutMs: 180000,
  async execute(_args = {}, exec = {}) {
    const result = await runScript(home, 'monitor.mjs', ['picks'], {
      signal: exec.signal,
      timeoutMs: 180000,
      children,
    });
    return result.stdout;
  },
});

const manageTool = (home) => ({
  name: 'stock_monitor_manage',
  description:
    'Add, update or remove a stock in the local stock monitor. Use action "watch" to add it to the watchlist, "unwatch" to remove it from the watchlist, "holding" with an optional share quantity to add/update a holding, or "cost" to set the average cost per share for an existing holding. Stock may be an A-share name or a 6-digit code; quantity is in shares and cost is in yuan per share.',
  parameters: {
    type: 'object',
    properties: {
      action: {
        type: 'string',
        enum: ['watch', 'unwatch', 'holding', 'cost'],
        description: 'watch adds to the watchlist; unwatch removes a watched (non-holding) stock; holding adds it as a holding and optionally sets shares; cost sets the average cost of an existing holding.',
      },
      stock: {
        type: 'string',
        description: 'A-share name or 6-digit code.',
      },
      quantity: {
        type: 'integer',
        minimum: 1,
        description: 'Number of shares for a holding. Optional; omit to add a holding without a quantity.',
      },
      cost: {
        type: 'number',
        minimum: 0.0001,
        description: 'Average cost per share in yuan (required for action "cost").',
      },
    },
    required: ['action', 'stock'],
    additionalProperties: false,
  },
  output: {
    schema: { type: 'string' },
    render: (_args, value) => [{ type: 'text', text: String(value) }],
  },
  timeoutMs: 60000,
  async execute(args = {}) {
    const configFile = path.join(home, 'config.json');
    if (!fs.existsSync(configFile)) {
      throw new Error('Stock monitor config.json does not exist');
    }
    const config = readJson(configFile);
    const stock = await resolveStock(args.stock);
    if (stock.error) throw new Error(stock.error);
    if (args.action === 'cost' && !(Number(args.cost) > 0)) {
      throw new Error('cost must be a positive number (yuan per share) for action "cost"');
    }
    const command =
      args.action === 'watch'
        ? { action: 'add_watch', query: args.stock }
        : args.action === 'unwatch'
          ? { action: 'remove_watch', query: args.stock }
        : args.action === 'cost'
          ? {
              action: 'set_cost',
              query: args.stock,
              cost: args.cost === undefined ? NaN : Number(args.cost),
            }
        : {
            action: 'set_holding',
            query: args.stock,
            quantity: args.quantity === undefined ? null : Number(args.quantity),
          };
    const result = applyStockCommand(config, command, stock);
    if (result.changed) writeJsonAtomic(configFile, config);
    return result.reply || 'No change';
  },
});

export function apply(ctx, config = {}) {
  const home = resolveHome(config);
  ensureConfig(home);
  const children = new Set();
  const schedulerEnabled = config.enableScheduler !== false;
  const tickMs = Math.max(30, Number(config.tickIntervalSeconds ?? 60)) * 1000;
  // The chat watcher only reads a local file, so it can run often enough for
  // replies to feel like chat.
  const commandMs = Math.max(10, Number(config.commandIntervalSeconds ?? 20)) * 1000;

  ctx.effect(
    () => ctx.tools.register(statusTool(home, children)),
    'dsh-stock-monitor.tool.stock_monitor_status'
  );
  ctx.effect(
    () => ctx.tools.register(manageTool(home)),
    'dsh-stock-monitor.tool.stock_monitor_manage'
  );
  ctx.effect(
    () => ctx.tools.register(picksTool(home, children)),
    'dsh-stock-monitor.tool.stock_monitor_picks'
  );

  ctx.effect(() => {
    if (!schedulerEnabled) return () => {};
    const state = { tick: false, commands: false };
    const runTick = () => {
      if (state.tick) return;
      state.tick = true;
      runScript(home, 'monitor.mjs', ['tick'], {
        timeoutMs: 240000,
        children,
      })
        .catch((error) => console.warn(`${PREFIX} tick failed: ${error?.message || error}`))
        .finally(() => {
          state.tick = false;
        });
    };
    const runCommands = () => {
      if (state.commands) return;
      state.commands = true;
      runScript(home, 'commands.mjs', [], {
        timeoutMs: 120000,
        children,
      })
        .catch((error) => console.warn(`${PREFIX} QQ command check failed: ${error?.message || error}`))
        .finally(() => {
          state.commands = false;
        });
    };
    const tickTimer = setInterval(runTick, tickMs);
    const commandTimer = setInterval(runCommands, commandMs);
    const kickTick = setTimeout(runTick, 5000);
    const kickCommands = setTimeout(runCommands, 5000);
    return () => {
      clearInterval(tickTimer);
      clearInterval(commandTimer);
      clearTimeout(kickTick);
      clearTimeout(kickCommands);
      for (const child of children) {
        try {
          child.kill();
        } catch {}
      }
    };
  }, 'dsh-stock-monitor.scheduler');
}
