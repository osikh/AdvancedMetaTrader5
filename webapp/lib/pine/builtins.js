// Built-in indicators, written as Pine Script v6 and executed by PineTS like any user script.
// Input titles are part of the saved-state contract (indicator inputs are stored by title).

const S = (s) => s.trim() + '\n';

export const BUILTIN_SCRIPTS = [
  {
    id: 'builtin:sma', name: 'Moving Average', short: 'MA', desc: 'Simple average of the last N values', source: S(`
//@version=6
indicator("Moving Average", shorttitle="MA", overlay=true)
len = input.int(20, "Length", minval=1)
src = input.source(close, "Source")
off = input.int(0, "Offset", minval=-500, maxval=500)
plot(ta.sma(src, len), "MA", color=#2962FF, linewidth=1, offset=off)
`) },
  {
    id: 'builtin:ema', name: 'Moving Average Exponential', short: 'EMA', desc: 'Weights recent values more heavily', source: S(`
//@version=6
indicator("Moving Average Exponential", shorttitle="EMA", overlay=true)
len = input.int(50, "Length", minval=1)
src = input.source(close, "Source")
off = input.int(0, "Offset", minval=-500, maxval=500)
plot(ta.ema(src, len), "EMA", color=#FF9800, linewidth=1, offset=off)
`) },
  {
    id: 'builtin:bb', name: 'Bollinger Bands', short: 'BB', desc: 'Moving average with standard-deviation envelopes', source: S(`
//@version=6
indicator("Bollinger Bands", shorttitle="BB", overlay=true)
len = input.int(20, "Length", minval=1)
src = input.source(close, "Source")
mult = input.float(2.0, "StdDev", minval=0.001, maxval=50, step=0.1)
basis = ta.sma(src, len)
dev = mult * ta.stdev(src, len)
plot(basis, "Basis", color=#2962FF)
p1 = plot(basis + dev, "Upper", color=#F23645)
p2 = plot(basis - dev, "Lower", color=#089981)
fill(p1, p2, color=color.rgb(33, 150, 243, 95), title="Background")
`) },
  {
    id: 'builtin:vwap', name: 'VWAP', short: 'VWAP', desc: 'Volume-weighted average price, resets each session', source: S(`
//@version=6
indicator("VWAP", shorttitle="VWAP", overlay=true)
src = input.source(hlc3, "Source")
plot(ta.vwap(src), "VWAP", color=#E040FB, linewidth=1)
`) },
  {
    id: 'builtin:vol', name: 'Volume', short: 'Vol', desc: 'Bar volume with moving average', source: S(`
//@version=6
indicator("Volume", shorttitle="Vol", overlay=true, scale=scale.none, format=format.volume)
maLen = input.int(20, "MA Length", minval=1)
upCol = input.color(color.new(#26A69A, 50), "Growing")
dnCol = input.color(color.new(#EF5350, 50), "Falling")
plot(volume, "Volume", close >= open ? upCol : dnCol, style=plot.style_columns)
plot(ta.sma(volume, maLen), "Volume MA", color=#2962FF)
`) },
  {
    id: 'builtin:rsi', name: 'Relative Strength Index', short: 'RSI', desc: 'Momentum oscillator, 0–100', source: S(`
//@version=6
indicator("Relative Strength Index", shorttitle="RSI", precision=2)
len = input.int(14, "Length", minval=1)
src = input.source(close, "Source")
r = ta.rsi(src, len)
plot(r, "RSI", color=#7E57C2)
up = hline(70, "Upper Band", color=#787B86, linestyle=hline.style_dashed)
hline(50, "Middle Band", color=color.new(#787B86, 50))
lo = hline(30, "Lower Band", color=#787B86, linestyle=hline.style_dashed)
fill(up, lo, color=color.rgb(126, 87, 194, 90), title="Background")
`) },
  {
    id: 'builtin:macd', name: 'MACD', short: 'MACD', desc: 'Trend-following momentum', source: S(`
//@version=6
indicator("MACD", shorttitle="MACD", precision=4)
fast = input.int(12, "Fast Length", minval=1)
slow = input.int(26, "Slow Length", minval=1)
sig = input.int(9, "Signal Smoothing", minval=1, maxval=50)
src = input.source(close, "Source")
[m, s, h] = ta.macd(src, fast, slow, sig)
hline(0, "Zero Line", color=color.new(#787B86, 50))
plot(h, "Histogram", style=plot.style_columns, color=h >= 0 ? (h[1] < h ? #26A69A : #B2DFDB) : (h[1] < h ? #FFCDD2 : #FF5252))
plot(m, "MACD", color=#2962FF)
plot(s, "Signal", color=#FF6D00)
`) },
  {
    id: 'builtin:stoch', name: 'Stochastic', short: 'Stoch', desc: 'Close relative to the recent range', source: S(`
//@version=6
indicator("Stochastic", shorttitle="Stoch", precision=2)
kLen = input.int(14, "%K Length", minval=1)
kSmooth = input.int(3, "%K Smoothing", minval=1)
dLen = input.int(3, "%D Smoothing", minval=1)
k = ta.sma(ta.stoch(close, high, low, kLen), kSmooth)
d = ta.sma(k, dLen)
plot(k, "%K", color=#2962FF)
plot(d, "%D", color=#FF6D00)
h0 = hline(80, "Upper Band", color=#787B86, linestyle=hline.style_dashed)
hline(50, "Middle Band", color=color.new(#787B86, 50))
h1 = hline(20, "Lower Band", color=#787B86, linestyle=hline.style_dashed)
fill(h0, h1, color=color.rgb(33, 150, 243, 90), title="Background")
`) },
  {
    id: 'builtin:atr', name: 'Average True Range', short: 'ATR', desc: 'Average bar range (volatility)', source: S(`
//@version=6
indicator("Average True Range", shorttitle="ATR", precision=4)
len = input.int(14, "Length", minval=1)
plot(ta.atr(len), "ATR", color=#F23645)
`) },
];

export const BUILTIN = Object.fromEntries(BUILTIN_SCRIPTS.map((s) => [s.id, { ...s, builtin: true }]));

// Saved charts from before PineTS stored { type, params }. Map them onto the built-in scripts.
export const LEGACY_MAP = {
  sma: { script: 'builtin:sma', inputs: (p) => ({ Length: p.length }) },
  ema: { script: 'builtin:ema', inputs: (p) => ({ Length: p.length }) },
  bb: { script: 'builtin:bb', inputs: (p) => ({ Length: p.length, StdDev: p.mult }) },
  vwap: { script: 'builtin:vwap', inputs: () => ({}) },
  vol: { script: 'builtin:vol', inputs: (p) => ({ 'MA Length': p.ma }) },
  rsi: { script: 'builtin:rsi', inputs: (p) => ({ Length: p.length }) },
  macd: { script: 'builtin:macd', inputs: (p) => ({ 'Fast Length': p.fast, 'Slow Length': p.slow, 'Signal Smoothing': p.signal }) },
  stoch: { script: 'builtin:stoch', inputs: (p) => ({ '%K Length': p.k, '%K Smoothing': p.smooth, '%D Smoothing': p.d }) },
  atr: { script: 'builtin:atr', inputs: (p) => ({ Length: p.length }) },
};
