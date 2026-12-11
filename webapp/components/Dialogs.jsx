'use client';
import React, { useEffect, useMemo, useState } from 'react';
import { Icon } from './Icons';
import { SYMBOLS, SYM, getQuote } from '../lib/data';
import { DEFAULT_SETTINGS, CHART_TYPES } from '../lib/config';
import { fmtPrice } from '../lib/format';

export function Modal({ title, label, onClose, children, width = 520, footer }) {
  useEffect(() => { const k = (e) => { if (e.key === 'Escape') onClose(); }; document.addEventListener('keydown', k); return () => document.removeEventListener('keydown', k); }, [onClose]);
  return (
    <div className="overlay" onPointerDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="modal" style={{ width }} role="dialog" aria-label={label || (typeof title === 'string' ? title : undefined)}>
        <div className="mh"><b>{title}</b><button className="tbtn" onClick={onClose} aria-label="Close"><Icon n="x" /></button></div>
        <div className="mb">{children}</div>
        {footer && <div className="mf">{footer}</div>}
      </div>
    </div>
  );
}

const MAX_ROWS = 200;
export function SymbolSearch({ initial = '', onPick, onClose, title = 'Symbol search' }) {
  const [q, setQ] = useState(initial); const [cat, setCat] = useState('All'); const [hi, setHi] = useState(0);
  const cats = useMemo(() => ['All', ...Array.from(new Set(SYMBOLS.map((s) => s.cat)))], []);
  // MT5 brokers can list thousands of symbols: rank (exact, prefix, Market Watch first) and render the top rows
  const all = useMemo(() => {
    const ql = q.trim().toLowerCase();
    const rank = (s) => { const n = s.s.toLowerCase(); return (n === ql ? 0 : n.startsWith(ql) ? 1 : n.includes(ql) ? 2 : 3) * 2 + (s.visible === false ? 1 : 0); };
    return SYMBOLS.filter((s) => (cat === 'All' || s.cat === cat) && (s.s + ' ' + s.n).toLowerCase().includes(ql))
      .map((s, i) => [rank(s), i, s]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
  }, [q, cat]);
  const res = all.slice(0, MAX_ROWS);
  useEffect(() => setHi(0), [q, cat]);
  return (
    <Modal title={title} onClose={onClose} width={640}>
      <div className="ss-input"><Icon n="search" size={20} /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Symbol, e.g. XAUUSD"
        onKeyDown={(e) => { if (e.key === 'Enter' && res[hi]) onPick(res[hi].s); if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(res.length - 1, h + 1)); } if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); } }} /></div>
      <div className="chips">{cats.map((c) => <button key={c} className={'chip' + (cat === c ? ' on' : '')} onClick={() => setCat(c)}>{c}</button>)}</div>
      <div className="ss-list">
        {res.map((s, i) => { const qq = getQuote(s.s); return (
          <button key={s.s} className={'ss-row' + (i === hi ? ' on' : '')} onMouseEnter={() => setHi(i)} onClick={() => onPick(s.s)}>
            <span className="sym-dot" style={{ background: s.c }}>{s.s[0]}</span><b>{s.s}</b><span className="grow dim">{s.n}</span>
            <span className="ss-px">{fmtPrice(qq.price, s.dp)}</span><span className="dim ss-ex">{s.cat.toLowerCase()} · {s.ex}</span>
          </button>); })}
        {all.length > res.length && <div className="empty"><p>Showing {res.length} of {all.length} symbols · type to narrow down</p></div>}
        {!res.length && <div className="empty"><p>No symbols match “{q}”.</p></div>}
      </div>
    </Modal>
  );
}

// Indicator dialogs live in PineUI.jsx (generated from each Pine script's inputs and plots).

function Color({ label, k, s, set }) { return <label className="frow"><span>{label}</span><input type="color" value={s[k]} onChange={(e) => set({ ...s, [k]: e.target.value })} /></label>; }
function Check({ label, k, s, set }) { return <label className="frow chk"><input type="checkbox" checked={!!s[k]} onChange={(e) => set({ ...s, [k]: e.target.checked })} /><span>{label}</span></label>; }
function Style({ label, k, s, set }) {
  return <label className="frow"><span>{label}</span><select value={s[k]} onChange={(e) => set({ ...s, [k]: e.target.value })}><option value="solid">Solid</option><option value="dashed">Dashed</option><option value="dotted">Dotted</option></select></label>;
}
export function SettingsDialog({ settings, chartType, onChartType, onSave, onPreview, onClose }) {
  const [s, set] = useState(settings); const [tab, setTab] = useState('symbol');
  useEffect(() => { onPreview && onPreview(s); }, [s]);
  const tabs = [['symbol', 'Symbol'], ['lines', 'Scales & lines'], ['canvas', 'Canvas']];
  return (
    <Modal title="Chart settings" onClose={onClose} width={620}
      footer={<><button className="btn ghost" onClick={() => set(DEFAULT_SETTINGS)}>Reset to defaults</button><span className="grow" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => onSave(s)}>Ok</button></>}>
      <div className="settings">
        <div className="stabs">{tabs.map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}</button>)}</div>
        <div className="form">
          {tab === 'symbol' && <>
            <label className="frow"><span>Chart type</span><select value={chartType} onChange={(e) => onChartType(e.target.value)}>{CHART_TYPES.map((c) => <option key={c.k} value={c.k}>{c.label}</option>)}</select></label>
            <div className="fsec">Candles</div>
            <div className="frow"><span>Body</span><span className="pair"><Check label="" k="showBody" s={s} set={set} /><input type="color" value={s.upBody} onChange={(e) => set({ ...s, upBody: e.target.value })} title="Up" /><input type="color" value={s.downBody} onChange={(e) => set({ ...s, downBody: e.target.value })} title="Down" /></span></div>
            <div className="frow"><span>Borders</span><span className="pair"><Check label="" k="showBorder" s={s} set={set} /><input type="color" value={s.upBorder} onChange={(e) => set({ ...s, upBorder: e.target.value })} title="Up" /><input type="color" value={s.downBorder} onChange={(e) => set({ ...s, downBorder: e.target.value })} title="Down" /></span></div>
            <div className="frow"><span>Wick</span><span className="pair"><Check label="" k="showWick" s={s} set={set} /><input type="color" value={s.upWick} onChange={(e) => set({ ...s, upWick: e.target.value })} title="Up" /><input type="color" value={s.downWick} onChange={(e) => set({ ...s, downWick: e.target.value })} title="Down" /></span></div>
            <div className="fsec">Line &amp; area</div>
            <Color label="Line color" k="lineColor" s={s} set={set} />
            <label className="frow"><span>Line width</span><select value={s.lineWidth} onChange={(e) => set({ ...s, lineWidth: +e.target.value })}>{[1, 2, 3, 4].map((w) => <option key={w} value={w}>{w}px</option>)}</select></label>
            <div className="fsec">Presets</div>
            <div className="frow"><span>Candle colors</span><span className="pair">
              <button className="btn ghost" onClick={() => set({ ...s, upBody: '#ffffff', upBorder: '#ffffff', upWick: '#ffffff', downBody: '#f23645', downBorder: '#f23645', downWick: '#f23645' })}>White / red</button>
              <button className="btn ghost" onClick={() => set({ ...s, upBody: '#089981', upBorder: '#089981', upWick: '#089981', downBody: '#f23645', downBorder: '#f23645', downWick: '#f23645' })}>Classic</button>
              <button className="btn ghost" onClick={() => set({ ...s, upBody: '#2962ff', upBorder: '#2962ff', upWick: '#2962ff', downBody: '#ff9800', downBorder: '#ff9800', downWick: '#ff9800' })}>Blue / orange</button>
            </span></div>
          </>}
          {tab === 'lines' && <>
            <div className="fsec">Last price line</div>
            <Check label="Show price line" k="priceLine" s={s} set={set} />
            <label className="frow"><span>Color</span><span className="pair"><select value={s.priceLineMode} onChange={(e) => set({ ...s, priceLineMode: e.target.value })}><option value="candle">Follow candle</option><option value="custom">Custom</option></select>{s.priceLineMode === 'custom' && <input type="color" value={s.priceLineColor} onChange={(e) => set({ ...s, priceLineColor: e.target.value })} />}</span></label>
            <Style label="Style" k="priceLineStyle" s={s} set={set} />
            <label className="frow"><span>Width</span><select value={s.priceLineWidth} onChange={(e) => set({ ...s, priceLineWidth: +e.target.value })}>{[1, 2, 3].map((w) => <option key={w} value={w}>{w}px</option>)}</select></label>
            <Check label="Countdown to bar close" k="countdown" s={s} set={set} />
            <div className="fsec">Bid &amp; ask</div>
            <Check label="Show bid and ask lines" k="bidAsk" s={s} set={set} />
            <Color label="Bid color" k="bidColor" s={s} set={set} />
            <Color label="Ask color" k="askColor" s={s} set={set} />
            <Style label="Style" k="bidAskStyle" s={s} set={set} />
            <div className="fsec">Previous close</div>
            <Check label="Show previous day close" k="prevClose" s={s} set={set} />
            <Color label="Color" k="prevCloseColor" s={s} set={set} />
          </>}
          {tab === 'canvas' && <>
            <div className="fsec">Background</div>
            <Color label="Background" k="bg" s={s} set={set} />
            <div className="fsec">Grid</div>
            <Check label="Vertical grid lines" k="gridV" s={s} set={set} />
            <Check label="Horizontal grid lines" k="gridH" s={s} set={set} />
            <Color label="Grid color" k="gridColor" s={s} set={set} />
            <Style label="Grid style" k="gridStyle" s={s} set={set} />
            <div className="fsec">Crosshair</div>
            <Color label="Line color" k="crossColor" s={s} set={set} />
            <Style label="Line style" k="crossStyle" s={s} set={set} />
            <label className="frow"><span>Line width</span><select value={s.crossWidth} onChange={(e) => set({ ...s, crossWidth: +e.target.value })}>{[1, 2, 3].map((w) => <option key={w} value={w}>{w}px</option>)}</select></label>
            <Color label="Label background" k="crossLabelBg" s={s} set={set} />
            <div className="fsec">Scales</div>
            <Color label="Text color" k="text" s={s} set={set} />
            <Color label="Lines (borders)" k="border" s={s} set={set} />
            <label className="frow"><span>Font size</span><select value={s.fontSize} onChange={(e) => set({ ...s, fontSize: +e.target.value })}>{[10, 11, 12, 13, 14].map((w) => <option key={w} value={w}>{w}px</option>)}</select></label>
            <Check label="Symbol watermark" k="watermark" s={s} set={set} />
            <div className="fsec">Themes</div>
            <div className="frow"><span>Preset</span><span className="pair">
              <button className="btn ghost" onClick={() => set({ ...s, bg: '#000000', gridColor: '#16191f', text: '#b2b5be', border: '#2a2e39' })}>Black</button>
              <button className="btn ghost" onClick={() => set({ ...s, bg: '#131722', gridColor: '#1e2230', text: '#b2b5be', border: '#2a2e39' })}>Dark blue</button>
              <button className="btn ghost" onClick={() => set({ ...s, bg: '#ffffff', gridColor: '#f0f3fa', text: '#131722', border: '#e0e3eb', crossColor: '#9598a1', upBody: '#089981', upBorder: '#089981', upWick: '#089981' })}>Light</button>
            </span></div>
          </>}
        </div>
      </div>
    </Modal>
  );
}

export function AlertDialog({ alert, onSave, onClose }) {
  const [a, setA] = useState(alert); const S = SYM[a.symbol]; const q = getQuote(a.symbol);
  return (
    <Modal title={alert.id ? 'Edit alert' : `Create alert on ${a.symbol}`} onClose={onClose} width={440}
      footer={<><span className="grow" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => onSave(a)}>{alert.id ? 'Save' : 'Create'}</button></>}>
      <div className="form">
        <label className="frow"><span>Symbol</span><select value={a.symbol} onChange={(e) => { const px = getQuote(e.target.value).price; setA({ ...a, symbol: e.target.value, value: Number.isFinite(px) ? +px.toFixed(SYM[e.target.value].dp) : a.value }); }}>{SYMBOLS.map((s) => <option key={s.s} value={s.s}>{s.s}</option>)}</select></label>
        <label className="frow"><span>Condition</span><select value={a.cond} onChange={(e) => setA({ ...a, cond: e.target.value })}>
          <option value="cross">Crossing</option><option value="up">Crossing up</option><option value="down">Crossing down</option><option value="gt">Greater than</option><option value="lt">Less than</option></select></label>
        <label className="frow"><span>Price</span><input type="number" step={Math.pow(10, -S.dp)} value={a.value} onChange={(e) => setA({ ...a, value: +e.target.value })} /></label>
        <div className="frow"><span /><span className="dim small">Current: {fmtPrice(q.price, S.dp)} · <button className="link" onClick={() => setA({ ...a, value: +q.price.toFixed(S.dp) })}>use current</button></span></div>
        <div className="frow"><span>Trigger</span><span className="seg">
          <button className={a.freq === 'once' ? 'on' : ''} onClick={() => setA({ ...a, freq: 'once' })}>Only once</button>
          <button className={a.freq === 'every' ? 'on' : ''} onClick={() => setA({ ...a, freq: 'every' })}>Every time</button></span></div>
        <label className="frow"><span>Message</span><input value={a.message} placeholder={`${a.symbol} alert`} onChange={(e) => setA({ ...a, message: e.target.value })} /></label>
        <div className="fsec">Notifications</div>
        <label className="frow chk"><input type="checkbox" checked={a.popup} onChange={(e) => setA({ ...a, popup: e.target.checked })} /><span>Show pop-up</span></label>
        <label className="frow chk"><input type="checkbox" checked={a.sound} onChange={(e) => setA({ ...a, sound: e.target.checked })} /><span>Play sound</span></label>
      </div>
    </Modal>
  );
}

export function SnapshotDialog({ url, onClose }) {
  const [msg, setMsg] = useState('');
  const copy = async () => {
    try { const blob = await (await fetch(url)).blob(); await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]); setMsg('Copied to clipboard'); }
    catch { setMsg('Copy is blocked here: right-click the image and choose “Copy image” or “Save image as”.'); }
  };
  return (
    <Modal title="Snapshot" onClose={onClose} width={760} footer={<><span className="dim small grow">{msg}</span><button className="btn primary" onClick={copy}>Copy image</button></>}>
      <img src={url} alt="Chart snapshot" style={{ width: '100%', borderRadius: 4, display: 'block' }} />
    </Modal>
  );
}

export function Toasts({ toasts, onClose }) {
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className="toast"><Icon n="alarm" size={20} /><div className="grow"><b>{t.title}</b><div className="dim small">{t.text}</div></div><button className="tbtn" onClick={() => onClose(t.id)}><Icon n="x" size={16} /></button></div>
      ))}
    </div>
  );
}
export { useMemo };
