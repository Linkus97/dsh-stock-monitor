export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function num(v) {
  if (v === '-' || v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  weekday: 'short',
  hourCycle: 'h23',
});

const weekdayMap = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

export function getCNParts(date = new Date()) {
  const p = Object.fromEntries(partsFmt.formatToParts(date).map((x) => [x.type, x.value]));
  const hour = Number(p.hour);
  const minute = Number(p.minute);
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    month: p.month,
    day: p.day,
    hour,
    minute,
    time: `${p.hour}:${p.minute}`,
    hm: `${p.hour}:${p.minute}`,
    seconds: Number(p.second),
    minutes: hour * 60 + minute,
    weekday: weekdayMap[p.weekday] ?? 0,
  };
}

export function parseCNTime(str) {
  if (!str) return null;
  const t = Date.parse(String(str).replace(' ', 'T') + '+08:00');
  return Number.isFinite(t) ? t : null;
}

export function hmToMinutes(hm) {
  const [h, m] = String(hm).split(':').map(Number);
  return h * 60 + m;
}

export function minutesToHM(total) {
  const m = Math.max(0, Math.round(total));
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export function fmtPct(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
  const n = Number(v);
  return `${n >= 0 ? '+' : ''}${n.toFixed(digits)}%`;
}

export function fmtNum(v, digits = 2) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
  return Number(v).toFixed(digits);
}

export function fmtAmount(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
  const n = Number(v);
  if (Math.abs(n) >= 1e12) return `${(n / 1e12).toFixed(2)}万亿`;
  if (Math.abs(n) >= 1e8) return `${(n / 1e8).toFixed(0)}亿`;
  if (Math.abs(n) >= 1e4) return `${(n / 1e4).toFixed(0)}万`;
  return String(Math.round(n));
}

export function fmtFlow(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
  const n = Number(v);
  const sign = n > 0 ? '+' : '';
  return `${sign}${fmtAmount(n)}`;
}

export function fmtPrice(v) {
  if (v === null || v === undefined || !Number.isFinite(Number(v))) return '--';
  const n = Number(v);
  return Math.abs(n) >= 1000 ? n.toFixed(1) : n.toFixed(2);
}

export function weekdayName(wd) {
  return ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日'][wd] ?? '';
}
