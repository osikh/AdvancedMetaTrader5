// Chart-type transforms. Indicators themselves are Pine scripts run by PineTS (see lib/pine/).

export function heikinAshi(bars) {
  const out = new Array(bars.length); let po = 0, pc = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i]; const c = (b.o + b.h + b.l + b.c) / 4; const o = i ? (po + pc) / 2 : (b.o + b.c) / 2;
    out[i] = { t: b.t, o, c, h: Math.max(b.h, o, c), l: Math.min(b.l, o, c), v: b.v }; po = o; pc = c;
  }
  return out;
}
