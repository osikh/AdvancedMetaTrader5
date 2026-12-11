'use client';
import React, { useEffect, useRef, useState } from 'react';
import { Icon } from './Icons';
import { SYM, getQuote, onTick } from '../lib/data';
import { fmtPrice, fmtSigned, fmtVol, fmtFull } from '../lib/format';
import { TOOLS } from '../lib/config';

function useTicks(ms = 700) {
  const [, set] = useState(0);
  useEffect(() => { let pending = false; const off = onTick(() => { pending = true; }); const t = setInterval(() => { if (pending) { pending = false; set((n) => n + 1); } }, ms); return () => { off(); clearInterval(t); }; }, []);
}

export function RightStrip({ panel, setPanel, alertCount }) {
  const items = [{ k: 'watch', icon: 'list', t: 'Watchlist' }, { k: 'alerts', icon: 'alarm', t: 'Alerts' }, { k: 'objects', icon: 'tree', t: 'Object tree' }];
  return (
    <nav className="strip">
      {items.map((it) => (
        <button key={it.k} className={'sbtn' + (panel === it.k ? ' on' : '')} title={it.t} onClick={() => setPanel(panel === it.k ? null : it.k)}>
          <Icon n={it.icon} />{it.k === 'alerts' && alertCount > 0 && <i className="badge">{alertCount}</i>}
        </button>
      ))}
    </nav>
  );
}

export function Watchlist({ list, active, onPick, onRemove, onAdd }) {
  useTicks();
  const prev = useRef({});
  const groups = [];
  for (const s of list) { if (!SYM[s]) continue; const cat = SYM[s].cat; let g = groups.find((x) => x.cat === cat); if (!g) groups.push((g = { cat, items: [] })); g.items.push(s); }
  const [collapsed, setCollapsed] = useState({});
  const q = getQuote(active); const sym = SYM[active];
  const rangePos = q.dayH > q.dayL ? ((q.price - q.dayL) / (q.dayH - q.dayL)) * 100 : 50;
  return (
    <div className="panel watch">
      <div className="ph"><b>Watchlist</b><span className="grow" /><button className="tbtn" title="Add symbol" onClick={onAdd}><Icon n="plus" size={20} /></button></div>
      <div className="wl-head"><span>Symbol</span><span>Last</span><span>Chg</span><span>Chg%</span></div>
      <div className="wl-body">
        {groups.map((g) => (
          <div key={g.cat}>
            <button className="wl-cat" onClick={() => setCollapsed((c) => ({ ...c, [g.cat]: !c[g.cat] }))}><Icon n={collapsed[g.cat] ? 'chevR' : 'chev'} size={12} />{g.cat}</button>
            {!collapsed[g.cat] && g.items.map((s) => {
              const qq = getQuote(s); const S = SYM[s]; const pv = prev.current[s]; const dir = pv == null ? 0 : qq.price > pv ? 1 : qq.price < pv ? -1 : 0; prev.current[s] = qq.price;
              const cls = qq.chg >= 0 ? 'up' : 'dn';
              return (
                <div key={s} className={'wl-row' + (s === active ? ' on' : '')} onClick={() => onPick(s)}>
                  <span className="wl-sym"><span className="sym-dot sm" style={{ background: S.c }}>{s[0]}</span>{s}</span>
                  <span className={'wl-last' + (dir > 0 ? ' fl-up' : dir < 0 ? ' fl-dn' : '')}>{fmtPrice(qq.price, S.dp)}</span>
                  <span className={cls}>{fmtSigned(qq.chg, S.dp)}</span>
                  <span className={cls}>{qq.pct >= 0 ? '+' : '−'}{Math.abs(qq.pct).toFixed(2)}%</span>
                  <button className="wl-x" title="Remove" onClick={(e) => { e.stopPropagation(); onRemove(s); }}><Icon n="x" size={14} /></button>
                </div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="wl-detail">
        <div className="wd-top"><span className="sym-dot" style={{ background: sym.c }}>{sym.s[0]}</span><div><b>{sym.s}</b><div className="dim">{sym.n} · {sym.ex}</div></div></div>
        <div className="wd-price"><b>{fmtPrice(q.price, sym.dp)}</b><span className="dim">USD</span><span className={q.chg >= 0 ? 'up' : 'dn'}>{fmtSigned(q.chg, sym.dp)} ({q.pct >= 0 ? '+' : '−'}{Math.abs(q.pct).toFixed(2)}%)</span></div>
        <div className="wd-mkt">{q.time && Date.now() - q.time < 120000 ? <><i className="live-dot" /> Live · MetaTrader 5</> : <>No recent ticks · MetaTrader 5{q.time ? ` · last ${new Date(q.time).toLocaleTimeString()}` : ''}</>}</div>
        <div className="wd-range">
          <div className="dim">Day's range</div>
          <div className="rbar"><i style={{ left: `${rangePos}%` }} /></div>
          <div className="rlab"><span>{fmtPrice(q.dayL, sym.dp)}</span><span>{fmtPrice(q.dayH, sym.dp)}</span></div>
        </div>
        <div className="wd-grid"><span className="dim">Open</span><span>{fmtPrice(q.dayO, sym.dp)}</span><span className="dim">Prev close</span><span>{fmtPrice(q.prev, sym.dp)}</span><span className="dim">Volume</span><span>{fmtVol(q.vol)}</span><span className="dim">Spread</span><span>{fmtPrice(sym.spread, sym.dp)}</span></div>
      </div>
    </div>
  );
}

export function AlertsPanel({ alerts, log, onEdit, onRemove, onToggle, onNew, onClearLog, tz }) {
  const [tab, setTab] = useState('alerts');
  useTicks(1500);
  return (
    <div className="panel">
      <div className="ph"><b>Alerts</b><span className="grow" /><button className="tbtn" title="Create alert" onClick={onNew}><Icon n="plus" size={20} /></button></div>
      <div className="tabs"><button className={tab === 'alerts' ? 'on' : ''} onClick={() => setTab('alerts')}>Alerts</button><button className={tab === 'log' ? 'on' : ''} onClick={() => setTab('log')}>Log {log.length ? `(${log.length})` : ''}</button></div>
      {tab === 'alerts' ? (
        <div className="al-list">
          {!alerts.length && <div className="empty"><Icon n="alarm" size={36} /><p>No alerts yet. Use the Alert button on the top bar, or click the + at the right edge of a chart.</p><button className="btn primary" onClick={onNew}>Create alert</button></div>}
          {alerts.map((a) => { const S = SYM[a.symbol]; const q = getQuote(a.symbol); return (
            <div key={a.id} className={'al-row ' + a.status}>
              <div className="al-main" onClick={() => onEdit(a)}>
                <b>{a.symbol}</b><span className="dim"> {condText(a.cond)} </span><b>{fmtPrice(a.value, S.dp)}</b>
                <div className="dim small">{a.message || 'No message'} · {a.freq === 'once' ? 'Only once' : 'Every time'}</div>
                <div className="small"><span className={'st ' + a.status}>{a.status === 'active' ? 'Active' : a.status === 'triggered' ? 'Triggered' : 'Stopped'}</span> <span className="dim">now {fmtPrice(q.price, S.dp)}</span></div>
              </div>
              <div className="al-btns">
                <button className="tbtn" title={a.status === 'active' ? 'Stop' : 'Restart'} onClick={() => onToggle(a.id)}><Icon n={a.status === 'active' ? 'pause' : 'play'} size={16} /></button>
                <button className="tbtn" title="Edit" onClick={() => onEdit(a)}><Icon n="edit" size={16} /></button>
                <button className="tbtn" title="Delete" onClick={() => onRemove(a.id)}><Icon n="trash" size={16} /></button>
              </div>
            </div>); })}
        </div>
      ) : (
        <div className="al-list">
          {!log.length && <div className="empty"><p>Triggered alerts will be listed here.</p></div>}
          {log.length > 0 && <button className="btn ghost small-btn" onClick={onClearLog}>Clear log</button>}
          {log.map((l) => <div key={l.id} className="log-row"><b>{l.symbol}</b> {l.text}<div className="dim small">{fmtFull(l.t, tz, true)}</div></div>)}
        </div>
      )}
    </div>
  );
}
export function condText(c) { return { cross: 'Crossing', up: 'Crossing up', down: 'Crossing down', gt: 'Greater than', lt: 'Less than' }[c]; }

export function ObjectTree({ symbol, drawings, onRemove, onToggleLock, onRemoveAll }) {
  return (
    <div className="panel">
      <div className="ph"><b>Object tree</b><span className="grow" /><span className="dim">{symbol}</span></div>
      <div className="al-list">
        {!drawings.length && <div className="empty"><Icon n="tree" size={36} /><p>No drawings on {symbol}. Pick a tool from the left toolbar.</p></div>}
        {drawings.map((d) => (
          <div key={d.id} className="ot-row">
            <Icon n={d.type} size={20} /><span className="grow">{d.name || TOOLS[d.type].name}{d.text ? `: ${d.text}` : ''}</span>
            <i className="swatch" style={{ background: d.color }} />
            <button className="tbtn" title={d.locked ? 'Unlock' : 'Lock'} onClick={() => onToggleLock(d.id)}><Icon n={d.locked ? 'lock' : 'unlock'} size={16} /></button>
            <button className="tbtn" title="Delete" onClick={() => onRemove(d.id)}><Icon n="trash" size={16} /></button>
          </div>
        ))}
        {drawings.length > 0 && <button className="btn ghost small-btn" onClick={onRemoveAll}>Remove all</button>}
      </div>
    </div>
  );
}
