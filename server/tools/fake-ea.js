// Stand-in for the MT5 EA: speaks the same TCP protocol with synthetic but self-consistent data.
// Use it to try the bridge and the web app without MetaTrader:   npm run fake-ea
import net from 'node:net';
import { isUsDst } from '../src/time.js';

const HOST = process.env.EA_HOST || '127.0.0.1';
const PORT = Number(process.env.EA_PORT || 5555);
const TOKEN = process.env.MT5_TOKEN || '';
const QUIET = process.argv.includes('--quiet');

const SYMBOLS = [
  { name: 'EURUSD', desc: 'Euro vs US Dollar', path: 'Forex\\Majors\\EURUSD', base: 'EUR', quote: 'USD', digits: 5, p: 1.0842, calc: 0, visible: true },
  { name: 'GBPUSD', desc: 'Great Britain Pound vs US Dollar', path: 'Forex\\Majors\\GBPUSD', base: 'GBP', quote: 'USD', digits: 5, p: 1.2731, calc: 0, visible: true },
  { name: 'USDJPY', desc: 'US Dollar vs Japanese Yen', path: 'Forex\\Majors\\USDJPY', base: 'USD', quote: 'JPY', digits: 3, p: 151.42, calc: 0, visible: true },
  { name: 'XAUUSD', desc: 'Gold vs US Dollar', path: 'Metals\\XAUUSD', base: 'XAU', quote: 'USD', digits: 2, p: 2650.4, calc: 0, visible: true },
  { name: 'BTCUSD', desc: 'Bitcoin vs US Dollar', path: 'Crypto\\BTCUSD', base: 'BTC', quote: 'USD', digits: 2, p: 97250, calc: 2, visible: true, crypto: true },
  { name: 'US500', desc: 'S&P 500 Index', path: 'Indices\\US500', base: 'USD', quote: 'USD', digits: 1, p: 6050.5, calc: 3, visible: false },
  { name: 'USOIL', desc: 'WTI Crude Oil', path: 'Energies\\USOIL', base: 'USD', quote: 'USD', digits: 2, p: 70.15, calc: 2, visible: false },
  { name: 'AAPL.us', desc: 'Apple Inc.', path: 'Stocks\\US\\AAPL.us', base: 'USD', quote: 'USD', digits: 2, p: 238.1, calc: 32, visible: false },
];
const BY = Object.fromEntries(SYMBOLS.map((s) => [s.name, s]));
const TFS = { M1: 60, M2: 120, M3: 180, M4: 240, M5: 300, M6: 360, M10: 600, M12: 720, M15: 900, M20: 1200, M30: 1800, H1: 3600, H2: 7200, H3: 10800, H4: 14400, H6: 21600, H8: 28800, H12: 43200, D1: 86400, W1: 604800, MN1: 2592000 };

const offsetAt = (utc) => (isUsDst(utc) ? 10800 : 7200);           // a typical "New York close" broker
const serverNow = () => { const u = Date.now() / 1000; return u + offsetAt(u); };

function hash(...a) { let h = 2166136261; for (const ch of a.join('|')) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619); } return (h >>> 0) / 4294967296; }
// A smooth deterministic price path (server time) so every timeframe and page agrees.
function priceAt(s, t) {
  const w = (period, amp, ph) => amp * Math.sin((t / period) * 2 * Math.PI + ph * 6.283);
  const ph = hash(s.name);
  const k = s.crypto ? 3 : 1;
  return s.p * (1 + k * (w(86400 * 61, 0.06, ph) + w(86400 * 9, 0.025, ph * 3) + w(86400 * 1.3, 0.008, ph * 7) + w(3600 * 3.7, 0.003, ph * 11) + w(900, 0.0008, ph * 13)));
}
// Forex-style week in server time: closed Saturday and Sunday (crypto never closes)
const closed = (s, t) => { if (s.crypto) return false; const wd = new Date(t * 1000).getUTCDay(); return wd === 0 || wd === 6; };
function barStart(t, tf) {
  if (tf === 'MN1') { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000; }
  if (tf === 'W1') { const day = Math.floor(t / 86400); return (day - ((day + 4) % 7)) * 86400; } // weeks start Sunday
  return Math.floor(t / TFS[tf]) * TFS[tf];
}
function barNext(t, tf) {
  if (tf === 'MN1') { const d = new Date(t * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000; }
  return t + TFS[tf];
}
function makeBar(s, tf, t, now) {
  const end = Math.min(barNext(t, tf), now);
  const o = priceAt(s, t), c = priceAt(s, end);
  const span = (end - t) / 60;
  const r1 = hash(s.name, tf, t, 'h'), r2 = hash(s.name, tf, t, 'l');
  const vol = 0.00025 * Math.sqrt(Math.max(1, span)) * (s.crypto ? 3 : 1);
  const h = Math.max(o, c) * (1 + r1 * vol), l = Math.min(o, c) * (1 - r2 * vol);
  const v = Math.round(span * (40 + 80 * hash(s.name, tf, t, 'v')));
  const f = (x) => +x.toFixed(s.digits);
  return [t, f(o), f(h), f(l), f(c), v];
}
// `count` bars ending at or before `to` (server time), oldest first
function history(s, tf, to, count) {
  const now = serverNow();
  let t = barStart(to > 0 ? Math.min(to - 1, now) : now, tf);
  const out = [];
  const floor = now - 86400 * 365 * 6; // pretend the broker keeps 6 years
  while (out.length < count && t > floor) {
    if (!(tf !== 'D1' && tf !== 'W1' && tf !== 'MN1' && closed(s, t)) && !(tf === 'D1' && closed(s, t))) out.push(makeBar(s, tf, t, now));
    t = tf === 'MN1' ? barStart(t - 1, tf) : t - TFS[tf];
  }
  return { bars: out.reverse(), done: out.length < count };
}

let sock = null, buf = '', subs = [], watch = [];
const last = new Map();
const send = (m) => sock && sock.write(JSON.stringify(m) + '\n');
const log = (...a) => { if (!QUIET) console.log('[fake-ea]', ...a); };

function handle(m) {
  switch (m.type) {
    case 'ping': send({ type: 'pong', id: m.id, tzOffset: offsetAt(Date.now() / 1000), serverTime: Math.floor(serverNow()) }); break;
    case 'symbols': {
      const list = SYMBOLS.map((s) => ({ name: s.name, desc: s.desc, path: s.path, exchange: '', base: s.base, quote: s.quote, digits: s.digits, point: Math.pow(10, -s.digits), tick: Math.pow(10, -s.digits), spread: 12, calc: s.calc, sector: 0, trade: 4, visible: s.visible, custom: false }));
      send({ type: 'symbols', id: m.id, part: 0, total: list.length, done: false, list: list.slice(0, 4) });
      send({ type: 'symbols', id: m.id, part: 1, total: list.length, done: true, list: list.slice(4) });
      break;
    }
    case 'history': {
      const s = BY[m.symbol];
      if (!s) return send({ type: 'error', id: m.id, message: `unknown symbol ${m.symbol}` });
      if (!TFS[m.tf]) return send({ type: 'error', id: m.id, message: `bad timeframe ${m.tf}` });
      const { bars, done } = history(s, m.tf, m.to || 0, Math.min(5000, m.count || 1000));
      log(`history ${m.symbol} ${m.tf} to=${m.to} count=${m.count} -> ${bars.length}${done ? ' (done)' : ''}`);
      send({ type: 'history', id: m.id, symbol: m.symbol, tf: m.tf, done, bars });
      break;
    }
    case 'subs': subs = m.list ? m.list.split(',').map((x) => x.split('|')).filter(([s, tf]) => BY[s] && TFS[tf]) : []; log('subs', m.list || '(none)'); break;
    case 'watch': watch = m.symbols ? m.symbols.split(',').filter((s) => BY[s]) : []; log('watch', m.symbols || '(none)'); break;
  }
}

function tick() {
  if (!sock) return;
  const now = serverNow();
  for (const [name, tf] of subs) {
    const s = BY[name];
    const t = barStart(now, tf);
    if (tf !== 'D1' && tf !== 'W1' && tf !== 'MN1' && closed(s, t)) continue;
    const bar = makeBar(s, tf, t, now);
    const key = name + tf, prev = last.get(key);
    if (prev && prev[0] === bar[0] && prev[4] === bar[4]) continue;
    const bars = prev && prev[0] !== bar[0] ? [makeBar(s, tf, prev[0], now), bar] : [bar];
    last.set(key, bar);
    send({ type: 'bar', symbol: name, tf, bars });
  }
  for (const name of watch) {
    const s = BY[name];
    if (closed(s, now)) continue;
    const bid = +priceAt(s, now).toFixed(s.digits);
    const d = barStart(now, 'D1');
    const day = makeBar(s, 'D1', d, now), y = makeBar(s, 'D1', d - 86400, now);
    send({ type: 'quote', symbol: name, time: Math.round(now * 1000), bid, ask: +(bid + 12 * Math.pow(10, -s.digits)).toFixed(s.digits), last: 0, dayO: day[1], dayH: day[2], dayL: day[3], prev: y[4], vol: day[5] });
  }
}

function connect() {
  const s = net.connect(PORT, HOST);
  s.setNoDelay(true);
  s.on('connect', () => {
    sock = s; buf = ''; subs = []; watch = []; last.clear();
    log(`connected to ${HOST}:${PORT}`);
    send({ type: 'hello', version: 1, token: TOKEN, company: 'Fake Broker Ltd', server: 'Fake-Demo', login: 0, build: 0, tzOffset: offsetAt(Date.now() / 1000), serverTime: Math.floor(serverNow()), maxBars: 100000 });
  });
  s.on('data', (d) => {
    buf += d.toString('utf8');
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, nl); buf = buf.slice(nl + 1); if (line.trim()) handle(JSON.parse(line)); }
  });
  s.on('error', () => {});
  s.on('close', () => { if (sock === s) { sock = null; log('disconnected, retrying in 3s'); } setTimeout(connect, 3000); });
}
connect();
setInterval(tick, 250);
