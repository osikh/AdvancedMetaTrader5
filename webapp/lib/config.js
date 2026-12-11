export const DEFAULT_SETTINGS = {
  bg: '#000000', text: '#b2b5be', fontSize: 11, border: '#2a2e39',
  gridV: true, gridH: true, gridColor: '#16191f', gridStyle: 'solid',
  crossColor: '#9598a1', crossStyle: 'dashed', crossWidth: 1, crossLabelBg: '#363a45',
  upBody: '#ffffff', downBody: '#f23645', upBorder: '#ffffff', downBorder: '#f23645', upWick: '#ffffff', downWick: '#f23645',
  showBody: true, showBorder: true, showWick: true,
  lineColor: '#2962ff', lineWidth: 2,
  priceLine: true, priceLineMode: 'candle', priceLineColor: '#2962ff', priceLineStyle: 'dotted', priceLineWidth: 1,
  bidAsk: true, bidColor: '#f23645', askColor: '#2962ff', bidAskStyle: 'dotted',
  countdown: true, watermark: true, prevClose: false, prevCloseColor: '#787b86',
};

export const CHART_TYPES = [
  { k: 'bars', label: 'Bars' }, { k: 'candles', label: 'Candles' }, { k: 'hollow', label: 'Hollow candles' },
  { k: 'ha', label: 'Heikin Ashi' }, { k: 'line', label: 'Line' }, { k: 'area', label: 'Area' },
];

export const TOOLS = {
  cross: { name: 'Cross', kind: 'cursor' }, dot: { name: 'Dot', kind: 'cursor' }, arrow: { name: 'Arrow', kind: 'cursor' },
  trend: { name: 'Trend line', pts: 2, color: '#2962ff' }, ray: { name: 'Ray', pts: 2, color: '#2962ff' },
  extended: { name: 'Extended line', pts: 2, color: '#2962ff' }, arrowline: { name: 'Arrow', pts: 2, color: '#2962ff' },
  hline: { name: 'Horizontal line', pts: 1, color: '#2962ff' }, hray: { name: 'Horizontal ray', pts: 1, color: '#2962ff' },
  vline: { name: 'Vertical line', pts: 1, color: '#2962ff' }, crossline: { name: 'Cross line', pts: 1, color: '#2962ff' },
  fib: { name: 'Fib retracement', pts: 2, color: '#787b86' },
  rect: { name: 'Rectangle', pts: 2, color: '#787b86' }, ellipse: { name: 'Ellipse', pts: 2, color: '#9c27b0' },
  brush: { name: 'Brush', pts: 'free', color: '#ff9800' }, text: { name: 'Text', pts: 1, color: '#ffffff' },
  measure: { name: 'Measure', pts: 2, color: '#2962ff' },
  long: { name: 'Long position', pts: 'position', color: '#089981' }, short: { name: 'Short position', pts: 'position', color: '#f23645' },
};
export const TOOL_GROUPS = [
  { id: 'cursor', tools: ['cross', 'dot', 'arrow'] },
  { id: 'lines', tools: ['trend', 'ray', 'extended', 'arrowline', 'hline', 'hray', 'vline', 'crossline'] },
  { id: 'fib', tools: ['fib'] },
  { id: 'shapes', tools: ['rect', 'ellipse', 'brush'] },
  { id: 'text', tools: ['text'] },
  { id: 'position', tools: ['long', 'short'] },
  { id: 'measure', tools: ['measure'] },
];
export const FIB_LEVELS = [
  { v: 0, c: '#787b86' }, { v: 0.236, c: '#f23645' }, { v: 0.382, c: '#ff9800' }, { v: 0.5, c: '#4caf50' },
  { v: 0.618, c: '#089981' }, { v: 0.786, c: '#00bcd4' }, { v: 1, c: '#787b86' },
];
export const SWATCHES = ['#ffffff', '#787b86', '#f23645', '#ff9800', '#ffeb3b', '#4caf50', '#089981', '#00bcd4', '#2962ff', '#9c27b0', '#e91e63'];

export const RANGES = [
  { k: '1D', sec: 86400, tf: '1m' }, { k: '5D', sec: 5 * 86400, tf: '5m' }, { k: '1M', sec: 30 * 86400, tf: '30m' },
  { k: '3M', sec: 91 * 86400, tf: '1h' }, { k: '6M', sec: 182 * 86400, tf: '2h' }, { k: 'YTD', sec: 'ytd', tf: 'D' },
  { k: '1Y', sec: 365 * 86400, tf: 'D' }, { k: '5Y', sec: 5 * 365 * 86400, tf: 'W' }, { k: 'All', sec: null, tf: 'W' },
];

export function rgba(hex, a) {
  let h = (hex || '#000').replace('#', '');
  if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h.slice(0, 6), 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}
export function contrast(hex) {
  let h = (hex || '#000').replace('#', ''); if (h.length === 3) h = h.split('').map((c) => c + c).join('');
  const n = parseInt(h, 16); const l = (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
  return l > 0.6 ? '#131722' : '#ffffff';
}
export function dashOf(style) { return style === 'dashed' ? [6, 4] : style === 'dotted' ? [1.5, 3] : []; }
export const uid = () => Math.random().toString(36).slice(2, 10);
