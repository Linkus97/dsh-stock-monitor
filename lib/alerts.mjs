// Intraday alert rules. Everything here is pure (no I/O, no clock reads), so the
// rules can be unit tested; monitor.mjs owns fetching, sending and saving state.
//
// Why the rules look like this: the old rules compared every index, sector and
// stock with the price at the last push, so a market drifting 0.35% or a stock
// wiggling 1.5% fired a full report, up to every 9 minutes. Now each item only
// alerts when its change on the day reaches a new step (for example +1%, +2% for
// an index), at most once per step per day, plus genuinely fast moves.
import { fmtPct } from './util.mjs';

export const ALERT_DEFAULTS = Object.freeze({
  enabled: true,
  indices: ['sh', 'sz', 'cyb'],
  indexStepPct: 1,
  sectorStepPct: 2,
  holdingStepPct: 3,
  watchStepPct: 5,
  includeAutoPicks: false,
  indexRapidPct: 1,
  holdingRapidPct: 2,
  rapidCooldownMinutes: 30,
  breadthLowPct: 20,
  breadthHighPct: 80,
  holdingNews: true,
  urgentNewsKeywords: ['降准', '降息', '暂停交易'],
  newsWindowMinutes: 45,
  minGapMinutes: 20,
  urgentGapMinutes: 5,
  maxPushesPerDay: 6,
  toGroups: false,
  style: 'compact',
});

// A rapid move is measured against the previous poll; older polls (for example
// across the lunch break) are not compared.
const RAPID_MAX_POLL_AGE_MS = 20 * 60000;
const MAX_TRIGGER_LINES = 10;
const MAX_NEWS_TRIGGERS = 2;

export function alertSettings(config) {
  const raw = config?.alerts && typeof config.alerts === 'object' ? config.alerts : {};
  const out = { ...ALERT_DEFAULTS };
  for (const [key, value] of Object.entries(raw)) {
    if (!(key in ALERT_DEFAULTS) || value === undefined || value === null) continue;
    const fallback = ALERT_DEFAULTS[key];
    if (typeof fallback === 'number') {
      const n = Number(value);
      if (Number.isFinite(n)) out[key] = n;
    } else if (typeof fallback === 'boolean') {
      out[key] = value === true;
    } else if (Array.isArray(fallback)) {
      if (Array.isArray(value)) out[key] = value.map(String).filter(Boolean);
    } else {
      out[key] = String(value);
    }
  }
  return out;
}

function dayPct(quote) {
  if (!quote) return null;
  if (Number.isFinite(quote.pct)) return quote.pct;
  if (Number.isFinite(quote.price) && quote.prevClose > 0) {
    return (quote.price / quote.prevClose - 1) * 100;
  }
  return null;
}

function itemKey(it) {
  return String(it?.key ?? it?.code ?? it?.secid ?? it?.name ?? '');
}

function stepLabel(n) {
  return String(Number(n.toFixed(2)));
}

// Every item that can alert today, with the step size and priority it uses.
function watchedItems(snapshot, settings) {
  const items = [];
  const indexKeys = new Set(settings.indices);
  for (const it of snapshot.indices || []) {
    if (!indexKeys.has(it.key)) continue;
    items.push({
      cat: 'indices',
      it,
      step: settings.indexStepPct,
      rapid: settings.indexRapidPct,
      priority: 'normal',
    });
  }
  for (const it of snapshot.sectors || []) {
    items.push({ cat: 'sectors', it, step: settings.sectorStepPct, rapid: 0, priority: 'normal' });
  }
  for (const it of snapshot.stocks || []) {
    if (it.holding) {
      items.push({
        cat: 'stocks',
        it,
        step: settings.holdingStepPct,
        rapid: settings.holdingRapidPct,
        priority: 'high',
      });
    } else if (!it.autoPick || settings.includeAutoPicks) {
      items.push({ cat: 'stocks', it, step: settings.watchStepPct, rapid: 0, priority: 'normal' });
    }
  }
  return items.map((x) => ({ ...x, id: `${x.cat}:${itemKey(x.it)}` }));
}

function bandOf(pct, step) {
  if (!(step > 0) || !Number.isFinite(pct) || pct === 0) return null;
  return {
    dir: pct > 0 ? 'up' : 'down',
    level: Math.floor(Math.abs(pct) / step + 1e-9),
  };
}

function breadthRatioPct(snapshot) {
  const b = snapshot.breadth;
  if (!b?.total || !Number.isFinite(b.upRatio)) return null;
  return b.upRatio * 100;
}

function holdingNames(snapshot) {
  return (snapshot.stocks || [])
    .filter((s) => s.holding && s.name)
    .map((s) => String(s.name));
}

function shortText(text, max) {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}

// The alert state for a day, built from the market as it is right now and
// without alerting: whatever the owner can already see (the pre-open report, or
// the market when the plugin starts mid-session) is not news.
export function seedAlertState(snapshot, config, date, nowMs = Date.now()) {
  const settings = alertSettings(config);
  const bands = {};
  for (const w of watchedItems(snapshot, settings)) {
    const band = bandOf(dayPct(w.it.quote), w.step);
    bands[w.id] = { up: 0, down: 0 };
    if (band) bands[w.id][band.dir] = band.level;
  }
  const ratio = breadthRatioPct(snapshot);
  const windowStart = nowMs - settings.newsWindowMinutes * 60000;
  return {
    date,
    bands,
    breadth: {
      low: ratio !== null && settings.breadthLowPct > 0 && ratio <= settings.breadthLowPct,
      high: ratio !== null && settings.breadthHighPct > 0 && ratio >= settings.breadthHighPct,
    },
    rapid: {},
    news: (snapshot.news || [])
      .filter((x) => x?.id && Number(x.timeMs) >= windowStart)
      .map((x) => String(x.id)),
    pushes: 0,
  };
}

// Everything worth telling the owner about since their last alert. Each trigger
// carries the marks that record it once it has been sent.
export function collectTriggers(snapshot, state, config, nowMs = Date.now()) {
  const settings = alertSettings(config);
  const alerts = state?.alerts;
  if (!settings.enabled || !alerts) return [];
  const triggers = [];
  const lastPoll = state.lastPoll;
  const pollAgeMs = lastPoll?.ts ? nowMs - Number(lastPoll.ts) : Infinity;
  const canCompareRapid = pollAgeMs > 0 && pollAgeMs <= RAPID_MAX_POLL_AGE_MS;
  const cooldownMs = settings.rapidCooldownMinutes * 60000;

  for (const w of watchedItems(snapshot, settings)) {
    const q = w.it.quote;
    if (!q || q.price == null) continue;
    const pct = dayPct(q);
    const parts = [];
    const marks = [];

    const band = bandOf(pct, w.step);
    const seen = alerts.bands?.[w.id] || { up: 0, down: 0 };
    if (band && band.level >= 1 && band.level > (seen[band.dir] || 0)) {
      parts.push(`今日${band.dir === 'up' ? '涨' : '跌'}超${stepLabel(band.level * w.step)}%`);
      marks.push({ type: 'band', id: w.id, dir: band.dir, level: band.level });
    }

    const prev = lastPoll?.[w.cat]?.[itemKey(w.it)];
    const lastRapid = Number(alerts.rapid?.[w.id] || 0);
    if (w.rapid > 0 && canCompareRapid && prev?.price > 0 && nowMs - lastRapid >= cooldownMs) {
      const move = (q.price / prev.price - 1) * 100;
      if (Math.abs(move) >= w.rapid) {
        const minutes = Math.max(1, Math.round(pollAgeMs / 60000));
        parts.push(`${minutes}分钟内${move > 0 ? '急涨' : '急跌'}${Math.abs(move).toFixed(2)}%`);
        marks.push({ type: 'rapid', id: w.id });
      }
    }

    if (marks.length) {
      triggers.push({
        priority: w.priority,
        text: `${w.it.name} ${fmtPct(pct)}（${parts.join('，')}）`,
        marks,
      });
    }
  }

  const ratio = breadthRatioPct(snapshot);
  if (ratio !== null) {
    const shown = Math.round(ratio);
    if (settings.breadthLowPct > 0 && ratio <= settings.breadthLowPct && !alerts.breadth?.low) {
      triggers.push({
        priority: 'normal',
        text: `普跌：上涨家数只占${shown}%`,
        marks: [{ type: 'breadth', zone: 'low' }],
      });
    }
    if (settings.breadthHighPct > 0 && ratio >= settings.breadthHighPct && !alerts.breadth?.high) {
      triggers.push({
        priority: 'normal',
        text: `普涨：上涨家数占${shown}%`,
        marks: [{ type: 'breadth', zone: 'high' }],
      });
    }
  }

  const sentNews = new Set(alerts.news || []);
  const names = settings.holdingNews ? holdingNames(snapshot) : [];
  const windowStart = nowMs - settings.newsWindowMinutes * 60000;
  let newsCount = 0;
  for (const x of snapshot.news || []) {
    if (newsCount >= MAX_NEWS_TRIGGERS) break;
    if (!x?.id || sentNews.has(String(x.id)) || !(Number(x.timeMs) >= windowStart)) continue;
    const text = String(x.text || '');
    const holding = x.actionHit ? names.find((name) => text.includes(name)) : null;
    const urgent = settings.urgentNewsKeywords.find((word) => text.includes(word));
    if (!holding && !urgent) continue;
    triggers.push({
      priority: 'high',
      text: `${holding ? '持仓消息' : '重要消息'}：${shortText(text, 80)}`,
      marks: [{ type: 'news', id: String(x.id) }],
    });
    newsCount += 1;
  }

  triggers.sort((a, b) => (a.priority === b.priority ? 0 : a.priority === 'high' ? -1 : 1));
  return triggers;
}

// Whether the triggers may be pushed now. High-priority triggers (holdings and
// urgent news) only wait a short gap; everything else waits longer and counts
// against a daily cap. Blocked step alerts are not lost: they fire on a later
// poll if the move still holds.
export function decidePush(triggers, state, config, nowMs = Date.now()) {
  const settings = alertSettings(config);
  if (!triggers.length) return { push: false, reason: '无触发' };
  const sinceLastMs = nowMs - Number(state?.lastPushAt || 0);
  if (triggers.some((t) => t.priority === 'high')) {
    if (sinceLastMs >= settings.urgentGapMinutes * 60000) return { push: true, reason: '持仓或重要消息' };
    return { push: false, reason: `距上次推送不足${settings.urgentGapMinutes}分钟` };
  }
  if (sinceLastMs < settings.minGapMinutes * 60000) {
    return { push: false, reason: `距上次推送不足${settings.minGapMinutes}分钟` };
  }
  const pushes = Number(state?.alerts?.pushes || 0);
  if (settings.maxPushesPerDay > 0 && pushes >= settings.maxPushesPerDay) {
    return { push: false, reason: `今日普通提醒已达${settings.maxPushesPerDay}条上限` };
  }
  return { push: true, reason: '普通提醒' };
}

// The alert state after the triggers have been sent. Only pushes made for
// normal triggers count against the daily cap.
export function applyTriggers(alerts, triggers, nowMs = Date.now()) {
  const high = triggers.some((t) => t.priority === 'high');
  const next = {
    ...alerts,
    bands: { ...(alerts?.bands || {}) },
    breadth: { ...(alerts?.breadth || {}) },
    rapid: { ...(alerts?.rapid || {}) },
    news: [...(alerts?.news || [])],
    pushes: Number(alerts?.pushes || 0) + (high ? 0 : 1),
  };
  for (const t of triggers) {
    for (const m of t.marks) {
      if (m.type === 'band') {
        const cur = { up: 0, down: 0, ...(next.bands[m.id] || {}) };
        cur[m.dir] = Math.max(cur[m.dir] || 0, m.level);
        next.bands[m.id] = cur;
      } else if (m.type === 'rapid') {
        next.rapid[m.id] = nowMs;
      } else if (m.type === 'breadth') {
        next.breadth[m.zone] = true;
      } else if (m.type === 'news') {
        next.news.push(m.id);
      }
    }
  }
  next.news = next.news.slice(-300);
  return next;
}

export function triggerLines(triggers) {
  const lines = triggers.slice(0, MAX_TRIGGER_LINES).map((t) => t.text);
  if (triggers.length > MAX_TRIGGER_LINES) lines.push(`等另外${triggers.length - MAX_TRIGGER_LINES}项变化`);
  return lines;
}
