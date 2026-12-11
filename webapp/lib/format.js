// Number / time formatting with timezone support (offset cached per hour for speed).

const nf = {};
export function fmtPrice(p, dp) {
  if (p == null || isNaN(p)) return '—';
  if (!nf[dp]) nf[dp] = new Intl.NumberFormat('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp });
  return nf[dp].format(p);
}
export function fmtVol(v) {
  if (v >= 1e9) return (v / 1e9).toFixed(2) + 'B';
  if (v >= 1e6) return (v / 1e6).toFixed(2) + 'M';
  if (v >= 1e3) return (v / 1e3).toFixed(2) + 'K';
  return String(Math.round(v));
}
export function fmtSigned(v, dp) { return (v >= 0 ? '+' : '−') + fmtPrice(Math.abs(v), dp); }

const browserTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; } })();
export const TIMEZONES = Array.from(new Set([
  'UTC', 'Exchange', browserTz, 'America/New_York', 'America/Chicago', 'America/Los_Angeles', 'America/Sao_Paulo', 'Europe/London',
  'Europe/Berlin', 'Europe/Zurich', 'Europe/Moscow', 'Asia/Dubai', 'Asia/Kolkata', 'Asia/Singapore', 'Asia/Hong_Kong',
  'Asia/Shanghai', 'Asia/Tokyo', 'Australia/Sydney', 'Pacific/Auckland',
]));
export const DEFAULT_TZ = browserTz;

const dtfs = {};
function dtf(tz) {
  if (!dtfs[tz]) dtfs[tz] = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
  return dtfs[tz];
}
const offCache = new Map();
export function tzOffset(tz, t) {
  if (!tz || tz === 'UTC') return 0;
  const key = tz + '|' + Math.floor(t / 3600);
  let o = offCache.get(key);
  if (o === undefined) {
    try {
      const parts = {}; for (const p of dtf(tz).formatToParts(new Date(Math.floor(t) * 1000))) parts[p.type] = p.value;
      const asUTC = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour % 24, +parts.minute, +parts.second) / 1000;
      o = asUTC - Math.floor(t);
    } catch { o = 0; }
    if (offCache.size > 50000) offCache.clear();
    offCache.set(key, o);
  }
  return o;
}
export function resolveTz(tz, sym) { return tz === 'Exchange' ? (sym?.tz || 'UTC') : tz; }
export function tzLabel(tz, t = Date.now() / 1000) {
  const o = tzOffset(tz, t) / 60; const s = o >= 0 ? '+' : '−'; const a = Math.abs(o);
  return 'UTC' + (o === 0 ? '' : s + Math.floor(a / 60) + (a % 60 ? ':' + String(a % 60).padStart(2, '0') : ''));
}
export function tzName(tz) { return tz === 'UTC' ? 'UTC' : tz === 'Exchange' ? 'Exchange' : tz.split('/').pop().replace(/_/g, ' '); }

export const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const p2 = (n) => String(n).padStart(2, '0');
export function localDate(t, tz) { return new Date((t + tzOffset(tz, t)) * 1000); } // read with getUTC*
export function fmtFull(t, tz, intraday) {
  const d = localDate(t, tz);
  const base = `${DOW[d.getUTCDay()]} ${p2(d.getUTCDate())} ${MON[d.getUTCMonth()]} '${String(d.getUTCFullYear()).slice(2)}`;
  return intraday ? `${base}  ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}` : base;
}
export function fmtClock(t, tz) { const d = localDate(t, tz); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`; }
export function fmtCountdown(sec) {
  sec = Math.max(0, Math.floor(sec));
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60), s = sec % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${p2(h)}:${p2(m)}:${p2(s)}`;
  return `${p2(m)}:${p2(s)}`;
}
export function fmtSpan(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.round((sec % 3600) / 60);
  return [d && d + 'd', h && h + 'h', (m || (!d && !h)) && m + 'm'].filter(Boolean).join(' ');
}

// "nice" step for axis ticks
export function niceStep(raw) {
  const e = Math.pow(10, Math.floor(Math.log10(raw))); const f = raw / e;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 2.5 ? 2.5 : f <= 5 ? 5 : 10) * e;
}
