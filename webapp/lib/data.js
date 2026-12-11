// Market data facade. MetaTrader 5 is the only data source: the web app talks to the bridge server
// (server/), which talks to the TVBridge EA (mt5_ea/). Components import everything from here.
//
// NEXT_PUBLIC_MT5_WS = bridge WebSocket URL (default ws://127.0.0.1:8787)
import { Mt5Feed } from './sources/mt5';
export { TFS, TF, timeToIndex, indexToTime, barEnd } from './timeframes';

// SYMBOLS / SYM are filled in by initMarket() and mutated in place, so importers keep valid references.
export const SYMBOLS = [];
export const SYM = {};
export function registerSymbols(list) {
  SYMBOLS.length = 0;
  for (const k of Object.keys(SYM)) delete SYM[k];
  for (const s of list) { SYMBOLS.push(s); SYM[s.s] = s; }
}

// (written out literally so Next.js inlines it at build time)
const WS_URL = process.env.NEXT_PUBLIC_MT5_WS || 'ws://127.0.0.1:8787';

let feed = null;
let source = { state: 'connecting', broker: null };
const sourceListeners = new Set();
function setSource(patch) { source = { ...source, ...patch }; sourceListeners.forEach((fn) => fn(source)); }
export const getSourceInfo = () => source;
export function onSourceChange(fn) { sourceListeners.add(fn); return () => sourceListeners.delete(fn); }

const tickListeners = new Set();
const dataListeners = new Set();

// Boot: connect to the bridge, wait for the EA, load the symbol list. Waits as long as it takes.
// onProgress({ text, hint }) reports what it is waiting for (boot screen).
let initP = null;
export function initMarket(onProgress = () => {}) {
  if (!initP) initP = boot(onProgress);
  return initP;
}
async function boot(progress) {
  feed = new Mt5Feed(WS_URL);
  feed.on('status', (s) => setSource({ state: s.state, broker: s.broker || source.broker }));
  progress({ text: 'Connecting to MetaTrader 5…', hint: '' });
  await feed.start(3000);
  for (;;) {
    if (feed.state !== 'online') {
      progress(feed.state === 'no-ea'
        ? { text: 'Waiting for the TVBridge EA…', hint: 'The bridge server is running. Attach TVBridge to a chart in MT5 and allow 127.0.0.1 under Tools → Options → Expert Advisors → Allow WebRequest.' }
        : { text: 'Waiting for the MT5 bridge…', hint: `No bridge server at ${WS_URL}. Start it with: cd server && npm start` });
      await feed.waitOnline(5000);
      continue;
    }
    try {
      progress({ text: 'Loading symbols from MetaTrader 5…', hint: '' });
      const list = await feed.symbols();
      if (list.length) { registerSymbols(list); break; }
      progress({ text: 'MetaTrader 5 returned no symbols', hint: 'Check that the terminal is logged in to a trading account.' });
    } catch (e) {
      progress({ text: 'Could not load the symbol list', hint: e.message || String(e) });
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  feed.on('tick', (s, prev, price) => tickListeners.forEach((fn) => fn(s, prev, price)));
  feed.on('data', (s, tf, kind, info) => dataListeners.forEach((fn) => fn(s, tf, kind, info)));
  setSource({ state: feed.state, broker: feed.broker });
  return source;
}

// ---- bars and quotes
export const getBars = (symbol, tfk) => feed.getBars(symbol, tfk);
export const getVersion = (symbol) => feed.getVersion(symbol);
export const getQuote = (symbol) => feed.getQuote(symbol);
export function onTick(fn) { tickListeners.add(fn); return () => tickListeners.delete(fn); }
// fn(symbol, tf, kind, info): kind = load | loading-more | history | error
export function onData(fn) { dataListeners.add(fn); return () => dataListeners.delete(fn); }

// Load state of one series: { loaded, loading, loadingMore, done, error }
export const seriesInfo = (symbol, tfk) => feed.info(symbol, tfk);
// Resolves once the series has its first page of bars.
export const whenLoaded = (symbol, tfk) => feed.whenLoaded(symbol, tfk);
// Keep a series loaded and streaming while in use; returns release().
export const retain = (symbol, tfk) => feed.retain(symbol, tfk);
// Prepend one page of older bars. Resolves with the number of bars added.
export const loadMore = (symbol, tfk) => feed.loadMore(symbol, tfk);
// Symbols whose live quotes the UI shows (watchlist, alerts, open charts).
export function setWatchSymbols(list) { feed?.setWatch(list.filter((s) => SYM[s])); }
