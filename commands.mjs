import fs from 'node:fs';
import path from 'node:path';
import { ROOT, DATA_DIR, ensureDirs, log } from './lib/engine.mjs';
import {
  parseCommands,
  resolveStock,
  applyStockCommand,
} from './lib/commands.mjs';

const CONFIG_FILE = process.env.STOCK_MONITOR_CONFIG || path.join(ROOT, 'config.json');
const CMD_STATE_FILE = path.join(DATA_DIR, 'commands-state.json');

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJsonAtomic(file, value) {
  ensureDirs();
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8');
  fs.renameSync(tmp, file);
}

function messageIdOf(m) {
  return String(m.messageId ?? m.id ?? `${m.seq ?? ''}-${m.time ?? ''}`);
}

function isOwnerIncoming(m, owner) {
  if (m.isSelf) return false;
  const uid = String(m.userId ?? m.senderId ?? m.from ?? '').trim();
  if (uid) return uid === owner;
  return m.isOwner === true;
}

async function sendOwner(config, message) {
  const bridgeUrl = String(config.qq?.bridgeUrl || 'http://127.0.0.1:3100').replace(/\/+$/, '');
  const tokenFile = config.qq?.consoleTokenFile;
  if (!tokenFile) throw new Error('缺少 SurfCore 控制台令牌文件配置');
  const token = fs.readFileSync(tokenFile, 'utf8').trim();
  const owner = String(config.commands?.ownerQQ || '').trim();
  if (!owner) throw new Error('未配置 commands.ownerQQ');
  const res = await fetch(`${bridgeUrl}/api/test-send`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-console-token': token,
    },
    body: JSON.stringify({ kind: 'private', id: Number(owner), message }),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  return data;
}

async function processNewCommands({ dryRun = false } = {}) {
  ensureDirs();
  const config = readJson(CONFIG_FILE);
  if (!config) {
    log('QQ指令：读取 config.json 失败');
    return;
  }
  const stateFile = process.env.STOCK_QQ_STATE_FILE || config.commands?.surfcoreStateFile;
  if (!stateFile) {
    log('QQ指令：未配置 commands.surfcoreStateFile');
    return;
  }
  const owner = String(config.commands?.ownerQQ || '').trim();
  if (!owner) {
    log('QQ指令：未配置 commands.ownerQQ');
    return;
  }
  const key = config.commands?.conversationKey || `private:${owner}`;

  let surf;
  try {
    surf = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch (error) {
    log(`QQ指令：读取 SurfCore 状态失败：${error?.message || error}`);
    return;
  }
  const conv = surf?.conversations?.[key];
  if (!conv) return;
  const messages = Array.isArray(conv.recentMessages) ? conv.recentMessages : [];
  const incoming = messages.filter((m) => isOwnerIncoming(m, owner));

  let cmdState = readJson(CMD_STATE_FILE);
  if (!cmdState || !cmdState.initialized) {
    const ids = [];
    let lastSeq = 0;
    let lastTime = 0;
    for (const m of incoming) {
      ids.push(messageIdOf(m));
      lastSeq = Math.max(lastSeq, Number(m.seq) || 0);
      lastTime = Math.max(lastTime, Number(m.time) || 0);
    }
    cmdState = {
      version: 1,
      initialized: true,
      lastSeq,
      lastTime,
      processedIds: [...new Set(ids)].slice(-200),
    };
    if (!dryRun) writeJsonAtomic(CMD_STATE_FILE, cmdState);
    log(`QQ指令监听初始化：记录历史消息 ${incoming.length} 条，只处理之后的新消息`);
    return;
  }

  const processed = new Set(cmdState.processedIds || []);
  const lastSeq = Number(cmdState.lastSeq || 0);
  const lastTime = Number(cmdState.lastTime || 0);
  const fresh = incoming
    .filter((m) => {
      if (processed.has(messageIdOf(m))) return false;
      const seq = Number(m.seq);
      const time = Number(m.time) || 0;
      return (Number.isFinite(seq) && seq > lastSeq) || time > lastTime;
    })
    .sort((a, b) => (Number(a.time) || 0) - (Number(b.time) || 0));

  if (!fresh.length) return;

  let configChanged = false;
  for (const m of fresh) {
    const id = messageIdOf(m);
    const text = String(m.text ?? m.plain ?? m.content ?? '').trim();
    const commands = parseCommands(text);
    const replies = [];
    if (commands.length) {
      for (const command of commands) {
        if (command.action === 'ask_quantity' || command.action === 'ask_cost') {
          const res = applyStockCommand(config, command, null);
          if (res.reply) replies.push(res.reply);
          continue;
        }
        const stock = await resolveStock(command.query);
        if (stock.error) {
          replies.push(stock.error);
          continue;
        }
        const res = applyStockCommand(config, command, stock);
        if (res.changed) configChanged = true;
        if (res.reply) replies.push(res.reply);
      }
    }
    if (replies.length) {
      const reply = `【股票清单】\n${replies.join('\n')}`;
      log(`QQ指令 ${id}：${replies.join(' | ')}`);
      if (!dryRun) {
        try {
          await sendOwner(config, reply);
        } catch (error) {
          log(`QQ指令回执发送失败：${error?.message || error}`);
        }
      } else {
        console.log(`[dry-run] ${reply}`);
      }
    }
    processed.add(id);
  }

  for (const m of incoming) {
    processed.add(messageIdOf(m));
    cmdState.lastSeq = Math.max(cmdState.lastSeq || 0, Number(m.seq) || 0);
    cmdState.lastTime = Math.max(cmdState.lastTime || 0, Number(m.time) || 0);
  }
  cmdState.processedIds = [...processed].slice(-200);
  cmdState.lastSeq = Math.max(cmdState.lastSeq || 0, lastSeq);
  cmdState.lastTime = Math.max(cmdState.lastTime || 0, lastTime);

  if (dryRun) {
    console.log(
      JSON.stringify({
        dryRun: true,
        fresh: fresh.length,
        replies: '见上方',
        stocks: config.stocks,
      })
    );
    return;
  }
  if (configChanged) writeJsonAtomic(CONFIG_FILE, config);
  writeJsonAtomic(CMD_STATE_FILE, cmdState);
}

await processNewCommands({ dryRun: process.argv.includes('--dry-run') }).catch((error) => {
  log(`QQ指令处理失败：${error?.stack || error}`);
  console.error(error?.message || error);
  process.exitCode = 1;
});
