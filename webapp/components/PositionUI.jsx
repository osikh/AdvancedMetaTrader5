'use client';
// Settings dialog for the Long / Short position tools (Inputs · Style · Visibility), modelled on TradingView's.
import React, { useEffect, useRef, useState } from 'react';
import { Modal } from './Dialogs';
import { Icon } from './Icons';
import { TOOLS } from '../lib/config';
import { fmtPrice } from '../lib/format';
import {
  POS_DEFAULTS, SETTING_KEYS, STAT_KEYS, VIS_KEYS, CURRENCIES, settingsOf, positionStats, mintickOf, currencyOf,
  loadTemplate, saveTemplate, clearTemplate, parseColor, toRgba,
} from '../lib/position';

const round = (v, dp) => (Number.isFinite(v) ? +v.toFixed(dp) : v);

// Number field that lets you type freely ("0.", "-", "") and reports only valid numbers.
function Num({ value, onChange, step = 'any', min, dp, width = 120 }) {
  const fmt = (v) => (v == null || !Number.isFinite(v) ? '' : dp != null ? v.toFixed(dp) : String(v));
  const [text, setText] = useState(fmt(value));
  const focused = useRef(false);
  useEffect(() => { if (!focused.current) setText(fmt(value)); }, [value, dp]);
  return (
    <input type="number" className="pos-num" style={{ width }} value={text} step={step} min={min}
      onFocus={(e) => { focused.current = true; e.target.select(); }}
      onBlur={() => { focused.current = false; setText(fmt(value)); }}
      onChange={(e) => { setText(e.target.value); const v = parseFloat(e.target.value); if (Number.isFinite(v) && (min == null || v >= min)) onChange(v); }} />
  );
}

// Colour + opacity, stored as rgba().
function ColorAlpha({ value, onChange, alpha = true }) {
  const { hex, a } = parseColor(value);
  return (
    <span className="pos-color">
      <input type="color" value={hex} onChange={(e) => onChange(alpha ? toRgba(e.target.value, a) : e.target.value)} />
      {alpha && <input type="range" min="0" max="100" value={Math.round(a * 100)} title={`Opacity ${Math.round(a * 100)}%`} onChange={(e) => onChange(toRgba(hex, +e.target.value / 100))} />}
      {alpha && <span className="dim pos-alpha">{Math.round(a * 100)}%</span>}
    </span>
  );
}

function StatsPicker({ stats, onChange }) {
  const [open, setOpen] = useState(null); // fixed-position anchor {left, bottom} (the dialog body scrolls and would clip it)
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('pointerdown', h);
    return () => document.removeEventListener('pointerdown', h);
  }, [open]);
  const on = STAT_KEYS.filter(([k]) => stats[k]).map(([, l]) => l);
  return (
    <div className="pos-stats" ref={ref}>
      <button className="pos-select" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setOpen((o) => (o ? null : { left: r.left, bottom: window.innerHeight - r.top + 4 })); }}><span>{on.length ? on.join(', ') : 'None'}</span><Icon n="chev" size={14} /></button>
      {open && (
        <div className="pos-stats-menu" style={open}>
          {STAT_KEYS.map(([k, label]) => (
            <label key={k} className="frow chk"><input type="checkbox" checked={!!stats[k]} onChange={(e) => onChange({ ...stats, [k]: e.target.checked })} />{label}</label>
          ))}
        </div>
      )}
    </div>
  );
}

export function PositionSettings({ drawing, sym, onSave, onClose }) {
  const [dr, setDr] = useState(() => ({ ...drawing, ...settingsOf(drawing), stats: { ...settingsOf(drawing).stats }, vis: { ...settingsOf(drawing).vis } }));
  const [tab, setTab] = useState('inputs');
  const [renaming, setRenaming] = useState(false);
  const [tplOpen, setTplOpen] = useState(false);
  const set = (patch) => setDr((d) => ({ ...d, ...patch }));
  const st = positionStats(dr, sym);
  const tick = mintickOf(sym), dp = sym.dp ?? 2, dir = dr.type === 'long' ? 1 : -1;
  const ccy = currencyOf(dr, sym);
  const defName = TOOLS[dr.type].name;

  // levels: ticks and price are two views of the same distance from the entry
  const setEntry = (p) => set({ pts: dr.pts.map((q) => ({ ...q, p })) });
  const setTp = (p) => set({ tp: round(p, dp) });
  const setSl = (p) => set({ sl: round(p, dp) });
  const setRiskMode = (m) => {
    if (m === dr.riskMode) return;
    const v = m === '%' ? (dr.account ? (dr.risk / dr.account) * 100 : 0) : (dr.account * dr.risk) / 100;
    set({ riskMode: m, risk: round(v, 2) });
  };
  const applySettings = (s) => setDr((d) => ({ ...d, ...s, stats: { ...s.stats }, vis: { ...s.vis } }));
  const save = () => {
    const patch = { name: dr.name && dr.name !== defName ? dr.name : undefined, pts: dr.pts, tp: dr.tp, sl: dr.sl };
    for (const k of SETTING_KEYS) patch[k] = dr[k];
    onSave(patch);
  };
  const levelOk = dir > 0 ? dr.tp > dr.pts[0].p && dr.sl < dr.pts[0].p : dr.tp < dr.pts[0].p && dr.sl > dr.pts[0].p;

  const title = (
    <span className="pos-title">
      {renaming
        ? <input autoFocus defaultValue={dr.name || defName} onBlur={(e) => { set({ name: e.target.value.trim() || undefined }); setRenaming(false); }} onKeyDown={(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') setRenaming(false); }} />
        : <>{dr.name || defName}<button className="tbtn" title="Rename" onClick={() => setRenaming(true)}><Icon n="pencil" size={18} /></button></>}
    </span>
  );

  return (
    <Modal title={title} onClose={onClose} width={440}
      footer={<>
        <div className="pos-tpl">
          <button className="btn ghost" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setTplOpen((o) => (o ? false : { left: r.left, bottom: window.innerHeight - r.top + 4 })); }}>Template <Icon n="chev" size={12} /></button>
          {tplOpen && (
            <div className="menu pos-tpl-menu" style={tplOpen} onMouseLeave={() => setTplOpen(false)}>
              <button className="mi" onClick={() => { saveTemplate(dr.type, settingsOf(dr)); setTplOpen(false); }}>Save as default</button>
              <button className="mi" onClick={() => { applySettings(loadTemplate(dr.type)); setTplOpen(false); }}>Apply default</button>
              <button className="mi" onClick={() => { clearTemplate(dr.type); applySettings(POS_DEFAULTS); setTplOpen(false); }}>Reset to factory settings</button>
            </div>
          )}
        </div>
        <span className="grow" />
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={!levelOk} title={levelOk ? '' : dir > 0 ? 'Target must be above and stop below the entry' : 'Target must be below and stop above the entry'} onClick={save}>Ok</button>
      </>}>
      <div className="ind-tabs">
        {[['inputs', 'Inputs'], ['style', 'Style'], ['vis', 'Visibility']].map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}
      </div>

      {tab === 'inputs' && (
        <div className="form pos-form">
          <div className="frow"><span>Account size</span><span className="inp-line">
            <Num value={dr.account} min={0} onChange={(v) => set({ account: v })} />
            <select value={dr.accountCcy} onChange={(e) => set({ accountCcy: e.target.value })}>{CURRENCIES.map((c) => <option key={c} value={c}>{c === 'default' ? 'Default' : c}</option>)}</select>
          </span></div>
          <div className="frow"><span>Lot size</span><Num value={dr.lot} min={0} onChange={(v) => set({ lot: v })} /></div>
          <div className="frow"><span>Risk</span><span className="inp-line">
            <Num value={dr.risk} min={0} onChange={(v) => set({ risk: v })} />
            <select value={dr.riskMode} onChange={(e) => setRiskMode(e.target.value)}><option value="%">%</option><option value="amount">{ccy}</option></select>
          </span></div>
          <div className="frow"><span>Entry price</span><Num value={dr.pts[0].p} dp={dp} step={tick} onChange={setEntry} /></div>
          <div className="frow"><span>Leverage</span><Num value={dr.leverage} min={0} dp={1} onChange={(v) => set({ leverage: v })} /></div>

          <div className="inp-group">Profit level</div>
          <div className="frow"><span>Ticks</span><Num value={st.tpTicks} min={0} step={1} dp={0} onChange={(v) => setTp(dr.pts[0].p + dir * v * tick)} /></div>
          <div className="frow"><span>Price</span><Num value={dr.tp} dp={dp} step={tick} onChange={setTp} /></div>

          <div className="inp-group">Stop level</div>
          <div className="frow"><span>Ticks</span><Num value={st.slTicks} min={0} step={1} dp={0} onChange={(v) => setSl(dr.pts[0].p - dir * v * tick)} /></div>
          <div className="frow"><span>Price</span><Num value={dr.sl} dp={dp} step={tick} onChange={setSl} /></div>

          <div className="frow"><span>QTY precision</span>
            <select value={dr.qtyPrec} onChange={(e) => set({ qtyPrec: e.target.value })}>
              <option value="default">Default</option>{[0, 1, 2, 3, 4, 5, 6, 7, 8].map((n) => <option key={n} value={String(n)}>{n}</option>)}
            </select>
          </div>
          {!levelOk && <p className="lg-err" style={{ whiteSpace: 'normal' }}>{dir > 0 ? 'For a long position the target must be above the entry and the stop below it.' : 'For a short position the target must be below the entry and the stop above it.'}</p>}
          <p className="dim pos-summary">Qty {st.qty.toFixed(st.prec)} · risk {st.riskAmt.toFixed(2)} {ccy} · R/R {st.rr.toFixed(2)} · entry {fmtPrice(dr.pts[0].p, dp)}</p>
        </div>
      )}

      {tab === 'style' && (
        <div className="form pos-form">
          <div className="frow"><span>Lines</span><span className="inp-line">
            <ColorAlpha alpha={false} value={dr.lineColor} onChange={(v) => set({ lineColor: v })} />
            <select value={dr.lineWidth} onChange={(e) => set({ lineWidth: +e.target.value })}>{[1, 2, 3, 4].map((w) => <option key={w} value={w}>{w}px</option>)}</select>
          </span></div>
          <div className="frow"><span>Stop color</span><ColorAlpha value={dr.stopColor} onChange={(v) => set({ stopColor: v })} /></div>
          <div className="frow"><span>Target color</span><ColorAlpha value={dr.targetColor} onChange={(v) => set({ targetColor: v })} /></div>
          <div className="frow"><span>Text</span><span className="inp-line">
            <ColorAlpha alpha={false} value={dr.textColor} onChange={(v) => set({ textColor: v })} />
            <select value={dr.textSize} onChange={(e) => set({ textSize: +e.target.value })}>{[10, 11, 12, 14, 16, 20, 24, 28].map((s) => <option key={s} value={s}>{s}</option>)}</select>
          </span></div>
          <label className="frow chk"><input type="checkbox" checked={dr.priceLabels} onChange={(e) => set({ priceLabels: e.target.checked })} />Price labels</label>
          <div className="inp-group">Info</div>
          <div className="frow"><span>Stats</span><StatsPicker stats={dr.stats} onChange={(stats) => set({ stats })} /></div>
          <label className="frow chk"><input type="checkbox" checked={dr.compact} onChange={(e) => set({ compact: e.target.checked })} />Compact stats mode</label>
          <label className="frow chk"><input type="checkbox" checked={dr.alwaysStats} onChange={(e) => set({ alwaysStats: e.target.checked })} />Always show stats</label>
        </div>
      )}

      {tab === 'vis' && (
        <div className="form pos-form">
          <p className="dim" style={{ margin: '0 0 4px' }}>Show this drawing on these timeframes:</p>
          {VIS_KEYS.map(([k, label]) => (
            <label key={k} className="frow chk"><input type="checkbox" checked={dr.vis[k] !== false} onChange={(e) => set({ vis: { ...dr.vis, [k]: e.target.checked } })} />{label}</label>
          ))}
        </div>
      )}
    </Modal>
  );
}
