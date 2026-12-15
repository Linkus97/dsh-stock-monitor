import { sleep } from './util.mjs';

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36';

const hostNextAt = new Map();

async function throttle(host, gapMs) {
  const now = Date.now();
  const scheduled = Math.max(now, hostNextAt.get(host) ?? 0);
  hostNextAt.set(host, scheduled + gapMs);
  const wait = scheduled - now;
  if (wait > 0) await sleep(wait);
}

export async function fetchJson(url, opts = {}) {
  const {
    timeoutMs = 15000,
    retries = 2,
    headers = {},
    hostGapMs = 300,
    referer = 'https://quote.eastmoney.com/',
  } = opts;
  const host = new URL(url).host;

  let lastErr;
  for (let attempt = 0; attempt <= retries; attempt++) {
    await throttle(host, hostGapMs);
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent': UA,
          Accept: 'application/json,text/plain,*/*',
          ...(referer ? { Referer: referer } : {}),
          ...headers,
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const text = await res.text();
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`invalid JSON: ${text.slice(0, 160)}`);
      }
    } catch (error) {
      lastErr = error;
      if (attempt < retries) await sleep(700 * (attempt + 1));
    }
  }
  throw lastErr;
}
