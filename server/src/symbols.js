// Turns raw MT5 symbol records into the web app's symbol shape.

const FIAT = new Set(['USD', 'EUR', 'GBP', 'JPY', 'CHF', 'AUD', 'NZD', 'CAD', 'SEK', 'NOK', 'DKK', 'PLN', 'HUF', 'CZK', 'TRY', 'ZAR',
  'MXN', 'SGD', 'HKD', 'CNH', 'CNY', 'RUB', 'ILS', 'THB', 'INR', 'KRW', 'BRL', 'CLP', 'COP', 'TWD', 'IDR', 'PHP', 'MYR', 'AED', 'SAR', 'KWD']);
const CRYPTO_BASES = 'BTC|XBT|ETH|LTC|XRP|BCH|ADA|DOT|SOL|DOGE|BNB|AVAX|LINK|MATIC|POL|XLM|UNI|TRX|SHIB|TON|ATOM|ALGO|NEAR|APT|ARB|OP|PEPE|SUI|XMR|ETC|FIL|AAVE|EOS|XTZ|DASH|ZEC';
// a crypto *pair* (BTCUSD, ETHUSDT, SOLEUR...), not any name that happens to start with "OP" or "DOT"
const CRYPTO_PAIR = new RegExp(`^(${CRYPTO_BASES})(USDT?|USDC|EUR|GBP|JPY|AUD|BTC|ETH)?$`);
const METAL_NAME = /^(XAU|XAG|XPT|XPD)[A-Z]{3}$|^(GOLD|SILVER|PLATINUM|PALLADIUM|COPPER|ALUMINIUM|ALUMINUM|NICKEL|ZINC|LEAD)$/;
const ENERGY_NAME = /^(WTI|BRENT|UKOIL|USOIL|XTIUSD|XBRUSD|XNGUSD|NGAS|NATGAS|GASOIL|HEATOIL)$/;
const CALC = { FOREX: 0, FUTURES: 1, CFDINDEX: 3, FOREX_NOLEV: 5, EXCH_STOCKS: 32, EXCH_FUTURES: 33, EXCH_FORTS: 34, EXCH_BONDS: 35, EXCH_STOCKS_MOEX: 36, EXCH_BONDS_MOEX: 37 };

// The broker's folder (SYMBOL_PATH, e.g. "Nasdaq\Stock\DXYZ") is the most reliable hint, so it decides first;
// calculation mode and the symbol name are only used when the folders say nothing.
export function classify(r) {
  const name = String(r.name || '').toUpperCase().replace(/^[#._]+/, '').replace(/[._-][A-Z0-9]{1,4}$/, '');
  const folders = String(r.path || '').split(/[\\/]/).slice(0, -1).map((f) => f.toLowerCase());
  const has = (re) => folders.some((f) => re.test(f));
  const base = String(r.base || '').toUpperCase(), quote = String(r.quote || '').toUpperCase();

  if (has(/crypto|bitcoin|coins?\b|digital/)) return 'Crypto';
  if (has(/stock|share|equit|etf|warrant|adr|nasdaq|nyse|amex|lse|xetra|euronext/)) return 'Stocks';
  if (has(/metal|gold|silver|precious/)) return 'Metals';
  if (has(/energ|oil|gas\b/)) return 'Energy';
  if (has(/indic|index|indexes|indices|cash/)) return 'Indices';
  if (has(/commod|agri|soft|grain/)) return 'Commodities';
  if (has(/futur/)) return 'Futures';
  if (has(/bond|treasur/)) return 'Bonds';
  if (has(/forex|^fx|currenc|major|minor|exotic/)) return 'Forex';

  if (r.calc === CALC.EXCH_STOCKS || r.calc === CALC.EXCH_STOCKS_MOEX) return 'Stocks';
  if (r.calc === CALC.CFDINDEX) return 'Indices';
  if (r.calc === CALC.EXCH_BONDS || r.calc === CALC.EXCH_BONDS_MOEX) return 'Bonds';
  if (r.calc === CALC.FUTURES || r.calc === CALC.EXCH_FUTURES || r.calc === CALC.EXCH_FORTS) return 'Futures';

  if (METAL_NAME.test(name)) return 'Metals';
  if (ENERGY_NAME.test(name)) return 'Energy';
  if (CRYPTO_PAIR.test(name)) return 'Crypto';
  if ((r.calc === CALC.FOREX || r.calc === CALC.FOREX_NOLEV) && FIAT.has(base) && FIAT.has(quote)) return 'Forex';
  if (/^[A-Z]{6}$/.test(name) && FIAT.has(name.slice(0, 3)) && FIAT.has(name.slice(3, 6))) return 'Forex';
  if (/\bindex\b/i.test(String(r.desc || ''))) return 'Indices';
  return 'CFD';
}

const COLORS = { Forex: '#2962ff', Crypto: '#f7931a', Metals: '#f0b90b', Energy: '#d1d4dc', Indices: '#089981', Stocks: '#9c27b0', Futures: '#00bcd4', Commodities: '#8bc34a', Bonds: '#787b86', CFD: '#787b86' };
const cleanId = (s) => String(s || '').replace(/[^A-Za-z0-9_]/g, '').slice(0, 20);

export function toAppSymbol(r, broker) {
  const cat = classify(r);
  const point = Number(r.point) || Math.pow(10, -(r.digits || 0));
  const ex = cleanId(r.exchange) || cleanId(broker) || 'MT5';
  return {
    s: r.name,
    n: r.desc || r.name,
    ex,
    cat,
    dp: Number(r.digits) || 0,
    tick: Number(r.tick) || point,
    spread: (Number(r.spread) || 0) * point,
    base: r.base || '',
    quote: r.quote || '',
    path: r.path || '',
    visible: !!r.visible,
    tradable: r.trade !== 0,
    c: COLORS[cat],
    crypto: cat === 'Crypto',
    tz: 'UTC',
  };
}
