'use client';
// PineTS user interface: indicator picker, generated settings dialog, and the docked Pine Editor.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Icon } from './Icons';
import { Modal } from './Dialogs';
import { SYMBOLS, TFS } from '../lib/data';
import { PINE_TF, tickerIdOf } from '../lib/pine/market';
import { BUILTIN_SCRIPTS } from '../lib/pine/builtins';
import { scanDeclaration, NEW_SCRIPT } from '../lib/pine/model';
import { pineEngine } from '../lib/pine/engine';

// ------------------------------------------------------------------ indicator picker
export function IndicatorsDialog({ userScripts, current, onAdd, onEdit, onNew, onClose }) {
  const [q, setQ] = useState('');
  const [tab, setTab] = useState('builtin');
  const match = (s) => (s.name + ' ' + (s.short || '') + ' ' + (s.desc || '')).toLowerCase().includes(q.toLowerCase());
  const list = (tab === 'builtin' ? BUILTIN_SCRIPTS : userScripts).filter(match);
  return (
    <Modal title="Indicators" onClose={onClose} width={600}>
      <div className="ss-input"><Icon n="search" size={20} /><input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search indicators and scripts" /></div>
      <div className="ind-tabs">
        <button className={tab === 'builtin' ? 'on' : ''} onClick={() => setTab('builtin')}>Built-ins</button>
        <button className={tab === 'user' ? 'on' : ''} onClick={() => setTab('user')}>My scripts{userScripts.length ? ` (${userScripts.length})` : ''}</button>
        <span className="grow" />
        <button onClick={onNew} title="Open a new script in the Pine Editor"><Icon n="plus" size={18} /> New Pine script</button>
      </div>
      <div className="ss-list">
        {list.map((s) => {
          const d = scanDeclaration(s.source); const n = current.filter((i) => i.script === s.id).length;
          const lib = d.kind === 'library';
          return (
            <button key={s.id} className="ss-row" onClick={() => !lib && onAdd(s)} title={lib ? 'Libraries are imported by other scripts, not added to the chart' : ''}>
              <Icon n={s.builtin || s.id.startsWith('builtin:') ? 'fx' : 'code'} size={20} /><b>{s.name}</b>
              <span className="grow dim">{s.desc || (lib ? 'Library' : d.kind === 'strategy' ? 'Strategy' : '')}</span>
              <span className="dim">{lib ? 'Library' : d.overlay ? 'On chart' : 'New pane'}</span>
              {n > 0 && <span className="cnt">{n}</span>}
              <span className="row-act"><span role="button" title={tab === 'user' ? 'Edit in Pine Editor' : 'View source'} onClick={(e) => { e.stopPropagation(); onEdit(s); }}><Icon n="code" size={18} /></span></span>
            </button>
          );
        })}
        {!list.length && <div className="empty"><p>{tab === 'user' ? 'No scripts yet. Write one in the Pine Editor, or paste a TradingView script.' : `Nothing matches “${q}”.`}</p></div>}
      </div>
    </Modal>
  );
}

// ------------------------------------------------------------------ settings (generated from the script)
const TF_OPTIONS = [['', 'Chart'], ...TFS.map((t) => [PINE_TF[t.k], t.label])];
function splitColor(c) {
  const h = String(c || '#000000').replace('#', '');
  const rgb = '#' + (h.length >= 6 ? h.slice(0, 6) : '000000');
  const a = h.length === 8 ? parseInt(h.slice(6, 8), 16) / 255 : 1;
  return [rgb, a];
}
const joinColor = (rgb, a) => rgb + Math.round(Math.max(0, Math.min(1, a)) * 255).toString(16).padStart(2, '0').toUpperCase();

function ColorField({ value, onChange }) {
  const [rgb, a] = splitColor(value);
  return (
    <span className="inp-line">
      <input type="color" value={rgb} onChange={(e) => onChange(joinColor(e.target.value, a))} />
      <input className="alpha" type="range" min="0" max="100" value={Math.round(a * 100)} title={`Opacity ${Math.round(a * 100)}%`} onChange={(e) => onChange(joinColor(rgb, +e.target.value / 100))} />
    </span>
  );
}

function InputField({ m, value, set }) {
  const opts = Array.isArray(m.options) && m.options.length ? m.options : null;
  switch (m.type) {
    case 'bool': return <input type="checkbox" checked={!!value} onChange={(e) => set(e.target.checked)} />;
    case 'int': case 'float': case 'price':
      if (opts) return <select value={String(value)} onChange={(e) => set(+e.target.value)}>{opts.map((o) => <option key={o} value={String(o)}>{String(o)}</option>)}</select>;
      return <input type="number" value={value ?? ''} min={m.minval} max={m.maxval} step={m.step ?? (m.type === 'int' ? 1 : 'any')}
        onChange={(e) => { const v = e.target.value === '' ? m.defval : m.type === 'int' ? Math.round(+e.target.value) : +e.target.value; set(v); }} />;
    case 'source': return <select value={String(value)} onChange={(e) => set(e.target.value)}>{(opts || ['open', 'high', 'low', 'close', 'hl2', 'hlc3', 'ohlc4', 'hlcc4']).map((o) => <option key={o} value={o}>{o}</option>)}</select>;
    case 'color': return <ColorField value={value} onChange={set} />;
    case 'timeframe': return <select value={String(value ?? '')} onChange={(e) => set(e.target.value)}>{(opts ? opts.map((o) => [o, o || 'Chart']) : TF_OPTIONS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>;
    case 'symbol': return <select value={String(value ?? '')} onChange={(e) => set(e.target.value)}><option value="">Chart symbol</option>{SYMBOLS.map((s) => <option key={s.s} value={tickerIdOf(s.s)}>{s.s} · {s.n}</option>)}</select>;
    case 'text_area': return <textarea value={value ?? ''} onChange={(e) => set(e.target.value)} />;
    case 'time': {
      const ms = +value || Date.now(); const local = new Date(ms - new Date(ms).getTimezoneOffset() * 60000).toISOString().slice(0, 16);
      return <input type="datetime-local" value={local} onChange={(e) => set(new Date(e.target.value).getTime())} />;
    }
    default:
      if (opts) return <select value={String(value)} onChange={(e) => set(e.target.value)}>{opts.map((o) => <option key={String(o)} value={String(o)}>{String(o)}</option>)}</select>;
      return <input type="text" value={value ?? ''} onChange={(e) => set(e.target.value)} />;
  }
}

const STYLE_KINDS = { line: 1, candle: 1, bar: 1, shape: 1, char: 1, arrow: 1, hline: 1, fill: 1, bg: 1, barcolor: 1 };
const KIND_LABEL = { hline: 'Line', fill: 'Fill', bg: 'Background', barcolor: 'Bar color', shape: 'Shape', char: 'Character', arrow: 'Arrows', candle: 'Candles', bar: 'Bars' };

// state: the chart's PineTS result for this indicator ({ inputs, plots, palette, error })
export function IndicatorSettings({ ind, script, state, onSave, onClose }) {
  const [inputs, setInputs] = useState({ ...(ind.inputs || {}) });
  const [styles, setStyles] = useState(JSON.parse(JSON.stringify(ind.styles || {})));
  const [meta, setMeta] = useState(state?.inputs || []);
  const [tab, setTab] = useState('inputs');
  // no result yet (or it failed before scanning): ask the worker to scan the script
  useEffect(() => { if (!meta.length && script) pineEngine()?.inspect(script.source).then((r) => r?.ok && setMeta(r.inputs || [])); }, []);
  const keyOf = (m) => m.title ?? m.name;
  const valueOf = (m) => (keyOf(m) in inputs ? inputs[keyOf(m)] : m.defval);
  const setInput = (m, v) => setInputs((o) => { const n = { ...o }; if (v === m.defval) delete n[keyOf(m)]; else n[keyOf(m)] = v; return n; });
  const plots = (state?.plots || []).filter((p) => STYLE_KINDS[p.kind]);
  const setStyle = (k, patch) => setStyles((s) => ({ ...s, [k]: { ...(s[k] || {}), ...patch } }));
  const defColor = (p) => {
    if (p.opts.color) return p.opts.color;
    const ser = state?.series?.[p.key]; const pal = state?.palette || [];
    if (ser?.c) for (let i = state.n - 1; i >= 0; i--) { const k = ser.c[i]; if (k >= 0 && pal[k]) return pal[k]; }
    return '#2962FF';
  };
  // group inputs (group=) and put inline= inputs on one row
  const rows = []; let lastGroup;
  for (const m of meta) {
    if (m.group !== lastGroup && m.group) rows.push({ group: m.group });
    lastGroup = m.group;
    const prev = rows[rows.length - 1];
    if (m.inline && prev?.inline === m.inline) prev.items.push(m); else rows.push({ inline: m.inline, items: [m] });
  }
  const title = state?.meta?.title || ind.meta?.title || script?.name || 'Indicator';
  return (
    <Modal title={title} onClose={onClose} width={560}
      footer={<><button className="btn ghost" onClick={() => { setInputs({}); setStyles({}); }}>Defaults</button><span className="grow" /><button className="btn ghost" onClick={onClose}>Cancel</button><button className="btn primary" onClick={() => onSave({ inputs, styles })}>Ok</button></>}>
      <div className="ind-tabs">
        <button className={tab === 'inputs' ? 'on' : ''} onClick={() => setTab('inputs')}>Inputs</button>
        <button className={tab === 'style' ? 'on' : ''} onClick={() => setTab('style')}>Style</button>
      </div>
      {tab === 'inputs' && (
        <div className="form">
          {!meta.length && <p className="dim">This script has no inputs.</p>}
          {rows.map((r, k) => r.group ? <div key={'g' + k} className="inp-group">{r.group}</div> : (
            <div key={k} className="frow" title={r.items[0].tooltip || ''}>
              <span>{r.items[0].title || r.items[0].name}</span>
              <span className="inp-line">
                {r.items.map((m, j) => <React.Fragment key={m.id}>{j > 0 && <span className="dim">{m.title || ''}</span>}<InputField m={m} value={valueOf(m)} set={(v) => setInput(m, v)} /></React.Fragment>)}
              </span>
            </div>
          ))}
          {state?.status === 'error' && <p className="lg-err" style={{ whiteSpace: 'normal' }}>⚠ {state.error}</p>}
        </div>
      )}
      {tab === 'style' && (
        <div className="form">
          {!plots.length && <p className="dim">{state?.status === 'ready' ? 'This script draws nothing that can be styled.' : 'Styles appear once the script has run.'}</p>}
          {plots.map((p) => {
            const st = styles[p.key] || {};
            return (
              <div key={p.key} className="style-row">
                <input type="checkbox" checked={st.visible !== false} onChange={(e) => setStyle(p.key, { visible: e.target.checked })} />
                <span>{p.title && !p.title.startsWith('#') ? p.title : KIND_LABEL[p.kind] || 'Plot'}{p.kind !== 'line' && p.title ? <span className="dim"> · {KIND_LABEL[p.kind] || p.kind}</span> : null}</span>
                {p.kind === 'line' || p.kind === 'hline'
                  ? <select value={st.linewidth || p.opts.linewidth || 1} onChange={(e) => setStyle(p.key, { linewidth: +e.target.value })}>{[1, 2, 3, 4].map((w) => <option key={w} value={w}>{w}px</option>)}</select>
                  : <span />}
                <ColorField value={st.color || defColor(p)} onChange={(c) => setStyle(p.key, { color: c })} />
              </div>
            );
          })}
          {plots.length > 0 && <p className="dim-note">A colour set here replaces the script's own (including colours it changes bar by bar). Defaults restores them.</p>}
        </div>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------ Pine Editor
// Errors from the transpiler/runtime often carry "line N" or "(N:M)"; highlight that line.
function errorLine(err) {
  const m = String(err || '').match(/line\s+(\d+)|\((\d+):\d+\)|:(\d+):\d+/i);
  return m ? +(m[1] || m[2] || m[3]) : null;
}

export function PineEditor({ userScripts, openId, onOpen, onSave, onDelete, onAddToChart, onClose, chartErrors }) {
  const all = useMemo(() => [...userScripts, ...BUILTIN_SCRIPTS.map((s) => ({ ...s, builtin: true }))], [userScripts]);
  const script = all.find((s) => s.id === openId) || null;
  const [draft, setDraft] = useState(script ? script.source : NEW_SCRIPT);
  const [typedName, setName] = useState(script ? script.name : '');
  const [nameTouched, setNameTouched] = useState(!!script); // a new script follows its indicator("…") title until renamed
  const [check, setCheck] = useState(null); // { ok, error, declaration, inputs }
  const [height, setHeight] = useState(() => { try { return +localStorage.getItem('tvclone.pine.edh') || 300; } catch { return 300; } });
  const taRef = useRef(null), gutRef = useRef(null);
  const readOnly = !!script?.builtin;
  const name = nameTouched ? typedName : scanDeclaration(draft).title;
  const dirty = script ? draft !== script.source || (!readOnly && name !== script.name) : true;

  // load a different script into the editor
  useEffect(() => { setDraft(script ? script.source : NEW_SCRIPT); setName(script ? script.name : ''); setNameTouched(!!script); }, [openId]);
  // compile check (transpile only, in the worker) as you type
  useEffect(() => {
    let live = true; const t = setTimeout(() => pineEngine()?.inspect(draft).then((r) => live && setCheck(r)), 350);
    return () => { live = false; clearTimeout(t); };
  }, [draft]);
  useEffect(() => { try { localStorage.setItem('tvclone.pine.edh', String(height)); } catch {} }, [height]);

  const save = (asNew) => {
    const d = scanDeclaration(draft);
    const nm = (asNew || readOnly ? '' : name.trim()) || d.title || 'My script';
    return onSave({ id: asNew || readOnly || !script ? null : script.id, name: asNew && script ? nm.replace(/( \(copy\))?$/, ' (copy)') : nm, source: draft });
  };
  const addToChart = () => { const s = dirty || !script || readOnly ? (readOnly && !dirty ? script : save(false)) : script; if (s) onAddToChart(s); };
  const onKey = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); if (!readOnly) save(false); return; }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); addToChart(); return; }
    if (e.key === 'Tab' && !readOnly) {
      e.preventDefault(); const ta = e.target; const { selectionStart: a, selectionEnd: b, value } = ta;
      const next = value.slice(0, a) + '    ' + value.slice(b); setDraft(next);
      requestAnimationFrame(() => { ta.selectionStart = ta.selectionEnd = a + 4; });
    }
    e.stopPropagation(); // keep chart shortcuts (symbol search, Delete, undo) out of the editor
  };
  const startDrag = (e) => {
    const y0 = e.clientY, h0 = height; const mv = (ev) => setHeight(Math.max(140, Math.min(window.innerHeight - 220, h0 + (y0 - ev.clientY))));
    const up = () => { window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); };
    window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up);
  };
  const lines = draft.split('\n').length;
  const runErr = script && chartErrors?.[script.id];
  const errLn = errorLine(check && !check.ok ? check.error : runErr);
  const gutter = Array.from({ length: lines }, (_, i) => (i + 1 === errLn ? `<b class="err">${i + 1}</b>` : String(i + 1))).join('\n');

  return (
    <div className="pine-ed" style={{ height }} onKeyDown={(e) => e.stopPropagation()}>
      <div className="pe-grip" onPointerDown={startDrag} title="Drag to resize" />
      <div className="pe-bar">
        <b><Icon n="code" size={18} /> Pine Editor</b>
        <select value={openId || ''} onChange={(e) => onOpen(e.target.value || null)} title="Open script">
          <option value="">New script…</option>
          {userScripts.length > 0 && <optgroup label="My scripts">{userScripts.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>}
          <optgroup label="Built-in (read-only)">{BUILTIN_SCRIPTS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</optgroup>
        </select>
        {!readOnly && <input value={name} onChange={(e) => { setName(e.target.value); setNameTouched(true); }} placeholder="Script name" />}
        {dirty && !readOnly && <span className="pe-dirty" title="Unsaved changes" />}
        <span className="grow" />
        {!readOnly && <button className="btn ghost sm" onClick={() => save(false)} title="Save (Ctrl+S). Charts using this script update."><Icon n="save" size={16} /> Save</button>}
        {script && !script.builtin && <button className="btn ghost sm" onClick={() => save(true)} title="Save as a new script"><Icon n="copy" size={16} /> Save as</button>}
        {script && !script.builtin && <button className="btn ghost sm" onClick={() => { if (confirm(`Delete “${script.name}”? Charts using it will show an error.`)) onDelete(script.id); }} title="Delete script"><Icon n="trash" size={16} /></button>}
        <button className="btn primary sm" onClick={addToChart} disabled={check && !check.ok} title="Add to the active chart (Ctrl+Enter)"><Icon n="plus" size={16} /> Add to chart</button>
        <button className="tbtn" onClick={onClose} title="Close editor"><Icon n="x" /></button>
      </div>
      {readOnly && <div className="pe-ro">Built-in script: read-only. <button className="btn ghost sm" onClick={() => save(true)}><Icon n="copy" size={16} /> Make an editable copy</button></div>}
      <div className="pe-body">
        <div className="pe-gutter" ref={gutRef} dangerouslySetInnerHTML={{ __html: gutter }} />
        <textarea ref={taRef} value={draft} readOnly={readOnly} spellCheck={false} onKeyDown={onKey}
          onChange={(e) => setDraft(e.target.value)} onScroll={(e) => { if (gutRef.current) gutRef.current.scrollTop = e.target.scrollTop; }}
          placeholder="Paste a TradingView Pine Script (v5 / v6) here" />
      </div>
      <div className="pe-console">
        {!check && <span className="note">Checking…</span>}
        {check?.ok && <span className="ok">✓ Compiles · {check.declaration || 'script'}{check.inputs?.length ? ` · ${check.inputs.length} input${check.inputs.length > 1 ? 's' : ''}` : ''}</span>}
        {check && !check.ok && <span className="bad">✗ {check.error}</span>}
        {check?.ok && runErr && <span className="bad">Runtime error on chart: {runErr}</span>}
        <span className="grow" />
        <span className="note">Runs on PineTS · Ctrl+S save · Ctrl+Enter add to chart</span>
      </div>
    </div>
  );
}
