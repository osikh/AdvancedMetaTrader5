// End-to-end check: starts the bridge and the fake EA on spare ports, then plays the web app's part.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import WebSocket from 'ws';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const EA_PORT = 15555 + Math.floor(Math.random() * 1000), PORT = EA_PORT + 1000;
const env = { ...process.env, EA_PORT: String(EA_PORT), PORT: String(PORT), MT5_TOKEN: 'selftest' };
const procs = [];
const run = (file, args = []) => { const p = spawn(process.execPath, [file, ...args], { cwd: root, env, stdio: ['ignore', 'pipe', 'inherit'] }); procs.push(p); return p; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${what}`); if (!ok) failed++; };

const server = run('src/index.js');
await new Promise((res) => server.stdout.on('data', (d) => { if (String(d).includes('web app endpoint')) res(); }));

const ws = new WebSocket(`ws://127.0.0.1:${PORT}`);
const inbox = [];
const waiters = [];
ws.on('message', (d) => { const m = JSON.parse(d); inbox.push(m); for (const w of [...waiters]) if (w.f(m)) { waiters.splice(waiters.indexOf(w), 1); w.r(m); } });
await new Promise((r) => ws.on('open', r));
const next = (f, ms = 8000) => new Promise((r, j) => { const hit = inbox.find(f); if (hit) { inbox.splice(inbox.indexOf(hit), 1); return r(hit); } const w = { f, r }; waiters.push(w); setTimeout(() => j(new Error('timeout')), ms); });
let id = 1;
const ask = (m) => { const mid = id++; ws.send(JSON.stringify({ ...m, id: mid })); return next((x) => x.id === mid); };

const st0 = await next((m) => m.type === 'status');
check(st0.ea === false, 'status says EA offline before it connects');
const e0 = await ask({ type: 'symbols' });
check(e0.type === 'error', 'symbols without an EA -> error: ' + e0.message);

run('tools/fake-ea.js', ['--quiet']);
const st1 = await next((m) => m.type === 'status' && m.ea, 10000);
check(st1.broker?.company === 'Fake Broker Ltd' && st1.time.mode === 'nyclose', `EA connected, tz mode ${st1.time.mode}, offset ${st1.time.offsetNow / 3600}h`);

const sy = await ask({ type: 'symbols' });
check(sy.list?.length === 8, `symbol list (${sy.list?.length}): ` + sy.list.map((s) => `${s.s}=${s.cat}`).join(' '));
const cats = Object.fromEntries(sy.list.map((s) => [s.s, s.cat]));
check(cats.EURUSD === 'Forex' && cats.XAUUSD === 'Metals' && cats.BTCUSD === 'Crypto' && cats.US500 === 'Indices' && cats.USOIL === 'Energy' && cats['AAPL.us'] === 'Stocks', 'categories');

const h1 = await ask({ type: 'history', symbol: 'EURUSD', tf: '1h', count: 500 });
const nowS = Date.now() / 1000;
check(h1.bars.length === 500 && !h1.done, `history 1h: ${h1.bars.length} bars`);
const lastT = h1.bars.at(-1)[0];
check(lastT <= nowS && nowS - lastT < 3 * 86400, `latest bar is UTC (${new Date(lastT * 1000).toISOString()})`);
check(h1.bars.every((b, i) => i === 0 || b[0] > h1.bars[i - 1][0]), 'bars ascending');

const h2 = await ask({ type: 'history', symbol: 'EURUSD', tf: '1h', to: h1.bars[0][0], count: 500 });
check(h2.bars.length === 500 && h2.bars.at(-1)[0] < h1.bars[0][0], 'older page ends before the first bar of the previous page');
check(h1.bars[0][0] - h2.bars.at(-1)[0] <= 3 * 86400, 'no gap between pages (beyond a weekend)');

const [hA, hB] = await Promise.all([ask({ type: 'history', symbol: 'XAUUSD', tf: '5m', count: 300 }), ask({ type: 'history', symbol: 'XAUUSD', tf: '5m', count: 300 })]);
check(hA.bars.length === 300 && JSON.stringify(hA.bars) === JSON.stringify(hB.bars), 'concurrent identical requests');

const h45 = await ask({ type: 'history', symbol: 'BTCUSD', tf: '45m', count: 200 });
check(h45.bars.length >= 199 && h45.bars.every((b) => b[0] % 2700 === 0), `45m derived from M15 (${h45.bars.length} bars, aligned)`);

const hd = await ask({ type: 'history', symbol: 'EURUSD', tf: 'D', count: 50 });
check(hd.bars.every((b) => b[0] % 86400 === 0), 'daily bars dated at 00:00');

const bad = await ask({ type: 'history', symbol: 'NOPE', tf: '1h', count: 10 });
check(bad.type === 'error' && /unknown symbol/.test(bad.message), 'unknown symbol -> error');

ws.send(JSON.stringify({ type: 'subscribe', symbol: 'BTCUSD', tf: '1m' }));
ws.send(JSON.stringify({ type: 'subscribe', symbol: 'BTCUSD', tf: '45m' }));
ws.send(JSON.stringify({ type: 'watch', symbols: ['BTCUSD'] }));
const b1 = await next((m) => m.type === 'bar' && m.tf === '1m');
check(b1.symbol === 'BTCUSD' && Math.abs(b1.bars.at(-1)[0] - Math.floor(nowS / 60) * 60) <= 60, 'live 1m bar for the current minute');
const b45 = await next((m) => m.type === 'bar' && m.tf === '45m');
const exp45 = h45.bars.at(-1);
check(b45.bars.at(-1)[0] === exp45[0] && b45.bars.at(-1)[1] === exp45[1], 'live 45m bar continues the history (same bucket, same open)');
const q = await next((m) => m.type === 'quote');
check(q.symbol === 'BTCUSD' && q.ask > q.bid && Math.abs(q.time / 1000 - Date.now() / 1000) < 5, 'live quote with UTC time');

const health = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
check(health.subscriptions.includes('BTCUSD|M1') && health.subscriptions.includes('BTCUSD|M15'), 'EA subscriptions: ' + health.subscriptions.join(','));

ws.send(JSON.stringify({ type: 'unsubscribe', symbol: 'BTCUSD', tf: '1m' }));
ws.send(JSON.stringify({ type: 'unsubscribe', symbol: 'BTCUSD', tf: '45m' }));
await wait(200);
const h2s = await (await fetch(`http://127.0.0.1:${PORT}/health`)).json();
check(h2s.subscriptions.length === 0, 'unsubscribe clears the EA set');

const rest = await (await fetch(`http://127.0.0.1:${PORT}/api/history?symbol=USDJPY&tf=15m&count=20`)).json();
check(rest.bars?.length === 20, 'REST /api/history');

ws.close();
for (const p of procs) p.kill();
console.log(failed ? `\n${failed} check(s) failed` : '\nall checks passed');
process.exitCode = failed ? 1 : 0;
setTimeout(() => process.exit(), 300);
