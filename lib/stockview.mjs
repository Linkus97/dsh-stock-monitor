// Gathers what a chat reply about one stock needs: quote, technical state from
// daily candles, and the newest announcement or news item that names it.
import {
  log,
  readDailyBars,
  prepareDailyBars,
  resolveMode,
  quoteDate,
  dateMinus,
} from './engine.mjs';
import { getQuotes, getAnnouncements } from './eastmoney.mjs';
import { fetchNews } from './news.mjs';
import { buildIndicators } from './indicators.mjs';
import { buildDailySignal, MIN_DAILY_BARS } from './predict.mjs';
import { fetchQfqBars, readKlineCache } from './picks.mjs';
import { getCNParts } from './util.mjs';

// Cached candles are used when the last one is at most this many calendar days
// old (a weekend plus a holiday); otherwise the series is downloaded again.
const MAX_CANDLE_AGE_DAYS = 4;

async function dailyBars(stock, today) {
  const cached = [readDailyBars('stock', stock.secid), readKlineCache(stock.code)]
    .filter((bars) => bars.length)
    .sort((a, b) => String(b.at(-1).date).localeCompare(String(a.at(-1).date)))[0];
  const fresh = cached && cached.at(-1).date >= dateMinus(today, MAX_CANDLE_AGE_DAYS);
  if (fresh) return cached;
  const fetched = await fetchQfqBars(stock);
  return fetched.length ? fetched : cached || [];
}

// `entry` is the owner's own record of the stock (holding, quantity, cost), if any.
export async function loadStockView(config, stock, entry = null) {
  const parts = getCNParts();
  const mode = resolveMode(parts);
  const [quoteRes, barsRes, annRes, newsRes] = await Promise.allSettled([
    getQuotes([stock.secid]).then((qs) => qs.find((q) => q.code === stock.code) || qs[0] || null),
    dailyBars(stock, parts.date),
    getAnnouncements([stock.code]),
    fetchNews({ ...config, stocks: [{ name: stock.name }] }),
  ]);
  for (const [what, res] of [['行情', quoteRes], ['日K', barsRes], ['公告', annRes], ['快讯', newsRes]]) {
    if (res.status === 'rejected') log(`聊天：${stock.name}${what}获取失败：${res.reason?.message || res.reason}`);
  }
  const quote = quoteRes.status === 'fulfilled' ? quoteRes.value : null;
  const cache = barsRes.status === 'fulfilled' ? barsRes.value : [];

  const item = {
    ...stock,
    holding: Boolean(entry?.holding),
    quantity: entry?.quantity,
    cost: entry?.cost,
    autoPick: Boolean(entry?.autoPick),
    reason: entry?.reason,
    quote,
    signal: null,
  };
  const { bars, currentIndex } = prepareDailyBars(cache, quote, parts, mode);
  if (bars.length >= MIN_DAILY_BARS + 1 && currentIndex >= MIN_DAILY_BARS) {
    item.signal = buildDailySignal({ bars, ind: buildIndicators(bars), currentIndex });
  }

  const since = dateMinus(parts.date, 7);
  const announcements = (annRes.status === 'fulfilled' ? annRes.value : []).filter(
    (a) => a.title && a.date >= since
  );
  const news = (newsRes.status === 'fulfilled' ? newsRes.value : [])
    .filter((n) => n.stockHit === stock.name)
    .sort((a, b) => b.timeMs - a.timeMs);
  const qd = quoteDate(quote);
  return {
    item,
    announcements,
    news,
    quoteNote: qd && qd < parts.date ? `${qd.slice(5)}收盘` : mode === 'preopen' && qd === parts.date ? '竞价' : '',
  };
}
