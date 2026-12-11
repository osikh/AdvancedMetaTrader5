'use client';
import React, { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { SYM, TF, getBars, getVersion, getQuote, onTick, onData, seriesInfo, loadMore, retain, timeToIndex, indexToTime, barEnd } from '../lib/data';
import { heikinAshi } from '../lib/indicators';
import { pineEngine, PINE_MAX_BARS } from '../lib/pine/engine';
import { drawPine, drawBarColors, valueRange, legendValues, fmtValue } from '../lib/pine/render';
import { fmtPrice, fmtVol, fmtFull, fmtCountdown, fmtSpan, niceStep, tzOffset, resolveTz, MON } from '../lib/format';
import { TOOLS, FIB_LEVELS, SWATCHES, rgba, contrast, dashOf, uid } from '../lib/config';
import { Icon } from './Icons';
import { PositionSettings } from './PositionUI';
import { isPosition, settingsOf, positionStats, positionOutcome, visibleOnTf, loadTemplate, mintickOf, solid } from '../lib/position';

const AXIS_W = 76, TIME_H = 28, MIN_BS = 0.5, MAX_BS = 90;
const IVS = [60, 300, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400, 'w', 'm1', 'm3', 'm6', 'y1', 'y5', 'y10'];
const IV_SEC = { w: 604800, m1: 2629800, m3: 7889400, m6: 15778800, y1: 31557600, y5: 157788000, y10: 315576000 };
const ivSec = (iv) => (typeof iv === 'number' ? iv : IV_SEC[iv]);

// Overlay scripts draw in the price pane; every other script gets its own pane below it.
export const isOverlay = (ind, state) => (state?.meta ? !!state.meta.overlay : !!ind.meta?.overlay);
export function computePanes(H, indicators, states = {}) {
  const subs = (indicators || []).filter((i) => !isOverlay(i, states[i.id]));
  const avail = Math.max(60, H - TIME_H);
  // each pane ~20% of the height, but together never more than 55%: the price pane keeps the rest
  const subH = subs.length ? Math.max(36, Math.min(140, avail * 0.2, (avail * 0.55) / subs.length)) : 0;
  const mainH = Math.max(40, avail - subs.length * subH);
  const panes = [{ kind: 'main', top: 0, h: mainH }];
  subs.forEach((ind, k) => panes.push({ kind: 'ind', ind, top: mainH + k * subH, h: subH }));
  return panes;
}
function distSeg(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay; const L = dx * dx + dy * dy;
  let t = L ? ((px - ax) * dx + (py - ay) * dy) / L : 0; t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - ax - t * dx, py - ay - t * dy);
}
function extendPt(a, b, k = 1e4) { const dx = b.x - a.x, dy = b.y - a.y; const L = Math.hypot(dx, dy) || 1; return { x: b.x + (dx / L) * k, y: b.y + (dy / L) * k }; }

const ChartCanvas = forwardRef(function ChartCanvas(props, ref) {
  const wrapRef = useRef(null), canvasRef = useRef(null);
  const [autoOn, setAutoOn] = useState(true);
  const P = useRef(props); P.current = { ...props, autoOn, onAutoChange: (v) => setAutoOn(v) };
  const engine = useRef(null); const engineRef = engine;
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [, setLegendTick] = useState(0);
  const [selected, setSelected] = useState(null);
  const [menu, setMenu] = useState(null); // right-click menu position {x, y} in viewport coords
  const menuRef = useRef(null);
  const selRef = useRef(null); selRef.current = selected;
  const [textEdit, setTextEdit] = useState(null);
  const [posEdit, setPosEdit] = useState(null); // id of the Long/Short position whose settings are open
  const pineRef = useRef({}); // indicator id -> PineTS result state (see lib/pine/engine.js)
  const runsRef = useRef({}); // indicator id -> { run, key, cut }

  useEffect(() => {
    const canvas = canvasRef.current, wrap = wrapRef.current;
    const ctx = canvas.getContext('2d');
    const view = { bs: 8, offset: 8, auto: true, top: 1, bot: 0, subRange: {} };
    const mouse = { x: -1, y: -1, in: false, ctrl: false, down: false };
    let act = null, draft = null, dirty = true, raf = 0, geo = null, legendKey = '';
    let hoverId = null; // drawing under the mouse (position tools show their stats on hover)
    let haCache = { key: '', bars: null };
    const pine = pineRef.current;
    // chart index of a script's bar 0 (the script runs on the most recent PINE_MAX_BARS bars)
    const baseOf = (st, d) => Math.round(timeToIndex(d.raw, st.t0 / 1000, d.tf.s));
    let W = 0, H = 0, dpr = 1;

    const tfOf = () => TF[P.current.cfg.tf];
    function data() {
      const p = P.current; const sym = SYM[p.cfg.symbol]; const tf = TF[p.cfg.tf];
      const raw = getBars(sym.s, tf.k); const ver = getVersion(sym.s);
      let bars = raw;
      if (p.cfg.chartType === 'ha') {
        const key = sym.s + tf.k + ver + raw.length;
        if (haCache.key !== key) haCache = { key, bars: heikinAshi(raw) };
        bars = haCache.bars;
      }
      let last = raw.length - 1;
      const rp = p.cfg.replay;
      if (rp && rp.t != null) { const fi = Math.floor(timeToIndex(raw, rp.t, tf.s) + 1e-6); last = Math.max(0, Math.min(raw.length - 1, fi)); }
      return { sym, tf, raw, bars, last, ver };
    }

    function resize() {
      const r = wrap.getBoundingClientRect(); dpr = window.devicePixelRatio || 1;
      W = Math.max(50, Math.floor(r.width)); H = Math.max(50, Math.floor(r.height));
      canvas.width = W * dpr; canvas.height = H * dpr; canvas.style.width = W + 'px'; canvas.style.height = H + 'px';
      setSize({ w: W, h: H }); dirty = true;
    }

    function clampView(d, plotW) {
      view.bs = Math.max(MIN_BS, Math.min(MAX_BS, view.bs));
      const maxOff = plotW / view.bs - 3, minOff = 3 - d.last;
      view.offset = Math.max(minOff, Math.min(maxOff, view.offset));
    }

    // ---------- drawing primitives ----------
    function line(x1, y1, x2, y2, color, w = 1, dash = []) {
      ctx.beginPath(); ctx.strokeStyle = color; ctx.lineWidth = w; ctx.setLineDash(dash);
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y2); ctx.stroke(); ctx.setLineDash([]);
    }
    function axisLabel(y, text, bg, fg, x0, sub) {
      const s = P.current.settings; const fs = s.fontSize;
      const h = sub ? fs * 2 + 10 : fs + 9;
      ctx.fillStyle = bg; ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(x0, y - (fs + 9) / 2, AXIS_W - 2, h, 2); else ctx.rect(x0, y - (fs + 9) / 2, AXIS_W - 2, h);
      ctx.fill();
      ctx.fillStyle = fg; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      ctx.fillText(text, x0 + 6, y + 0.5);
      if (sub) ctx.fillText(sub, x0 + 6, y + fs + 4);
    }

    // no bars yet: MT5 history still loading (or the symbol has no data)
    function drawEmpty(d) {
      geo = null;
      const info = seriesInfo(d.sym.s, d.tf.k);
      const s = P.current.settings;
      ctx.fillStyle = s.text || '#787b86'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.font = `${(s.fontSize || 12) + 2}px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif`;
      const msg = info.error ? `No data for ${d.sym.s} · ${d.tf.label}` : `Loading ${d.sym.s} · ${d.tf.label}…`;
      ctx.fillText(msg, W / 2, H / 2 - 8);
      if (info.error) { ctx.font = `${s.fontSize || 12}px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif`; ctx.fillText(info.error, W / 2, H / 2 + 14); }
      ctx.font = `${s.fontSize || 12}px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif`;
    }
    // Older history: start loading one screen before the user reaches the first bar.
    function wantHistory(d, firstVisible, visibleBars) {
      if (firstVisible > Math.max(150, visibleBars)) return;
      const info = seriesInfo(d.sym.s, d.tf.k);
      if (info.loaded && !info.done && !info.loadingMore && !info.error) loadMore(d.sym.s, d.tf.k);
    }

    function draw() {
      dirty = false;
      const p = P.current, s = p.settings, d = data();
      const tz = resolveTz(p.tz, d.sym);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.fillStyle = s.bg; ctx.fillRect(0, 0, W, H);
      if (!d.raw.length) { drawEmpty(d); return; }
      const plotW = W - AXIS_W;
      clampView(d, plotW);
      const panes = computePanes(H, p.cfg.indicators, pine);
      const main = panes[0];
      const xOf = (i) => plotW - (d.last + view.offset - i + 0.5) * view.bs;
      const iOf = (x) => d.last + view.offset + 0.5 - (plotW - x) / view.bs;
      const from = Math.max(0, Math.floor(iOf(0)) - 1), to = Math.min(d.last, Math.ceil(iOf(plotW)) + 1);
      wantHistory(d, iOf(0), plotW / view.bs);
      const overlays = p.cfg.indicators.filter((i) => !i.hidden && pine[i.id]?.status === 'ready' && isOverlay(i, pine[i.id]));
      const ownScale = (i) => pine[i.id].meta?.scale === 'none'; // e.g. Volume: drawn on its own scale
      const span = { from, to };

      // auto scale
      if (view.auto) {
        let mn = Infinity, mx = -Infinity;
        for (let i = from; i <= to; i++) { const b = d.bars[i]; if (b.l < mn) mn = b.l; if (b.h > mx) mx = b.h; }
        for (const ind of overlays) {
          if (ownScale(ind)) continue;
          const st = pine[ind.id]; const r = valueRange(st, ind, { ...span, base: baseOf(st, d) }, true);
          if (r) { if (r[0] < mn) mn = r[0]; if (r[1] > mx) mx = r[1]; }
        }
        if (mn === Infinity) { const b = d.bars[d.last]; mn = b.l; mx = b.h; }
        const pad = (mx - mn) * 0.09 || mx * 0.01;
        view.top = mx + pad; view.bot = mn - pad;
      }
      const yOf = (pr) => main.top + ((view.top - pr) / (view.top - view.bot)) * main.h;
      const pOf = (y) => view.top - ((y - main.top) / main.h) * (view.top - view.bot);
      geo = { plotW, panes, main, xOf, iOf, yOf, pOf, d, from, to };
      ctx.font = `${s.fontSize}px -apple-system, BlinkMacSystemFont, 'Trebuchet MS', Roboto, Ubuntu, sans-serif`;

      // ---------- grid ----------
      const step = niceStep((view.top - view.bot) / Math.max(2, main.h / 48));
      const priceTicks = [];
      for (let v = Math.ceil(view.bot / step) * step; v <= view.top; v += step) priceTicks.push(v);
      const timeLabels = computeTimeLabels(d, tz, xOf, from, to, plotW);
      if (s.gridH) for (const v of priceTicks) { const y = Math.round(yOf(v)) + 0.5; line(0, y, plotW, y, s.gridColor, 1, dashOf(s.gridStyle)); }
      if (s.gridV) for (const L of timeLabels) { const x = Math.round(L.x) + 0.5; line(x, 0, x, H - TIME_H, s.gridColor, 1, dashOf(s.gridStyle)); }

      // watermark
      if (s.watermark) {
        ctx.save(); ctx.fillStyle = rgba(s.text, 0.06); ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.font = `600 ${Math.min(90, plotW / 7)}px sans-serif`; ctx.fillText(d.sym.s + ', ' + d.tf.k, plotW / 2, main.top + main.h / 2);
        ctx.restore();
      }

      // ---------- main pane ----------
      ctx.save(); ctx.beginPath(); ctx.rect(0, main.top, plotW, main.h); ctx.clip();
      for (const ind of overlays) if (ownScale(ind)) drawOwnScale(ind, d, xOf, from, to, main, plotW);
      drawSeries(d, xOf, yOf, from, to, s, main);
      const gMain = (st) => ({ ctx, xOf, yOf, pane: main, plotW, bs: view.bs, from, to, base: baseOf(st, d), bars: d.raw, timeIdx: (ms) => timeToIndex(d.raw, ms / 1000, d.tf.s), main: true });
      for (const ind of overlays) drawBarColors(pine[ind.id], ind, gMain(pine[ind.id]), p.cfg.chartType);
      for (const ind of overlays) if (!ownScale(ind)) drawPine(pine[ind.id], ind, gMain(pine[ind.id]));
      // pane scripts may still put plots/drawings on the price pane (force_overlay=true)
      for (const ind of p.cfg.indicators) { const st = pine[ind.id]; if (!ind.hidden && st?.status === 'ready' && !isOverlay(ind, st)) drawPine(st, ind, gMain(st)); }
      if (s.prevClose) { const q = getQuote(d.sym.s); const y = Math.round(yOf(q.prev)) + 0.5; line(0, y, plotW, y, s.prevCloseColor, 1, [4, 4]); }
      // alerts
      const alerts = p.alerts.filter((a) => a.symbol === d.sym.s && a.status === 'active');
      for (const a of alerts) { const y = Math.round(yOf(a.value)) + 0.5; line(0, y, plotW, y, '#ff9800', 1, [5, 4]); }
      // drawings
      if (!p.hideDrawings) {
        const list = p.drawings.map((dr) => (act && act.temp && act.temp.id === dr.id ? act.temp : dr)).filter((dr) => visibleOnTf(dr, d.tf.k));
        if (draft) list.push(draft);
        for (const dr of list) drawShape(dr, d, xOf, yOf, plotW, main, dr.id === selRef.current || (draft && dr === draft));
      }
      // replay picker
      if (p.cfg.replay && p.cfg.replay.mode === 'select' && mouse.in && mouse.x < plotW) {
        ctx.fillStyle = 'rgba(41,98,255,0.08)'; ctx.fillRect(mouse.x, 0, plotW - mouse.x, H);
        line(Math.round(mouse.x) + 0.5, 0, Math.round(mouse.x) + 0.5, H, '#2962ff', 1);
      }
      ctx.restore();

      // ---------- sub panes ----------
      for (let k = 1; k < panes.length; k++) drawSubPane(panes[k], d, xOf, from, to, plotW);

      // ---------- axes ----------
      ctx.fillStyle = s.bg; ctx.fillRect(plotW, 0, AXIS_W, H); ctx.fillRect(0, H - TIME_H, W, TIME_H);
      line(plotW + 0.5, 0, plotW + 0.5, H, s.border); line(0, H - TIME_H + 0.5, W, H - TIME_H + 0.5, s.border);
      for (let k = 1; k < panes.length; k++) line(0, panes[k].top + 0.5, W, panes[k].top + 0.5, s.border);
      ctx.fillStyle = s.text; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      for (const v of priceTicks) { const y = yOf(v); if (y > main.top + 6 && y < main.top + main.h - 6) ctx.fillText(fmtPrice(v, d.sym.dp), plotW + 8, y); }
      for (let k = 1; k < panes.length; k++) subAxis(panes[k], s, plotW);
      ctx.textAlign = 'center';
      for (const L of timeLabels) { ctx.fillStyle = s.text; ctx.font = `${L.bold ? '600 ' : ''}${s.fontSize}px sans-serif`; ctx.fillText(L.text, L.x, H - TIME_H / 2); }
      ctx.font = `${s.fontSize}px sans-serif`;

      // left edge: older history on its way
      if (xOf(0) > 0 && seriesInfo(d.sym.s, d.tf.k).loadingMore) {
        const x0 = Math.max(8, xOf(0) - 8);
        ctx.fillStyle = s.text || '#787b86'; ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
        ctx.fillText('Loading history…', x0, main.top + main.h / 2); ctx.textAlign = 'left';
      }
      // price labels on axis (alerts, drawings, bid/ask, last)
      ctx.save(); ctx.beginPath(); ctx.rect(plotW, main.top, AXIS_W, main.h); ctx.clip();
      for (const a of alerts) axisLabel(yOf(a.value), fmtPrice(a.value, d.sym.dp), '#ff9800', '#131722', plotW + 1);
      if (!p.hideDrawings) for (const dr0 of p.drawings) {
        const dr = act && act.temp && act.temp.id === dr0.id ? act.temp : dr0;
        if (!isPosition(dr) || !visibleOnTf(dr, d.tf.k) || (dr.id !== selRef.current && dr.id !== hoverId)) continue;
        const o = settingsOf(dr); if (!o.priceLabels) continue;
        axisLabel(yOf(dr.tp), fmtPrice(dr.tp, d.sym.dp), solid(o.targetColor), '#ffffff', plotW + 1);
        axisLabel(yOf(dr.sl), fmtPrice(dr.sl, d.sym.dp), solid(o.stopColor), '#ffffff', plotW + 1);
        axisLabel(yOf(dr.pts[0].p), fmtPrice(dr.pts[0].p, d.sym.dp), o.lineColor, contrast(o.lineColor), plotW + 1);
      }
      if (!p.hideDrawings) for (const dr of p.drawings) if ((dr.type === 'hline' || dr.type === 'hray') && dr.id === selRef.current) axisLabel(yOf(dr.pts[0].p), fmtPrice(dr.pts[0].p, d.sym.dp), dr.color, contrast(dr.color), plotW + 1);
      const lastBar = d.bars[d.last];
      const live = !(p.cfg.replay && p.cfg.replay.t != null);
      if (live && s.bidAsk) {
        const q = getQuote(d.sym.s);
        const yb = Math.round(yOf(q.bid)) + 0.5, ya = Math.round(yOf(q.ask)) + 0.5;
        ctx.restore(); ctx.save(); ctx.beginPath(); ctx.rect(0, main.top, plotW, main.h); ctx.clip();
        line(0, ya, plotW, ya, s.askColor, 1, dashOf(s.bidAskStyle)); line(0, yb, plotW, yb, s.bidColor, 1, dashOf(s.bidAskStyle));
        ctx.restore(); ctx.save(); ctx.beginPath(); ctx.rect(plotW, main.top, AXIS_W, main.h); ctx.clip();
        axisLabel(ya - 2, fmtPrice(q.ask, d.sym.dp), s.askColor, contrast(s.askColor), plotW + 1);
      }
      if (s.priceLine && lastBar) {
        const up = lastBar.c >= lastBar.o;
        const col = s.priceLineMode === 'custom' ? s.priceLineColor : up ? s.upBody : s.downBody;
        const y = Math.round(yOf(lastBar.c)) + 0.5;
        ctx.restore(); ctx.save(); ctx.beginPath(); ctx.rect(0, main.top, plotW, main.h); ctx.clip();
        line(0, y, plotW, y, col, s.priceLineWidth, dashOf(s.priceLineStyle));
        ctx.restore(); ctx.save(); ctx.beginPath(); ctx.rect(plotW, main.top, AXIS_W, main.h); ctx.clip();
        const cd = live && s.countdown ? fmtCountdown(barEnd(d.raw[d.last], d.tf.k, d.sym) - Date.now() / 1000) : null;
        axisLabel(y, fmtPrice(lastBar.c, d.sym.dp), col, contrast(col), plotW + 1, cd);
      }
      ctx.restore();

      // ---------- crosshair ----------
      const tool = p.tool;
      if (mouse.in && p.cfg.replay?.mode !== 'select') {
        let i = Math.round(iOf(mouse.x));
        const x = Math.round(xOf(i)) + 0.5;
        const pane = panes.find((pn) => mouse.y >= pn.top && mouse.y < pn.top + pn.h);
        const cs = dashOf(s.crossStyle);
        if (mouse.x < plotW && tool !== 'arrow') {
          if (tool === 'dot') { /* dot only */ } else line(x, 0, x, H - TIME_H, s.crossColor, s.crossWidth, cs);
        }
        if (pane && tool !== 'arrow' && mouse.x < plotW + AXIS_W) {
          let y = mouse.y, label;
          if (pane.kind === 'main') {
            let pr = pOf(mouse.y);
            if (snapOn() && i >= 0 && i <= d.last) { pr = snapPrice(d, i, mouse.y, yOf); y = yOf(pr); }
            label = fmtPrice(pr, d.sym.dp);
          } else {
            const r = view.subRange[pane.ind.id]; const st = pine[pane.ind.id];
            if (r) { const v = r.top - ((mouse.y - pane.top) / pane.h) * (r.top - r.bot); label = st ? fmtValue(v, st, 2) : v.toFixed(2); }
          }
          y = Math.round(y) + 0.5;
          if (tool === 'dot') { ctx.fillStyle = s.crossColor; ctx.beginPath(); ctx.arc(x, y, 3, 0, 7); ctx.fill(); }
          else if (mouse.x < plotW) line(0, y, plotW, y, s.crossColor, s.crossWidth, cs);
          if (label) axisLabel(y, label, s.crossLabelBg, '#fff', plotW + 1);
          if (pane.kind === 'main' && mouse.x < plotW && isCursorTool()) { // "+" add-alert button
            const bx = plotW - 13; ctx.fillStyle = s.crossLabelBg; ctx.beginPath(); ctx.arc(bx, y, 8, 0, 7); ctx.fill();
            line(bx - 4, y, bx + 4, y, '#fff'); line(bx, y - 4, bx, y + 4, '#fff');
          }
        }
        if (mouse.x < plotW) {
          const t = i >= 0 && i <= d.last ? d.raw[i].t : indexToTime(d.raw, i, d.tf.s);
          const txt = fmtFull(t, tz, d.tf.s < 86400);
          const tw = ctx.measureText(txt).width + 16;
          ctx.fillStyle = s.crossLabelBg; ctx.fillRect(Math.max(0, Math.min(plotW - tw, x - tw / 2)), H - TIME_H + 1, tw, TIME_H - 2);
          ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.fillText(txt, Math.max(tw / 2, Math.min(plotW - tw / 2, x)), H - TIME_H / 2);
          // legend tracking
          const li = Math.max(0, Math.min(d.last, i));
          if (li !== geo.hover) geo.hover = li;
        }
      }
      if (!mouse.in || mouse.x >= plotW) geo.hover = d.last;
      const lk = geo.hover + '|' + d.ver + '|' + p.cfg.indicators.map((i) => (pine[i.id]?.rev || 0) + (pine[i.id]?.status || '')).join(',') + '|' + d.tf.k + d.sym.s;
      if (lk !== legendKey) { legendKey = lk; setLegendTick((n) => n + 1); }
    }

    function computeTimeLabels(d, tz, xOf, from, to, plotW) {
      const need = (95 / view.bs) * d.tf.s;
      const iv = IVS.find((v) => ivSec(v) >= need && ivSec(v) >= d.tf.s) || 'y10';
      const keyOf = (lt) => {
        if (typeof iv === 'number') return Math.floor(lt / iv);
        if (iv === 'w') return Math.floor((lt / 86400 + 3) / 7);
        const dt = new Date(lt * 1000); const y = dt.getUTCFullYear(), m = dt.getUTCMonth();
        return iv === 'm1' ? y * 12 + m : iv === 'm3' ? Math.floor((y * 12 + m) / 3) : iv === 'm6' ? Math.floor((y * 12 + m) / 6) : iv === 'y1' ? y : iv === 'y5' ? Math.floor(y / 5) : Math.floor(y / 10);
      };
      const out = []; let lastX = -1e9;
      const start = Math.max(1, from);
      let pt = d.raw[start - 1].t; let plt = pt + tzOffset(tz, pt); let pk = keyOf(plt);
      for (let i = start; i <= to; i++) {
        const t = d.raw[i].t; const lt = t + tzOffset(tz, t); const k = keyOf(lt);
        if (k !== pk) {
          const x = xOf(i);
          if (x - lastX > 58 && x > 10 && x < plotW - 10) {
            const a = new Date(plt * 1000), b = new Date(lt * 1000);
            let text, bold = false;
            if (a.getUTCFullYear() !== b.getUTCFullYear()) { text = String(b.getUTCFullYear()); bold = true; }
            else if (a.getUTCMonth() !== b.getUTCMonth()) { text = MON[b.getUTCMonth()]; bold = true; }
            else if (a.getUTCDate() !== b.getUTCDate()) { text = String(b.getUTCDate()); bold = d.tf.s < 86400; }
            else text = String(b.getUTCHours()).padStart(2, '0') + ':' + String(b.getUTCMinutes()).padStart(2, '0');
            out.push({ x, text, bold }); lastX = x;
          }
        }
        pk = k; plt = lt;
      }
      return out;
    }

    function drawSeries(d, xOf, yOf, from, to, s, main) {
      const type = P.current.cfg.chartType; const bs = view.bs;
      if (type === 'line' || type === 'area') {
        ctx.beginPath();
        for (let i = from; i <= to; i++) { const x = xOf(i), y = yOf(d.bars[i].c); i === from ? ctx.moveTo(x, y) : ctx.lineTo(x, y); }
        ctx.strokeStyle = s.lineColor; ctx.lineWidth = s.lineWidth; ctx.lineJoin = 'round'; ctx.stroke();
        if (type === 'area' && to > from) {
          ctx.lineTo(xOf(to), main.top + main.h); ctx.lineTo(xOf(from), main.top + main.h); ctx.closePath();
          const g = ctx.createLinearGradient(0, main.top, 0, main.top + main.h); g.addColorStop(0, rgba(s.lineColor, 0.35)); g.addColorStop(1, rgba(s.lineColor, 0.02));
          ctx.fillStyle = g; ctx.fill();
        }
        return;
      }
      let bw = Math.max(1, Math.round(bs * 0.72)); if (bw > 2 && bw % 2 === 0) bw -= 1;
      const half = (bw - 1) / 2;
      const upW = new Path2D(), dnW = new Path2D(), upB = new Path2D(), dnB = new Path2D(), upO = new Path2D(), dnO = new Path2D();
      const thin = bs < 2.2;
      for (let i = from; i <= to; i++) {
        const b = d.bars[i]; const x = Math.round(xOf(i)); const up = b.c >= b.o;
        const yh = Math.round(yOf(b.h)), yl = Math.round(yOf(b.l)), yo = Math.round(yOf(b.o)), yc = Math.round(yOf(b.c));
        const W_ = up ? upW : dnW;
        if (type === 'bars') {
          W_.moveTo(x + 0.5, yh); W_.lineTo(x + 0.5, yl + 1);
          if (!thin) { const tk = Math.max(1, Math.round(bs * 0.35)); W_.moveTo(x - tk, yo + 0.5); W_.lineTo(x + 0.5, yo + 0.5); W_.moveTo(x + 0.5, yc + 0.5); W_.lineTo(x + 1 + tk, yc + 0.5); }
          continue;
        }
        if (s.showWick || thin) { W_.moveTo(x + 0.5, yh); W_.lineTo(x + 0.5, yl + 1); }
        if (thin) continue;
        const top = Math.min(yo, yc), h = Math.max(1, Math.abs(yc - yo));
        (up ? upB : dnB).rect(x - half, top, bw, h);
        if (bw > 2) (up ? upO : dnO).rect(x - half + 0.5, top + 0.5, bw - 1, Math.max(0, h - 1));
      }
      ctx.lineWidth = 1;
      if (type === 'bars') { ctx.lineWidth = bs > 6 ? 2 : 1; }
      ctx.strokeStyle = type === 'bars' ? s.upBody : s.upWick; ctx.stroke(upW);
      ctx.strokeStyle = type === 'bars' ? s.downBody : s.downWick; ctx.stroke(dnW);
      ctx.lineWidth = 1;
      if (type === 'bars') return;
      const hollow = type === 'hollow';
      if (s.showBody) {
        if (!hollow) { ctx.fillStyle = s.upBody; ctx.fill(upB); }
        ctx.fillStyle = s.downBody; ctx.fill(dnB);
      }
      if (hollow) { ctx.fillStyle = s.bg; ctx.fill(upB); ctx.strokeStyle = s.upBorder; ctx.stroke(upO); }
      if (s.showBorder && !hollow) { ctx.strokeStyle = s.upBorder; ctx.stroke(upO); ctx.strokeStyle = s.downBorder; ctx.stroke(dnO); }
    }

    // Overlay script with scale=scale.none (e.g. Volume): own 0-based scale in the bottom fifth of the price pane.
    function drawOwnScale(ind, d, xOf, from, to, main, plotW) {
      const st = pine[ind.id]; const base = baseOf(st, d);
      const r = valueRange(st, ind, { from, to, base }, true); if (!r) return;
      const lo = Math.min(0, r[0]), hi = r[1] > lo ? r[1] : lo + 1;
      const h = main.h * 0.2, bottom = main.top + main.h;
      const yOf = (v) => bottom - ((v - lo) / (hi - lo)) * h;
      drawPine(st, ind, { ctx, xOf, yOf, pane: { top: bottom - h, h }, plotW, bs: view.bs, from, to, base, bars: d.raw, timeIdx: (ms) => timeToIndex(d.raw, ms / 1000, d.tf.s), main: true });
    }
    function drawSubPane(pane, d, xOf, from, to, plotW) {
      const ind = pane.ind; const st = pine[ind.id];
      let top = 1, bot = 0;
      const base = st?.status === 'ready' ? baseOf(st, d) : 0;
      const r = st ? valueRange(st, ind, { from, to, base }, false) : null;
      if (r) { const pad = (r[1] - r[0]) * 0.1 || Math.abs(r[1]) * 0.1 || 1; top = r[1] + pad; bot = r[0] - pad; }
      view.subRange[ind.id] = { top, bot };
      const yOf = (v) => pane.top + 4 + ((top - v) / (top - bot)) * (pane.h - 8);
      ctx.save(); ctx.beginPath(); ctx.rect(0, pane.top, plotW, pane.h); ctx.clip();
      if (st?.status === 'ready') drawPine(st, ind, { ctx, xOf, yOf, pane, plotW, bs: view.bs, from, to, base, bars: d.raw, timeIdx: (ms) => timeToIndex(d.raw, ms / 1000, d.tf.s), main: false });
      ctx.restore();
      pane.yOf = yOf; pane.range = r ? [top, bot] : null;
    }
    function subAxis(pane, s, plotW) {
      if (!pane.range) return; const [top, bot] = pane.range;
      const st = niceStep((top - bot) / Math.max(2, pane.h / 34));
      ctx.fillStyle = s.text; ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      const ps = pine[pane.ind.id]; const fmt = (v) => (ps?.meta?.format === 'volume' ? fmtValue(v, ps, 2) : Math.abs(st) < 1 ? v.toFixed(Math.min(8, Math.max(2, Math.ceil(-Math.log10(st))))) : String(Math.round(v * 100) / 100));
      for (let v = Math.ceil(bot / st) * st; v <= top; v += st) { const y = pane.yOf(v); if (y > pane.top + 8 && y < pane.top + pane.h - 6) ctx.fillText(fmt(v), plotW + 8, y); }
    }

    // ---------- drawings ----------
    function px(pt, d, xOf, yOf) { return { x: xOf(timeToIndex(d.raw, pt.t, d.tf.s)), y: yOf(pt.p) }; }
    function drawShape(dr, d, xOf, yOf, plotW, main, sel) {
      const a = px(dr.pts[0], d, xOf, yOf); const b = dr.pts[1] ? px(dr.pts[1], d, xOf, yOf) : a;
      const c = dr.color || TOOLS[dr.type].color; const w = dr.width || 1.5; const dash = dashOf(dr.style);
      ctx.lineWidth = w; ctx.strokeStyle = c; ctx.setLineDash(dash); ctx.lineCap = 'round';
      const handles = [a, b];
      switch (dr.type) {
        case 'trend': case 'arrowline': {
          ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
          if (dr.type === 'arrowline') { const ang = Math.atan2(b.y - a.y, b.x - a.x); ctx.setLineDash([]); ctx.beginPath(); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - 12 * Math.cos(ang - 0.45), b.y - 12 * Math.sin(ang - 0.45)); ctx.moveTo(b.x, b.y); ctx.lineTo(b.x - 12 * Math.cos(ang + 0.45), b.y - 12 * Math.sin(ang + 0.45)); ctx.stroke(); }
          break;
        }
        case 'ray': { const e = extendPt(a, b); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(e.x, e.y); ctx.stroke(); break; }
        case 'extended': { const e1 = extendPt(a, b), e2 = extendPt(b, a); ctx.beginPath(); ctx.moveTo(e2.x, e2.y); ctx.lineTo(e1.x, e1.y); ctx.stroke(); break; }
        case 'hline': ctx.beginPath(); ctx.moveTo(0, a.y); ctx.lineTo(plotW, a.y); ctx.stroke(); handles.length = 1; break;
        case 'hray': ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(plotW, a.y); ctx.stroke(); handles.length = 1; break;
        case 'vline': ctx.beginPath(); ctx.moveTo(a.x, 0); ctx.lineTo(a.x, main.top + main.h); ctx.stroke(); handles.length = 1; break;
        case 'crossline': ctx.beginPath(); ctx.moveTo(a.x, 0); ctx.lineTo(a.x, main.top + main.h); ctx.moveTo(0, a.y); ctx.lineTo(plotW, a.y); ctx.stroke(); handles.length = 1; break;
        case 'rect': {
          ctx.fillStyle = rgba(c, dr.fill ?? 0.22); ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
          ctx.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
          const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
          handles.push({ x: a.x, y: b.y }, { x: b.x, y: a.y }, { x: mx, y: a.y, sq: true }, { x: mx, y: b.y, sq: true }, { x: a.x, y: my, sq: true }, { x: b.x, y: my, sq: true }); break;
        }
        case 'ellipse': {
          ctx.beginPath(); ctx.ellipse((a.x + b.x) / 2, (a.y + b.y) / 2, Math.abs(b.x - a.x) / 2 || 1, Math.abs(b.y - a.y) / 2 || 1, 0, 0, Math.PI * 2);
          ctx.fillStyle = rgba(c, 0.15); ctx.fill(); ctx.stroke(); break;
        }
        case 'fib': {
          const x1 = Math.min(a.x, b.x), x2 = dr.extend ? plotW : Math.max(a.x, b.x);
          ctx.setLineDash([]); ctx.lineWidth = 1; ctx.textBaseline = 'bottom'; ctx.textAlign = 'left';
          let prevY = null;
          for (const L of FIB_LEVELS) {
            const pr = dr.pts[1].p + (dr.pts[0].p - dr.pts[1].p) * L.v; const y = yOf(pr);
            if (prevY != null) { ctx.fillStyle = rgba(L.c, 0.1); ctx.fillRect(x1, Math.min(y, prevY), x2 - x1, Math.abs(y - prevY)); }
            line(x1, y, x2, y, L.c, 1); ctx.fillStyle = L.c; ctx.fillText(`${L.v} (${fmtPrice(pr, d.sym.dp)})`, x1 + 4, y - 2); prevY = y;
          }
          ctx.setLineDash([2, 3]); ctx.strokeStyle = rgba(c, 0.6); ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); break;
        }
        case 'measure': {
          const up = dr.pts[1].p >= dr.pts[0].p; const col = up ? '#2962ff' : '#f23645';
          ctx.fillStyle = rgba(col, 0.18); ctx.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y));
          ctx.setLineDash([]); line(a.x, (a.y + b.y) / 2, b.x, (a.y + b.y) / 2, col, 1); line((a.x + b.x) / 2, a.y, (a.x + b.x) / 2, b.y, col, 1);
          const dp = dr.pts[1].p - dr.pts[0].p; const i1 = timeToIndex(d.raw, dr.pts[0].t, d.tf.s), i2 = timeToIndex(d.raw, dr.pts[1].t, d.tf.s);
          const txt1 = `${dp >= 0 ? '+' : ''}${fmtPrice(dp, d.sym.dp)} (${((dp / dr.pts[0].p) * 100).toFixed(2)}%)`;
          const txt2 = `${Math.round(i2 - i1)} bars, ${fmtSpan(Math.abs(dr.pts[1].t - dr.pts[0].t))}`;
          const tw = Math.max(ctx.measureText(txt1).width, ctx.measureText(txt2).width) + 16;
          const lx = (a.x + b.x) / 2 - tw / 2, ly = up ? Math.min(a.y, b.y) - 42 : Math.max(a.y, b.y) + 6;
          ctx.fillStyle = col; ctx.beginPath(); ctx.roundRect ? ctx.roundRect(lx, ly, tw, 36, 4) : ctx.rect(lx, ly, tw, 36); ctx.fill();
          ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(txt1, lx + tw / 2, ly + 11); ctx.fillText(txt2, lx + tw / 2, ly + 25);
          break;
        }
        case 'brush': {
          const pts = dr.pts.map((pt) => px(pt, d, xOf, yOf)); ctx.lineJoin = 'round'; ctx.lineWidth = w + 0.5;
          ctx.beginPath(); pts.forEach((q, k) => (k ? ctx.lineTo(q.x, q.y) : ctx.moveTo(q.x, q.y))); ctx.stroke();
          handles.length = 0; if (sel) handles.push(pts[0], pts[pts.length - 1]); break;
        }
        case 'long': case 'short': { handles.length = 0; handles.push(...drawPosition(dr, d, xOf, yOf, sel)); break; }
        case 'text': {
          ctx.setLineDash([]); ctx.font = `${dr.size || 14}px sans-serif`; ctx.fillStyle = c; ctx.textAlign = 'left'; ctx.textBaseline = 'top';
          ctx.fillText(dr.text || '', a.x, a.y); ctx.font = `${P.current.settings.fontSize}px sans-serif`; handles.length = 1; break;
        }
        default:
      }
      ctx.setLineDash([]);
      if (sel || (hoverId === dr.id && isPosition(dr) && !dr.locked)) for (const h of handles) { ctx.beginPath(); if (h.sq) ctx.rect(h.x - 4.5, h.y - 4.5, 9, 9); else ctx.arc(h.x, h.y, 5, 0, 7); ctx.fillStyle = P.current.settings.bg; ctx.fill(); ctx.lineWidth = 1.5; ctx.strokeStyle = '#2962ff'; ctx.stroke(); }
    }
    // ---------- Long / Short position ----------
    const amtFmt = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    function posGeom(dr, d, xOf, yOf) {
      const xa = xOf(timeToIndex(d.raw, dr.pts[0].t, d.tf.s)), xb = xOf(timeToIndex(d.raw, dr.pts[1].t, d.tf.s));
      return { xa, xb, L: Math.min(xa, xb), R: Math.max(xa, xb), yE: yOf(dr.pts[0].p), yT: yOf(dr.tp), yS: yOf(dr.sl) };
    }
    function posLabel(lines, cx, yEdge, side, bg, o, minLeft = -Infinity) {
      lines = lines.filter(Boolean); if (!lines.length) return;
      const fs = o.textSize; ctx.font = `${fs}px -apple-system, BlinkMacSystemFont, "Trebuchet MS", Roboto, sans-serif`;
      const lh = fs + 5, w = Math.max(...lines.map((t) => ctx.measureText(t).width)) + 14, h = lines.length * lh + 6;
      const x = Math.max(cx - w / 2, minLeft); cx = x + w / 2; const y = side === 'above' ? yEdge - h - 4 : side === 'below' ? yEdge + 4 : yEdge - h / 2;
      ctx.fillStyle = bg; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(x, y, w, h, 3); else ctx.rect(x, y, w, h); ctx.fill();
      ctx.fillStyle = o.textColor; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      lines.forEach((t, k) => ctx.fillText(t, cx, y + 3 + lh * k + lh / 2));
      ctx.font = `${P.current.settings.fontSize}px sans-serif`;
    }
    // zones, trade progress, entry line, stats; returns the handles (entry, end, target, stop)
    function drawPosition(dr, d, xOf, yOf, sel) {
      const o = settingsOf(dr); const st = positionStats(dr, d.sym); const g = posGeom(dr, d, xOf, yOf);
      const { L, R, yE, yT, yS } = g; const W2 = Math.max(1, R - L);
      ctx.setLineDash([]);
      ctx.fillStyle = o.targetColor; ctx.fillRect(L, Math.min(yE, yT), W2, Math.abs(yT - yE));
      ctx.fillStyle = o.stopColor; ctx.fillRect(L, Math.min(yE, yS), W2, Math.abs(yS - yE));
      // the trade as it played out on real bars: fill -> exit (target, stop, or still open)
      const oc = positionOutcome(dr, d.raw, timeToIndex, d.tf.s);
      let pl = 0;
      if (oc.iFill >= 0) {
        const xf = Math.max(L, xOf(oc.iFill)), xe = Math.min(R, xOf(oc.iExit)), yX = yOf(oc.exit);
        pl = (oc.exit - st.entry) * st.dir * st.units;
        ctx.fillStyle = (oc.exit - st.entry) * st.dir >= 0 ? o.targetColor : o.stopColor;
        ctx.fillRect(xf, Math.min(yE, yX), Math.max(1, xe - xf), Math.abs(yX - yE));
        ctx.strokeStyle = o.lineColor; ctx.lineWidth = 1; ctx.setLineDash([4, 3]);
        ctx.beginPath(); ctx.moveTo(xf, yE); ctx.lineTo(xe, yX); ctx.stroke(); ctx.setLineDash([]);
      }
      line(L, Math.round(yE) + 0.5, R, Math.round(yE) + 0.5, o.lineColor, o.lineWidth);
      if (o.alwaysStats || sel || hoverId === dr.id) {
        const S = o.stats, cm = o.compact, dp = d.sym.dp, cx = (L + R) / 2;
        const lvl = (word, k, dist, pct, ticks, amount, plv) => {
          const a = [];
          if (S[k + 'Price']) a.push(fmtPrice(dist, dp));
          if (S[k + 'Pct']) a.push(`(${pct.toFixed(2)}%)`);
          if (S[k + 'Ticks']) a.push(String(ticks));
          const parts = [];
          if (a.length) parts.push(cm ? a.join(' ') : `${word}: ${a.join(' ')}`);
          if (S[k + 'Amount']) parts.push(cm ? amtFmt.format(amount) : `Amount: ${amtFmt.format(amount)}`);
          if (S[k + 'PL']) parts.push(cm ? amtFmt.format(plv) : `P&L: ${amtFmt.format(plv)}`);
          return parts.join(', ');
        };
        const tgt = lvl('Target', 'tp', st.tpDist, st.tpPct, st.tpTicks, st.tpAmount, st.tpPL);
        const stp = lvl('Stop', 'sl', st.slDist, st.slPct, st.slTicks, st.slAmount, st.slPL);
        const closed = oc.state === 'tp' || oc.state === 'sl' || oc.state === 'closed';
        const l1 = [];
        if (S.openPL) l1.push(cm ? amtFmt.format(pl) : `${closed ? 'Closed' : 'Open'} P&L: ${amtFmt.format(pl)}${oc.state === 'pending' ? ' (not filled)' : ''}`);
        if (S.qty) l1.push(cm ? st.qty.toFixed(st.prec) : `Qty: ${st.qty.toFixed(st.prec)}`);
        const l2 = S.rr ? (cm ? st.rr.toFixed(2) : `Risk/Reward Ratio: ${st.rr.toFixed(2)}`) : '';
        const long = st.long;
        posLabel([tgt], cx, yT, long ? 'above' : 'below', solid(o.targetColor), o, g.xa + 12);
        posLabel([stp], cx, yS, long ? 'below' : 'above', solid(o.stopColor), o, g.xa + 12);
        const cbg = oc.iFill < 0 ? o.lineColor : pl >= 0 ? solid(o.targetColor) : solid(o.stopColor);
        posLabel([l1.join(', '), l2], cx, yE, 'middle', cbg, o, g.xa + 12);
      }
      return [{ x: g.xa, y: yE }, { x: g.xb, y: yE, sq: true }, { x: g.xa, y: yT, sq: true }, { x: g.xa, y: yS, sq: true }];
    }
    function dragPosHandle(t, o, which, x, y) {
      const g = geo; const pt = toPoint(x, y); const dp = g.d.sym.dp; const r = (v) => +v.toFixed(dp);
      const tick = mintickOf(g.d.sym); const long = t.type === 'long';
      t.pts = o.pts.map((q) => ({ ...q })); t.tp = o.tp; t.sl = o.sl;
      const entry = o.pts[0].p;
      if (which === 'entry') {
        // circle: carry the whole position (start, end, entry, target, stop) with the mouse
        const di = Math.round(g.iOf(x) - act.i0); const d0 = r(g.pOf(y) - act.p0);
        const sh = (q) => ({ t: indexToTime(g.d.raw, timeToIndex(g.d.raw, q.t, g.d.tf.s) + di, g.d.tf.s), p: r(q.p + d0) });
        t.pts = o.pts.map(sh); t.tp = r(o.tp + d0); t.sl = r(o.sl + d0);
      } else if (which === 'end') {
        // right square: stretch/shrink the right edge only, never past the start
        const i0 = timeToIndex(g.d.raw, o.pts[0].t, g.d.tf.s);
        t.pts[1].t = indexToTime(g.d.raw, Math.max(Math.round(i0) + 1, Math.round(g.iOf(x))), g.d.tf.s);
      }
      else if (which === 'tp') t.tp = r(long ? Math.max(entry + tick, pt.p) : Math.min(entry - tick, pt.p));
      else if (which === 'sl') t.sl = r(long ? Math.min(entry - tick, pt.p) : Math.max(entry + tick, pt.p));
    }
    // new position from one click: entry at the click, ~15% of the chart wide, 1:1 target/stop
    function makePosition(type, x, y) {
      const g = geo, d = g.d; const pt = toPoint(x, y); const r = (v) => +v.toFixed(d.sym.dp);
      const i = Math.round(g.iOf(x)); const bars = Math.max(10, Math.round((g.plotW * 0.15) / view.bs));
      const dist = (view.top - view.bot) * 0.06; const dir = type === 'long' ? 1 : -1; const entry = r(pt.p);
      return { id: uid(), type, ...loadTemplate(type), pts: [{ t: indexToTime(d.raw, i, d.tf.s), p: entry }, { t: indexToTime(d.raw, i + bars, d.tf.s), p: entry }], tp: r(entry + dir * dist), sl: r(entry - dir * dist) };
    }

    function handlesOf(dr) {
      const g = geo; const a = px(dr.pts[0], g.d, g.xOf, g.yOf); const b = dr.pts[1] ? px(dr.pts[1], g.d, g.xOf, g.yOf) : null;
      if (dr.type === 'brush') return [];
      if (isPosition(dr)) {
        const q = posGeom(dr, g.d, g.xOf, g.yOf);
        return [{ x: q.xa, y: q.yE, k: ['pos', 'entry'] }, { x: q.xb, y: q.yE, k: ['pos', 'end'] }, { x: q.xa, y: q.yT, k: ['pos', 'tp'] }, { x: q.xa, y: q.yS, k: ['pos', 'sl'] }];
      }
      if (dr.type === 'rect' && b) {
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        return [{ ...a, k: [0, 0] }, { ...b, k: [1, 1] }, { x: a.x, y: b.y, k: [0, 1] }, { x: b.x, y: a.y, k: [1, 0] },
          { x: mx, y: a.y, k: [null, 0] }, { x: mx, y: b.y, k: [null, 1] }, { x: a.x, y: my, k: [0, null] }, { x: b.x, y: my, k: [1, null] }];
      }
      return b && TOOLS[dr.type].pts === 2 ? [{ ...a, k: [0, 0] }, { ...b, k: [1, 1] }] : [{ ...a, k: [0, 0] }];
    }
    function hitShape(dr, x, y) {
      const g = geo; const a = px(dr.pts[0], g.d, g.xOf, g.yOf); const b = dr.pts[1] ? px(dr.pts[1], g.d, g.xOf, g.yOf) : a;
      const minx = Math.min(a.x, b.x), maxx = Math.max(a.x, b.x), miny = Math.min(a.y, b.y), maxy = Math.max(a.y, b.y);
      switch (dr.type) {
        case 'trend': case 'arrowline': return distSeg(x, y, a.x, a.y, b.x, b.y);
        case 'ray': { const e = extendPt(a, b); return distSeg(x, y, a.x, a.y, e.x, e.y); }
        case 'extended': { const e1 = extendPt(a, b), e2 = extendPt(b, a); return distSeg(x, y, e2.x, e2.y, e1.x, e1.y); }
        case 'hline': return Math.abs(y - a.y);
        case 'hray': return x >= a.x - 4 ? Math.abs(y - a.y) : 99;
        case 'vline': return Math.abs(x - a.x);
        case 'crossline': return Math.min(Math.abs(x - a.x), Math.abs(y - a.y));
        case 'rect': case 'measure': {
          const inside = x >= minx && x <= maxx && y >= miny && y <= maxy;
          if (inside && (dr.id === selRef.current || dr.type === 'measure')) return 2;
          const edge = Math.min(distSeg(x, y, minx, miny, maxx, miny), distSeg(x, y, minx, maxy, maxx, maxy), distSeg(x, y, minx, miny, minx, maxy), distSeg(x, y, maxx, miny, maxx, maxy));
          return edge;
        }
        case 'ellipse': { const rx = (maxx - minx) / 2 || 1, ry = (maxy - miny) / 2 || 1; const v = Math.sqrt(((x - (minx + rx)) / rx) ** 2 + ((y - (miny + ry)) / ry) ** 2); return v <= 1 && dr.id === selRef.current ? 2 : Math.abs(v - 1) * Math.min(rx, ry); }
        case 'fib': { if (x < minx - 4 || x > (dr.extend ? g.plotW : maxx) + 4) return 99; let m = 99; for (const L of FIB_LEVELS) { const yy = g.yOf(dr.pts[1].p + (dr.pts[0].p - dr.pts[1].p) * L.v); m = Math.min(m, Math.abs(y - yy)); } return m; }
        case 'brush': { let m = 99; const pts = dr.pts.map((pt) => px(pt, g.d, g.xOf, g.yOf)); for (let k = 1; k < pts.length; k++) m = Math.min(m, distSeg(x, y, pts[k - 1].x, pts[k - 1].y, pts[k].x, pts[k].y)); return m; }
        case 'long': case 'short': {
          const q = posGeom(dr, g.d, g.xOf, g.yOf); const top = Math.min(q.yT, q.yS), bot = Math.max(q.yT, q.yS);
          return x >= q.L - 3 && x <= q.R + 3 && y >= top - 3 && y <= bot + 3 ? 2 : 99;
        }
        case 'text': { ctx.font = `${dr.size || 14}px sans-serif`; const tw = ctx.measureText(dr.text || '').width; return x >= a.x - 3 && x <= a.x + tw + 3 && y >= a.y - 3 && y <= a.y + (dr.size || 14) + 3 ? 1 : 99; }
        default: return 99;
      }
    }
    function hitTest(x, y) {
      const p = P.current; if (p.hideDrawings) return null;
      const list = p.drawings;
      const sel = list.find((dr) => dr.id === selRef.current);
      const tfk = geo.d.tf.k;
      const near = (dr) => { if (!dr || dr.locked || !visibleOnTf(dr, tfk)) return null; const R = isPosition(dr) ? 11 : 8; let best = null, bd = R; for (const h of handlesOf(dr)) { const dd = Math.hypot(h.x - x, h.y - y); if (dd < bd) { bd = dd; best = h; } } return best; };
      let h = near(sel); if (h) return { dr: sel, handle: h.k };
      // a position shows its handles on hover too, so they can be grabbed without selecting it first
      for (let k = list.length - 1; k >= 0; k--) { const dr = list[k]; if (isPosition(dr) && dr !== sel && (h = near(dr))) return { dr, handle: h.k }; }
      for (let k = list.length - 1; k >= 0; k--) { const dr = list[k]; if (visibleOnTf(dr, tfk) && hitShape(dr, x, y) < 6) return { dr }; }
      return null;
    }

    // ---------- snapping ----------
    const snapOn = () => mouse.ctrl || P.current.magnet;
    function snapPrice(d, i, y, yOf) {
      const b = d.raw[i]; let best = b.c, bd = Infinity;
      for (const v of [b.o, b.h, b.l, b.c]) { const dd = Math.abs(yOf(v) - y); if (dd < bd) { bd = dd; best = v; } }
      return best;
    }
    function toPoint(x, y, free) {
      const g = geo; const fi = g.iOf(x); const i = free ? fi : Math.round(fi);
      let pr = g.pOf(y);
      const ri = Math.round(fi);
      if (snapOn() && ri >= 0 && ri <= g.d.last) pr = snapPrice(g.d, ri, y, g.yOf);
      return { t: indexToTime(g.d.raw, i, g.d.tf.s), p: pr };
    }
    // Shift on a line tool: snap the moving end to horizontal, vertical or 45° (on screen) from the fixed end.
    const LINE_TYPES = new Set(['trend', 'arrowline', 'ray', 'extended']);
    function linePoint(type, anchor, x, y, shift) {
      if (!shift || !LINE_TYPES.has(type)) return toPoint(x, y);
      const g = geo, d = g.d, tf = d.tf.s;
      const A = px(anchor, d, g.xOf, g.yOf); const dx = x - A.x, dy = y - A.y;
      const oct = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)); // 0 right, ±2 vertical, ±4 left, odd = diagonals
      if (oct % 4 === 0) return { t: indexToTime(d.raw, Math.round(g.iOf(x)), tf), p: anchor.p };
      if (Math.abs(oct) === 2) return { t: anchor.t, p: g.pOf(y) };
      const sx = Math.abs(oct) === 1 ? 1 : -1, sy = oct > 0 ? 1 : -1;
      const i = Math.round(g.iOf(A.x + sx * (Math.abs(dx) + Math.abs(dy)) / 2));
      const w = Math.abs(g.xOf(i) - A.x); // bar-snapped width, so the height matches it for an exact 45°
      return { t: indexToTime(d.raw, i, tf), p: g.pOf(A.y + sy * w) };
    }
    const isCursorTool = () => TOOLS[P.current.tool]?.kind === 'cursor';

    // ---------- pointer interactions ----------
    function local(e) { const r = canvas.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
    function area(x, y) {
      if (!geo) return 'none';
      if (y >= H - TIME_H) return 'time';
      if (x >= geo.plotW) return y < geo.main.h ? 'price' : 'subprice';
      return y < geo.main.h ? 'main' : 'sub';
    }
    function commitDraft() {
      const dr = draft; draft = null; act = null;
      if (!dr) return;
      P.current.addDrawing(dr); setSelected(dr.id);
      if (dr.type === 'text') { const g = geo; const pt = px(dr.pts[0], g.d, g.xOf, g.yOf); setTimeout(() => setTextEdit({ id: dr.id, x: pt.x, y: pt.y, value: dr.text, isNew: true }), 60); }
      if (!P.current.stayDrawing) P.current.setTool('cross');
      dirty = true;
    }

    function onDown(e) {
      if (e.button !== 0) return;
      const { x, y } = local(e); mouse.x = x; mouse.y = y; mouse.down = true;
      P.current.onActivate();
      if (!geo) return;
      const ar = area(x, y); const p = P.current; const v = view;
      canvas.setPointerCapture(e.pointerId);
      if (p.cfg.replay?.mode === 'select' && (ar === 'main' || ar === 'sub')) {
        const i = Math.max(0, Math.min(geo.d.last, Math.round(geo.iOf(x))));
        view.offset = Math.max(10, view.offset); p.onReplayPick(geo.d.raw[i].t); return;
      }
      if (ar === 'price') { act = { type: 'scaleY', y0: y, top: v.top, bot: v.bot }; v.auto = false; return; }
      if (ar === 'time') { act = { type: 'scaleX', x0: x, bs: v.bs }; return; }
      if (ar === 'sub' || ar === 'subprice') { act = { type: 'pan', x0: x, y0: y, off: v.offset, xOnly: true }; return; }
      if (ar !== 'main') return;
      const tool = p.tool; const T = TOOLS[tool];
      if (T.kind === 'cursor') {
        if (Math.abs(x - (geo.plotW - 13)) < 9 && Math.abs(y - mouse.y) < 9) { p.onAlertAt(snapOn() ? geo.pOf(y) : geo.pOf(y)); return; }
        const hit = hitTest(x, y);
        if (hit) {
          setSelected(hit.dr.id);
          if (hit.dr.locked || p.lockDrawings) { act = { type: 'pan', x0: x, y0: y, off: v.offset, top: v.top, bot: v.bot }; return; }
          const temp = JSON.parse(JSON.stringify(hit.dr));
          act = { type: hit.handle ? 'handle' : 'move', id: hit.dr.id, k: hit.handle, orig: hit.dr, temp, start: toPoint(x, y, true), i0: geo.iOf(x), p0: geo.pOf(y), x0: x, y0: y };
          return;
        }
        setSelected(null);
        act = { type: 'pan', x0: x, y0: y, off: v.offset, top: v.top, bot: v.bot };
        return;
      }
      // drawing tools: grabbing a handle of an existing drawing still edits it instead of starting a new one
      if (!(act && act.type === 'create')) {
        const hit = hitTest(x, y);
        if (hit && hit.handle && !p.lockDrawings) {
          setSelected(hit.dr.id);
          act = { type: 'handle', id: hit.dr.id, k: hit.handle, orig: hit.dr, temp: JSON.parse(JSON.stringify(hit.dr)), i0: geo.iOf(x), p0: geo.pOf(y), x0: x, y0: y };
          return;
        }
      }
      if (act && act.type === 'create' && act.click) { draft.pts[1] = linePoint(draft.type, draft.pts[0], x, y, e.shiftKey); commitDraft(); return; }
      const pt = toPoint(x, y, tool === 'brush');
      const base = { id: uid(), type: tool, color: T.color, width: tool === 'brush' ? 2 : 1.5, style: 'solid' };
      if (tool === 'brush') { draft = { ...base, pts: [pt] }; act = { type: 'brush' }; return; }
      if (T.pts === 'position') { draft = makePosition(tool, x, y); commitDraft(); return; }
      if (T.pts === 1) { draft = { ...base, pts: [pt], text: tool === 'text' ? 'Text' : undefined, size: 14 }; commitDraft(); return; }
      draft = { ...base, pts: [pt, { ...pt }] };
      act = { type: 'create', x0: x, y0: y, moved: false, click: false };
      dirty = true;
    }
    function onMove(e) {
      const { x, y } = local(e); mouse.x = x; mouse.y = y; mouse.in = true; dirty = true;
      const v = view;
      if (!act) { updateCursor(x, y); return; }
      const g = geo; const plotW = g.plotW;
      switch (act.type) {
        case 'pan': {
          const dx = x - act.x0, dy = y - act.y0;
          v.offset = act.off - dx / v.bs;
          if (!act.xOnly && (Math.abs(dy) > 3 || !v.auto)) {
            if (v.auto) { v.auto = false; act.top = v.top; act.bot = v.bot; act.y0 = y; P.current.onAutoChange?.(false); }
            const k = (act.top - act.bot) / g.main.h; v.top = act.top + (y - act.y0) * k; v.bot = act.bot + (y - act.y0) * k;
          }
          canvas.style.cursor = 'grabbing'; break;
        }
        case 'scaleY': { const f = Math.exp((y - act.y0) * 0.006); const mid = (act.top + act.bot) / 2, half = ((act.top - act.bot) / 2) * f; v.top = mid + half; v.bot = mid - half; P.current.onAutoChange?.(false); break; }
        case 'scaleX': { v.bs = act.bs * Math.exp((x - act.x0) * 0.008); break; }
        case 'create': {
          if (Math.hypot(x - act.x0, y - act.y0) > 4 && mouse.down) act.moved = true;
          draft.pts[1] = linePoint(draft.type, draft.pts[0], x, y, e.shiftKey); break;
        }
        case 'brush': { const last = draft.pts[draft.pts.length - 1]; const pt = toPoint(x, y, true); const l = px(last, g.d, g.xOf, g.yOf); if (Math.hypot(l.x - x, l.y - y) > 3) draft.pts.push(pt); break; }
        case 'handle': {
          const t = act.temp; const [kx, ky] = act.k;
          if (isPosition(t)) dragPosHandle(t, act.orig, ky, x, y);
          else if (t.type === 'rect') dragRectHandle(t, act.orig, kx, ky, x, y, e.shiftKey);
          else t.pts[kx] = t.pts.length === 2 ? linePoint(t.type, act.orig.pts[1 - kx], x, y, e.shiftKey) : toPoint(x, y);
          break;
        }
        case 'move': {
          const di = Math.round(g.iOf(x) - act.i0); const dp = g.pOf(y) - act.p0;
          act.temp.pts = act.orig.pts.map((q) => ({ t: indexToTime(g.d.raw, timeToIndex(g.d.raw, q.t, g.d.tf.s) + di, g.d.tf.s), p: q.p + dp }));
          if (isPosition(act.orig)) { act.temp.tp = act.orig.tp + dp; act.temp.sl = act.orig.sl + dp; }
          break;
        }
        default:
      }
      void plotW;
    }
    // Rectangle handle drag. Corner (kx, ky): that corner follows the mouse; Shift makes it a square on screen,
    // anchored on the opposite corner. Side (one of kx/ky null): only that edge moves; Shift keeps the aspect
    // ratio, scaling about the opposite edge along the drag axis and about the centre along the other axis.
    function dragRectHandle(t, o, kx, ky, x, y, shift) {
      const g = geo, d = g.d, tf = d.tf.s;
      const P0 = px(o.pts[0], d, g.xOf, g.yOf), P1 = px(o.pts[1], d, g.xOf, g.yOf);
      const xs = [P0.x, P1.x], ys = [P0.y, P1.y];
      const tAt = (i) => indexToTime(d.raw, i, tf);
      const setX = (k, xx) => { t.pts[k].t = tAt(Math.round(g.iOf(xx))); };
      const setY = (k, yy) => { t.pts[k].p = g.pOf(yy); };
      t.pts = o.pts.map((q) => ({ ...q }));
      if (!shift) {
        const pt = toPoint(x, y);
        if (kx != null) t.pts[kx].t = pt.t;
        if (ky != null) t.pts[ky].p = pt.p;
        return;
      }
      if (kx != null && ky != null) {
        const ax = xs[1 - kx], ay = ys[1 - ky];
        const side = Math.max(Math.abs(x - ax), Math.abs(y - ay));
        const i = Math.round(g.iOf(ax + Math.sign(x - ax || 1) * side));
        const w = Math.abs(g.xOf(i) - ax); // width after snapping to a bar, so the height matches it exactly
        t.pts[kx].t = tAt(i); setY(ky, ay + Math.sign(y - ay || 1) * w);
      } else if (kx != null) {
        const ax = xs[1 - kx], w0 = xs[kx] - ax; if (!w0) return;
        const i = Math.round(g.iOf(x)); const s = (g.xOf(i) - ax) / w0;
        t.pts[kx].t = tAt(i);
        const cy = (ys[0] + ys[1]) / 2; setY(0, cy + (ys[0] - cy) * s); setY(1, cy + (ys[1] - cy) * s);
      } else {
        const ay = ys[1 - ky], h0 = ys[ky] - ay; if (!h0) return;
        const s = (y - ay) / h0; setY(ky, y);
        const cx = (xs[0] + xs[1]) / 2; setX(0, cx + (xs[0] - cx) * s); setX(1, cx + (xs[1] - cx) * s);
      }
    }
    function onUp(e) {
      mouse.down = false;
      try { canvas.releasePointerCapture(e.pointerId); } catch {}
      if (!act) return;
      if (act.type === 'create') { if (act.moved) commitDraft(); else act.click = true; return; }
      if (act.type === 'brush') { if (draft.pts.length < 2) draft.pts.push({ ...draft.pts[0] }); commitDraft(); return; }
      if (act.type === 'handle' || act.type === 'move') {
        const t = act.temp; const pos = isPosition(t);
        const changed = JSON.stringify([t.pts, t.tp, t.sl]) !== JSON.stringify([act.orig.pts, act.orig.tp, act.orig.sl]);
        if (changed) P.current.updateDrawing(t.id, pos ? { pts: t.pts, tp: t.tp, sl: t.sl } : { pts: t.pts });
      }
      act = null; dirty = true; updateCursor(mouse.x, mouse.y);
    }
    function onDbl(e) {
      const { x, y } = local(e); const ar = area(x, y);
      if (ar === 'price') { view.auto = true; P.current.onAutoChange?.(true); }
      else if (ar === 'time') { view.bs = 8; view.offset = 8; }
      else if (ar === 'main') { const hit = hitTest(x, y); if (hit && isPosition(hit.dr)) setPosEdit(hit.dr.id); else if (hit && hit.dr.type === 'text') { const pt = px(hit.dr.pts[0], geo.d, geo.xOf, geo.yOf); setTimeout(() => setTextEdit({ id: hit.dr.id, x: pt.x, y: pt.y, value: hit.dr.text }), 60); } }
      dirty = true;
    }
    function onWheel(e) {
      e.preventDefault(); if (!geo) return;
      const { x } = local(e); const mult = e.deltaMode === 1 ? 30 : 1;
      // Browser deltaY is positive when the wheel rolls toward the user; the raw wheel delta
      // (what the rules below are written in) has the opposite sign, so rawDy = -deltaY.
      const dx = e.deltaX * mult, dy = e.deltaY * mult;
      // Zoom keeping bar index `pivot` at screen x `ax`. Raw dY- compresses (bars shrink), raw dY+ expands.
      const zoomAt = (pivot, ax) => {
        const rawDy = -dy;
        view.bs = Math.max(MIN_BS, Math.min(MAX_BS, view.bs * Math.exp(rawDy * 0.0016)));
        view.offset = pivot - geo.d.last - 0.5 + (geo.plotW - ax) / view.bs;
      };
      if (e.shiftKey) {
        // Shift+wheel: raw dY- moves the chart left, raw dY+ moves it right.
        // (Chrome on Windows delivers Shift+wheel as deltaX, so take whichever axis carries it.)
        const rawDy = -(Math.abs(dy) >= Math.abs(dx) ? dy : dx);
        view.offset -= rawDy / view.bs;
      } else if (e.ctrlKey || e.metaKey) {
        // Ctrl+wheel: zoom around the crosshair, compressing/expanding both sides.
        const ax = Math.min(x, geo.plotW);
        zoomAt(geo.iOf(ax), ax);
      } else if (Math.abs(dx) > Math.abs(dy)) {
        view.offset += dx / view.bs;
      } else {
        // Plain wheel: pivot on the right-most visible candle, so the chart compresses/expands from the left.
        const pivot = Math.max(0, Math.min(geo.d.last, Math.floor(geo.iOf(geo.plotW))));
        zoomAt(pivot, geo.xOf(pivot));
      }
      dirty = true;
    }
    function updateCursor(x, y) {
      const ar = area(x, y); const p = P.current;
      let c = p.tool === 'arrow' ? 'default' : 'crosshair';
      if (ar === 'price' || ar === 'subprice') c = 'ns-resize';
      else if (ar === 'time') c = 'ew-resize';
      else if (p.cfg.replay?.mode === 'select') c = 'col-resize';
      let hov = null;
      if (ar === 'main' && !act) {
        const h0 = hitTest(x, y); const h = isCursorTool() || (h0 && h0.handle) ? h0 : null;
        if (h) {
          hov = h.dr.id;
          if (h.handle && h.handle[0] === 'pos') c = { entry: 'move', end: 'ew-resize', tp: 'ns-resize', sl: 'ns-resize' }[h.handle[1]];
          else c = !h.handle ? 'move' : h.handle[0] == null ? 'ns-resize' : h.handle[1] == null ? 'ew-resize' : 'pointer';
        }
      }
      if (hov !== hoverId) { hoverId = hov; dirty = true; }
      canvas.style.cursor = c;
    }
    function onLeave() { mouse.in = false; hoverId = null; dirty = true; }
    function onKey(e) {
      const tag = (e.target && e.target.tagName) || '';
      if (e.key === 'Control' || e.key === 'Meta') { if (mouse.ctrl !== (e.type === 'keydown')) { mouse.ctrl = e.type === 'keydown'; dirty = true; } return; }
      if (e.type !== 'keydown' || !P.current.focused || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.altKey && (e.key === 'r' || e.key === 'R')) { engine.current?.resetView(true); e.preventDefault(); return; } // TradingView: Alt+R
      if ((e.key === 'Delete' || e.key === 'Backspace') && selRef.current) { P.current.removeDrawing(selRef.current); setSelected(null); e.preventDefault(); }
      if (e.key === 'Escape') { draft = null; act = null; setSelected(null); P.current.setTool('cross'); if (P.current.cfg.replay?.mode === 'select') P.current.onReplayCancel(); dirty = true; }
    }
    const blur = () => { mouse.ctrl = false; dirty = true; };

    function loop() { if (dirty && W) draw(); raf = requestAnimationFrame(loop); }
    const ro = new ResizeObserver(resize); ro.observe(wrap); resize();
    canvas.addEventListener('pointerdown', onDown); canvas.addEventListener('pointermove', onMove); canvas.addEventListener('pointerup', onUp);
    canvas.addEventListener('pointercancel', onUp); canvas.addEventListener('pointerleave', onLeave); canvas.addEventListener('dblclick', onDbl);
    canvas.addEventListener('wheel', onWheel, { passive: false });
    window.addEventListener('keydown', onKey); window.addEventListener('keyup', onKey); window.addEventListener('blur', blur);
    const offTick = onTick((sym) => { if (sym === P.current.cfg.symbol) dirty = true; });
    const offData = onData((sym, tf) => { const c = P.current.cfg; if (sym === c.symbol && tf === c.tf) dirty = true; });
    const sec = setInterval(() => { dirty = true; }, 1000);
    raf = requestAnimationFrame(loop);

    engine.current = {
      invalidate() { dirty = true; },
      resetView(full) { if (full) view.bs = 8; view.offset = 8; view.auto = true; setAutoOn(true); dirty = true; },
      setAuto(on) { view.auto = on; setAutoOn(on); dirty = true; },
      isAuto: () => view.auto,
      fit(rangeSec) {
        const d = data(); if (!d.raw.length) return; const plotW = W - AXIS_W; const lastT = d.raw[d.last].t;
        let fromI = 0;
        if (rangeSec === 'ytd') { const y = new Date().getUTCFullYear(); rangeSec = lastT - Date.UTC(y, 0, 1) / 1000; }
        if (rangeSec) { fromI = Math.max(0, Math.ceil(timeToIndex(d.raw, lastT - rangeSec, d.tf.s))); }
        const count = d.last - fromI + 1;
        view.bs = Math.max(MIN_BS, Math.min(MAX_BS, plotW / (count + 4))); view.offset = 3; view.auto = true; setAutoOn(true); dirty = true;
      },
      snapshot() { draw(); return canvas.toDataURL('image/png'); },
      legend() {
        const d = data(); if (!d.raw.length) return null; const i = geo ? geo.hover ?? d.last : d.last; const ii = Math.max(0, Math.min(d.last, i));
        const vals = {};
        for (const ind of P.current.cfg.indicators) { const st = pine[ind.id]; vals[ind.id] = st?.status === 'ready' ? legendValues(st, ind, ii, baseOf(st, d)) : []; }
        return { d, bar: d.bars[ii], prev: d.bars[ii - 1], vals, rawBar: d.raw[ii] };
      },
    };
    return () => {
      cancelAnimationFrame(raf); ro.disconnect(); clearInterval(sec); offTick(); offData();
      window.removeEventListener('keydown', onKey); window.removeEventListener('keyup', onKey); window.removeEventListener('blur', blur);
    };
  }, []);

  // redraw when any prop changes
  useEffect(() => { engine.current?.invalidate(); });
  // reset scroll on symbol/timeframe change
  const prevKey = useRef(props.cfg.symbol + props.cfg.tf);
  useEffect(() => {
    const k = props.cfg.symbol + props.cfg.tf;
    if (k !== prevKey.current) { prevKey.current = k; engine.current?.resetView(); setSelected(null); }
  }, [props.cfg.symbol, props.cfg.tf]);
  // drop the selection when the drawing is deleted or hidden on this timeframe (Visibility tab)
  useEffect(() => { if (selected && !props.drawings.some((d) => d.id === selected && visibleOnTf(d, props.cfg.tf))) setSelected(null); }, [props.drawings, selected, props.cfg.tf]);
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const outside = (e) => { if (!menuRef.current || !menuRef.current.contains(e.target)) close(); }; // presses inside the menu must reach its buttons
    const key = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside); document.addEventListener('keydown', key);
    window.addEventListener('wheel', close, true); window.addEventListener('blur', close);
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', key); window.removeEventListener('wheel', close, true); window.removeEventListener('blur', close); };
  }, [menu]);
  const openMenu = (e) => {
    e.preventDefault();
    const MW = 230, MH = 170; // approximate menu size, to keep it inside the window
    setMenu({ x: Math.min(e.clientX, window.innerWidth - MW - 4), y: Math.min(e.clientY, window.innerHeight - MH - 4) });
  };

  // Keep the chart's series loaded + streaming; when older history is prepended, Pine scripts re-run
  // (only while the script window, PINE_MAX_BARS, isn't already full).
  const [histVer, setHistVer] = useState(0);
  useEffect(() => {
    const { symbol, tf } = props.cfg;
    const release = retain(symbol, tf);
    const off = onData((sym, t, kind, info) => {
      if (sym !== symbol || t !== tf) return;
      if (kind === 'history' && (info.refreshed || (info.added > 0 && getBars(sym, t).length - info.added < PINE_MAX_BARS))) setHistVer((v) => v + 1);
      if (kind === 'load' || kind === 'error') setLegendTick((n) => n + 1);
    });
    return () => { release(); off(); };
  }, [props.cfg.symbol, props.cfg.tf]);

  // Start / update / stop PineTS runs as indicators, scripts, symbol, timeframe or replay change.
  const cutMs = props.cfg.replay && props.cfg.replay.t != null ? props.cfg.replay.t * 1000 : null;
  useEffect(() => {
    const engine = pineEngine(); if (!engine) return;
    const runs = runsRef.current, states = pineRef.current;
    const live = new Set();
    for (const ind of props.cfg.indicators) {
      live.add(ind.id);
      const script = props.scripts[ind.script];
      const source = script ? script.source : null;
      const key = JSON.stringify([source, ind.inputs, props.cfg.symbol, props.cfg.tf, histVer, source && source.includes('import ') ? props.libs : null]);
      const cur = runs[ind.id];
      if (cur && cur.key === key) {
        if (cur.cut !== cutMs) {
          if (cutMs == null || (cur.cut != null && cutMs > cur.cut)) { cur.run.setCut(cutMs); cur.cut = cutMs; }
          else { cur.run.stop(); delete runs[ind.id]; }
        }
        if (runs[ind.id]) continue;
      } else if (cur) { cur.run.stop(); delete runs[ind.id]; }
      if (!source) { states[ind.id] = { status: 'error', error: `Script not found (${ind.script})`, plots: [], series: {}, inputs: [], warnings: [], rev: 0 }; continue; }
      const prev = states[ind.id];
      states[ind.id] = { ...(prev || {}), status: 'loading', error: null, warnings: [], plots: prev?.plots || [], series: prev?.series || {}, inputs: prev?.inputs || [], rev: (prev?.rev || 0) + 1 };
      const run = engine.run({ source, inputs: ind.inputs || {}, symbol: props.cfg.symbol, tf: props.cfg.tf, cutMs, libs: props.libs }, (state) => {
        if (runsRef.current[ind.id]?.run !== run) return;
        const was = states[ind.id]; states[ind.id] = state; engineRef.current?.invalidate(); setLegendTick((n) => n + 1);
        if (state.status !== 'loading' && (was?.status !== state.status || was?.error !== state.error)) P.current.onScriptError?.(ind.script, state.status === 'error' ? state.error : null);
      });
      run.onAlert = (a) => P.current.onScriptAlert?.(ind, a);
      runs[ind.id] = { run, key, cut: cutMs };
    }
    for (const id of Object.keys(runs)) if (!live.has(id)) { runs[id].run.stop(); delete runs[id]; delete states[id]; }
    engineRef.current?.invalidate();
  }, [props.cfg.indicators, props.scripts, props.libs, props.cfg.symbol, props.cfg.tf, cutMs, histVer]);
  useEffect(() => () => { for (const r of Object.values(runsRef.current)) r.run.stop(); runsRef.current = {}; }, []);
  // keep each indicator's declaration (title / overlay) on the model so panes lay out right on reload
  useEffect(() => {
    for (const ind of props.cfg.indicators) {
      const m = pineRef.current[ind.id]?.meta; if (!m) continue;
      const cur = ind.meta || {};
      if (cur.overlay !== m.overlay || cur.title !== m.title || cur.shorttitle !== m.shorttitle) props.onIndicatorChange(ind.id, { meta: { ...cur, title: m.title, shorttitle: m.shorttitle, overlay: m.overlay } });
    }
  });

  useImperativeHandle(ref, () => ({
    pineState: (id) => pineRef.current[id] || null,
    fit: (r) => engine.current?.fit(r), setAuto: (a) => engine.current?.setAuto(a), snapshot: () => engine.current?.snapshot(), isAuto: () => engine.current?.isAuto(),
  }), []);

  const { cfg, settings, active } = props;
  const L = engine.current && size.w ? engine.current.legend() : null;
  const panes = computePanes(size.h, cfg.indicators, pineRef.current);
  const selDr = props.drawings.find((d) => d.id === selected);

  return (
    <div className={'chart-cell' + (active ? ' active' : '')} onPointerDown={() => props.onActivate()} onContextMenu={openMenu}>
      <div className="chart-wrap" ref={wrapRef}>
        <canvas ref={canvasRef} />
        {menu && (() => {
          const inds = cfg.indicators; const allIndHidden = inds.length > 0 && inds.every((i) => i.hidden);
          const run = (fn) => () => { setMenu(null); fn(); };
          return (
            <div ref={menuRef} className="menu ctx-menu" style={{ left: menu.x, top: menu.y }} onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
              <button className="mi" title="Alt+R" onClick={run(() => engine.current?.resetView(true))}><Icon n="undo" size={20} />Reset chart view</button>
              <button className="mi" disabled={!props.drawings.length} onClick={run(() => { setSelected(null); props.removeAllDrawings(); })}><Icon n="trash" size={20} />Delete all drawings</button>
              <button className="mi" onClick={run(() => props.setHideDrawings(!props.hideDrawings))}><Icon n={props.hideDrawings ? 'eye' : 'eyeoff'} size={20} />{props.hideDrawings ? 'Show all drawings' : 'Hide all drawings'}</button>
              <button className="mi" disabled={!inds.length} onClick={run(() => props.setIndicatorsHidden(!allIndHidden))}><Icon n={allIndHidden ? 'eye' : 'eyeoff'} size={20} />{allIndHidden ? 'Show all indicators' : 'Hide all indicators'}</button>
            </div>
          );
        })()}
        {L && <Legend L={L} props={props} pine={pineRef.current} />}
        {L && panes.slice(1).map((pn) => (
          <div key={pn.ind.id} className="legend sub" style={{ top: pn.top + 4 }}>
            <IndRow ind={pn.ind} st={pineRef.current[pn.ind.id]} vals={L.vals[pn.ind.id]} dp={L.d.sym.dp} props={props} />
          </div>
        ))}
        {selDr && !selDr.locked && props.focused && (
          <div className="float-bar" onPointerDown={(e) => e.stopPropagation()}>
            <span className="fb-name">{selDr.name || TOOLS[selDr.type].name}</span>
            {isPosition(selDr) && <button className="fb-btn" title="Settings (double-click the position)" onClick={() => setPosEdit(selDr.id)}><Icon n="gear" /></button>}
            {!isPosition(selDr) && <><div className="fb-sw">
              {SWATCHES.map((c) => <button key={c} title={c} style={{ background: c }} className={selDr.color === c ? 'on' : ''} onClick={() => props.updateDrawing(selDr.id, { color: c })} />)}
            </div>
            <select value={selDr.width || 1.5} onChange={(e) => props.updateDrawing(selDr.id, { width: +e.target.value })} title="Line width">
              {[1, 1.5, 2, 3, 4].map((w) => <option key={w} value={w}>{w}px</option>)}
            </select>
            <select value={selDr.style || 'solid'} onChange={(e) => props.updateDrawing(selDr.id, { style: e.target.value })} title="Line style">
              <option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option>
            </select></>}
            {selDr.type === 'fib' && <button className="fb-btn" onClick={() => props.updateDrawing(selDr.id, { extend: !selDr.extend })}>{selDr.extend ? 'Unextend' : 'Extend right'}</button>}
            {selDr.type === 'text' && <select value={selDr.size || 14} onChange={(e) => props.updateDrawing(selDr.id, { size: +e.target.value })}>{[10, 12, 14, 18, 24, 32].map((s) => <option key={s} value={s}>{s}px</option>)}</select>}
            <button className="fb-btn" title="Clone" onClick={() => props.addDrawing({ ...selDr, id: uid(), pts: selDr.pts.map((q) => ({ t: q.t, p: q.p * 1.002 })), ...(isPosition(selDr) ? { tp: selDr.tp * 1.002, sl: selDr.sl * 1.002 } : {}) })}><Icon n="clone" /></button>
            <button className="fb-btn" title="Lock" onClick={() => props.updateDrawing(selDr.id, { locked: true })}><Icon n="lock" /></button>
            <button className="fb-btn" title="Delete (Del)" onClick={() => { props.removeDrawing(selDr.id); setSelected(null); }}><Icon n="trash" /></button>
          </div>
        )}
        {posEdit && (() => {
          const dr = props.drawings.find((x) => x.id === posEdit);
          if (!dr) return null;
          return <PositionSettings drawing={dr} sym={SYM[cfg.symbol]} onClose={() => setPosEdit(null)} onSave={(patch) => { props.updateDrawing(dr.id, patch); setPosEdit(null); }} />;
        })()}
        {textEdit && (
          <input className="text-edit" autoFocus defaultValue={textEdit.value} style={{ left: textEdit.x, top: textEdit.y }}
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { setTextEdit(null); } }}
            onBlur={(e) => { const v = e.target.value.trim(); if (!v) props.removeDrawing(textEdit.id); else props.updateDrawing(textEdit.id, { text: v }); setTextEdit(null); }} />
        )}
        {cfg.replay?.mode === 'select' && <div className="replay-hint">Click a bar to start replay from there · Esc to cancel</div>}
        <button className={'auto-btn' + (autoOn ? ' on' : '')} onClick={() => engine.current?.setAuto(true)} title="Auto-fit price scale (double-click the price axis)">A</button>
      </div>
    </div>
  );
});
export default ChartCanvas;

function Legend({ L, props, pine }) {
  const { d, bar, prev } = L; const { cfg } = props;
  const up = bar.c >= bar.o; const cls = up ? 'up' : 'dn';
  const chg = prev ? bar.c - prev.c : 0; const pct = prev ? (chg / prev.c) * 100 : 0;
  const q = getQuote(d.sym.s); const live = !(cfg.replay && cfg.replay.t != null);
  const overlays = cfg.indicators.filter((i) => isOverlay(i, pine[i.id]));
  return (
    <div className="legend">
      <div className="lg-row">
        <span className="sym-dot" style={{ background: d.sym.c }}>{d.sym.s[0]}</span>
        <button className="lg-title" onClick={() => props.onSymbolClick()}>{d.sym.n} · {TF[cfg.tf].k} · {d.sym.ex}</button>
        <span className={'mkt ' + (live ? 'open' : 'replay')}>{live ? 'Open' : 'Replay'}</span>
        <span className="lg-vals">
          <i>O</i><b className={cls}>{fmtPrice(bar.o, d.sym.dp)}</b><i>H</i><b className={cls}>{fmtPrice(bar.h, d.sym.dp)}</b>
          <i>L</i><b className={cls}>{fmtPrice(bar.l, d.sym.dp)}</b><i>C</i><b className={cls}>{fmtPrice(bar.c, d.sym.dp)}</b>
          <b className={chg >= 0 ? 'up' : 'dn'}>{chg >= 0 ? '+' : ''}{fmtPrice(chg, d.sym.dp)} ({chg >= 0 ? '+' : ''}{pct.toFixed(2)}%)</b>
          <i>Vol</i><b>{fmtVol(L.rawBar.v)}</b>
        </span>
      </div>
      {live && props.settings.bidAsk && (
        <div className="lg-trade">
          <div className="tb sell"><b>{fmtPrice(q.bid, d.sym.dp)}</b><span>SELL</span></div>
          <span className="spread" title="Spread">{((Number.isFinite(q.ask - q.bid) ? q.ask - q.bid : d.sym.spread) / Math.pow(10, -d.sym.dp) / (d.sym.cat === 'Forex' && d.sym.dp % 2 ? 10 : 1)).toFixed(1)}</span>
          <div className="tb buy"><b>{fmtPrice(q.ask, d.sym.dp)}</b><span>BUY</span></div>
        </div>
      )}
      {overlays.map((ind) => <IndRow key={ind.id} ind={ind} st={pine[ind.id]} vals={L.vals[ind.id]} dp={d.sym.dp} props={props} />)}
    </div>
  );
}

// Inputs shown after the name, like TradingView's status line ("RSI 14 close").
function inputSummary(st, ind) {
  const list = (st?.inputs || []).filter((m) => m.display !== 'none' && m.type !== 'color' && m.type !== 'text_area');
  return list.map((m) => { const v = ind.inputs?.[m.title ?? m.name] ?? m.defval; return typeof v === 'boolean' ? (v ? 'on' : 'off') : String(v); }).join(' ');
}

function IndRow({ ind, st, vals, dp, props }) {
  const name = st?.meta?.shorttitle || st?.meta?.title || ind.meta?.shorttitle || ind.meta?.title || props.scripts[ind.script]?.name || 'Script';
  const status = st?.status || 'loading';
  return (
    <div className={'lg-ind' + (ind.hidden ? ' off' : '')}>
      <span className="nm">{name} <span className="dim">{inputSummary(st, ind)}</span></span>
      {status === 'loading' && <span className="lg-load" title="Calculating…" />}
      {status === 'error' && <span className="lg-err" title={st.error}>⚠ {String(st.error).split('\n')[0].slice(0, 80)}</span>}
      {status === 'ready' && (vals || []).map((v) => <span key={v.key} title={v.title} style={{ color: v.color }}>{fmtValue(v.value, st, dp)}</span>)}
      {status === 'ready' && st.strategy && (() => { const k = st.strategy.stats; const pl = k.netprofit; return (
        <span className="lg-strat" title={`Equity ${fmtPrice(k.equity, 2)} ${k.currency || ''} · max drawdown ${fmtPrice(k.maxDrawdown, 2)}`}>
          P/L <b className={pl >= 0 ? 'up' : 'dn'}>{pl >= 0 ? '+' : ''}{fmtPrice(pl, 2)}</b> · {k.trades} trades{k.trades ? ` · ${Math.round((k.wins / k.trades) * 100)}% win` : ''}
        </span>); })()}
      {status === 'ready' && st.warnings?.length > 0 && <span className="lg-warn" title={st.warnings.join('\n')}>!</span>}
      <span className="lg-btns">
        <button title={ind.hidden ? 'Show' : 'Hide'} onClick={() => props.onIndicatorChange(ind.id, { hidden: !ind.hidden })}><Icon n={ind.hidden ? 'eyeoff' : 'eye'} /></button>
        <button title="Settings" onClick={() => props.onIndicatorEdit(ind.id)}><Icon n="gear" /></button>
        {props.onIndicatorSource && <button title="Source code" onClick={() => props.onIndicatorSource(ind)}><Icon n="code" /></button>}
        <button title="Remove" onClick={() => props.onIndicatorRemove(ind.id)}><Icon n="x" /></button>
      </span>
    </div>
  );
}
