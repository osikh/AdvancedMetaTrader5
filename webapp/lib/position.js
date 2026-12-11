// Long / Short position tools (TradingView "Long Position" / "Short Position").
//
// A position drawing:
//   { id, type: 'long' | 'short', name?, pts: [{ t: start, p: entry }, { t: end, p: entry }], tp, sl, ...settings }
// pts[0].t / pts[1].t are the left / right edges (Unix seconds); tp / sl are absolute prices.

export const isPosition = (dr) => dr && (dr.type === 'long' || dr.type === 'short');

export const STAT_KEYS = [
  ['tpPrice', 'TP price offset'], ['tpPct', 'TP percent offset'], ['tpTicks', 'TP tick offset'], ['tpAmount', 'TP amount'], ['tpPL', 'TP PL'],
  ['openPL', 'Open/closed PL'], ['qty', 'Qty'], ['rr', 'Risk/reward ratio'],
  ['slPrice', 'SL price offset'], ['slPct', 'SL percent offset'], ['slTicks', 'SL tick offset'], ['slAmount', 'SL amount'], ['slPL', 'SL PL'],
];
export const VIS_KEYS = [['minutes', 'Minutes'], ['hours', 'Hours'], ['days', 'Days'], ['weeks', 'Weeks'], ['months', 'Months']];
export const CURRENCIES = ['default', 'USD', 'EUR', 'GBP', 'JPY', 'AUD', 'CAD', 'CHF', 'NZD', 'CNY', 'HKD', 'SGD', 'INR', 'ZAR', 'BTC', 'USDT'];

// Settings (everything except geometry). Defaults follow TradingView's (TradingView defaults to leverage 1).
export const POS_DEFAULTS = {
  account: 1000, accountCcy: 'default', lot: 1, risk: 25, riskMode: '%', leverage: 1, qtyPrec: 'default',
  lineColor: '#787b86', lineWidth: 1,
  stopColor: 'rgba(242,54,69,0.2)', targetColor: 'rgba(8,153,129,0.2)',
  textColor: '#ffffff', textSize: 12, priceLabels: true,
  stats: { tpPrice: true, tpPct: true, tpTicks: false, tpAmount: false, tpPL: true, openPL: false, qty: true, rr: true, slPrice: true, slPct: true, slTicks: false, slAmount: false, slPL: true },
  compact: false, alwaysStats: false,
  vis: { minutes: true, hours: true, days: true, weeks: true, months: true },
};
export const SETTING_KEYS = Object.keys(POS_DEFAULTS);
export const settingsOf = (dr) => Object.fromEntries(SETTING_KEYS.map((k) => [k, dr[k] ?? POS_DEFAULTS[k]]));

// Template: user defaults per tool, kept in localStorage.
const TPL_KEY = (type) => `tvclone.pos.template.${type}`;
export function loadTemplate(type) {
  try { const t = JSON.parse(localStorage.getItem(TPL_KEY(type))); if (t) return { ...POS_DEFAULTS, ...t, stats: { ...POS_DEFAULTS.stats, ...(t.stats || {}) }, vis: { ...POS_DEFAULTS.vis, ...(t.vis || {}) } }; } catch {}
  return { ...POS_DEFAULTS, stats: { ...POS_DEFAULTS.stats }, vis: { ...POS_DEFAULTS.vis } };
}
export function saveTemplate(type, settings) { try { localStorage.setItem(TPL_KEY(type), JSON.stringify(settings)); } catch {} }
export function clearTemplate(type) { try { localStorage.removeItem(TPL_KEY(type)); } catch {} }

// Timeframe visibility (Visibility tab); applies to any drawing that has `vis`.
const TF_GROUP = { '1m': 'minutes', '3m': 'minutes', '5m': 'minutes', '15m': 'minutes', '30m': 'minutes', '45m': 'minutes', '1h': 'hours', '2h': 'hours', '3h': 'hours', '4h': 'hours', D: 'days', W: 'weeks', M: 'months' };
export const visibleOnTf = (dr, tfk) => !dr.vis || dr.vis[TF_GROUP[tfk]] !== false;

export const mintickOf = (sym) => sym.tick || Math.pow(10, -(sym.dp ?? 2));
export const currencyOf = (o, sym) => (o.accountCcy && o.accountCcy !== 'default' ? o.accountCcy : sym.quote || 'USD');
const defaultPrec = (q) => (q >= 1000 ? 0 : q >= 1 ? 2 : 4);
const floorTo = (v, p) => { const m = Math.pow(10, p); return Math.floor(v * m + 1e-9) / m; };

// Everything shown in the stats, from the settings and the three levels.
export function positionStats(dr, sym) {
  const o = settingsOf(dr);
  const long = dr.type === 'long', dir = long ? 1 : -1;
  const entry = dr.pts[0].p, tp = dr.tp, sl = dr.sl;
  const tick = mintickOf(sym);
  const lot = o.lot > 0 ? o.lot : 1;
  const tpDist = Math.abs(tp - entry), slDist = Math.abs(entry - sl);
  const riskAmt = o.riskMode === '%' ? (o.account * o.risk) / 100 : o.risk;
  let qty = slDist > 0 ? riskAmt / (slDist * lot) : 0;
  // leverage caps the position: margin (entry * qty * lot / leverage) can't exceed the account
  if (o.leverage > 0 && entry > 0) qty = Math.min(qty, (o.account * o.leverage) / (entry * lot));
  const prec = o.qtyPrec === 'default' ? defaultPrec(qty) : Number(o.qtyPrec);
  qty = Math.max(0, floorTo(qty, prec));
  const units = qty * lot;
  return {
    long, dir, entry, tp, sl, tick, qty, prec, units, riskAmt, ccy: currencyOf(o, sym),
    tpDist, slDist, tpTicks: Math.round(tpDist / tick), slTicks: Math.round(slDist / tick),
    tpPct: entry ? (tpDist / entry) * 100 : 0, slPct: entry ? (slDist / entry) * 100 : 0,
    tpPL: tpDist * units, slPL: -slDist * units, tpAmount: units * tp, slAmount: units * sl,
    rr: slDist > 0 ? tpDist / slDist : 0,
  };
}

// What happened on the chart: the trade fills when a bar trades through the entry price inside the
// box's time span, then exits at the first stop / target touch (a bar touching both counts as the stop).
// state: pending (not filled) | open (still running) | tp | sl | closed (box ended with the trade open)
export function positionOutcome(dr, bars, timeToIndex, tfs) {
  const n = bars.length;
  const out = { state: 'pending', iFill: -1, iExit: -1, exit: NaN };
  if (!n) return out;
  const t0 = Math.min(dr.pts[0].t, dr.pts[1].t), t1 = Math.max(dr.pts[0].t, dr.pts[1].t);
  const i0 = Math.max(0, Math.ceil(timeToIndex(bars, t0, tfs) - 1e-6));
  const iEnd = Math.floor(timeToIndex(bars, t1, tfs) + 1e-6);
  const i1 = Math.min(n - 1, iEnd);
  const long = dr.type === 'long', entry = dr.pts[0].p, tp = dr.tp, sl = dr.sl;
  for (let i = i0; i <= i1; i++) {
    const b = bars[i];
    if (out.iFill < 0) { if (b.l <= entry && b.h >= entry) out.iFill = i; else continue; }
    const stop = long ? b.l <= sl : b.h >= sl;
    const target = long ? b.h >= tp : b.l <= tp;
    if (stop) return { ...out, state: 'sl', iExit: i, exit: sl };
    if (target) return { ...out, state: 'tp', iExit: i, exit: tp };
  }
  if (out.iFill < 0) return out;
  return { ...out, state: iEnd > n - 1 ? 'open' : 'closed', iExit: i1, exit: bars[i1].c };
}

// Colour helpers for the "colour + opacity" pickers.
export function parseColor(c) {
  const s = String(c || '').trim();
  let m = s.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*(?:,\s*([\d.]+)\s*)?\)$/i);
  if (m) return { hex: '#' + [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, '0')).join(''), a: m[4] == null ? 1 : +m[4] };
  m = s.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
  if (m) { let h = m[1]; if (h.length === 3) h = h.split('').map((x) => x + x).join(''); return { hex: '#' + h.toLowerCase(), a: 1 }; }
  return { hex: '#787b86', a: 1 };
}
export function toRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${Math.round(a * 100) / 100})`;
}
// the label background: the zone colour at full opacity
export const solid = (c) => parseColor(c).hex;
