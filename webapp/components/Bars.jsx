'use client';
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './Icons';
import { SYM, TFS, TF, getSourceInfo, onSourceChange } from '../lib/data';
import { CHART_TYPES, TOOLS, TOOL_GROUPS, RANGES } from '../lib/config';
import { TIMEZONES, tzLabel, tzName, fmtClock } from '../lib/format';

export function useOutside(open, close) {
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) close(); };
    const k = (e) => { if (e.key === 'Escape') close(); };
    setTimeout(() => document.addEventListener('pointerdown', h), 0); document.addEventListener('keydown', k);
    return () => { document.removeEventListener('pointerdown', h); document.removeEventListener('keydown', k); };
  }, [open]);
  return ref;
}
function Drop({ button, children, className = '', align = 'left', title }) {
  const [open, setOpen] = useState(false);
  const ref = useOutside(open, () => setOpen(false));
  return (
    <div className={'drop ' + className} ref={ref}>
      <button className={'tbtn' + (open ? ' on' : '')} title={title} onClick={() => setOpen((o) => !o)}>{button}</button>
      {open && <div className={'menu ' + align} onClick={(e) => { if (e.target.closest('[data-close]')) setOpen(false); }}>{children}</div>}
    </div>
  );
}
const CT_ICON = { bars: 'barsT', candles: 'candles', hollow: 'hollow', ha: 'ha', line: 'lineT', area: 'area' };
const FAV_TF = ['1m', '5m', '15m', '1h', '4h', 'D', 'W'];
const LAYOUTS = [{ k: '1', n: 1, icon: 'layout1', label: 'Single chart' }, { k: '2', n: 2, icon: 'layout2', label: '2 charts, side by side' }, { k: '2h', n: 2, icon: 'layout2h', label: '2 charts, stacked' }, { k: '4', n: 4, icon: 'layout4', label: '4 charts, grid' }];

export function TopBar(p) {
  const { cfg } = p; const sym = SYM[cfg.symbol];
  return (
    <header className="topbar">
      <button className="sym-btn" onClick={p.onSearch} title="Symbol search (or just start typing)">
        <Icon n="search" size={18} /><b>{sym.s}</b>
      </button>
      <button className="tbtn" title="Add symbol to watchlist" onClick={() => p.onWatchAdd(sym.s)}><Icon n="plus" /></button>
      <span className="sep" />
      {FAV_TF.map((k) => <button key={k} className={'tbtn tf' + (cfg.tf === k ? ' on' : '')} onClick={() => p.setTf(k)}>{k}</button>)}
      <Drop button={<><span className="tf-more">{FAV_TF.includes(cfg.tf) ? '' : cfg.tf}</span><Icon n="chev" size={16} /></>} title="All timeframes">
        <div className="menu-h">Timeframe</div>
        {TFS.map((t) => <button key={t.k} data-close className={'mi' + (cfg.tf === t.k ? ' on' : '')} onClick={() => p.setTf(t.k)}>{t.label}<span>{t.k}</span></button>)}
      </Drop>
      <span className="sep" />
      <Drop button={<Icon n={CT_ICON[cfg.chartType]} />} title="Chart type">
        {CHART_TYPES.map((c) => <button key={c.k} data-close className={'mi' + (cfg.chartType === c.k ? ' on' : '')} onClick={() => p.setChartType(c.k)}><Icon n={CT_ICON[c.k]} size={20} />{c.label}</button>)}
      </Drop>
      <span className="sep" />
      <button className="tbtn wide" onClick={p.onIndicators}><Icon n="fx" /> Indicators</button>
      <span className="sep" />
      <Drop button={<Icon n={LAYOUTS.find((l) => l.k === p.layout).icon} />} title="Layout">
        <div className="menu-h">Layout</div>
        <div className="lay-grid">
          {LAYOUTS.map((l) => <button key={l.k} data-close title={l.label} className={'lay' + (p.layout === l.k ? ' on' : '')} onClick={() => p.setLayout(l.k)}><Icon n={l.icon} size={26} /><span>{l.n}</span></button>)}
        </div>
        <div className="menu-h">Sync in layout</div>
        <label className="mi chk"><input type="checkbox" checked={p.sync.symbol} onChange={(e) => p.setSync({ ...p.sync, symbol: e.target.checked })} />Symbol</label>
        <label className="mi chk"><input type="checkbox" checked={p.sync.tf} onChange={(e) => p.setSync({ ...p.sync, tf: e.target.checked })} />Interval</label>
      </Drop>
      <button className="tbtn wide" onClick={p.onAlert} title="Create alert (Alt+A)"><Icon n="alarm" /> Alert</button>
      <button className={'tbtn wide' + (cfg.replay ? ' on' : '')} onClick={p.onReplay} title="Bar replay"><Icon n="replay" /> Replay</button>
      <button className={'tbtn wide' + (p.editorOpen ? ' on' : '')} onClick={p.onPineEditor} title="Pine Editor: write and run Pine Script (PineTS)"><Icon n="code" /> Pine Editor</button>
      <span className="sep" />
      <button className="tbtn" onClick={p.onUndo} disabled={!p.canUndo} title="Undo (Ctrl+Z)"><Icon n="undo" /></button>
      <button className="tbtn" onClick={p.onRedo} disabled={!p.canRedo} title="Redo (Ctrl+Y)"><Icon n="redo" /></button>
      <span className="grow" />
      <SourceTag />
      <button className="tbtn" onClick={p.onSettings} title="Chart settings"><Icon n="gear" /></button>
      <button className="tbtn" onClick={p.onFullscreen} title="Fullscreen"><Icon n="full" /></button>
      <button className="tbtn" onClick={p.onSnapshot} title="Take a snapshot"><Icon n="camera" /></button>
    </header>
  );
}

export function LeftBar(p) {
  const [last, setLast] = useState(() => Object.fromEntries(TOOL_GROUPS.map((g) => [g.id, g.tools[0]])));
  const [open, setOpen] = useState(null);
  const ref = useOutside(!!open, () => setOpen(null));
  const pick = (g, t) => { setLast((l) => ({ ...l, [g.id]: t })); p.setTool(t); setOpen(null); };
  useEffect(() => { const g = TOOL_GROUPS.find((x) => x.tools.includes(p.tool)); if (g) setLast((l) => (l[g.id] === p.tool ? l : { ...l, [g.id]: p.tool })); }, [p.tool]);
  return (
    <aside className="leftbar" ref={ref}>
      {TOOL_GROUPS.map((g) => {
        const t = last[g.id]; const on = g.tools.includes(p.tool);
        return (
          <div key={g.id} className="lgroup">
            <button className={'lbtn' + (on ? ' on' : '')} title={TOOLS[t].name} onClick={() => pick(g, t)}><Icon n={t} /></button>
            {g.tools.length > 1 && <button className="lmore" title="More tools" onClick={() => setOpen(open === g.id ? null : g.id)}><Icon n="chevR" size={12} /></button>}
            {open === g.id && (
              <div className="flyout">
                {g.tools.map((tt) => <button key={tt} className={'mi' + (p.tool === tt ? ' on' : '')} onClick={() => pick(g, tt)}><Icon n={tt} size={20} />{TOOLS[tt].name}</button>)}
              </div>
            )}
          </div>
        );
      })}
      <span className="lsep" />
      <button className={'lbtn' + (p.magnet ? ' on' : '')} title="Magnet mode: snap to O/H/L/C (or hold Ctrl)" onClick={() => p.setMagnet(!p.magnet)}><Icon n="magnet" /></button>
      <button className={'lbtn' + (p.stay ? ' on' : '')} title="Stay in drawing mode" onClick={() => p.setStay(!p.stay)}><Icon n="stay" /></button>
      <button className={'lbtn' + (p.lockAll ? ' on' : '')} title="Lock all drawings" onClick={() => p.setLockAll(!p.lockAll)}><Icon n={p.lockAll ? 'lock' : 'unlock'} /></button>
      <button className={'lbtn' + (p.hideAll ? ' on' : '')} title="Hide all drawings" onClick={() => p.setHideAll(!p.hideAll)}><Icon n={p.hideAll ? 'eyeoff' : 'eye'} /></button>
      <span className="lsep" />
      <button className="lbtn" title="Remove all drawings on this symbol" onClick={p.onRemoveAll}><Icon n="trash" /></button>
    </aside>
  );
}

export function BottomBar(p) {
  const [now, setNow] = useState(Date.now() / 1000);
  useEffect(() => { const t = setInterval(() => setNow(Date.now() / 1000), 1000); return () => clearInterval(t); }, []);
  const tzr = p.tz === 'Exchange' ? SYM[p.symbol].tz : p.tz;
  return (
    <footer className="bottombar">
      {RANGES.map((r) => <button key={r.k} className={'bbtn' + (p.range === r.k ? ' on' : '')} title={`Show ${r.k === 'All' ? 'the entire history' : r.k} on one screen`} onClick={() => p.onRange(r)}>{r.k}</button>)}
      <span className="grow" />
      <Drop align="right up" className="tz-drop" title="Timezone" button={<span className="clock">{fmtClock(now, tzr)} <span className="dim">{tzLabel(tzr, now)}</span></span>}>
        <div className="menu-h">Timezone</div>
        <div className="tz-list">
          {TIMEZONES.map((z) => { const zr = z === 'Exchange' ? SYM[p.symbol].tz : z; return (
            <button key={z} data-close className={'mi' + (p.tz === z ? ' on' : '')} onClick={() => p.setTz(z)}>
              <span>{z === 'Exchange' ? `Exchange (${tzName(SYM[p.symbol].tz)})` : tzName(z)}</span><span className="dim">{tzLabel(zr, now)}</span>
            </button>); })}
        </div>
      </Drop>
    </footer>
  );
}

export function ReplayBar({ cfg, onSelect, onPlay, onStep, onBack, onSpeed, onExit }) {
  const r = cfg.replay;
  return (
    <div className="replaybar">
      <span className="rp-tag"><Icon n="replay" size={18} /> Replay</span>
      <button className={'tbtn' + (r.mode === 'select' ? ' on' : '')} onClick={onSelect} title="Select a starting bar"><Icon n="scissors" /> Select bar</button>
      <button className="tbtn" disabled={r.t == null} onClick={onBack} title="Step back"><Icon n="back" /></button>
      <button className="tbtn" disabled={r.t == null} onClick={onPlay} title={r.playing ? 'Pause' : 'Play'}><Icon n={r.playing ? 'pause' : 'play'} /></button>
      <button className="tbtn" disabled={r.t == null} onClick={onStep} title="Step forward"><Icon n="step" /></button>
      <select value={r.speed} onChange={(e) => onSpeed(+e.target.value)} title="Speed">
        {[0.5, 1, 3, 10, 30].map((s) => <option key={s} value={s}>{s}x</option>)}
      </select>
      <span className="grow" />
      <button className="tbtn wide" onClick={onExit}>Jump to real time <Icon n="x" size={16} /></button>
    </div>
  );
}
export { TF };

// MT5 connection status (live / reconnecting).
function SourceTag() {
  const [src, setSrc] = useState(getSourceInfo);
  useEffect(() => onSourceChange(setSrc), []);
  const broker = src.broker ? [src.broker.company, src.broker.server].filter(Boolean).join(' · ') : '';
  const st = { online: ['live', 'MT5'], 'no-ea': ['warn', 'MT5 EA offline'], offline: ['warn', 'MT5 bridge offline'], connecting: ['warn', 'MT5 connecting'] }[src.state] || ['warn', 'MT5'];
  return <span className={'src-tag src-' + st[0]} title={broker ? `Data from ${broker}` : 'Data from MetaTrader 5'}><i className="src-dot" />{st[1]}{broker && src.state === 'online' ? ` · ${src.broker.server || src.broker.company}` : ''}</span>;
}
