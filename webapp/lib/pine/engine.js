// Main-thread side of the PineTS integration: one shared worker, bar sync, result assembly.
//
//   const run = pineEngine().run(spec, onState)   spec: { source, inputs, symbol, tf, cutMs, libs }
//   run.setCut(ms) · run.stop()
//   pineEngine().inspect(source) -> Promise<{ ok, declaration, inputs, error }>
//
// onState(state) receives the merged result:
//   { status: 'loading' | 'ready' | 'error', error, warnings[], meta, inputs, plots[], n, t0, times,
//     series: { key: { v | v4, c } }, palette, drawings, rev }
import { getBars, onTick, onData, whenLoaded, retain, SYMBOLS } from '../data';
import { packBars, parseSeriesKey, seriesKey } from './market';

export const PINE_MAX_BARS = 20000; // bars a script runs on (TradingView-style bar limit)
const TAIL_ROWS = 3;
const FLUSH_MS = 200;

let singleton = null;
export function pineEngine() {
  if (!singleton && typeof window !== 'undefined') singleton = new PineEngine();
  return singleton;
}

let seq = 0;
const nextId = () => 'r' + (++seq).toString(36);

class PineEngine {
  constructor() {
    this.worker = new Worker(new URL('./pine.worker.js', import.meta.url), { type: 'module' });
    this.worker.onmessage = (e) => this.onMessage(e.data);
    this.worker.onerror = (e) => { for (const r of this.runs.values()) r.fail('Pine worker failed: ' + (e.message || 'unknown error')); };
    this.runs = new Map(); // id -> Run
    this.sent = new Set(); // series keys the worker holds
    this.refs = new Map(); // series key -> Set(run id)
    this.dirty = new Set();
    this.timer = null;
    this.inspects = new Map();
    this.offTick = onTick((sym) => this.onTick(sym));
    this.loading = new Map(); // series key -> release() while it waits for MT5 history
    this.holds = new Map();   // series key -> release() keeping a referenced MT5 series streaming
    // the worker resolves tickers against the same symbol list as the chart
    this.worker.postMessage({ t: 'symbols', list: SYMBOLS });
    // older MT5 history was prepended (or the tail repaired): resend referenced series in full
    this.offData = onData((sym, tf, kind) => {
      const key = seriesKey(sym, tf);
      if (kind === 'history' && this.sent.has(key)) { this.sent.delete(key); this.ensureSeries(key); }
    });
  }

  // ---- bar sync
  // Send a series to the worker (once) and, for a live run, keep its tail in sync.
  ensureSeries(key, runId) {
    if (runId && this.runs.has(runId)) {
      if (!this.refs.has(key)) this.refs.set(key, new Set());
      this.refs.get(key).add(runId);
      this.runs.get(runId).keys.add(key);
    }
    const { symbol, tf } = parseSeriesKey(key);
    if (this.refs.has(key) && !this.holds.has(key)) this.holds.set(key, retain(symbol, tf));
    if (this.sent.has(key) || this.loading.has(key)) return;
    // MT5 history arrives asynchronously: send once the first page is in
    this.loading.set(key, retain(symbol, tf));
    whenLoaded(symbol, tf).then(
      () => { this.loading.get(key)?.(); this.loading.delete(key); this.sendSeries(key); },
      (e) => { this.loading.get(key)?.(); this.loading.delete(key); this.worker.postMessage({ t: 'series-error', key, error: `No data for ${symbol} (${tf}): ${e.message}` }); },
    );
  }
  sendSeries(key) {
    const { symbol, tf } = parseSeriesKey(key);
    const bars = getBars(symbol, tf);
    const cols = packBars(bars, tf, symbol);
    this.worker.postMessage({ t: 'series', key, cols }, Object.values(cols).map((a) => a.buffer));
    if (this.refs.has(key)) this.sent.add(key); // unreferenced sends get no tails, so they don't count as synced
  }
  release(runId, keys) {
    // an unreferenced series stops receiving tails, so forget it: the next run resends it in full
    for (const key of keys) {
      const s = this.refs.get(key);
      if (s) { s.delete(runId); if (!s.size) { this.refs.delete(key); this.sent.delete(key); this.holds.get(key)?.(); this.holds.delete(key); } }
    }
  }
  onTick(sym) {
    for (const key of this.refs.keys()) if (key.startsWith(sym + '|')) this.dirty.add(key);
    if (this.dirty.size && !this.timer) this.timer = setTimeout(() => this.flush(), FLUSH_MS);
  }
  flush() {
    this.timer = null;
    for (const key of this.dirty) {
      if (!this.sent.has(key)) continue;
      const { symbol, tf } = parseSeriesKey(key);
      const bars = getBars(symbol, tf);
      const from = Math.max(0, bars.length - TAIL_ROWS);
      const p = packBars(bars, tf, symbol, from);
      const rows = []; for (let k = 0; k < p.t.length; k++) rows.push([p.t[k], p.ct[k], p.o[k], p.h[k], p.l[k], p.c[k], p.v[k]]);
      this.worker.postMessage({ t: 'tail', key, rows });
    }
    this.dirty.clear();
  }

  // ---- runs
  run(spec, onState) {
    const id = nextId();
    const run = new Run(this, id, spec, onState);
    this.runs.set(id, run);
    // send the chart's own series up front, so the worker doesn't have to ask
    // (a series is sent whole once; after that only tails, plus a full resend when MT5 history is prepended)
    this.ensureSeries(seriesKey(spec.symbol, spec.tf), id);
    this.worker.postMessage({ t: 'run', id, spec: { ...spec, maxBars: PINE_MAX_BARS } });
    return run;
  }
  stopRun(id) {
    const run = this.runs.get(id); if (!run) return;
    this.runs.delete(id); this.release(id, run.keys);
    this.worker.postMessage({ t: 'stop', id });
  }

  inspect(source) {
    const reqId = nextId();
    return new Promise((resolve) => { this.inspects.set(reqId, resolve); this.worker.postMessage({ t: 'inspect', reqId, source }); });
  }

  onMessage(m) {
    if (m.t === 'inspect') { const r = this.inspects.get(m.reqId); this.inspects.delete(m.reqId); r && r(m.result); return; }
    // always answer: the worker shares one pending request per series between runs
    if (m.t === 'need') { this.ensureSeries(m.key, m.id); return; }
    const run = this.runs.get(m.id); if (!run) return;
    if (m.t === 'out') run.apply(m.out);
    else if (m.t === 'error') run.fail(m.error, m.inputs);
    else if (m.t === 'warn') run.warn(m.warning);
    else if (m.t === 'alert') run.alert(m.alert);
  }
}

class Run {
  constructor(engine, id, spec, onState) {
    this.engine = engine; this.id = id; this.spec = spec; this.onState = onState; this.keys = new Set();
    this.state = { status: 'loading', error: null, warnings: [], alerts: [], meta: null, inputs: [], plots: [], n: 0, t0: 0, times: new Float64Array(0), series: {}, palette: [], drawings: {}, rev: 0 };
    this.cap = 0;
  }
  setCut(cutMs) { this.spec.cutMs = cutMs; this.engine.worker.postMessage({ t: 'cut', id: this.id, cutMs }); }
  stop() { this.engine.stopRun(this.id); }

  emit() { this.state.rev++; this.onState(this.state); }

  apply(out) {
    const s = this.state;
    if (out.meta) { s.meta = out.meta; s.plots = out.plots; s.inputs = out.inputs || s.inputs; }
    if (out.full) { s.series = {}; this.cap = 0; }
    const n = out.n;
    // grow buffers with headroom, so live bars append without reallocating every time
    if (n > this.cap) {
      const cap = Math.max(n + 256, Math.ceil(this.cap * 1.25));
      const grow = (a, fill) => { const b = new (a ? a.constructor : Float64Array)(cap).fill(fill); if (a) b.set(a.subarray(0, Math.min(a.length, cap))); return b; };
      s.times = grow(this.cap ? s.times : null, NaN);
      for (const key in s.series) {
        const ser = s.series[key];
        if (ser.v4) ser.v4 = ser.v4.map((a) => grow(a, NaN)); else ser.v = grow(ser.v, NaN);
        ser.c = grow(ser.c, -1);
      }
      this.cap = cap;
    }
    s.times.set(out.times, out.from);
    for (const key in out.series) {
      const src = out.series[key];
      let dst = s.series[key];
      if (!dst) {
        dst = s.series[key] = src.v4 ? { v4: [0, 1, 2, 3].map(() => new Float64Array(this.cap).fill(NaN)), c: new Int32Array(this.cap).fill(-1) } : { v: new Float64Array(this.cap).fill(NaN), c: new Int32Array(this.cap).fill(-1) };
      }
      if (src.v4) src.v4.forEach((a, q) => dst.v4[q].set(a, out.from)); else dst.v.set(src.v, out.from);
      dst.c.set(src.c, out.from);
    }
    s.n = n; s.t0 = out.t0; s.palette = out.palette; s.drawings = out.drawings; s.strategy = out.strategy || null;
    s.status = 'ready'; s.error = null;
    this.emit();
  }
  fail(error, inputs) {
    const s = this.state; s.status = 'error'; s.error = error; if (inputs && inputs.length) s.inputs = inputs;
    this.emit();
  }
  warn(w) { const s = this.state; if (!s.warnings.includes(w)) s.warnings = [...s.warnings.slice(-9), w]; this.emit(); }
  alert(a) { const s = this.state; s.alerts = [...s.alerts.slice(-49), a]; this.onAlert?.(a); this.emit(); }
}
