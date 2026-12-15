import { fetchJson } from './http.mjs';
import { num } from './util.mjs';

const QUOTE_HOSTS = ['https://push2.eastmoney.com', 'https://push2delay.eastmoney.com'];

const QUOTE_FIELDS = [
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f12', 'f13', 'f14',
  'f15', 'f16', 'f17', 'f18', 'f20', 'f21', 'f62', 'f104', 'f105', 'f106', 'f124',
  'f128', 'f136',
].join(',');

async function fetchFromHosts(hosts, pathAndQuery, opts = {}) {
  let lastErr;
  for (const host of hosts) {
    try {
      return await fetchJson(host + pathAndQuery, opts);
    } catch (error) {
      lastErr = error;
    }
  }
  throw lastErr;
}

function diffList(payload) {
  const diff = payload?.data?.diff;
  if (Array.isArray(diff)) return diff;
  if (diff && typeof diff === 'object') return Object.values(diff);
  return [];
}

export async function getQuotes(secids) {
  const path =
    `/api/qt/ulist.np/get?fltt=2&invt=2&secids=${secids.join(',')}` +
    `&fields=${QUOTE_FIELDS}`;
  const payload = await fetchFromHosts(QUOTE_HOSTS, path, { timeoutMs: 15000, retries: 2 });
  return diffList(payload).map(normalizeQuote);
}

export function normalizeQuote(q) {
  return {
    secid: `${q.f13}.${q.f12}`,
    name: q.f14 ?? '',
    code: q.f12 ?? '',
    market: q.f13 ?? '',
    price: num(q.f2),
    pct: num(q.f3),
    chg: num(q.f4),
    vol: num(q.f5),
    amount: num(q.f6),
    amp: num(q.f7),
    turnover: num(q.f8),
    pe: num(q.f9),
    volRatio: num(q.f10),
    high: num(q.f15),
    low: num(q.f16),
    open: num(q.f17),
    prevClose: num(q.f18),
    marketCap: num(q.f20),
    mainInflow: num(q.f62),
    upCount: num(q.f104),
    downCount: num(q.f105),
    flatCount: num(q.f106),
    updatedAt: num(q.f124),
    leader: q.f128 ?? '',
    leaderPct: num(q.f136),
  };
}

export async function getBreadth() {
  const path =
    '/api/qt/ulist.np/get?fltt=2&invt=2&secids=1.000001,0.399106,0.899050' +
    '&fields=f3,f14,f104,f105,f106,f6,f124';
  const payload = await fetchFromHosts(QUOTE_HOSTS, path, { timeoutMs: 15000, retries: 2 });
  const rows = diffList(payload);
  let up = 0;
  let down = 0;
  let flat = 0;
  let amount = 0;
  let asOf = 0;
  for (const r of rows) {
    up += num(r.f104) ?? 0;
    down += num(r.f105) ?? 0;
    flat += num(r.f106) ?? 0;
    amount += num(r.f6) ?? 0;
    asOf = Math.max(asOf, num(r.f124) ?? 0);
  }
  const total = up + down + flat;
  return {
    up,
    down,
    flat,
    total,
    upRatio: total > 0 ? up / total : 0.5,
    amount,
    asOf,
  };
}

function parseKlineLine(line) {
  const p = line.split(',');
  return {
    date: p[0],
    open: Number(p[1]),
    close: Number(p[2]),
    high: Number(p[3]),
    low: Number(p[4]),
    vol: Number(p[5]),
    amount: Number(p[6]),
    amp: Number(p[7]),
    pct: Number(p[8]),
    chg: Number(p[9]),
    turnover: Number(p[10]),
  };
}

export async function getKline(secid, { klt = 101, lmt = 320, fqt = 0 } = {}) {
  const url =
    `https://push2his.eastmoney.com/api/qt/stock/kline/get?secid=${secid}` +
    '&fields1=f1,f2,f3,f4,f5,f6' +
    '&fields2=f51,f52,f53,f54,f55,f56,f57,f58,f59,f60,f61' +
    `&klt=${klt}&fqt=${fqt}&end=20500101&lmt=${lmt}`;
  const payload = await fetchJson(url, { timeoutMs: 20000, retries: 2 });
  const lines = payload?.data?.klines;
  if (!Array.isArray(lines)) return [];
  return lines.map(parseKlineLine).filter((b) => Number.isFinite(b.close));
}

export async function getLimitPools(date) {
  const base = 'https://push2ex.eastmoney.com';
  const common = `ut=7eea3edcaed734bea9cbfc24409ed989&dpt=wz.ztzt&Pageindex=0&pagesize=1&date=${date}`;
  let up = null;
  let down = null;
  try {
    const z = await fetchJson(`${base}/getTopicZTPool?${common}&sort=fbt:asc`, {
      timeoutMs: 12000,
      retries: 1,
    });
    up = num(z?.data?.tc);
  } catch {}
  try {
    const d = await fetchJson(`${base}/getTopicDTPool?${common}&sort=fund:asc`, {
      timeoutMs: 12000,
      retries: 1,
    });
    down = num(d?.data?.tc);
  } catch {}
  return { up, down };
}

export async function getAnnouncements(codes) {
  const url =
    'https://np-anotice-stock.eastmoney.com/api/security/ann?sr=-1&page_size=30&page_index=1' +
    `&ann_type=A&client_source=web&stock_list=${codes.join(',')}`;
  const payload = await fetchJson(url, { timeoutMs: 15000, retries: 1 });
  const list = payload?.data?.list;
  if (!Array.isArray(list)) return [];
  return list.map((x) => ({
    title: String(x.title ?? '').trim(),
    date: String(x.notice_date ?? '').slice(0, 10),
    columns: Array.isArray(x.columns) ? x.columns.map((c) => c.column_name).filter(Boolean).join('/') : '',
  }));
}
