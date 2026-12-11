/* eslint-disable no-restricted-globals */
// PineTS runtime, off the main thread.
//
// main -> worker
//   { t:'series', key, cols }           full bar history for "SYMBOL|tf" (columnar, ms times)
//   { t:'tail', key, rows }             last bars [[t, ct, o, h, l, c, v], ...] (replace or append)
//   { t:'run', id, spec }               start a script: { source, inputs, symbol, tf, maxBars, cutMs, libs }
//   { t:'cut', id, cutMs }              replay moved forward (bars up to cutMs become visible)
//   { t:'stop', id }
//   { t:'inspect', reqId, source }      transpile only: declaration, inputs, errors
// worker -> main
//   { t:'need', id, key }               a run needs bars it has not been sent
//   { t:'out', id, out }                full result or tail patch (see toOutput)
//   { t:'alert', id, alert } / { t:'warn', id, warning } / { t:'error', id, error }
//   { t:'inspect', reqId, result }
import { PineTS, Indicator, BaseProvider, decodeTickerId } from 'pinets';
import { PINE_TF, TF_FROM_PINE, resolveSymbol, symbolInfo, seriesKey } from './market';
import { registerSymbols } from '../data';

const post = (m, transfer) => self.postMessage(m, transfer || []);
const errText = (e) => (e && (e.message || e.toString())) || 'Unknown error';

// ---------------------------------------------------------------- bar store
const series = new Map(); // key -> { t, ct, o, h, l, c, v (arrays), ver }
const waiting = new Map(); // key -> [resolve]

function onSeries(key, cols) {
  const s = { t: Array.from(cols.t), ct: Array.from(cols.ct), o: Array.from(cols.o), h: Array.from(cols.h), l: Array.from(cols.l), c: Array.from(cols.c), v: Array.from(cols.v), ver: (series.get(key)?.ver || 0) + 1 };
  series.set(key, s);
  (waiting.get(key) || []).forEach((r) => r(s)); waiting.delete(key);
}
function onTail(key, rows) {
  const s = series.get(key); if (!s) return;
  for (const [t, ct, o, h, l, c, v] of rows) {
    let i = s.t.length - 1;
    while (i >= 0 && s.t[i] > t) i--;
    if (i >= 0 && s.t[i] === t) { s.ct[i] = ct; s.o[i] = o; s.h[i] = h; s.l[i] = l; s.c[i] = c; s.v[i] = v; }
    else if (i === s.t.length - 1) { s.t.push(t); s.ct.push(ct); s.o.push(o); s.h.push(h); s.l.push(l); s.c.push(c); s.v.push(v); }
    else continue; // a gap in the past: ignore, the next full sync repairs it
  }
  s.ver++;
}
function onSeriesError(key, error) {
  (waiting.get(key) || []).forEach((r) => r(null, error)); waiting.delete(key);
}
function getSeries(key, runId) {
  const s = series.get(key);
  if (s) return Promise.resolve(s);
  if (!waiting.has(key)) waiting.set(key, []);
  post({ t: 'need', id: runId, key });
  return new Promise((resolve, reject) => waiting.get(key).push((v, err) => (err ? reject(new Error(err)) : resolve(v))));
}
const lowerBound = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < x) lo = m + 1; else hi = m; } return lo; };
const upperBound = (a, x) => { let lo = 0, hi = a.length; while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] <= x) lo = m + 1; else hi = m; } return lo; };

function chartSymbol(tickerId) {
  let sym = resolveSymbol(tickerId);
  if (!sym) { try { const d = decodeTickerId(String(tickerId)); sym = resolveSymbol(d?.symbol || d?.tickerId || d?.ticker); } catch {} }
  return sym;
}

// ---------------------------------------------------------------- PineTS provider over the bar store
// Extends BaseProvider so timeframes we don't hold natively ("10", "2D", "6M", ...) are aggregated by PineTS.
class ChartProvider extends BaseProvider {
  constructor(run) { super({ requiresApiKey: false, providerName: 'FreeTradingView' }); this.run = run; this.seen = ''; }
  getSupportedTimeframes() { return new Set(Object.values(PINE_TF)); }
  async getSymbolInfo(tickerId) {
    const sym = chartSymbol(tickerId) || this.run.spec.symbol;
    return symbolInfo(sym);
  }
  async _getMarketDataNative(tickerId, timeframe, limit, sDate, eDate) {
    const sym = chartSymbol(tickerId);
    if (!sym) throw new Error(`Symbol "${tickerId}" is not available on this chart feed`);
    const tfk = TF_FROM_PINE[timeframe];
    if (!tfk) throw new Error(`Timeframe "${timeframe}" is not available`);
    const key = seriesKey(sym, tfk);
    const s = await getSeries(key, this.run.id);
    const cut = this.run.cutMs;
    // Live poll from PineTS's stream(): no limit/eDate, sDate = last known open. For the chart's own
    // series, answer [] when nothing changed so the script only re-runs on real updates.
    const livePoll = limit == null && eDate == null && sDate != null;
    if (livePoll && key === this.run.key) {
      const stamp = s.ver + ':' + cut;
      if (stamp === this.seen) return [];
      this.seen = stamp;
    }
    let hi = s.t.length;
    if (cut != null) hi = Math.min(hi, upperBound(s.t, cut));
    if (eDate != null) hi = Math.min(hi, lowerBound(s.t, eDate)); // bars that open before eDate
    let lo = sDate != null ? lowerBound(s.t, sDate) : 0;
    if (limit) lo = Math.max(lo, hi - limit);
    const out = new Array(Math.max(0, hi - lo));
    for (let i = lo; i < hi; i++) out[i - lo] = { openTime: s.t[i], closeTime: s.ct[i], open: s.o[i], high: s.h[i], low: s.l[i], close: s.c[i], volume: s.v[i] };
    if (key === this.run.key && !livePoll) this.seen = s.ver + ':' + cut;
    return out;
  }
}

// ---------------------------------------------------------------- output conversion
// Compact, transferable result:
//   meta    { title, shorttitle, overlay, precision, format, scale }        (full only)
//   inputs  IPineInput[]                                                     (full only)
//   plots   [{ key, title, kind, opts }]                                     (full only)
//   n, t0, from                       bar count, first bar time (ms), first index carried in `series`
//   times   Float64Array [from, n)    bar open times (ms)
//   series  { key: { v | v4:[o,h,l,c], c: Int32Array palette idx (-1 = plot default) } }
//   palette string[] (index -> CSS colour, null = na colour)
//   drawings { labels, lines, boxes, linefills, polylines, tables }
const DRAWING_KEYS = { __labels__: 'labels', __lines__: 'lines', __boxes__: 'boxes', __linefills__: 'linefills', __polylines__: 'polylines', __tables__: 'tables' };

function plotKind(key, p) {
  const st = String(p.options?.style || '');
  if (DRAWING_KEYS[key]) return 'drawing';
  if (st === 'hline') return 'hline';
  if (st === 'fill') return 'fill';
  if (st === 'background') return 'bg';
  if (st === 'barcolor') return 'barcolor';
  if (st === 'char') return 'char';
  if (st === 'candle') return 'candle';
  if (st === 'bar') return 'bar';
  if (st === 'shape') return String(p._callsiteId || '').startsWith('plotarrow') ? 'arrow' : 'shape';
  return 'line';
}
const lineStyle = (st) => String(st || 'line').replace(/^style_/, '');

function colorIdx(run, col) {
  if (col === undefined) return -1;
  const k = col === null || col === '' ? null : String(col);
  let i = run.palMap.get(k);
  if (i === undefined) { i = run.palette.length; run.palette.push(k); run.palMap.set(k, i); }
  return i;
}

function toOutput(run, pine, ctx, full) {
  const fc = ctx.fullContext || ctx;
  const plots = fc.plots || ctx.plots || {};
  const times = pine.openTime; const n = times.length;
  const from = full ? 0 : Math.max(0, Math.min(run.sentN - 1, n - 1));
  const tFrom = times[from];
  const out = { n, t0: times[0], from, times: Float64Array.from(times.slice(from)), series: {}, full };
  const transfer = [out.times.buffer];
  const plotList = [];

  for (const key of Object.keys(plots)) {
    const p = plots[key]; if (!p) continue;
    const kind = plotKind(key, p);
    if (kind === 'drawing') continue;
    const { overlay, ...opts } = p.options || {};
    if (p.plot1 != null) { opts.plot1 = p.plot1; opts.plot2 = p.plot2; }
    if (kind === 'line') opts.style = lineStyle(opts.style);
    plotList.push({ key, title: p.title || '', kind, opts });

    // Map entries -> bar index by time. PineTS appends (rather than replaces) an entry when it
    // re-runs a live bar, so later entries for the same time win, and the tail is compacted.
    const data = p.data || [];
    const len = n - from;
    const isCandle = kind === 'candle' || kind === 'bar';
    const v = isCandle ? null : new Float64Array(len).fill(NaN);
    const v4 = isCandle ? [0, 1, 2, 3].map(() => new Float64Array(len).fill(NaN)) : null;
    const c = new Int32Array(len).fill(-1);
    let k0 = data.length - 1;
    while (k0 >= 0 && data[k0].time >= tFrom) k0--;
    let j = from;
    for (let k = k0 + 1; k < data.length; k++) {
      const e = data[k]; if (!e) continue;
      if (times[j] !== e.time) { j = lowerBound(times, e.time); if (times[j] !== e.time) continue; }
      const i = j - from; const val = e.value;
      if (isCandle) { if (Array.isArray(val)) for (let q = 0; q < 4; q++) v4[q][i] = val[q] == null ? NaN : +val[q]; }
      else if (val === true) v[i] = 1;
      else if (val === false || val == null) v[i] = NaN;
      else v[i] = typeof val === 'number' ? val : +val;
      if (e.options && 'color' in e.options) c[i] = colorIdx(run, e.options.color);
      j++;
    }
    // compact duplicates at the tail (keep the last entry per bar time)
    if (data.length - (k0 + 1) > len) {
      const seen = new Map();
      for (let k = k0 + 1; k < data.length; k++) seen.set(data[k].time, data[k]);
      data.length = k0 + 1; for (const e of seen.values()) data.push(e);
    }
    out.series[key] = isCandle ? { v4, c } : { v, c };
    transfer.push(c.buffer, ...(isCandle ? v4.map((a) => a.buffer) : [v.buffer]));
  }

  // drawing objects (labels, lines, boxes, linefills, polylines, tables) are small: send them whole
  const drawings = {};
  for (const [key, name] of Object.entries(DRAWING_KEYS)) {
    const p = plots[key]; const last = p?.data?.[p.data.length - 1];
    const list = Array.isArray(last?.value) ? last.value.filter((o) => o && !o._deleted) : [];
    drawings[name] = list.length ? JSON.parse(JSON.stringify(list)) : [];
  }
  out.drawings = drawings;
  out.palette = run.palette.slice();
  // strategy(): trades for chart markers + headline stats (TradingView's Strategy Tester summary)
  const strat = fc.strategy;
  if (strat && !fc.indicator && strat.config) {
    const num = (x) => (typeof x === 'number' ? x : x && typeof x.get === 'function' ? +x.get(0) : NaN);
    const pick = (t) => ({ id: t.entry_id, price: t.entry_price, time: t.entry_time, size: t.size, exitId: t.exit_id, exitPrice: t.exit_price, exitTime: t.exit_time, profit: t.profit });
    const closed = strat.closedtrades || [];
    const wins = closed.filter((t) => t.profit > 0).length;
    out.strategy = {
      closed: closed.slice(-1000).map(pick), open: (strat.opentrades || []).map(pick),
      stats: { trades: closed.length, wins, netprofit: num(strat.netprofit), equity: num(strat.equity), maxDrawdown: num(strat.max_drawdown), initial: strat.config.initial_capital, currency: strat.config.currency },
    };
  }
  if (full || !run.plotsSent || run.plotsSent !== plotList.length) {
    const ind = fc.indicator || fc.strategy?.config || {}; // strategy() keeps its declaration in strategy.config
    // PineTS reports a default precision when the script sets none; only a declared one should override
    // the symbol's precision (TradingView's format.inherit behaviour)
    out.meta = { title: ind.title || '', shorttitle: ind.shorttitle || '', overlay: !!ind.overlay, precision: run.declaredPrecision ? ind.precision : undefined, format: ind.format || 'inherit', scale: ind.scale || 'right' };
    out.plots = plotList; out.inputs = run.inputsMeta;
    run.plotsSent = plotList.length;
  }
  run.sentN = n;
  return { out, transfer };
}

// ---------------------------------------------------------------- runs
const runs = new Map();

function stopRun(id) {
  const run = runs.get(id); if (!run) return;
  run.stopped = true; try { run.stream?.stop(); } catch {}
  runs.delete(id);
}

async function startRun(id, spec) {
  const run = { id, spec, key: seriesKey(spec.symbol, spec.tf), cutMs: spec.cutMs ?? null, stopped: false, stream: null, sentN: 0, palette: [], palMap: new Map(), inputsMeta: [], plotsSent: 0, first: true };
  runs.set(id, run);
  run.declaredPrecision = /^\s*(indicator|strategy)\s*\([^\n]*precision\s*=/m.test(spec.source || '');
  try {
    const ind = new Indicator(spec.source, spec.inputs || {});
    try { run.inputsMeta = JSON.parse(JSON.stringify(ind.getInputsMeta())); } catch {}
    const pine = new PineTS(new ChartProvider(run), spec.symbol, PINE_TF[spec.tf], spec.maxBars || 20000);
    pine.setAlertMode('realtime');
    const libs = spec.libs || {};
    pine.setImportResolver((path) => { const name = String(path).split('/')[1]; return libs[name] ?? null; });
    await pine.ready(); // NB: stream() reads data.length synchronously, so it must start after ready()
    if (run.stopped) return;
    const st = pine.stream(ind, { live: true, interval: 250, pageSize: Number.MAX_SAFE_INTEGER });
    run.stream = st;
    st.on('data', (ctx) => {
      if (run.stopped) { st.stop(); return; }
      try {
        const { out, transfer } = toOutput(run, pine, ctx, run.first);
        run.first = false;
        post({ t: 'out', id, out }, transfer);
      } catch (e) { post({ t: 'error', id, error: 'Output: ' + errText(e) }); }
    });
    st.on('alert', (a) => { if (!run.stopped) post({ t: 'alert', id, alert: { message: a.message, title: a.title, time: a.time } }); });
    st.on('warning', (w) => { if (!run.stopped) post({ t: 'warn', id, warning: w.message || String(w) }); });
    st.on('error', (e) => { if (!run.stopped) post({ t: 'error', id, error: errText(e), inputs: run.inputsMeta }); });
  } catch (e) {
    if (!run.stopped) post({ t: 'error', id, error: errText(e), inputs: run.inputsMeta });
  }
}

function inspect(source) {
  try {
    const ind = new Indicator(source);
    ind.prepare();
    return { ok: true, declaration: ind.getDeclarationType(), inputs: JSON.parse(JSON.stringify(ind.getInputsMeta())) };
  } catch (e) {
    return { ok: false, error: errText(e) };
  }
}

self.onmessage = (ev) => {
  const m = ev.data;
  switch (m.t) {
    case 'series': onSeries(m.key, m.cols); break;
    case 'tail': onTail(m.key, m.rows); break;
    case 'series-error': onSeriesError(m.key, m.error); break;
    case 'symbols': registerSymbols(m.list); break;
    case 'run': stopRun(m.id); startRun(m.id, m.spec); break;
    case 'cut': { const r = runs.get(m.id); if (r) r.cutMs = m.cutMs; break; }
    case 'stop': stopRun(m.id); break;
    case 'inspect': post({ t: 'inspect', reqId: m.reqId, result: inspect(m.source) }); break;
    default:
  }
};
