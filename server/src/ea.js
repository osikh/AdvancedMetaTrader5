// TCP endpoint for the MT5 EA: newline-delimited JSON in both directions.
import net from 'node:net';
import { EventEmitter } from 'node:events';
import { config } from './config.js';

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), '[ea]', ...a);

export class EaLink extends EventEmitter {
  constructor() {
    super();
    this.sock = null;       // the authenticated EA socket
    this.info = null;       // hello payload
    this.nextId = 1;
    this.pending = new Map(); // id -> { resolve, reject, timer, parts }
    this.lastSeen = 0;
    this.server = net.createServer((s) => this.accept(s));
    this.server.on('error', (e) => { log('listen error:', e.message); this.emit('fatal', e); });
    setInterval(() => this.heartbeat(), 10000).unref();
  }

  listen() {
    return new Promise((res) => this.server.listen(config.eaPort, config.host, () => { log(`waiting for the EA on ${config.host}:${config.eaPort}`); res(); }));
  }

  get connected() { return !!this.sock; }

  accept(s) {
    const peer = `${s.remoteAddress}:${s.remotePort}`;
    s.setNoDelay(true);
    s.setKeepAlive(true, 15000);
    let buf = '';
    let authed = false;
    const helloTimer = setTimeout(() => { if (!authed) { log(`${peer} sent no hello, closing`); s.destroy(); } }, 10000);
    s.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      if (buf.length > 64 * 1024 * 1024) { log('input overflow, dropping connection'); s.destroy(); return; }
      let nl;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line) continue;
        let msg;
        try { msg = JSON.parse(line); } catch { log('bad JSON from EA:', line.slice(0, 120)); continue; }
        if (!authed) {
          if (msg.type !== 'hello') continue;
          if (config.token && msg.token !== config.token) {
            log(`${peer} rejected: bad token`);
            s.end(JSON.stringify({ type: 'error', message: 'bad token' }) + '\n');
            return;
          }
          authed = true;
          clearTimeout(helloTimer);
          this.attach(s, msg, peer);
          continue;
        }
        if (s === this.sock) this.onMessage(msg);
      }
    });
    s.on('error', (e) => { if (config.verbose) log(peer, e.message); });
    s.on('close', () => {
      clearTimeout(helloTimer);
      if (s === this.sock) this.detach('closed');
    });
  }

  attach(s, hello, peer) {
    if (this.sock) { log('a new EA connected, replacing the old connection'); const old = this.sock; this.sock = null; this.failAll('EA replaced'); old.destroy(); }
    this.sock = s;
    this.info = { ...hello, token: undefined, peer };
    this.lastSeen = Date.now();
    log(`EA connected from ${peer}: ${hello.company || '?'} / ${hello.server || '?'} (build ${hello.build}, server time offset ${hello.tzOffset / 3600}h)`);
    this.emit('connect', this.info);
  }

  detach(why) {
    if (!this.sock) return;
    this.sock = null;
    log(`EA disconnected (${why})`);
    this.failAll('EA disconnected');
    this.emit('disconnect');
  }

  failAll(why) {
    for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(why)); }
    this.pending.clear();
  }

  send(msg) {
    if (!this.sock) return false;
    this.sock.write(JSON.stringify(msg) + '\n');
    return true;
  }

  // Request/response with the EA. Multi-part answers (symbols) are collected until done.
  request(msg, timeoutMs = config.requestTimeoutMs) {
    if (!this.sock) return Promise.reject(new Error('MT5 EA is not connected'));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`EA did not answer ${msg.type} in ${timeoutMs / 1000}s`)); }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer, parts: [] });
      this.send({ ...msg, id });
    });
  }

  onMessage(msg) {
    this.lastSeen = Date.now();
    if (msg.type === 'bar' || msg.type === 'quote') { this.emit(msg.type, msg); return; }
    if (msg.type === 'pong') { if (msg.tzOffset != null) this.emit('offset', msg.tzOffset); }
    const p = msg.id != null ? this.pending.get(msg.id) : null;
    if (!p) return;
    if (msg.type === 'error') { clearTimeout(p.timer); this.pending.delete(msg.id); p.reject(new Error(msg.message || 'EA error')); return; }
    if (msg.type === 'symbols' && !msg.done) { p.parts.push(...(msg.list || [])); return; }
    clearTimeout(p.timer);
    this.pending.delete(msg.id);
    if (msg.type === 'symbols') msg.list = [...p.parts, ...(msg.list || [])];
    p.resolve(msg);
  }

  heartbeat() {
    if (!this.sock) return;
    if (Date.now() - this.lastSeen > 35000) { log('EA silent for 35s, dropping'); this.sock.destroy(); this.detach('timeout'); return; }
    this.request({ type: 'ping' }, 15000).catch(() => {});
  }
}
