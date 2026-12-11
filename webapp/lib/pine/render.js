// Canvas renderer for PineTS results (see engine.js for the state shape).
//
// Geometry passed in as G:
//   ctx, xOf(chartIdx), yOf(value), pane { top, h }, plotW, bs (bar spacing px), from, to (visible chart idx),
//   base (chart index of script bar 0), bars (chart bars, for abovebar/belowbar), timeIdx(ms) -> chart idx,
//   main (true when drawing in the price pane), font (CSS font family)
import { fmtPrice, fmtVol } from '../format';

const DEF_COLOR = '#2962FF';
const SIZE_PX = { tiny: 7, small: 10, normal: 14, large: 20, huge: 28, auto: 10 };
const FONT_PX = { tiny: 9, small: 10, normal: 12, large: 15, huge: 19, auto: 11 };
const dash = (st) => { const s = String(st || ''); return s.includes('dash') ? [6, 4] : s.includes('dot') ? [1.5, 3] : []; };

// ------------------------------------------------------------------ helpers
export function plotStyle(ind, key) { return ind.styles?.[key] || {}; }
// display= arrives as concatenated flags ("all", "none", "pane", "data_window", "panedata_window", ...)
const shownIn = (p, where) => { const d = p.opts.display; return d == null || d === '' || d.includes('all') || d.includes(where); };
export function isVisiblePlot(ind, p) {
  return plotStyle(ind, p.key).visible !== false && shownIn(p, 'pane');
}
function colorFn(state, ser, p, st) {
  if (st.color) return () => st.color;
  const def = p.opts.color === undefined ? DEF_COLOR : p.opts.color || null;
  const pal = state.palette; const c = ser?.c;
  return (si) => { const k = c ? c[si] : -1; return k >= 0 ? pal[k] : def; };
}
const lw = (p, st) => Math.max(1, st.linewidth || p.opts.linewidth || 1);
function siRange(state, G, offset = 0) {
  const a = Math.max(0, G.from - G.base - offset - 1), b = Math.min(state.n - 1, G.to - G.base - offset + 1);
  return [a, b];
}
function hlineValue(state, key) {
  const v = state.series[key]?.v; if (!v) return NaN;
  for (let i = state.n - 1; i >= 0; i--) if (!isNaN(v[i])) return v[i];
  return NaN;
}

// Plots that belong to the target pane: an overlay script draws everything in the price pane;
// a pane script draws in its own pane except plots with force_overlay.
function plotsFor(state, ind, main) {
  const overlay = !!state.meta?.overlay;
  return state.plots.filter((p) => (overlay ? main : main ? !!p.opts.force_overlay : !p.opts.force_overlay));
}

// ------------------------------------------------------------------ value range (autoscale)
export function valueRange(state, ind, G, main) {
  let mn = Infinity, mx = -Infinity;
  if (state.status !== 'ready' || ind.hidden) return null;
  const add = (v) => { if (v < mn) mn = v; if (v > mx) mx = v; };
  for (const p of plotsFor(state, ind, main)) {
    if (!isVisiblePlot(ind, p)) continue;
    const ser = state.series[p.key]; if (!ser) continue;
    const off = p.opts.offset || 0;
    const [a, b] = siRange(state, G, off);
    if (p.kind === 'line') {
      const v = ser.v; for (let i = a; i <= b; i++) if (!isNaN(v[i])) add(v[i]);
      const st = p.opts.style; if (st === 'histogram' || st === 'columns' || st === 'area' || st === 'areabr') add(p.opts.histbase ?? 0);
    } else if (p.kind === 'candle' || p.kind === 'bar') {
      for (let i = a; i <= b; i++) { if (!isNaN(ser.v4[1][i])) add(ser.v4[1][i]); if (!isNaN(ser.v4[2][i])) add(ser.v4[2][i]); }
    } else if (p.kind === 'hline' && !main) {
      const v = hlineValue(state, p.key); if (!isNaN(v)) add(v);
    } else if ((p.kind === 'shape' || p.kind === 'char') && String(p.opts.location || '').toLowerCase() === 'absolute') {
      const v = ser.v; for (let i = a; i <= b; i++) if (!isNaN(v[i])) add(v[i]);
    }
  }
  return mn === Infinity ? null : [mn, mx];
}

// ------------------------------------------------------------------ main entry
export function drawPine(state, ind, G) {
  if (state.status !== 'ready' || ind.hidden) return;
  const { ctx } = G;
  const list = plotsFor(state, ind, G.main);
  const byKey = Object.fromEntries(state.plots.map((p) => [p.key, p]));
  ctx.save();
  // TradingView draws backgrounds first, then fills, then plots, then shapes
  for (const p of list) if (p.kind === 'bg' && isVisiblePlot(ind, p)) drawBg(state, ind, p, G);
  for (const p of list) if (p.kind === 'fill' && isVisiblePlot(ind, p)) drawFill(state, ind, p, byKey, G);
  for (const p of list) if (p.kind === 'hline' && isVisiblePlot(ind, p)) drawHline(state, ind, p, G);
  for (const p of list) {
    if (!isVisiblePlot(ind, p)) continue;
    if (p.kind === 'line') drawLinePlot(state, ind, p, G);
    else if (p.kind === 'candle' || p.kind === 'bar') drawCandlePlot(state, ind, p, G);
  }
  for (const p of list) {
    if (!isVisiblePlot(ind, p)) continue;
    if (p.kind === 'shape' || p.kind === 'char') drawShapes(state, ind, p, G);
    else if (p.kind === 'arrow') drawArrows(state, ind, p, G);
  }
  drawDrawings(state, ind, G);
  if (state.strategy && G.main) drawTrades(state, G); // trades are prices: always on the price pane
  ctx.restore();
}

// strategy(): entry / exit markers joined by a dashed line (green = winning trade, red = losing)
function drawTrades(state, G) {
  const { ctx, xOf, yOf } = G; const S = state.strategy;
  const lo = G.from - 2, hi = G.to + 2;
  ctx.font = '10px sans-serif'; ctx.textAlign = 'center';
  const marker = (time, price, long, label, isExit) => {
    const ci = G.timeIdx(time); if (ci < lo || ci > hi) return;
    const x = xOf(ci), y = yOf(price); const s = 5;
    const col = isExit ? '#9C27B0' : long ? '#2962FF' : '#F23645';
    const up = isExit ? !long : long; // arrow points the way the order trades
    ctx.fillStyle = col; ctx.beginPath();
    if (up) { ctx.moveTo(x, y + 2); ctx.lineTo(x - s, y + 2 + s * 1.6); ctx.lineTo(x + s, y + 2 + s * 1.6); }
    else { ctx.moveTo(x, y - 2); ctx.lineTo(x - s, y - 2 - s * 1.6); ctx.lineTo(x + s, y - 2 - s * 1.6); }
    ctx.fill();
    if (label && G.bs > 3) { ctx.textBaseline = up ? 'top' : 'bottom'; ctx.fillText(label, x, up ? y + 4 + s * 1.6 : y - 4 - s * 1.6); }
  };
  for (const t of S.closed) {
    const a = G.timeIdx(t.time), b = G.timeIdx(t.exitTime); if (b < lo || a > hi) continue;
    ctx.strokeStyle = t.profit >= 0 ? 'rgba(8,153,129,.7)' : 'rgba(242,54,69,.7)'; ctx.lineWidth = 1; ctx.setLineDash([3, 3]);
    ctx.beginPath(); ctx.moveTo(xOf(a), yOf(t.price)); ctx.lineTo(xOf(b), yOf(t.exitPrice)); ctx.stroke(); ctx.setLineDash([]);
    marker(t.time, t.price, t.size > 0, t.id, false);
    marker(t.exitTime, t.exitPrice, t.size > 0, t.exitId && t.exitId !== t.id ? '' : 'Close', true);
  }
  for (const t of S.open) marker(t.time, t.price, t.size > 0, t.id, false);
}

// ------------------------------------------------------------------ plot styles
function drawLinePlot(state, ind, p, G) {
  const { ctx, xOf, yOf } = G; const ser = state.series[p.key]; if (!ser) return;
  const st = plotStyle(ind, p.key); const colorAt = colorFn(state, ser, p, st);
  const style = p.opts.style || 'line'; const off = p.opts.offset || 0; const w = lw(p, st);
  const v = ser.v; const [a, b] = siRange(state, G, off);
  const X = (si) => xOf(G.base + si + off);
  const base = p.opts.histbase ?? 0;

  if (style === 'histogram' || style === 'columns') {
    const y0 = yOf(base); const paths = new Map();
    const bw = style === 'columns' ? Math.max(1, Math.round(G.bs * 0.72)) : Math.max(1, Math.min(w, G.bs));
    for (let i = a; i <= b; i++) {
      if (isNaN(v[i])) continue; const col = colorAt(i); if (!col) continue;
      const y = yOf(v[i]); let path = paths.get(col); if (!path) paths.set(col, (path = new Path2D()));
      path.rect(Math.round(X(i) - bw / 2), Math.min(y, y0), bw, Math.max(1, Math.abs(y - y0)));
    }
    for (const [col, path] of paths) { ctx.fillStyle = col; ctx.fill(path); }
    return;
  }
  if (style === 'circles' || style === 'cross') {
    const r = Math.max(1.5, w + 0.5); const paths = new Map();
    for (let i = a; i <= b; i++) {
      if (isNaN(v[i])) continue; const col = colorAt(i); if (!col) continue;
      const x = X(i), y = yOf(v[i]); let path = paths.get(col); if (!path) paths.set(col, (path = new Path2D()));
      if (style === 'circles') { path.moveTo(x + r, y); path.arc(x, y, r, 0, Math.PI * 2); }
      else { const k = r + 1.5; path.moveTo(x - k, y); path.lineTo(x + k, y); path.moveTo(x, y - k); path.lineTo(x, y + k); }
    }
    for (const [col, path] of paths) { if (style === 'circles') { ctx.fillStyle = col; ctx.fill(path); } else { ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, w * 0.8); ctx.stroke(path); } }
    return;
  }
  const br = style.endsWith('br'); const step = style.startsWith('stepline');
  const area = style === 'area' || style === 'areabr';
  ctx.lineWidth = w; ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.setLineDash([]);
  // group consecutive segments of the same colour into one path; a segment takes the colour of its end bar
  let prev = null, cur = null, path = null, areaPts = [];
  const flush = () => { if (path && cur) { ctx.strokeStyle = cur; ctx.stroke(path); } path = null; };
  const flushArea = () => {
    if (areaPts.length > 1 && areaPts.color) {
      const y0 = yOf(base); ctx.beginPath(); ctx.moveTo(areaPts[0][0], y0);
      for (const [x, y] of areaPts) ctx.lineTo(x, y);
      ctx.lineTo(areaPts[areaPts.length - 1][0], y0); ctx.closePath();
      ctx.globalAlpha = 0.25; ctx.fillStyle = areaPts.color; ctx.fill(); ctx.globalAlpha = 1;
    }
    areaPts = [];
  };
  for (let i = a; i <= b; i++) {
    const val = v[i];
    if (isNaN(val)) { if (br) { flush(); if (area) flushArea(); prev = null; } continue; }
    const x = X(i), y = yOf(val); const col = colorAt(i);
    if (area) { if (col !== areaPts.color && areaPts.length) { const last = areaPts[areaPts.length - 1]; flushArea(); areaPts.push(last); } areaPts.color = col; areaPts.push([x, y]); }
    if (prev && col) {
      if (col !== cur || !path) { flush(); cur = col; path = new Path2D(); path.moveTo(prev[0], prev[1]); }
      if (step) { path.lineTo(x, prev[1]); path.lineTo(x, y); } else path.lineTo(x, y);
      if (style === 'stepline_diamond') { path.moveTo(x, y - 3); path.lineTo(x + 3, y); path.lineTo(x, y + 3); path.lineTo(x - 3, y); path.lineTo(x, y - 3); path.moveTo(x, y); }
    } else if (!col) { flush(); }
    prev = [x, y];
  }
  flush(); if (area) flushArea();
}

function drawCandlePlot(state, ind, p, G) {
  const { ctx, xOf, yOf } = G; const ser = state.series[p.key]; if (!ser) return;
  const st = plotStyle(ind, p.key); const colorAt = colorFn(state, ser, p, st);
  const off = p.opts.offset || 0; const [a, b] = siRange(state, G, off);
  const [O, Hh, L, C] = ser.v4;
  let bw = Math.max(1, Math.round(G.bs * 0.72)); if (bw > 2 && bw % 2 === 0) bw -= 1;
  ctx.lineWidth = 1;
  for (let i = a; i <= b; i++) {
    if (isNaN(O[i]) || isNaN(C[i])) continue; const col = colorAt(i); if (!col) continue;
    const x = Math.round(xOf(G.base + i + off)); const yo = yOf(O[i]), yc = yOf(C[i]), yh = yOf(Hh[i]), yl = yOf(L[i]);
    ctx.strokeStyle = p.opts.wickcolor || col;
    ctx.beginPath(); ctx.moveTo(x + 0.5, yh); ctx.lineTo(x + 0.5, yl); ctx.stroke();
    if (p.kind === 'bar') {
      const tk = Math.max(1, Math.round(G.bs * 0.35)); ctx.strokeStyle = col;
      ctx.beginPath(); ctx.moveTo(x - tk, yo); ctx.lineTo(x + 0.5, yo); ctx.moveTo(x + 0.5, yc); ctx.lineTo(x + 1 + tk, yc); ctx.stroke();
    } else {
      ctx.fillStyle = col; const top = Math.min(yo, yc), h = Math.max(1, Math.abs(yc - yo));
      ctx.fillRect(x - (bw - 1) / 2, top, bw, h);
      if (p.opts.bordercolor && bw > 2) { ctx.strokeStyle = p.opts.bordercolor; ctx.strokeRect(x - (bw - 1) / 2 + 0.5, top + 0.5, bw - 1, h - 1); }
    }
  }
}

function drawHline(state, ind, p, G) {
  const { ctx, yOf } = G; const st = plotStyle(ind, p.key);
  const v = hlineValue(state, p.key); if (isNaN(v)) return;
  const y = Math.round(yOf(v)) + 0.5;
  ctx.strokeStyle = st.color || p.opts.color || '#787B86'; ctx.lineWidth = lw(p, st);
  ctx.setLineDash(dash(p.opts.linestyle)); ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(G.plotW, y); ctx.stroke(); ctx.setLineDash([]);
}

function drawFill(state, ind, p, byKey, G) {
  const { ctx, xOf, yOf } = G; const st = plotStyle(ind, p.key);
  const p1 = byKey[p.opts.plot1], p2 = byKey[p.opts.plot2]; if (!p1 || !p2) return;
  const ser = state.series[p.key]; const colorAt = colorFn(state, ser, p, st);
  if (p1.kind === 'hline' && p2.kind === 'hline') {
    const v1 = hlineValue(state, p1.key), v2 = hlineValue(state, p2.key); const col = colorAt(state.n - 1);
    if (isNaN(v1) || isNaN(v2) || !col) return;
    const y1 = yOf(v1), y2 = yOf(v2); ctx.fillStyle = col; ctx.fillRect(0, Math.min(y1, y2), G.plotW, Math.abs(y2 - y1));
    return;
  }
  const valOf = (q) => { if (q.kind === 'hline') { const c = hlineValue(state, q.key); return () => c; } const v = state.series[q.key]?.v; return (i) => (v ? v[i] : NaN); };
  const A = valOf(p1), B = valOf(p2); const offA = p1.opts.offset || 0, offB = p2.opts.offset || 0;
  const [a, b] = siRange(state, G, Math.min(offA, offB));
  let run = [], runCol = null;
  const flush = () => {
    if (run.length > 1 && runCol) {
      ctx.beginPath(); run.forEach(([x, ya], k) => (k ? ctx.lineTo(x, ya) : ctx.moveTo(x, ya)));
      for (let k = run.length - 1; k >= 0; k--) ctx.lineTo(run[k][0], run[k][2]);
      ctx.closePath(); ctx.fillStyle = runCol; ctx.fill();
    }
    run = [];
  };
  for (let i = a; i <= b; i++) {
    const va = A(i), vb = B(i); const col = colorAt(i);
    if (isNaN(va) || isNaN(vb) || !col) { flush(); runCol = null; continue; }
    const pt = [xOf(G.base + i + offA), yOf(va), yOf(vb)];
    if (col !== runCol && run.length) { const last = run[run.length - 1]; flush(); run.push(last); }
    runCol = col; run.push(pt);
  }
  flush();
}

function drawBg(state, ind, p, G) {
  const { ctx, xOf } = G; const ser = state.series[p.key]; if (!ser) return;
  const colorAt = colorFn(state, ser, p, plotStyle(ind, p.key)); const off = p.opts.offset || 0;
  const [a, b] = siRange(state, G, off); const paths = new Map();
  for (let i = a; i <= b; i++) {
    if (isNaN(ser.v[i])) continue; const col = colorAt(i); if (!col) continue;
    let path = paths.get(col); if (!path) paths.set(col, (path = new Path2D()));
    const x = xOf(G.base + i + off); path.rect(x - G.bs / 2, G.pane.top, G.bs + 0.5, G.pane.h);
  }
  for (const [col, path] of paths) { ctx.fillStyle = col; ctx.fill(path); }
}

// barcolor(): repaint chart candles for bars where the script sets a colour (price pane only)
export function drawBarColors(state, ind, G, chartType) {
  if (state.status !== 'ready' || ind.hidden) return;
  const { ctx, xOf, yOf } = G;
  for (const p of state.plots) {
    if (p.kind !== 'barcolor' || !isVisiblePlot(ind, p)) continue;
    const ser = state.series[p.key]; if (!ser) continue;
    const colorAt = colorFn(state, ser, p, plotStyle(ind, p.key)); const off = p.opts.offset || 0;
    const [a, b] = siRange(state, G, off);
    let bw = Math.max(1, Math.round(G.bs * 0.72)); if (bw > 2 && bw % 2 === 0) bw -= 1;
    for (let i = a; i <= b; i++) {
      if (isNaN(ser.v[i])) continue; const col = colorAt(i); if (!col) continue;
      const ci = G.base + i + off; const bar = G.bars[ci]; if (!bar) continue;
      const x = Math.round(xOf(ci)); const yo = yOf(bar.o), yc = yOf(bar.c), yh = yOf(bar.h), yl = yOf(bar.l);
      ctx.strokeStyle = col; ctx.fillStyle = col; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + 0.5, yh); ctx.lineTo(x + 0.5, yl);
      if (chartType === 'bars') { const tk = Math.max(1, Math.round(G.bs * 0.35)); ctx.moveTo(x - tk, yo); ctx.lineTo(x + 0.5, yo); ctx.moveTo(x + 0.5, yc); ctx.lineTo(x + 1 + tk, yc); ctx.stroke(); continue; }
      ctx.stroke();
      if (chartType === 'line' || chartType === 'area') continue;
      const top = Math.min(yo, yc), h = Math.max(1, Math.abs(yc - yo));
      if (chartType === 'hollow' && bar.c >= bar.o) ctx.strokeRect(x - (bw - 1) / 2 + 0.5, top + 0.5, bw - 1, h - 1);
      else ctx.fillRect(x - (bw - 1) / 2, top, bw, h);
    }
  }
}

// ------------------------------------------------------------------ shapes / chars / arrows
function glyph(ctx, shape, x, y, s, col) {
  const h = s / 2; ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, s / 7);
  ctx.beginPath();
  switch (shape) {
    case 'shape_circle': ctx.arc(x, y, h, 0, Math.PI * 2); ctx.fill(); break;
    case 'shape_square': ctx.fillRect(x - h, y - h, s, s); break;
    case 'shape_diamond': ctx.moveTo(x, y - h); ctx.lineTo(x + h, y); ctx.lineTo(x, y + h); ctx.lineTo(x - h, y); ctx.closePath(); ctx.fill(); break;
    case 'shape_triangle_up': ctx.moveTo(x, y - h); ctx.lineTo(x + h, y + h); ctx.lineTo(x - h, y + h); ctx.closePath(); ctx.fill(); break;
    case 'shape_triangle_down': ctx.moveTo(x, y + h); ctx.lineTo(x + h, y - h); ctx.lineTo(x - h, y - h); ctx.closePath(); ctx.fill(); break;
    case 'shape_arrow_up': ctx.moveTo(x, y - h); ctx.lineTo(x + h, y); ctx.lineTo(x + h / 2.5, y); ctx.lineTo(x + h / 2.5, y + h); ctx.lineTo(x - h / 2.5, y + h); ctx.lineTo(x - h / 2.5, y); ctx.lineTo(x - h, y); ctx.closePath(); ctx.fill(); break;
    case 'shape_arrow_down': ctx.moveTo(x, y + h); ctx.lineTo(x + h, y); ctx.lineTo(x + h / 2.5, y); ctx.lineTo(x + h / 2.5, y - h); ctx.lineTo(x - h / 2.5, y - h); ctx.lineTo(x - h / 2.5, y); ctx.lineTo(x - h, y); ctx.closePath(); ctx.fill(); break;
    case 'shape_flag': ctx.moveTo(x - h, y + h); ctx.lineTo(x - h, y - h); ctx.stroke(); ctx.beginPath(); ctx.moveTo(x - h, y - h); ctx.lineTo(x + h, y - h / 2); ctx.lineTo(x - h, y); ctx.closePath(); ctx.fill(); break;
    case 'shape_cross': ctx.moveTo(x - h, y); ctx.lineTo(x + h, y); ctx.moveTo(x, y - h); ctx.lineTo(x, y + h); ctx.stroke(); break;
    case 'shape_label_up': case 'shape_label_down': {
      const up = shape === 'shape_label_up'; ctx.moveTo(x, up ? y - h : y + h); ctx.lineTo(x + h * 0.6, up ? y - h * 0.4 : y + h * 0.4); ctx.lineTo(x - h * 0.6, up ? y - h * 0.4 : y + h * 0.4); ctx.closePath(); ctx.fill();
      break;
    }
    default: ctx.moveTo(x - h, y - h); ctx.lineTo(x + h, y + h); ctx.moveTo(x + h, y - h); ctx.lineTo(x - h, y + h); ctx.stroke(); // xcross
  }
}

function drawShapes(state, ind, p, G) {
  const { ctx, xOf, yOf } = G; const ser = state.series[p.key]; if (!ser) return;
  const st = plotStyle(ind, p.key); const colorAt = colorFn(state, ser, p, st);
  const off = p.opts.offset || 0; const [a, b] = siRange(state, G, off);
  const s = SIZE_PX[p.opts.size] || SIZE_PX.auto; const gap = 4;
  let loc = String(p.opts.location || (p.kind === 'char' ? 'AboveBar' : 'AboveBar')).toLowerCase();
  if (!G.main && (loc === 'abovebar' || loc === 'belowbar')) loc = loc === 'abovebar' ? 'top' : 'bottom';
  const shape = p.opts.shape || 'shape_xcross'; const text = p.opts.text || ''; const tcol = p.opts.textcolor || null;
  const isLabel = shape === 'shape_label_up' || shape === 'shape_label_down';
  ctx.textAlign = 'center';
  for (let i = a; i <= b; i++) {
    const val = ser.v[i]; if (isNaN(val)) continue;
    const col = colorAt(i); if (!col) continue;
    const ci = G.base + i + off; const x = xOf(ci); const bar = G.bars[ci];
    let y;
    if (loc === 'absolute') y = yOf(val);
    else if (loc === 'top') y = G.pane.top + gap + s / 2;
    else if (loc === 'bottom') y = G.pane.top + G.pane.h - gap - s / 2;
    else if (!bar) continue;
    else y = loc === 'belowbar' ? yOf(bar.l) + gap + s / 2 : yOf(bar.h) - gap - s / 2;
    const below = loc === 'belowbar' || loc === 'bottom';
    if (p.kind === 'char') {
      ctx.font = `${Math.round(s * 1.15)}px sans-serif`; ctx.textBaseline = 'middle'; ctx.fillStyle = col;
      ctx.fillText(p.opts.char || '★', x, y);
    } else if (isLabel && text) {
      const fs = FONT_PX[p.opts.size] || 11; ctx.font = `${fs}px sans-serif`;
      const tw = ctx.measureText(text).width + 10; const th = fs + 8; const up = shape === 'shape_label_up';
      const by = up ? y - s / 2 + 5 : y + s / 2 - 5 - th;
      ctx.fillStyle = col; roundRect(ctx, x - tw / 2, by, tw, th, 3); ctx.fill();
      ctx.beginPath(); if (up) { ctx.moveTo(x, by - 5); ctx.lineTo(x + 5, by); ctx.lineTo(x - 5, by); } else { ctx.moveTo(x, by + th + 5); ctx.lineTo(x + 5, by + th); ctx.lineTo(x - 5, by + th); } ctx.fill();
      ctx.fillStyle = tcol || '#ffffff'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, by + th / 2 + 0.5);
      continue;
    } else glyph(ctx, shape, x, y, s, col);
    if (text) {
      ctx.font = `${FONT_PX[p.opts.size] || 11}px sans-serif`; ctx.fillStyle = tcol || col;
      ctx.textBaseline = below ? 'top' : 'bottom'; ctx.fillText(text, x, below ? y + s / 2 + 2 : y - s / 2 - 2);
    }
  }
}

function drawArrows(state, ind, p, G) {
  const { ctx, xOf, yOf } = G; const ser = state.series[p.key]; if (!ser) return;
  const st = plotStyle(ind, p.key); const off = p.opts.offset || 0; const [a, b] = siRange(state, G, off);
  const minH = p.opts.minheight ?? 5, maxH = p.opts.maxheight ?? 100;
  let mx = 0; for (let i = a; i <= b; i++) if (!isNaN(ser.v[i]) && Math.abs(ser.v[i]) > mx) mx = Math.abs(ser.v[i]);
  if (!mx) return;
  const pal = state.palette; const w = Math.max(3, Math.min(10, G.bs * 0.6));
  for (let i = a; i <= b; i++) {
    const val = ser.v[i]; if (isNaN(val) || val === 0) continue;
    const ci = G.base + i + off; const bar = G.bars[ci]; if (!bar && G.main) continue;
    const up = val > 0; const k = ser.c[i];
    const col = st.color || (k >= 0 ? pal[k] : null) || (up ? p.opts.colorup || '#4CAF50' : p.opts.colordown || '#FF5252'); if (!col) continue;
    const len = minH + (Math.abs(val) / mx) * (maxH - minH);
    const x = xOf(ci); const y0 = G.main ? (up ? yOf(bar.l) + 4 : yOf(bar.h) - 4) : up ? G.pane.top + G.pane.h - 4 : G.pane.top + 4;
    const tip = up ? y0 : y0, end = up ? y0 + len : y0 - len;
    ctx.fillStyle = col; ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, w / 3);
    ctx.beginPath(); ctx.moveTo(x, tip); ctx.lineTo(x + w / 2, tip + (up ? w : -w)); ctx.lineTo(x - w / 2, tip + (up ? w : -w)); ctx.closePath(); ctx.fill();
    ctx.beginPath(); ctx.moveTo(x, tip + (up ? w : -w)); ctx.lineTo(x, end); ctx.stroke();
  }
}

// ------------------------------------------------------------------ drawing objects
function roundRect(ctx, x, y, w, h, r) { ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, r); else ctx.rect(x, y, w, h); }
const colOr = (c, d) => (c === '' || c == null ? d : c);

function drawDrawings(state, ind, G) {
  const dr = state.drawings || {}; const { ctx } = G;
  const overlay = !!state.meta?.overlay;
  const mine = (o) => (overlay ? G.main : G.main ? !!o.force_overlay : !o.force_overlay);
  const X = (x, xloc) => (xloc === 'bt' || xloc === 'bar_time' ? G.timeIdx(x) : G.base + x);
  const px = (x, xloc) => G.xOf(X(x, xloc));
  const ptX = (pt, xloc) => (pt.index != null && xloc !== 'bt' ? G.xOf(G.base + pt.index) : pt.time != null ? G.xOf(G.timeIdx(pt.time)) : G.xOf(G.base + (pt.index || 0)));

  for (const o of dr.linefills || []) {
    if (!mine(o) || !o.line1 || !o.line2) continue; const col = colOr(o.color, null); if (!col) continue;
    const l1 = o.line1, l2 = o.line2;
    ctx.beginPath(); ctx.moveTo(px(l1.x1, l1.xloc), G.yOf(l1.y1)); ctx.lineTo(px(l1.x2, l1.xloc), G.yOf(l1.y2));
    ctx.lineTo(px(l2.x2, l2.xloc), G.yOf(l2.y2)); ctx.lineTo(px(l2.x1, l2.xloc), G.yOf(l2.y1)); ctx.closePath();
    ctx.fillStyle = col; ctx.fill();
  }
  for (const o of dr.boxes || []) {
    if (!mine(o)) continue;
    let x1 = px(o.left, o.xloc), x2 = px(o.right, o.xloc); const y1 = G.yOf(o.top), y2 = G.yOf(o.bottom);
    const ext = String(o.extend || 'none'); if (ext === 'left' || ext === 'l' || ext === 'both' || ext === 'b') x1 = Math.min(x1, x2, 0) - 1; if (ext === 'right' || ext === 'r' || ext === 'both' || ext === 'b') x2 = Math.max(x1, x2, G.plotW) + 1;
    const L = Math.min(x1, x2), T = Math.min(y1, y2), W = Math.abs(x2 - x1), H = Math.abs(y2 - y1);
    const bg = colOr(o.bgcolor, null); if (bg) { ctx.fillStyle = bg; ctx.fillRect(L, T, W, H); }
    const bc = colOr(o.border_color, '#2962FF'); const bw = o.border_width ?? 1;
    if (bw > 0 && bc) { ctx.strokeStyle = bc; ctx.lineWidth = bw; ctx.setLineDash(dash(o.border_style)); ctx.strokeRect(L, T, W, H); ctx.setLineDash([]); }
    if (o.text) {
      const fs = FONT_PX[o.text_size] || 11; ctx.font = `${fs}px sans-serif`; ctx.fillStyle = colOr(o.text_color, '#000000');
      const ha = String(o.text_halign || 'center'), va = String(o.text_valign || 'center');
      ctx.textAlign = ha.includes('left') ? 'left' : ha.includes('right') ? 'right' : 'center';
      ctx.textBaseline = va.includes('top') ? 'top' : va.includes('bottom') ? 'bottom' : 'middle';
      const tx = ctx.textAlign === 'left' ? L + 4 : ctx.textAlign === 'right' ? L + W - 4 : L + W / 2;
      const ty = ctx.textBaseline === 'top' ? T + 3 : ctx.textBaseline === 'bottom' ? T + H - 3 : T + H / 2;
      ctx.save(); ctx.beginPath(); ctx.rect(L, T, W, H); ctx.clip(); multiline(ctx, String(o.text), tx, ty, fs); ctx.restore();
    }
  }
  for (const o of dr.polylines || []) {
    if (!mine(o) || !o.points?.length) continue;
    const pts = o.points.map((pt) => [ptX(pt, o.xloc), G.yOf(pt.price)]);
    ctx.beginPath(); ctx.moveTo(pts[0][0], pts[0][1]);
    if (o.curved && pts.length > 2) { for (let k = 1; k < pts.length - 1; k++) { const mx = (pts[k][0] + pts[k + 1][0]) / 2, my = (pts[k][1] + pts[k + 1][1]) / 2; ctx.quadraticCurveTo(pts[k][0], pts[k][1], mx, my); } ctx.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]); }
    else for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k][0], pts[k][1]);
    if (o.closed) ctx.closePath();
    const fc = colOr(o.fill_color, null); if (fc) { ctx.fillStyle = fc; ctx.fill(); }
    const lc = colOr(o.line_color, '#2962FF'); if (lc && (o.line_width ?? 1) > 0) { ctx.strokeStyle = lc; ctx.lineWidth = o.line_width ?? 1; ctx.setLineDash(dash(o.line_style)); ctx.stroke(); ctx.setLineDash([]); }
  }
  for (const o of dr.lines || []) {
    if (!mine(o)) continue;
    let x1 = px(o.x1, o.xloc), y1 = G.yOf(o.y1), x2 = px(o.x2, o.xloc), y2 = G.yOf(o.y2);
    const ext = String(o.extend || 'none'); const dx = x2 - x1, dy = y2 - y1; const L = Math.hypot(dx, dy) || 1; const far = 1e5;
    const ex2 = ext === 'right' || ext === 'r' || ext === 'both' || ext === 'b', ex1 = ext === 'left' || ext === 'l' || ext === 'both' || ext === 'b';
    const ox1 = x1, oy1 = y1, ox2 = x2, oy2 = y2;
    if (ex2) { x2 = ox2 + (dx / L) * far; y2 = oy2 + (dy / L) * far; }
    if (ex1) { x1 = ox1 - (dx / L) * far; y1 = oy1 - (dy / L) * far; }
    const col = colOr(o.color, '#2962FF'); ctx.strokeStyle = col; ctx.lineWidth = o.width ?? 1; ctx.setLineDash(dash(o.style));
    ctx.beginPath(); ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
    const st = String(o.style || '');
    const head = (hx, hy, ang) => { const s = 6 + (o.width || 1) * 2; ctx.fillStyle = col; ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(hx - s * Math.cos(ang - 0.45), hy - s * Math.sin(ang - 0.45)); ctx.lineTo(hx - s * Math.cos(ang + 0.45), hy - s * Math.sin(ang + 0.45)); ctx.closePath(); ctx.fill(); };
    if (st.includes('arrow_right') || st.includes('arrow_both')) head(ox2, oy2, Math.atan2(oy2 - oy1, ox2 - ox1));
    if (st.includes('arrow_left') || st.includes('arrow_both')) head(ox1, oy1, Math.atan2(oy1 - oy2, ox1 - ox2));
  }
  for (const o of dr.labels || []) {
    if (!mine(o)) continue; drawLabel(ctx, o, G, X);
  }
  for (const o of dr.tables || []) {
    if (!mine(o)) continue; drawTable(ctx, o, G);
  }
}

function multiline(ctx, text, x, y, fs) {
  const lines = text.split('\n'); const lh = fs + 3;
  const base = ctx.textBaseline; let y0 = base === 'middle' ? y - ((lines.length - 1) * lh) / 2 : base === 'bottom' ? y - (lines.length - 1) * lh : y;
  for (const ln of lines) { ctx.fillText(ln, x, y0); y0 += lh; }
}

function drawLabel(ctx, o, G, X) {
  const ci = X(o.x, o.xloc); const x = G.xOf(ci); const bar = G.bars[Math.round(ci)];
  const yloc = String(o.yloc || 'pr');
  let y = G.yOf(o.y);
  if ((yloc === 'ab' || yloc === 'abovebar') && bar) y = G.yOf(bar.h); else if ((yloc === 'bl' || yloc === 'belowbar') && bar) y = G.yOf(bar.l);
  const style = String(o.style || 'style_label_down').replace(/^style_/, '');
  const bg = colOr(o.color, '#2962FF'); const tc = colOr(o.textcolor, style === 'none' ? '#B2B5BE' : '#FFFFFF');
  const fs = FONT_PX[o.size] || 12; const text = String(o.text ?? '');
  ctx.font = `${fs}px sans-serif`;
  const lines = text ? text.split('\n') : []; const tw = lines.length ? Math.max(...lines.map((l) => ctx.measureText(l).width)) : 0;
  const pad = 5; const th = lines.length * (fs + 3) - 3; const bw = tw + pad * 2, bh = Math.max(th + pad * 2, fs + 6);
  const shapes = { circle: 'shape_circle', square: 'shape_square', diamond: 'shape_diamond', triangleup: 'shape_triangle_up', triangledown: 'shape_triangle_down', arrowup: 'shape_arrow_up', arrowdown: 'shape_arrow_down', xcross: 'shape_xcross', cross: 'shape_cross', flag: 'shape_flag' };
  if (shapes[style]) {
    const s = SIZE_PX[o.size] || 10; glyph(ctx, shapes[style], x, y, s, bg);
    if (text) { ctx.fillStyle = tc === '#FFFFFF' ? bg : tc; ctx.textAlign = 'center'; ctx.textBaseline = 'bottom'; multiline(ctx, text, x, y - s / 2 - 2, fs); }
    return;
  }
  if (style === 'none') { ctx.fillStyle = tc; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; multiline(ctx, text, x, y, fs); return; }
  const tri = 6; let bx = x - bw / 2, by;
  const dir = style.includes('label_up') ? 'up' : style.includes('label_down') ? 'down' : style.includes('label_left') ? 'left' : style.includes('label_right') ? 'right' : style.includes('upper_left') ? 'ul' : style.includes('upper_right') ? 'ur' : style.includes('lower_left') ? 'll' : style.includes('lower_right') ? 'lr' : 'center';
  if (dir === 'down') by = y - tri - bh; else if (dir === 'up') by = y + tri; else by = y - bh / 2;
  if (dir === 'left') bx = x + tri; else if (dir === 'right') bx = x - tri - bw;
  if (dir === 'ul') { bx = x; by = y; } else if (dir === 'ur') { bx = x - bw; by = y; } else if (dir === 'll') { bx = x; by = y - bh; } else if (dir === 'lr') { bx = x - bw; by = y - bh; }
  ctx.fillStyle = bg; roundRect(ctx, bx, by, bw, bh, 3); ctx.fill();
  ctx.beginPath();
  if (dir === 'down') { ctx.moveTo(x, y); ctx.lineTo(x - tri, y - tri - 0.5); ctx.lineTo(x + tri, y - tri - 0.5); }
  else if (dir === 'up') { ctx.moveTo(x, y); ctx.lineTo(x - tri, y + tri + 0.5); ctx.lineTo(x + tri, y + tri + 0.5); }
  else if (dir === 'left') { ctx.moveTo(x, y); ctx.lineTo(x + tri + 0.5, y - tri); ctx.lineTo(x + tri + 0.5, y + tri); }
  else if (dir === 'right') { ctx.moveTo(x, y); ctx.lineTo(x - tri - 0.5, y - tri); ctx.lineTo(x - tri - 0.5, y + tri); }
  ctx.fill();
  const al = String(o.textalign || 'center'); ctx.textAlign = al.includes('left') ? 'left' : al.includes('right') ? 'right' : 'center';
  const tx = ctx.textAlign === 'left' ? bx + pad : ctx.textAlign === 'right' ? bx + bw - pad : bx + bw / 2;
  ctx.fillStyle = tc; ctx.textBaseline = 'middle'; multiline(ctx, text, tx, by + bh / 2 + 0.5, fs);
}

function drawTable(ctx, o, G) {
  const rows = o.rows || 0, cols = o.columns || 0; if (!rows || !cols) return;
  const cells = o.cells || []; const pad = 6;
  const cw = new Array(cols).fill(0), rh = new Array(rows).fill(0);
  const cell = (r, c) => cells[r]?.[c] || null;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const ce = cell(r, c); if (!ce || ce._merged) continue;
    const fs = FONT_PX[ce.text_size] || 11; ctx.font = `${fs}px sans-serif`;
    const lines = String(ce.text ?? '').split('\n');
    const w = Math.max(...lines.map((l) => ctx.measureText(l).width)) + pad * 2; const h = lines.length * (fs + 3) + pad;
    cw[c] = Math.max(cw[c], ce.width ? (ce.width / 100) * G.plotW : w); rh[r] = Math.max(rh[r], ce.height ? (ce.height / 100) * G.pane.h : h);
  }
  const TW = cw.reduce((a, b) => a + b, 0), TH = rh.reduce((a, b) => a + b, 0); if (!TW || !TH) return;
  const pos = String(o.position || 'top_right'); const m = 8;
  const x0 = pos.includes('left') ? m : pos.includes('center') ? (G.plotW - TW) / 2 : G.plotW - TW - m;
  const y0 = pos.startsWith('top') ? G.pane.top + m + (G.main ? 24 : 18) : pos.startsWith('middle') ? G.pane.top + (G.pane.h - TH) / 2 : G.pane.top + G.pane.h - TH - m;
  const bg = colOr(o.bgcolor, null); if (bg) { ctx.fillStyle = bg; ctx.fillRect(x0, y0, TW, TH); }
  let y = y0;
  for (let r = 0; r < rows; r++) {
    let x = x0;
    for (let c = 0; c < cols; c++) {
      const ce = cell(r, c);
      if (ce && !ce._merged) {
        const cb = colOr(ce.bgcolor, null); if (cb) { ctx.fillStyle = cb; ctx.fillRect(x, y, cw[c], rh[r]); }
        if (ce.text) {
          const fs = FONT_PX[ce.text_size] || 11; ctx.font = `${fs}px sans-serif`; ctx.fillStyle = colOr(ce.text_color, '#000000');
          const ha = String(ce.text_halign || 'center'), va = String(ce.text_valign || 'center');
          ctx.textAlign = ha.includes('left') ? 'left' : ha.includes('right') ? 'right' : 'center';
          ctx.textBaseline = va.includes('top') ? 'top' : va.includes('bottom') ? 'bottom' : 'middle';
          const tx = ctx.textAlign === 'left' ? x + pad : ctx.textAlign === 'right' ? x + cw[c] - pad : x + cw[c] / 2;
          const ty = ctx.textBaseline === 'top' ? y + 3 : ctx.textBaseline === 'bottom' ? y + rh[r] - 3 : y + rh[r] / 2;
          multiline(ctx, String(ce.text), tx, ty, fs);
        }
      }
      if ((o.border_width ?? 0) > 0 && colOr(o.border_color, null)) { ctx.strokeStyle = o.border_color; ctx.lineWidth = o.border_width; ctx.strokeRect(x + 0.5, y + 0.5, cw[c], rh[r]); }
      x += cw[c];
    }
    y += rh[r];
  }
  if ((o.frame_width ?? 0) > 0 && colOr(o.frame_color, null)) { ctx.strokeStyle = o.frame_color; ctx.lineWidth = o.frame_width; ctx.strokeRect(x0 + 0.5, y0 + 0.5, TW, TH); }
}

// ------------------------------------------------------------------ legend / data window
export function fmtValue(v, state, dp) {
  if (v == null || isNaN(v)) return '∅';
  const meta = state.meta || {};
  if (meta.format === 'volume') return fmtVol(v);
  const prec = typeof meta.precision === 'number' && meta.precision >= 0 ? meta.precision : dp;
  if (meta.format === 'percent') return v.toFixed(prec) + '%';
  return fmtPrice(v, prec);
}

// Values shown in the legend for the bar under the crosshair.
export function legendValues(state, ind, chartIdx, base) {
  if (state.status !== 'ready') return [];
  const out = [];
  for (const p of state.plots) {
    if (p.kind !== 'line' && p.kind !== 'candle' && p.kind !== 'bar') continue;
    if (plotStyle(ind, p.key).visible === false || !shownIn(p, 'status_line')) continue;
    const ser = state.series[p.key]; if (!ser) continue;
    const si = chartIdx - base - (p.opts.offset || 0);
    const st = plotStyle(ind, p.key); const colorAt = colorFn(state, ser, p, st);
    if (si < 0 || si >= state.n) { out.push({ key: p.key, title: p.title, value: NaN, color: colorAt(state.n - 1) || '#787B86' }); continue; }
    const value = p.kind === 'line' ? ser.v[si] : ser.v4[3][si];
    out.push({ key: p.key, title: p.title, value, color: colorAt(si) || '#787B86' });
  }
  return out;
}
