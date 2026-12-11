// FreeTradingView MT5 bridge
//   MT5 EA  <-- TCP (ndjson) -->  this server  <-- WebSocket (json) -->  web app(s)
//
// Browser -> server:  {id,type:'symbols'} | {id,type:'history',symbol,tf,to?,count?}
//                     {type:'subscribe'|'unsubscribe',symbol,tf} | {type:'watch',symbols:[...]}
// Server -> browser:  {type:'status',...} | {type:'symbols',id,list} | {type:'history',id,symbol,tf,bars,done}
//                     {type:'bar',symbol,tf,bars} | {type:'quote',symbol,...} | {type:'error',id?,message}
// Bars are [t,o,h,l,c,v] with t in UTC seconds (bar open), oldest first.
import http from 'node:http';
import { WebSocketServer } from 'ws';
import { config } from './config.js';
import { EaLink } from './ea.js';
import { TimeMap, isDateTf } from './time.js';
import { toAppSymbol } from './symbols.js';

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), '[hub]', ...a);

// ---- timeframes -----------------------------------------------------------------
const TFMAP = { '1m': 'M1', '3m': 'M3', '5m': 'M5', '15m': 'M15', '30m': 'M30', '1h': 'H1', '2h': 'H2', '3h': 'H3', '4h': 'H4', D: 'D1', W: 'W1', M: 'MN1' };
const MT5_TFS = ['M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M10', 'M12', 'M15', 'M20', 'M30', 'H1', 'H2', 'H3', 'H4', 'H6', 'H8', 'H12', 'D1', 'W1', 'MN1'];
for (const t of MT5_TFS) if (!Object.values(TFMAP).includes(t)) TFMAP[t] = t; // raw MT5 names work too
// timeframes MT5 does not have, built from a smaller one
const DERIVED = { '45m': { base: 'M15', mult: 3, sec: 2700 } };
const isTf = (tf) => typeof tf === 'string' && (TFMAP[tf] || DERIVED[tf]);
const baseTf = (tf) => (DERIVED[tf] ? DERIVED[tf].base : TFMAP[tf]);

// ---- state ------------------------------------------------------------------------
const ea = new EaLink();
const time = new TimeMap();
const clients = new Set();     // { ws, subs:Set<'SYM|tf'>, watch:Set<sym> }
let symbolsCache = null;       // Promise<list>
let lastSubs = '', lastWatch = '';
const inflight = new Map();    // history dedupe
const baseCache = new Map();   // 'SYM|M15' -> Map(t -> bar)  (for derived timeframes)

const convBar = (r, mt5tf) => [isDateTf(mt5tf) ? r[0] : time.toUtc(r[0]), +r[1], +r[2], +r[3], +r[4], +r[5]];

function status() {
  return {
    type: 'status', ea: ea.connected,
    broker: ea.info ? { company: ea.info.company, server: ea.info.server, build: ea.info.build } : null,
    time: time.describe(),
  };
}
const send = (c, msg) => { if (c.ws.readyState === 1) c.ws.send(JSON.stringify(msg)); };
const broadcast = (msg, filter) => { const s = JSON.stringify(msg); for (const c of clients) if ((!filter || filter(c)) && c.ws.readyState === 1) c.ws.send(s); };

// ---- EA events -------------------------------------------------------------------
ea.on('connect', (info) => {
  time.setEaOffset(info.tzOffset);
  symbolsCache = null; lastSubs = ''; lastWatch = ''; baseCache.clear();
  syncEa(true);
  broadcast(status());
});
ea.on('disconnect', () => broadcast(status()));
ea.on('offset', (o) => time.setEaOffset(o));
ea.on('fatal', () => process.exit(1));

ea.on('bar', (m) => {
  const bars = (m.bars || []).map((r) => convBar(r, m.tf));
  if (!bars.length) return;
  for (const [tfk, mt5] of Object.entries(TFMAP)) {
    if (mt5 !== m.tf) continue;
    const key = `${m.symbol}|${tfk}`;
    broadcast({ type: 'bar', symbol: m.symbol, tf: tfk, bars }, (c) => c.subs.has(key));
  }
  for (const [tfk, d] of Object.entries(DERIVED)) {
    if (d.base !== m.tf) continue;
    const ck = `${m.symbol}|${d.base}`;
    let cache = baseCache.get(ck);
    if (!cache) baseCache.set(ck, (cache = new Map()));
    for (const b of bars) cache.set(b[0], b);
    trimCache(cache, d.mult * 4);
    const key = `${m.symbol}|${tfk}`;
    const buckets = [...new Set(bars.map((b) => Math.floor(b[0] / d.sec) * d.sec))];
    const out = buckets.map((bt) => aggregateBucket([...cache.values()].filter((b) => b[0] >= bt && b[0] < bt + d.sec), bt));
    broadcast({ type: 'bar', symbol: m.symbol, tf: tfk, bars: out }, (c) => c.subs.has(key));
  }
});

ea.on('quote', (m) => {
  const q = { ...m, time: Math.round(time.toUtc(m.time / 1000) * 1000) };
  broadcast(q, (c) => c.watch.has(m.symbol) || [...c.subs].some((k) => k.slice(0, k.lastIndexOf('|')) === m.symbol));
});

function trimCache(cache, keep) {
  if (cache.size <= keep) return;
  const ts = [...cache.keys()].sort((a, b) => a - b);
  for (const t of ts.slice(0, ts.length - keep)) cache.delete(t);
}
function aggregateBucket(bs, t) {
  bs.sort((a, b) => a[0] - b[0]);
  const o = [t, bs[0][1], -Infinity, Infinity, bs[bs.length - 1][4], 0];
  for (const b of bs) { if (b[2] > o[2]) o[2] = b[2]; if (b[3] < o[3]) o[3] = b[3]; o[5] += b[5]; }
  return o;
}
function aggregate(bars, sec) {
  const out = []; let cur = null, group = [];
  for (const b of bars) {
    const bt = Math.floor(b[0] / sec) * sec;
    if (!cur || cur !== bt) { if (group.length) out.push(aggregateBucket(group, cur)); cur = bt; group = []; }
    group.push(b);
  }
  if (group.length) out.push(aggregateBucket(group, cur));
  return out;
}

// Push the union of every browser's interest to the EA (it replaces its whole set).
function syncEa(force) {
  if (!ea.connected) return;
  const subs = new Set(), watch = new Set();
  for (const c of clients) {
    for (const k of c.subs) { const i = k.lastIndexOf('|'); const sym = k.slice(0, i), tf = k.slice(i + 1); subs.add(`${sym}|${baseTf(tf)}`); watch.add(sym); }
    for (const s of c.watch) watch.add(s);
  }
  const sl = [...subs].sort().join(','), wl = [...watch].sort().join(',');
  if (force || sl !== lastSubs) { ea.send({ type: 'subs', list: sl }); lastSubs = sl; }
  if (force || wl !== lastWatch) { ea.send({ type: 'watch', symbols: wl }); lastWatch = wl; }
}
let syncTimer = null;
const scheduleSync = () => { clearTimeout(syncTimer); syncTimer = setTimeout(() => syncEa(false), 30); };

// ---- requests ----------------------------------------------------------------------
function getSymbols() {
  if (!symbolsCache) {
    symbolsCache = ea.request({ type: 'symbols' }, 60000).then((m) => {
      const broker = ea.info?.company || '';
      const list = m.list.map((r) => toAppSymbol(r, broker));
      log(`${list.length} symbols from MT5`);
      return list;
    });
    symbolsCache.catch(() => { symbolsCache = null; });
  }
  return symbolsCache;
}

async function getHistory(symbol, tf, to, count) {
  count = Math.max(1, Math.min(config.maxHistory, Math.floor(count) || 1000));
  to = Math.max(0, Math.floor(to) || 0);
  const key = `${symbol}|${tf}|${to}|${count}`;
  if (inflight.has(key)) return inflight.get(key);
  const p = (async () => {
    const d = DERIVED[tf];
    const mt5 = baseTf(tf);
    const toServer = to ? (isDateTf(mt5) ? to : Math.round(time.toServer(to))) : 0;
    const want = d ? Math.min(config.maxHistory, count * d.mult + d.mult) : count;
    const m = await ea.request({ type: 'history', symbol, tf: mt5, to: toServer, count: want });
    let bars = (m.bars || []).map((r) => convBar(r, mt5));
    if (to) bars = bars.filter((b) => b[0] < to);
    let done = !!m.done;
    if (d) {
      bars = aggregate(bars, d.sec);
      if (!done && bars.length > 1) bars.shift();   // the oldest bucket may be partial
      if (!to) {                                      // seed the live aggregation cache
        const ck = `${symbol}|${d.base}`;
        const cache = baseCache.get(ck) || new Map();
        for (const r of (m.bars || []).slice(-d.mult * 4)) { const b = convBar(r, mt5); cache.set(b[0], b); }
        baseCache.set(ck, cache);
      }
    }
    return { symbol, tf, bars, done };
  })();
  inflight.set(key, p);
  p.finally(() => inflight.delete(key)).catch(() => {});
  return p;
}

// ---- browsers ----------------------------------------------------------------------
const okSymbol = (s) => typeof s === 'string' && s.length > 0 && s.length <= 64 && !/[,|\n\r"]/.test(s);

async function onClientMessage(c, msg) {
  const id = msg.id;
  const fail = (e) => send(c, { type: 'error', id, message: e.message || String(e) });
  switch (msg.type) {
    case 'status': send(c, { ...status(), id }); break;
    case 'symbols':
      try { send(c, { type: 'symbols', id, list: await getSymbols() }); } catch (e) { fail(e); }
      break;
    case 'history':
      if (!okSymbol(msg.symbol) || !isTf(msg.tf)) return fail(new Error('bad symbol or timeframe'));
      try { send(c, { type: 'history', id, ...(await getHistory(msg.symbol, msg.tf, msg.to, msg.count)) }); } catch (e) { fail(e); }
      break;
    case 'subscribe':
    case 'unsubscribe': {
      if (!okSymbol(msg.symbol) || !isTf(msg.tf)) return fail(new Error('bad symbol or timeframe'));
      const key = `${msg.symbol}|${msg.tf}`;
      if (msg.type === 'subscribe') c.subs.add(key); else c.subs.delete(key);
      scheduleSync();
      break;
    }
    case 'watch':
      c.watch = new Set((Array.isArray(msg.symbols) ? msg.symbols : []).filter(okSymbol).slice(0, 500));
      scheduleSync();
      break;
    case 'ping': send(c, { type: 'pong', id }); break;
    default: fail(new Error(`unknown message type ${msg.type}`));
  }
}

function json(res, code, body) {
  res.writeHead(code, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

const httpServer = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  try {
    if (u.pathname === '/' || u.pathname === '/health') return json(res, 200, { ok: true, ...status(), clients: clients.size, subscriptions: lastSubs ? lastSubs.split(',') : [] });
    if (u.pathname === '/api/symbols') return json(res, 200, await getSymbols());
    if (u.pathname === '/api/history') {
      const { symbol, tf = '1h', to = '0', count = '500' } = Object.fromEntries(u.searchParams);
      if (!okSymbol(symbol) || !isTf(tf)) return json(res, 400, { error: 'bad symbol or timeframe' });
      return json(res, 200, await getHistory(symbol, tf, Number(to), Number(count)));
    }
    json(res, 404, { error: 'not found' });
  } catch (e) { json(res, 503, { error: e.message }); }
});

const wss = new WebSocketServer({
  server: httpServer,
  maxPayload: 1 << 20,
  verifyClient: ({ origin }) => !config.allowedOrigins.length || config.allowedOrigins.includes(origin),
});
wss.on('connection', (ws, req) => {
  const c = { ws, subs: new Set(), watch: new Set(), alive: true };
  clients.add(c);
  if (config.verbose) log(`browser connected (${req.socket.remoteAddress}), ${clients.size} total`);
  send(c, status());
  ws.on('pong', () => { c.alive = true; });
  ws.on('message', (data) => {
    let msg; try { msg = JSON.parse(data.toString()); } catch { return; }
    if (msg && typeof msg === 'object') onClientMessage(c, msg);
  });
  ws.on('close', () => { clients.delete(c); scheduleSync(); if (config.verbose) log(`browser left, ${clients.size} total`); });
  ws.on('error', () => {});
});
setInterval(() => { for (const c of clients) { if (!c.alive) { c.ws.terminate(); continue; } c.alive = false; c.ws.ping(); } }, 30000).unref();

await ea.listen();
httpServer.on('error', (e) => { log('http error:', e.message); process.exit(1); });
httpServer.listen(config.httpPort, config.host, () => log(`web app endpoint ws://${config.host}:${config.httpPort}  (health: http://${config.host}:${config.httpPort}/health)`));

const stop = () => { log('shutting down'); wss.close(); httpServer.close(); ea.server.close(); process.exit(0); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
