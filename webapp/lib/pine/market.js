// PineTS-compatible market data model.
//
// The chart keeps its compact bar shape { t, o, h, l, c, v } (t in Unix seconds) because the
// renderer reads millions of fields per frame. Everything that crosses into PineTS goes through
// this module, which speaks PineTS's own vocabulary:
//   - Kline        { openTime, closeTime, open, high, low, close, volume } (epoch ms, PineTS `Kline`)
//   - ISymbolInfo  syminfo.* fields (mintick, pricescale, timezone, session, type, ...)
//   - timeframes   Pine strings ("1", "60", "240", "D", "W", "M") <-> chart keys ("1m", "1h", ...)
// No `pinets` import here, so the main thread can use it without pulling in the runtime.
import { SYM, TF, TFS, barEnd } from '../data';

// Chart timeframe key -> canonical Pine timeframe string.
export const PINE_TF = {
  '1m': '1', '3m': '3', '5m': '5', '15m': '15', '30m': '30', '45m': '45',
  '1h': '60', '2h': '120', '3h': '180', '4h': '240', D: 'D', W: 'W', M: 'M',
};
export const TF_FROM_PINE = Object.fromEntries(Object.entries(PINE_TF).map(([k, v]) => [v, k]));
TFS.forEach((t) => { if (!PINE_TF[t.k]) throw new Error(`Timeframe ${t.k} has no Pine equivalent`); });

export const seriesKey = (symbol, tfk) => `${symbol}|${tfk}`;
export const parseSeriesKey = (key) => { const i = key.lastIndexOf('|'); return { symbol: key.slice(0, i), tf: key.slice(i + 1) }; };

// "OANDA:XAUUSD", "XAUUSD", or a PineTS-encoded ticker (with modifiers) -> chart symbol, or null.
export function resolveSymbol(tickerId) {
  if (!tickerId) return null;
  let s = String(tickerId);
  if (s.startsWith('={')) { try { const o = JSON.parse(s.slice(1)); s = o.symbol || o.tickerid || s; } catch {} }
  s = s.split(':').pop().trim();
  if (SYM[s]) return s;                       // exact (MT5 names can be mixed case: "AAPL.us")
  const up = s.toUpperCase();
  if (SYM[up]) return up;
  for (const k in SYM) if (k.toUpperCase() === up) return k;
  return null;
}

export const tickerIdOf = (symbol) => `${SYM[symbol].ex}:${symbol}`;

const TYPE_OF = { Metals: 'commodity', Energy: 'commodity', Commodities: 'commodity', Indices: 'index', Forex: 'forex', Crypto: 'crypto', Stocks: 'stock', Futures: 'futures', Bonds: 'bond' };

// PineTS ISymbolInfo for one of our symbols (drives syminfo.* inside scripts).
export function symbolInfo(symbol) {
  const sym = SYM[symbol];
  const mintick = sym.tick || Math.pow(10, -sym.dp);
  const futures = symbol.endsWith('1!');
  const quote = sym.quote || (sym.cat === 'Forex' || sym.cat === 'Metals' ? symbol.slice(3, 6) || 'USD' : 'USD');
  const base = sym.base != null ? (sym.cat === 'Forex' || sym.cat === 'Crypto' || sym.cat === 'Metals' ? sym.base : '') : sym.cat === 'Forex' ? symbol.slice(0, 3) : '';
  return {
    current_contract: futures ? symbol : '', description: sym.n, isin: '', main_tickerid: tickerIdOf(symbol),
    prefix: sym.ex, root: futures ? symbol.replace('1!', '') : symbol, ticker: symbol, tickerid: tickerIdOf(symbol),
    type: futures ? 'futures' : TYPE_OF[sym.cat] || 'cfd', basecurrency: base,
    country: '', currency: quote, timezone: sym.tz || 'UTC', employees: 0, industry: '', sector: '',
    shareholders: 0, shares_outstanding_float: 0, shares_outstanding_total: 0, expiration_date: 0,
    session: sym.crypto ? '24x7' : '24x5', volumetype: 'base', mincontract: 1, minmove: 1, mintick,
    pointvalue: 1, pricescale: Math.round(1 / mintick),
    recommendations_buy: 0, recommendations_buy_strong: 0, recommendations_date: 0, recommendations_hold: 0,
    recommendations_sell: 0, recommendations_sell_strong: 0, recommendations_total: 0, target_price_average: 0,
    target_price_date: 0, target_price_estimates: 0, target_price_high: 0, target_price_low: 0, target_price_median: 0,
  };
}

// One chart bar -> PineTS Kline. closeTime follows the PineTS convention (session close / next bar open).
export function toKline(bar, tfk, sym) {
  return {
    openTime: bar.t * 1000, closeTime: barEnd(bar, tfk, sym) * 1000,
    open: bar.o, high: bar.h, low: bar.l, close: bar.c, volume: bar.v,
    quoteAssetVolume: 0, numberOfTrades: 0, takerBuyBaseAssetVolume: 0, takerBuyQuoteAssetVolume: 0, ignore: 0,
  };
}

// Columnar copy of bars [from, to) for transfer to the worker (typed arrays are transferable).
export function packBars(bars, tfk, symbol, from = 0, to = bars.length) {
  const sym = SYM[symbol]; const n = Math.max(0, to - from);
  const cols = { t: new Float64Array(n), ct: new Float64Array(n), o: new Float64Array(n), h: new Float64Array(n), l: new Float64Array(n), c: new Float64Array(n), v: new Float64Array(n) };
  for (let k = 0; k < n; k++) {
    const b = bars[from + k];
    cols.t[k] = b.t * 1000; cols.ct[k] = barEnd(b, tfk, sym) * 1000;
    cols.o[k] = b.o; cols.h[k] = b.h; cols.l[k] = b.l; cols.c[k] = b.c; cols.v[k] = b.v;
  }
  return cols;
}

export const TF_SECONDS = Object.fromEntries(TFS.map((t) => [t.k, t.s]));
export { TF };
