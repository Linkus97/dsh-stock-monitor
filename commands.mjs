import fs from 'node:fs';
import path from 'node:path';
import { ROOT, DATA_DIR, PICKS_FILE, ensureDirs, log, picksAreFresh } from './lib/engine.mjs';
import { applyStockCommand } from './lib/commands.mjs';
import { parseChat, planAction, fillPending, helpText } from './lib/chat.mjs';
import { loadStockNames } from './lib/stocknames.mjs';
import { loadStockView } from './lib/stockview.mjs';
import { getQuotes } from './lib/eastmoney.mjs';
import { stockChatReply, holdingsChatReply, watchChatReply } from './lib/format.mjs';
import {
  fetchGroupMessages,
  fetchOwnerMessages,
  qqTransportKind,
  sendGroupMessage,
  sendOwnerMessage,
} from './lib/qq.mjs';

const CONFIG_FILE = process.env.STOCK_MONITOR_CONFIG || path.join(ROOT, 'config.json');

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

function isAllowedIncoming(m, allowed, primaryOwner) {
  if (m.isSelf) return false;
  const uid = String(m.userId ?? m.senderId ?? m.from ?? '').trim();
  if (uid) return allowed.has(uid);
  return m.isOwner === true && allowed.has(primaryOwner);
}

function commandGroupIds(config) {
  const raw = config.commands?.groups;
  if (!Array.isArray(raw)) return [];
  const ids = [];
  for (const item of raw) {
    const id = String(item?.id ?? item ?? '').trim();
    if (!/^\d+$/.test(id)) continue;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function commandGroupOperators(config) {
  const raw = config.commands?.groupOperators;
  if (!Array.isArray(raw)) return [];
  const ids = [];
  for (const item of raw) {
    const id = String(item?.id ?? item ?? '').trim();
    if (!/^\d+$/.test(id)) continue;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

function commandSources(config, owner) {
  const sources = [{ type: 'private', id: owner }];
  for (const id of commandGroupIds(config)) sources.push({ type: 'group', id });
  return sources;
}

function sourceLabel(source) {
  return source.type === 'group' ? `群 ${source.id}` : '私聊';
}

function withGroupSuffix(baseFile, groupId) {
  const ext = path.extname(baseFile) || '.json';
  const stem = ext === baseFile ? baseFile : baseFile.slice(0, -ext.length);
  return `${stem}.group-${groupId}${ext}`;
}

function sourceStateFile(config, source) {
  if (source.type === 'group') {
    // 每条群聊单独保存游标和待回答的问题，避免不同会话互相跳过。
    return withGroupSuffix(sourceStateFile(config, { type: 'private' }), source.id);
  }
  const configured = String(config.commands?.stateFile || '').trim();
  if (configured) return path.resolve(ROOT, configured);
  if (qqTransportKind(config) === 'snowluma') {
    const bot = String(config.qq?.botQQ || 'default').trim() || 'default';
    return path.join(DATA_DIR, `commands-state-snowluma-${bot}.json`);
  }
  return path.join(DATA_DIR, 'commands-state.json');
}

async function fetchSourceMessages(config, source) {
  if (source.type === 'group') return fetchGroupMessages(config, source.id);
  return fetchOwnerMessages(config);
}

async function sendSourceMessage(config, source, message) {
  if (source.type === 'group') return sendGroupMessage(config, source.id, message);
  return sendOwnerMessage(config, message);
}

// The owner's stocks plus today's picks, as the reports see them.
function mergedStocks(config) {
  const base = Array.isArray(config.stocks) ? config.stocks.slice() : [];
  const doc = readJson(PICKS_FILE);
  if (picksAreFresh(config, doc)) {
    const known = new Set(base.map((x) => String(x.code)));
    for (const pick of doc.picks) {
      if (pick?.code && !known.has(String(pick.code))) base.push({ ...pick, holding: false, autoPick: true });
    }
  }
  return base;
}

async function withQuotes(stocks) {
  if (!stocks.length) return stocks;
  try {
    const quotes = await getQuotes(stocks.map((x) => x.secid));
    const byCode = new Map(quotes.map((q) => [String(q.code), q]));
    return stocks.map((x) => ({ ...x, quote: byCode.get(String(x.code)) || null }));
  } catch (error) {
    log(`聊天：行情获取失败：${error?.message || error}`);
    return stocks.map((x) => ({ ...x, quote: null }));
  }
}

function applyIntent(config, intent, stocks, chat) {
  if (stocks.length > 1 && !['watch', 'unwatch'].includes(intent.intent)) {
    return { reply: '买卖、成本一次说一只就好' };
  }
  const replies = [];
  let changed = false;
  for (const stock of stocks) {
    const entry = (config.stocks || []).find((x) => String(x.code) === stock.code) || null;
    if (intent.intent === 'unwatch' && !entry) {
      const pick = mergedStocks(config).find((x) => x.autoPick && String(x.code) === stock.code);
      if (pick) {
        replies.push(`${stock.name} 是今天的每日精选，下次选股会自动换掉`);
        continue;
      }
    }
    const plan = planAction(intent, stock, entry);
    if (!plan) continue;
    if (plan.ask) {
      chat.pending = { ...plan.pending, at: Date.now() };
      replies.push(plan.ask);
      continue;
    }
    const res = applyStockCommand(config, plan.command, stock);
    if (res.changed) changed = true;
    if (res.reply) replies.push(res.reply);
    if (plan.then && res.changed) {
      chat.pending = { ...plan.then.pending, at: Date.now() };
      replies.push(plan.then.ask);
    }
  }
  return { reply: replies.join('\n'), changed };
}

// The reply to one message, or null to stay quiet. `chat` holds the one open
// question (chat.pending); `config` is changed in place when stocks change.
async function replyTo(config, text, chat, names) {
  const filled = fillPending(chat.pending, text);
  if (filled) {
    chat.pending = null;
    if (filled.cancel) return { reply: '好，这条不记了' };
    const { code, name, secid } = filled.stock;
    return applyIntent(config, filled.intent, [{ code, name, secid }], chat);
  }
  const ownCodes = mergedStocks(config).map((x) => String(x.code));
  const intent = parseChat(text, { names, ownCodes });
  if (!intent) return null;
  chat.pending = null;
  switch (intent.intent) {
    case 'help':
      return { reply: helpText() };
    case 'list_holdings':
      return { reply: holdingsChatReply(await withQuotes(mergedStocks(config))) };
    case 'list_watch':
      return { reply: watchChatReply(await withQuotes(mergedStocks(config))) };
    case 'ambiguous':
      return {
        reply: `「${intent.text}」有好几只：${intent.options.map((o) => `${o.name}(${o.code})`).join('、')}，说全称或代码就行`,
      };
    case 'unknown':
      return { reply: `没找到「${intent.text}」，说全称或6位代码试试` };
    case 'info': {
      const merged = mergedStocks(config);
      const parts = [];
      for (const stock of intent.stocks) {
        const entry = merged.find((x) => String(x.code) === stock.code) || null;
        parts.push(stockChatReply(await loadStockView(config, stock, entry)));
      }
      return { reply: parts.join('\n\n') };
    }
    default:
      return applyIntent(config, intent, intent.stocks, chat);
  }
}

async function chatNames(config) {
  const names = await loadStockNames();
  if (names.length) return names;
  // Without the market list, the owner's own stocks can still be named.
  return mergedStocks(config).map((x) => ({ code: String(x.code), name: x.name }));
}

async function processSource(config, source, { dryRun = false, getNames } = {}) {
  const label = sourceLabel(source);
  let messages;
  try {
    messages = await fetchSourceMessages(config, source);
  } catch (error) {
    log(`QQ聊天（${label}）：读取消息失败：${error?.message || error}`);
    return { fresh: 0, changed: false };
  }
  if (!Array.isArray(messages)) return { fresh: 0, changed: false };

  const owner = String(config.commands?.ownerQQ || '').trim();
  const allowed = new Set([owner]);
  if (source.type === 'group') {
    for (const id of commandGroupOperators(config)) allowed.add(id);
  }
  const incoming = messages.filter((m) => isAllowedIncoming(m, allowed, owner));
  const stateFile = sourceStateFile(config, source);
  let cmdState = readJson(stateFile);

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
      pending: null,
    };
    if (!dryRun) writeJsonAtomic(stateFile, cmdState);
    log(`QQ聊天监听初始化（${label}）：记录历史消息 ${incoming.length} 条，只处理之后的新消息`);
    return { fresh: 0, changed: false };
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

  if (!fresh.length) return { fresh: 0, changed: false };

  let configChanged = false;
  const names = await getNames();
  const chat = { pending: cmdState.pending || null };
  for (const m of fresh) {
    const id = messageIdOf(m);
    const text = String(m.text ?? m.plain ?? m.content ?? '').trim();
    let result = null;
    try {
      result = await replyTo(config, text, chat, names);
    } catch (error) {
      log(`聊天处理失败（${label}） ${id}：${error?.stack || error}`);
      result = { reply: '这条没处理成功，稍后再试一次' };
    }
    if (result?.changed) configChanged = true;
    if (result?.reply) {
      const reply = result.reply;
      log(
        `QQ聊天（${label}） ${id}：${text.slice(0, 40)} -> ${reply
          .replace(/\n/g, ' / ')
          .slice(0, 120)}`
      );
      if (!dryRun) {
        try {
          await sendSourceMessage(config, source, reply);
        } catch (error) {
          log(`QQ聊天（${label}）回执发送失败：${error?.message || error}`);
        }
      } else {
        console.log(`[dry-run] [${label}] ${reply}`);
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
  cmdState.pending = chat.pending;
  cmdState.lastSeq = Math.max(cmdState.lastSeq || 0, lastSeq);
  cmdState.lastTime = Math.max(cmdState.lastTime || 0, lastTime);
  if (!dryRun) writeJsonAtomic(stateFile, cmdState);
  return { fresh: fresh.length, changed: configChanged };
}

async function processNewCommands({ dryRun = false } = {}) {
  ensureDirs();
  const config = readJson(CONFIG_FILE);
  if (!config) {
    log('QQ指令：读取 config.json 失败');
    return;
  }
  const owner = String(config.commands?.ownerQQ || '').trim();
  if (!owner) {
    log('QQ指令：未配置 commands.ownerQQ');
    return;
  }

  let namesPromise = null;
  const getNames = () => {
    if (!namesPromise) namesPromise = chatNames(config);
    return namesPromise;
  };

  let changed = false;
  const summaries = [];
  for (const source of commandSources(config, owner)) {
    const result = await processSource(config, source, { dryRun, getNames });
    summaries.push({ source: sourceLabel(source), fresh: result.fresh, changed: result.changed });
    if (result.changed) changed = true;
  }
  if (!dryRun && changed) writeJsonAtomic(CONFIG_FILE, config);
  if (dryRun) {
    console.log(
      JSON.stringify({
        dryRun: true,
        sources: summaries,
        stocks: config.stocks,
      })
    );
  }
}

// `node commands.mjs --say "茅台怎么样"` answers one message locally without
// QQ and without saving anything: handy for checking how a phrase is read.
async function sayLocally(text) {
  const config = readJson(CONFIG_FILE);
  if (!config) throw new Error('读取 config.json 失败');
  const chat = { pending: readJson(sourceStateFile(config, { type: 'private' }))?.pending || null };
  const result = await replyTo(config, text, chat, await chatNames(config));
  console.log(result?.reply || '（不回复）');
  if (chat.pending) console.log(`[等待回答] ${JSON.stringify(chat.pending)}`);
}

const sayAt = process.argv.indexOf('--say');
const run =
  sayAt >= 0
    ? sayLocally(process.argv.slice(sayAt + 1).join(' '))
    : processNewCommands({ dryRun: process.argv.includes('--dry-run') });
await run.catch((error) => {
  log(`QQ指令处理失败：${error?.stack || error}`);
  console.error(error?.message || error);
  process.exitCode = 1;
});
