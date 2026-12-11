// MT5 data source: talks to the bridge server (server/) over one WebSocket.
//
//   symbols  -> asked once at start-up
//   history  -> the latest page when a series is first used, older pages on demand (loadMore)
//   live     -> subscribe per symbol+timeframe (bar updates) and watch per symbol (bid/ask quotes)
//
// Bars are kept in the chart's shape { t, o, h, l, c, v } (t = bar open, UTC seconds), oldest first.

const FIRST_PAGE = 1000;   // bars loaded when a series is opened
const PAGE = 1000;         // bars per older page (loaded while dragging back in time)
const IDLE_MS = 60000;     // drop a series nobody has used for this long

export class Mt5Feed {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.state = 'connecting';   // connecting | online (EA connected) | no-ea (server up, EA not) | offline (server down)
    this.broker = null;
    this.nextId = 1;
    this.pending = new Map();
    this.series = new Map();     // 'SYM|tf' -> series
    this.quotes = new Map();     // sym -> quote
    this.symVer = new Map();     // sym -> version (bumps on any change)
    this.watch = [];
    this.listeners = { tick: new Set(), data: new Set(), status: new Set() };
    this.retryMs = 1000;
    this.closed = false;
    this.sweep = setInterval(() => this.sweepIdle(), 15000);
  }

  // ---- events
  on(ev, fn) { this.listeners[ev].add(fn); return () => this.listeners[ev].delete(fn); }
  emit(ev, ...a) { for (const fn of this.listeners[ev]) { try { fn(...a); } catch (e) { console.error(e); } } }

  // ---- connection
  // Resolves with the first status (or null if the server can't be reached in time).
  start(timeoutMs = 2500) {
    return new Promise((resolve) => {
      let done = false;
      const finish = (v) => { if (!done) { done = true; off(); clearTimeout(t); resolve(v); } };
      const off = this.on('status', (st) => { if (st.state !== 'connecting') finish(st); });
      const t = setTimeout(() => finish(null), timeoutMs);
      this.open();
    });
  }
  // Wait (up to timeoutMs) until the EA is connected.
  waitOnline(timeoutMs) {
    if (this.state === 'online') return Promise.resolve(true);
    return new Promise((resolve) => {
      const off = this.on('status', (st) => { if (st.state === 'online') { off(); clearTimeout(t); resolve(true); } });
      const t = setTimeout(() => { off(); resolve(false); }, timeoutMs);
    });
  }

  open() {
    if (this.closed) return;
    let ws;
    try { ws = new WebSocket(this.url); } catch { this.setState('offline'); this.retry(); return; }
    this.ws = ws;
    ws.onopen = () => { this.retryMs = 1000; };
    ws.onmessage = (e) => { let m; try { m = JSON.parse(e.data); } catch { return; } this.onMessage(m); };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failPending('connection to the MT5 bridge lost');
      this.setState('offline');
      this.retry();
    };
    ws.onerror = () => {};
  }
  retry() { if (!this.closed) setTimeout(() => this.open(), this.retryMs); this.retryMs = Math.min(this.retryMs * 2, 5000); }
  close() { this.closed = true; clearInterval(this.sweep); this.ws?.close(); }

  setState(state, broker) {
    const was = this.state;
    this.state = state;
    if (broker !== undefined) this.broker = broker;
    this.emit('status', this.status());
    if (state === 'online' && was !== 'online' && was !== 'connecting') this.resync();
  }
  status() { return { state: this.state, broker: this.broker }; }

  send(m) { if (this.ws && this.ws.readyState === 1) { this.ws.send(JSON.stringify(m)); return true; } return false; }
  request(m, timeoutMs = 45000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      if (!this.send({ ...m, id })) { reject(new Error('MT5 bridge is not connected')); return; }
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`MT5 bridge did not answer (${m.type})`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
    });
  }
  failPending(why) { for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(why)); } this.pending.clear(); }

  onMessage(m) {
    if (m.id != null && this.pending.has(m.id)) {
      const p = this.pending.get(m.id); this.pending.delete(m.id); clearTimeout(p.timer);
      if (m.type === 'error') p.reject(new Error(m.message)); else p.resolve(m);
      if (m.type !== 'status') return;
    }
    switch (m.type) {
      case 'status': this.setState(m.ea ? 'online' : 'no-ea', m.broker || null); break;
      case 'bar': this.onBars(m.symbol, m.tf, m.bars); break;
      case 'quote': this.onQuote(m); break;
      default:
    }
  }

  // After a reconnect: re-subscribe and repair whatever was missed while offline.
  resync() {
    if (this.watch.length) this.send({ type: 'watch', symbols: this.watch });
    for (const s of this.series.values()) {
      if (!s.loaded && !s.loading) { s.error = null; this.load(s); continue; }
      if (s.subscribed) this.send({ type: 'subscribe', symbol: s.sym, tf: s.tf });
      if (s.loaded) this.refreshTail(s);
    }
  }

  // ---- symbols
  async symbols() { const m = await this.request({ type: 'symbols' }, 90000); return m.list || []; }

  // ---- series
  key(sym, tf) { return sym + '|' + tf; }
  get(sym, tf) {
    const k = this.key(sym, tf);
    let s = this.series.get(k);
    if (!s) {
      s = { sym, tf, bars: [], loaded: false, loading: null, more: null, done: false, error: null, refs: 0, used: Date.now(), subscribed: false, early: [] };
      this.series.set(k, s);
    }
    return s;
  }
  bump(sym) { this.symVer.set(sym, (this.symVer.get(sym) || 0) + 1); }

  getBars(sym, tf) {
    const s = this.get(sym, tf);
    s.used = Date.now();
    if (!s.loaded && !s.loading && !s.error) this.load(s);
    return s.bars;
  }
  getVersion(sym) { return this.symVer.get(sym) || 0; }
  info(sym, tf) {
    const s = this.series.get(this.key(sym, tf));
    if (!s) return { loaded: false, loading: false, loadingMore: false, done: false, error: null };
    return { loaded: s.loaded, loading: !!s.loading, loadingMore: !!s.more, done: s.done, error: s.error };
  }
  retain(sym, tf) {
    const s = this.get(sym, tf); s.refs++; s.used = Date.now();
    if (!s.loaded && !s.loading && !s.error) this.load(s);
    let released = false;
    return () => { if (!released) { released = true; s.refs--; s.used = Date.now(); } };
  }
  whenLoaded(sym, tf) {
    const s = this.get(sym, tf);
    s.used = Date.now();
    if (s.loaded) return Promise.resolve(s.bars);
    if (s.error && !s.loading) { s.error = null; }
    if (!s.loading) this.load(s);
    return s.loading.then(() => s.bars);
  }

  load(s) {
    this.subscribe(s);
    s.loading = (async () => {
      if (this.state !== 'online') await this.waitOnline(30000);
      const m = await this.request({ type: 'history', symbol: s.sym, tf: s.tf, count: FIRST_PAGE });
      s.bars.length = 0;
      for (const r of m.bars) s.bars.push(toBar(r));
      s.done = !!m.done;
      s.loaded = true; s.error = null;
      const early = s.early; s.early = [];
      for (const rows of early) this.merge(s, rows);
    })();
    s.loading.then(
      () => { s.loading = null; this.bump(s.sym); this.emit('data', s.sym, s.tf, 'load', { count: s.bars.length }); },
      (e) => { s.loading = null; s.error = e.message || String(e); this.emit('data', s.sym, s.tf, 'error', { error: s.error }); },
    );
    s.loading.catch(() => {});
  }

  // Load one older page. Resolves with the number of bars added (0 = nothing more).
  loadMore(sym, tf) {
    const s = this.series.get(this.key(sym, tf));
    if (!s || !s.loaded || s.done || !s.bars.length || this.state !== 'online') return Promise.resolve(0);
    if (s.more) return s.more;
    s.used = Date.now();
    const first = s.bars[0].t;
    this.emit('data', sym, tf, 'loading-more', {});
    s.more = this.request({ type: 'history', symbol: sym, tf, to: first, count: PAGE }).then((m) => {
      const older = [];
      for (const r of m.bars) if (r[0] < first) older.push(toBar(r));
      if (s.bars[0]?.t === first) s.bars.splice(0, 0, ...older);
      s.done = !!m.done || !older.length;
      s.more = null;
      this.bump(sym);
      this.emit('data', sym, tf, 'history', { added: older.length, done: s.done });
      return older.length;
    }, (e) => {
      s.more = null;
      this.emit('data', sym, tf, 'history', { added: 0, error: e.message });
      return 0;
    });
    return s.more;
  }

  // Fetch the latest page again and splice it in (after a disconnect).
  refreshTail(s) {
    this.request({ type: 'history', symbol: s.sym, tf: s.tf, count: 500 }).then((m) => {
      const fresh = m.bars.map(toBar);
      if (!fresh.length) return;
      const lastOld = s.bars.length ? s.bars[s.bars.length - 1].t : -Infinity;
      if (fresh[0].t > lastOld) { s.bars.length = 0; s.done = false; }   // gap too large: start over from here
      const i = lowerBound(s.bars, fresh[0].t);
      const removed = s.bars.length - i;
      s.bars.splice(i, removed, ...fresh);
      this.bump(s.sym);
      this.emit('data', s.sym, s.tf, 'history', { added: fresh.length - removed, refreshed: true });
    }, () => {});
  }

  subscribe(s) {
    if (s.subscribed) return;
    s.subscribed = true;
    this.send({ type: 'subscribe', symbol: s.sym, tf: s.tf });
  }

  onBars(sym, tf, rows) {
    const s = this.series.get(this.key(sym, tf));
    if (!s || !rows?.length) return;
    if (!s.loaded) { s.early.push(rows); return; }
    const prev = s.bars.length ? s.bars[s.bars.length - 1].c : NaN;
    this.merge(s, rows);
    this.bump(sym);
    const last = s.bars[s.bars.length - 1];
    this.emit('tick', sym, prev, last.c, 'bar');
  }
  merge(s, rows) {
    const bars = s.bars;
    for (const r of rows) {
      const b = toBar(r);
      const n = bars.length;
      if (!n || b.t > bars[n - 1].t) bars.push(b);
      else if (b.t === bars[n - 1].t) bars[n - 1] = b;
      else { const i = lowerBound(bars, b.t); if (bars[i] && bars[i].t === b.t) bars[i] = b; }
    }
  }

  onQuote(m) {
    const old = this.quotes.get(m.symbol);
    this.quotes.set(m.symbol, m);
    this.bump(m.symbol);
    this.emit('tick', m.symbol, old ? old.bid : m.bid, m.bid, 'quote');
  }
  getQuote(sym) {
    const q = this.quotes.get(sym);
    if (q) {
      const prev = q.prev || q.dayO || q.bid;
      return { price: q.bid, bid: q.bid, ask: q.ask, prev, chg: q.bid - prev, pct: prev ? ((q.bid - prev) / prev) * 100 : 0, dayH: q.dayH, dayL: q.dayL, dayO: q.dayO, vol: q.vol, time: q.time };
    }
    // no quote yet: fall back to whatever bars are loaded for the symbol
    let best = null;
    for (const s of this.series.values()) if (s.sym === sym && s.bars.length && (!best || s.bars[s.bars.length - 1].t > best.t)) best = s.bars[s.bars.length - 1];
    if (!best) return { price: NaN, bid: NaN, ask: NaN, prev: NaN, chg: NaN, pct: NaN, dayH: NaN, dayL: NaN, dayO: NaN, vol: NaN };
    return { price: best.c, bid: best.c, ask: best.c, prev: NaN, chg: NaN, pct: NaN, dayH: NaN, dayL: NaN, dayO: NaN, vol: NaN };
  }

  setWatch(list) {
    const next = [...new Set(list)].sort();
    if (next.join(',') === this.watch.join(',')) return;
    this.watch = next;
    this.send({ type: 'watch', symbols: next });
  }

  sweepIdle() {
    const now = Date.now();
    for (const [k, s] of this.series) {
      if (s.refs > 0 || s.loading || s.more || now - s.used < IDLE_MS) continue;
      if (s.subscribed) this.send({ type: 'unsubscribe', symbol: s.sym, tf: s.tf });
      this.series.delete(k);
    }
  }
}

const toBar = (r) => ({ t: r[0], o: r[1], h: r[2], l: r[3], c: r[4], v: r[5] });
function lowerBound(bars, t) { let lo = 0, hi = bars.length; while (lo < hi) { const m = (lo + hi) >> 1; if (bars[m].t < t) lo = m + 1; else hi = m; } return lo; }
