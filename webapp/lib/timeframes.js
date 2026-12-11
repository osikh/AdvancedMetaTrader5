// Chart timeframes and time <-> bar-index helpers shared by every data source.

export const TFS = [
  { k: '1m', s: 60, label: '1 minute' }, { k: '3m', s: 180, label: '3 minutes' }, { k: '5m', s: 300, label: '5 minutes' },
  { k: '15m', s: 900, label: '15 minutes' }, { k: '30m', s: 1800, label: '30 minutes' }, { k: '45m', s: 2700, label: '45 minutes' },
  { k: '1h', s: 3600, label: '1 hour' }, { k: '2h', s: 7200, label: '2 hours' }, { k: '3h', s: 10800, label: '3 hours' },
  { k: '4h', s: 14400, label: '4 hours' }, { k: 'D', s: 86400, label: '1 day' }, { k: 'W', s: 604800, label: '1 week' },
  { k: 'M', s: 2629800, label: '1 month' },
];
export const TF = Object.fromEntries(TFS.map((t) => [t.k, t]));

// time <-> fractional bar index (works beyond the data on both sides)
export function timeToIndex(bars, t, tfs) {
  const n = bars.length; if (!n) return 0;
  if (t >= bars[n - 1].t) return n - 1 + (t - bars[n - 1].t) / tfs;
  if (t <= bars[0].t) return (t - bars[0].t) / tfs;
  let lo = 0, hi = n - 1;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (bars[m].t <= t) lo = m; else hi = m; }
  return lo + (t - bars[lo].t) / (bars[hi].t - bars[lo].t);
}
export function indexToTime(bars, i, tfs) {
  const n = bars.length; if (!n) return 0;
  if (i >= n - 1) return bars[n - 1].t + (i - (n - 1)) * tfs;
  if (i <= 0) return bars[0].t + i * tfs;
  const lo = Math.floor(i), f = i - lo;
  return bars[lo].t + f * (bars[lo + 1].t - bars[lo].t);
}
export function barEnd(bar, tfk, sym) {
  if (tfk === 'M') { const d = new Date(bar.t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000; }
  return bar.t + TF[tfk].s;
}
