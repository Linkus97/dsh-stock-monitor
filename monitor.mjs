import fs from 'node:fs';
import path from 'node:path';
import {
  getCNParts,
  hmToMinutes,
  fmtPct,
  fmtNum,
  fmtPrice,
  fmtAmount,
} from './lib/util.mjs';
import {
  ROOT,
  DATA_DIR,
  OUT_DIR,
  LOG_DIR,
  ensureDirs,
  log,
  loadConfig,
  buildSnapshot,
  ensureDaily,
  loadAnnouncements,
  picksAreFresh,
} from './lib/engine.mjs';
import {
  buildPreopenMessage,
  buildIntradayMessage,
  buildAlertMessage,
  buildCloseMessage,
  buildAiInput,
  indicesBlock,
  globalsBlock,
  globalForecastLines,
  breadthBlock,
  predictionLines,
  sectorsBlock,
  stocksBlock,
  holdingsAdviceLines,
  watchAdviceLines,
  intradaySignalLines,
  keyLines,
  techLines,
} from './lib/format.mjs';
import { runDailyPicks } from './lib/picks.mjs';
import { sendQQ } from './lib/qq.mjs';
import {
  alertSettings,
  seedAlertState,
  collectTriggers,
  decidePush,
  applyTriggers,
  triggerLines,
} from './lib/alerts.mjs';
import { shortNewsText } from './lib/news.mjs';

const STATE_FILE = path.join(DATA_DIR, 'state.json');
const LOCK_FILE = path.join(DATA_DIR, 'monitor.lock');

function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, 'utf8');
}

function defaultState(date) {
  return {
    version: 1,
    date,
    preopenSent: false,
    closeSent: false,
    pendingPreopen: null,
    alerts: null,
    lastPoll: null,
    lastPollAt: 0,
    lastPushAt: 0,
    holidayDate: null,
    closeDataDate: null,
    picksGeneratedDate: null,
  };
}

function loadState() {
  ensureDirs();
  const parts = getCNParts();
  const base = defaultState(parts.date);
  const parsed = readJson(STATE_FILE, null);
  if (!parsed || typeof parsed !== 'object') return base;
  return { ...base, ...parsed };
}

function saveState(state) {
  ensureDirs();
  const tmp = `${STATE_FILE}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
  fs.renameSync(tmp, STATE_FILE);
}

function rollDay(state, parts) {
  if (state.date === parts.date) return state;
  const next = defaultState(parts.date);
  next.version = state.version || 1;
  return next;
}

function acquireLock() {
  ensureDirs();
  try {
    const st = fs.statSync(LOCK_FILE);
    if (Date.now() - st.mtimeMs < 180000) return false;
    fs.unlinkSync(LOCK_FILE);
  } catch {}
  fs.writeFileSync(LOCK_FILE, String(process.pid), 'utf8');
  return true;
}

function releaseLock() {
  try {
    fs.unlinkSync(LOCK_FILE);
  } catch {}
}

function snapshotKeyData(snapshot) {
  const pick = (items) => {
    const out = {};
    for (const it of items) {
      const q = it.quote;
      if (q && q.price != null) out[it.key] = { price: q.price, pct: q.pct };
    }
    return out;
  };
  return {
    ts: Date.now(),
    date: snapshot.now.date,
    time: snapshot.now.time,
    minutes: snapshot.now.minutes,
    indices: pick(snapshot.indices),
    sectors: pick(snapshot.sectors),
    stocks: pick(snapshot.stocks),
    breadth: {
      up: snapshot.breadth?.up ?? 0,
      down: snapshot.breadth?.down ?? 0,
      flat: snapshot.breadth?.flat ?? 0,
      total: snapshot.breadth?.total ?? 0,
      upRatio: snapshot.breadth?.upRatio ?? 0.5,
    },
    amount: snapshot.turnover?.amount ?? 0,
  };
}

async function push(config, title, body, options = {}) {
  try {
    const res = await sendQQ(config, { title, body, ...options });
    if (!options.skipOwner) {
      log(`QQ已推送「${title}」 messageId=${res?.messageId ?? ''}`);
    }
    for (const group of res?.groups || []) {
      if (group.ok) {
        log(`QQ群已推送「${title}」 group=${group.id} messageId=${group.messageId ?? ''}`);
      } else {
        log(`QQ群推送失败「${title}」 group=${group.id}: ${group.error}`);
      }
    }
    return res;
  } catch (error) {
    log(`QQ推送失败「${title}」: ${error?.message || error}`);
    throw error;
  }
}

function appendSnapshot(snapshot) {
  try {
    const file = path.join(DATA_DIR, 'snapshots', `${snapshot.now.date}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(snapshot) + '\n', 'utf8');
  } catch (error) {
    log(`快照写入失败: ${error?.message || error}`);
  }
}

async function retryPendingPreopen(config, state) {
  const p = state.pendingPreopen;
  if (!p || p.date !== getCNParts().date) {
    state.pendingPreopen = null;
    saveState(state);
    return;
  }
  try {
    await push(config, p.title, p.body);
    state.preopenSent = true;
    state.pendingPreopen = null;
    // Older pending entries have no alert state; the first intraday poll seeds one.
    state.alerts = p.alerts ?? null;
    state.lastPoll = null;
    state.lastPushAt = Date.now();
    state.lastPollAt = p.createdAt || Date.now();
    saveState(state);
    log('盘前消息补发成功');
  } catch {
    log('盘前消息补发失败，稍后再试');
  }
}

async function handlePreopen(config, state, parts) {
  let cfg = config;
  if (!picksAreFresh(cfg)) {
    log('盘前：每日精选缺失或过期，尝试现场生成');
    try {
      await runDailyPicks(cfg);
      cfg = loadConfig();
    } catch (error) {
      log(`盘前现场选股失败: ${error?.message || error}`);
    }
  }
  const snapshot = await buildSnapshot(cfg, { mode: 'preopen' });
  if (!snapshot.isTradingDay) {
    log('盘前：行情未更新（非交易日或数据延迟），跳过');
    return;
  }
  const announcements = await loadAnnouncements(cfg, snapshot.now, { force: false });
  const title = `A股盘前 ${snapshot.now.month}-${snapshot.now.day}`;
  const body = buildPreopenMessage(snapshot, { announcements });
  writeText(path.join(OUT_DIR, 'latest-preopen.md'), `【${title}】\n${body}\n`);
  appendSnapshot(snapshot);
  // What the pre-open report shows (auction moves, news) does not alert again.
  const alerts = seedAlertState(snapshot, cfg, parts.date);
  state.pendingPreopen = {
    date: parts.date,
    createdAt: Date.now(),
    title,
    body,
    alerts,
  };
  saveState(state);
  try {
    await push(config, title, body);
    state.preopenSent = true;
    state.pendingPreopen = null;
    state.alerts = alerts;
    state.lastPoll = null;
    state.lastPushAt = Date.now();
    state.lastPollAt = Date.now();
    saveState(state);
  } catch {
    log('盘前消息推送失败，已保存待重试');
  }
}

async function handleIntraday(config, state, parts) {
  const snapshot = await buildSnapshot(config, { mode: 'intraday' });
  if (!snapshot.isTradingDay) {
    state.lastPollAt = Date.now();
    if (parts.minutes >= 10 * 60 + 30) state.holidayDate = parts.date;
    saveState(state);
    log('盘中：行情未更新（可能为非交易日或数据延迟）');
    return;
  }
  const settings = alertSettings(config);
  const nowMs = Date.now();
  if (!settings.enabled) {
    // Intraday alerts are off; keep polling so snapshots and rapid-move data stay current.
  } else if (!state.alerts || state.alerts.date !== parts.date) {
    state.alerts = seedAlertState(snapshot, config, parts.date, nowMs);
    log('盘中提醒：按当前行情建立今日基准，本轮不推送');
  } else {
    const triggers = collectTriggers(snapshot, state, config, nowMs);
    const decision = decidePush(triggers, state, config, nowMs);
    const lines = triggerLines(triggers);
    if (decision.push) {
      const title = `A股异动 ${parts.month}-${parts.day} ${parts.time}`;
      const body =
        settings.style === 'full'
          ? buildIntradayMessage(snapshot, { triggers: lines })
          : buildAlertMessage(snapshot, { triggers: lines, indexKeys: settings.indices });
      try {
        await push(config, title, body, { skipGroups: !settings.toGroups });
        state.alerts = applyTriggers(state.alerts, triggers, nowMs);
        state.lastPushAt = nowMs;
        log(`异动提醒已推送（${decision.reason}）: ${lines.join('; ')}`);
      } catch {}
    } else if (triggers.length) {
      log(`异动提醒暂缓（${decision.reason}）: ${lines.join('; ')}`);
    }
  }
  state.lastPoll = snapshotKeyData(snapshot);
  state.lastPollAt = Date.now();
  saveState(state);
  appendSnapshot(snapshot);
}

async function handleClose(config, state, parts) {
  if (state.closeDataDate !== parts.date) {
    await ensureDaily(config, { force: true });
  }
  const snapshot = await buildSnapshot(config, { mode: 'close' });
  if (!snapshot.isTradingDay) {
    state.holidayDate = parts.date;
    saveState(state);
    log('收盘：行情未更新（非交易日），跳过');
    return;
  }
  state.closeDataDate = parts.date;
  saveState(state);
  const announcements = await loadAnnouncements(config, snapshot.now, { force: false });
  const title = `A股收盘 ${snapshot.now.month}-${snapshot.now.day}`;
  const body = buildCloseMessage(snapshot, { announcements });
  const aiInput = buildAiInput(snapshot, { announcements });
  writeText(path.join(OUT_DIR, 'latest-close.md'), `【${title}】\n${body}\n`);
  writeText(path.join(OUT_DIR, `close-${parts.date}.md`), `【${title}】\n${body}\n`);
  writeText(path.join(OUT_DIR, 'ai-input.md'), aiInput + '\n');
  appendSnapshot(snapshot);
  try {
    await push(config, title, body);
    state.closeSent = true;
    state.lastPoll = snapshotKeyData(snapshot);
    state.lastPollAt = Date.now();
    state.lastPushAt = Date.now();
    saveState(state);
    log('收盘总结推送成功');
  } catch {
    saveState(state);
    log('收盘总结推送失败，稍后重试');
  }
}

async function tick(config) {
  const parts = getCNParts();
  if (parts.weekday > 5) {
    log('周末，跳过');
    return;
  }
  if (!acquireLock()) {
    log('已有监控实例在运行，跳过本次');
    return;
  }
  try {
    let state = loadState();
    state = rollDay(state, parts);
    if (state.holidayDate === parts.date) return;
    saveState(state);

    const sched = config.schedule;
    const preopenMin = hmToMinutes(sched.preopen);
    const morningStart = hmToMinutes(sched.morning[0]);
    const morningEnd = hmToMinutes(sched.morning[1]);
    const afternoonStart = hmToMinutes(sched.afternoon[0]);
    const afternoonEnd = hmToMinutes(sched.afternoon[1]);
    const closeStart = hmToMinutes(sched.close);
    const closeEnd = hmToMinutes(sched.closeWindowEnd);

    if (!state.preopenSent && parts.minutes >= preopenMin && parts.minutes < morningStart) {
      await handlePreopen(config, state, parts);
      return;
    }
    if (!state.preopenSent && state.pendingPreopen && state.pendingPreopen.date === parts.date) {
      if (parts.minutes <= 9 * 60 + 35) {
        await retryPendingPreopen(config, state);
        return;
      }
      state.pendingPreopen = null;
      saveState(state);
    }

    const inIntraday =
      (parts.minutes >= morningStart && parts.minutes <= morningEnd) ||
      (parts.minutes >= afternoonStart && parts.minutes <= afternoonEnd);
    if (inIntraday) {
      if (state.lastPollAt && Date.now() - Number(state.lastPollAt) < 9 * 60000) return;
      await handleIntraday(config, state, parts);
      return;
    }

    if (parts.minutes >= closeStart && parts.minutes <= closeEnd) {
      if (!state.closeSent) await handleClose(config, state, parts);
      if (state.closeDataDate === parts.date && state.picksGeneratedDate !== parts.date) {
        try {
          const result = await runDailyPicks(config);
          if (result?.picks?.length) {
            state.picksGeneratedDate = parts.date;
            saveState(state);
            log(
              `每日精选已更新: ${result.picks.map((p) => `${p.name}(${p.code})`).join('、')}`
            );
          }
        } catch (error) {
          log(`每日精选生成失败: ${error?.message || error}`);
        }
      }
      saveState(state);
      return;
    }
  } finally {
    releaseLock();
  }
}

function printSnapshotSummary(snapshot) {
  console.log(
    `时间 ${snapshot.now.date} ${snapshot.now.time} 模式=${snapshot.mode} 交易日=${snapshot.isTradingDay}`
  );
  console.log(`\n【大盘】\n${indicesBlock(snapshot)}`);
  console.log(`\n【外围市场】\n${globalsBlock(snapshot)}`);
  const gfl = globalForecastLines(snapshot);
  if (gfl.length) console.log(`\n【外围信号】\n${gfl.join('\n')}`);
  console.log(`\n【量能】\n${breadthBlock(snapshot)}`);
  const mode =
    snapshot.mode === 'preopen' ? 'preopen' : snapshot.mode === 'intraday' ? 'intraday' : 'close';
  console.log(`\n【预测】\n${predictionLines(snapshot, mode).join('\n')}`);
  if (snapshot.mode === 'intraday') {
    const intra = intradaySignalLines(snapshot);
    if (intra.length) console.log(`\n【1小时】\n${intra.join('\n')}`);
  }
  const kl = keyLines(snapshot);
  if (kl.length) console.log(`\n【关键位】\n${kl.join('\n')}`);
  const tl = techLines(snapshot);
  if (tl.length) console.log(`\n【技术面】\n${tl.join('\n')}`);
  console.log(`\n【关注板块】\n${sectorsBlock(snapshot)}`);
  const hline = stocksBlock(snapshot, snapshot.mode, { holding: true });
  const wline = stocksBlock(snapshot, snapshot.mode, { holding: false });
  if (hline) console.log(`\n【持仓个股】\n${hline}`);
  const advice = holdingsAdviceLines(snapshot);
  if (advice.length) {
    console.log(`\n【持仓操作建议】\n${advice.join('\n')}`);
  }
  if (wline) console.log(`\n【关注个股】\n${wline}`);
  const watchAdvice = watchAdviceLines(snapshot);
  if (watchAdvice.length) {
    console.log(`\n【关注个股操作建议】\n${watchAdvice.join('\n')}`);
  }
  console.log('\n【新闻】');
  for (const x of (snapshot.news || []).slice(0, 8)) {
    console.log(`  [${x.time}] (${x.critical ? '重要' : '相关'}) ${shortNewsText(x.text, 130)}`);
  }
}

function printUsage() {
  console.log(`用法：
  node monitor.mjs tick                    计划任务入口（按时间自动判断）
  node monitor.mjs snapshot [--mode preopen|intraday|close] [--json]
  node monitor.mjs preopen [--dry]         手动生成/发送盘前推演
  node monitor.mjs close [--dry]           手动生成/发送收盘总结
  node monitor.mjs test-qq                 发送一条 QQ 测试消息
  node monitor.mjs picks                   立即重新筛选每日精选（主板+创业板）
  node monitor.mjs send --title "标题" --file "正文文件" | --body "正文"
  node monitor.mjs send --group-only --title "标题" --file "正文文件"
  node monitor.mjs ai-brief                检查今日收盘AI输入是否可用
  node monitor.mjs status                  查看运行状态`);
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : null;
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0] || 'tick';
  const config = loadConfig();
  const dry = args.includes('--dry');

  if (cmd === 'tick') {
    await tick(config);
    return;
  }

  if (cmd === 'snapshot') {
    const modeArg = argValue(args, '--mode');
    const snapshot = await buildSnapshot(config, { mode: modeArg || undefined });
    if (args.includes('--json')) {
      console.log(JSON.stringify(snapshot, null, 2));
    } else {
      printSnapshotSummary(snapshot);
    }
    return;
  }

  if (cmd === 'preopen') {
    const snapshot = await buildSnapshot(config, { mode: 'preopen' });
    const announcements = await loadAnnouncements(config, snapshot.now, { force: false });
    const title = `A股盘前 ${snapshot.now.month}-${snapshot.now.day}`;
    const body = buildPreopenMessage(snapshot, { announcements });
    writeText(path.join(OUT_DIR, 'latest-preopen.md'), `【${title}】\n${body}\n`);
    if (dry) {
      console.log(`【${title}】\n${body}`);
    } else {
      const res = await push(config, title, body);
      console.log(JSON.stringify({ ok: true, title, messageId: res?.messageId ?? null, groups: res?.groups ?? [] }));
    }
    return;
  }

  if (cmd === 'close') {
    await ensureDaily(config, { force: true });
    const snapshot = await buildSnapshot(config, { mode: 'close' });
    const announcements = await loadAnnouncements(config, snapshot.now, { force: false });
    const title = `A股收盘 ${snapshot.now.month}-${snapshot.now.day}`;
    const body = buildCloseMessage(snapshot, { announcements });
    const aiInput = buildAiInput(snapshot, { announcements });
    writeText(path.join(OUT_DIR, 'latest-close.md'), `【${title}】\n${body}\n`);
    writeText(path.join(OUT_DIR, 'ai-input.md'), aiInput + '\n');
    if (dry) {
      console.log(`【${title}】\n${body}`);
    } else {
      const res = await push(config, title, body);
      console.log(JSON.stringify({ ok: true, title, messageId: res?.messageId ?? null, groups: res?.groups ?? [] }));
    }
    return;
  }

  if (cmd === 'test-qq') {
    const title = 'A股监控测试';
    const body = [
      'A股监控已接通 QQ 推送。',
      '交易日 9:26 推送盘前推演，盘中约每10分钟检查一次，只在波动放大、涨跌家数明显变化或出现重要消息时提醒，15:06 推送收盘总结与次日预测。',
      '这是一条测试消息。',
    ].join('\n');
    const res = await push(config, title, body);
    console.log(JSON.stringify({ ok: true, title, messageId: res?.messageId ?? null, groups: res?.groups ?? [] }));
    return;
  }

  if (cmd === 'picks') {
    const doc = await runDailyPicks(config);
    console.log(
      JSON.stringify(
        {
          ok: true,
          analysisDate: doc.analysisDate,
          dataDate: doc.dataDate,
          universe: doc.universe,
          picks: doc.picks,
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'send') {
    const title = argValue(args, '--title') || '通知';
    const file = argValue(args, '--file');
    const bodyArg = argValue(args, '--body');
    const body = file ? fs.readFileSync(file, 'utf8') : bodyArg || '';
    if (!body.trim()) {
      throw new Error('正文为空：请用 --file 或 --body 提供正文');
    }
    const skipOwner = args.includes('--group-only');
    const skipGroups = args.includes('--owner-only');
    const res = await push(config, title, body, { skipOwner, skipGroups });
    console.log(JSON.stringify({ ok: true, title, messageId: res?.messageId ?? null, groups: res?.groups ?? [] }));
    return;
  }

  if (cmd === 'ai-brief') {
    const parts = getCNParts();
    const window = config.schedule.aiWindow || ['15:00', '16:30'];
    const state = loadState();
    const file = path.join(OUT_DIR, 'ai-input.md');
    const fail = (reason) => {
      console.log(JSON.stringify({ ok: false, reason, date: parts.date }));
      process.exitCode = 2;
    };
    if (parts.weekday > 5) return fail('周末');
    if (parts.minutes < hmToMinutes(window[0]) || parts.minutes > hmToMinutes(window[1])) {
      return fail('不在收盘复盘时间窗口内');
    }
    if (!fs.existsSync(file)) return fail('今日收盘输入文件不存在');
    const text = fs.readFileSync(file, 'utf8');
    if (!text.includes(`日期：${parts.date}`)) return fail('收盘输入不是今日数据');
    if (state.closeDataDate !== parts.date) return fail('今日收盘数据尚未准备好');
    console.log(
      JSON.stringify({
        ok: true,
        date: parts.date,
        file,
        closeSent: Boolean(state.closeSent),
      })
    );
    return;
  }

  if (cmd === 'status') {
    const state = loadState();
    const parts = getCNParts();
    console.log(
      JSON.stringify(
        {
          now: `${parts.date} ${parts.time} ${parts.weekday === 6 ? '周六' : parts.weekday === 7 ? '周日' : '工作日'}`,
          state,
          files: {
            preopen: fs.existsSync(path.join(OUT_DIR, 'latest-preopen.md')),
            close: fs.existsSync(path.join(OUT_DIR, 'latest-close.md')),
            aiInput: fs.existsSync(path.join(OUT_DIR, 'ai-input.md')),
          },
        },
        null,
        2
      )
    );
    return;
  }

  if (cmd === 'selftest') {
    // Checks the alert rules against live data: an unchanged market must stay
    // quiet, and a market moved by two steps must alert.
    const snapshot = await buildSnapshot(config, { mode: 'intraday' });
    const settings = alertSettings(config);
    const nowMs = Date.now();
    const quietState = {
      alerts: seedAlertState(snapshot, config, snapshot.now.date, nowMs),
      lastPoll: { ...snapshotKeyData(snapshot), ts: nowMs - 10 * 60000 },
      lastPushAt: 0,
    };
    const quietTriggers = collectTriggers(snapshot, quietState, config, nowMs);
    const moved = structuredClone(snapshot);
    const bump = (items, step) => {
      for (const it of items) {
        if (!it.quote || !(step > 0)) continue;
        const pct = Math.abs(it.quote.pct || 0) + 2.1 * step;
        if (it.quote.prevClose > 0) it.quote.price = it.quote.prevClose * (1 + pct / 100);
        it.quote.pct = pct;
      }
    };
    bump(moved.indices, settings.indexStepPct);
    bump(moved.stocks.filter((s) => s.holding), settings.holdingStepPct);
    const triggers = collectTriggers(moved, quietState, config, nowMs);
    const lines = triggerLines(triggers);
    const message = buildAlertMessage(moved, { triggers: lines, indexKeys: settings.indices });
    console.log(
      JSON.stringify(
        {
          quietTriggers: triggerLines(quietTriggers),
          movedTriggers: lines,
          decision: decidePush(triggers, quietState, config, nowMs),
          messageLength: message.length,
          ok: quietTriggers.length === 0 && triggers.length > 0,
        },
        null,
        2
      )
    );
    if (quietTriggers.length !== 0 || triggers.length === 0) process.exitCode = 1;
    return;
  }

  printUsage();
}

await main().catch((error) => {
  log(`fatal: ${error?.stack || error}`);
  console.error(error?.message || error);
  process.exitCode = 1;
});
