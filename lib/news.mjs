import { fetchJson } from './http.mjs';
import { parseCNTime } from './util.mjs';

function stripText(text) {
  return String(text ?? '')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildRules(config) {
  const stocks = (config.stocks || []).map((x) => x.name).filter(Boolean);
  const sectors = new Set((config.sectors || []).map((x) => x.name).filter(Boolean));
  if (sectors.has('AI算力')) {
    sectors.add('AI');
    sectors.add('算力');
  }
  if (sectors.has('半导体')) sectors.add('芯片');
  if (sectors.has('新能源')) {
    sectors.add('光伏');
    sectors.add('电池');
    sectors.add('锂电');
  }
  if (sectors.has('医药')) sectors.add('创新药');
  if (sectors.has('消费')) sectors.add('白酒');
  if (sectors.has('证券')) sectors.add('券商');

  const critical = config.news?.criticalKeywords ?? [];
  const triggerKeywords = config.news?.triggerKeywords ?? [];
  const actions = config.news?.stockActionKeywords ?? [];
  const core = config.news?.coreKeywords ?? [];
  const topics = new Set([...(config.news?.topicKeywords ?? []), ...(config.news?.extraKeywords ?? []), ...sectors]);
  return {
    stocks,
    sectors: [...sectors],
    critical,
    triggerKeywords,
    actions,
    core,
    topics: [...topics],
  };
}

function hits(text, words) {
  for (const w of words) {
    if (w && text.includes(w)) return w;
  }
  return null;
}

export function scoreNewsItem(text, rules) {
  const t = String(text || '');
  const stockHit = hits(t, rules.stocks);
  const sectorHit = hits(t, rules.sectors);
  const criticalHit = hits(t, rules.critical);
  const triggerHit = hits(t, rules.triggerKeywords);
  const actionHit = hits(t, rules.actions);
  const coreHit = hits(t, rules.core);
  const topicHit = hits(t, rules.topics);
  const companyAction = Boolean(actionHit && (stockHit || sectorHit));
  let score = 0;
  if (stockHit) score += 3;
  if (sectorHit) score += 1.5;
  if (criticalHit) score += 2.5;
  if (coreHit) score += 1.5;
  if (topicHit) score += 0.8;
  if (companyAction) score += 1;
  const critical = Boolean(criticalHit) || companyAction;
  const trigger = Boolean(triggerHit) || companyAction;
  return {
    score,
    critical,
    trigger,
    criticalHit,
    triggerHit,
    coreHit,
    stockHit,
    sectorHit,
    actionHit,
    companyAction,
    topicHit,
  };
}

export async function fetchNews(config) {
  const url = config.news?.sinaUrl;
  if (!url) return [];
  const payload = await fetchJson(url, {
    timeoutMs: 15000,
    retries: 1,
    referer: 'https://finance.sina.com.cn/',
  });
  const list = payload?.result?.data?.feed?.list;
  if (!Array.isArray(list)) return [];
  const rules = buildRules(config);
  const hours = Number(config.news?.hours || 24);
  const cutoff = Date.now() - hours * 3600 * 1000;
  const seen = new Set();
  const out = [];
  for (const row of list) {
    const text = stripText(row.rich_text);
    if (!text) continue;
    const timeMs = parseCNTime(row.create_time);
    if (!timeMs || timeMs < cutoff) continue;
    const dedupeKey = text.slice(0, 60);
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const scored = scoreNewsItem(text, rules);
    if (scored.score < 1.5) continue;
    out.push({
      id: String(row.id ?? `${timeMs}-${text.slice(0, 20)}`),
      text,
      time: String(row.create_time || ''),
      timeMs,
      url: row.docurl || row.url || '',
      ...scored,
    });
  }
  out.sort((a, b) => (b.critical - a.critical) || (b.score - a.score) || (b.timeMs - a.timeMs));
  return out;
}

export function selectTopNews(items, max = 3, hours = 24) {
  const cutoff = Date.now() - hours * 3600 * 1000;
  return (items || [])
    .filter((x) => x.timeMs >= cutoff)
    .sort((a, b) => (b.critical - a.critical) || (b.score - a.score) || (b.timeMs - a.timeMs))
    .slice(0, max);
}

export function shortNewsText(text, max = 90) {
  const clean = stripText(text);
  return clean.length > max ? clean.slice(0, max - 1) + '…' : clean;
}
