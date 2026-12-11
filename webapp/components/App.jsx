'use client';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ChartCanvas from './ChartCanvas';
import { TopBar, LeftBar, BottomBar, ReplayBar } from './Bars';
import { RightStrip, Watchlist, AlertsPanel, ObjectTree, condText } from './Side';
import { SymbolSearch, SettingsDialog, AlertDialog, SnapshotDialog, Toasts } from './Dialogs';
import { IndicatorsDialog, IndicatorSettings, PineEditor } from './PineUI';
import { SYM, SYMBOLS, TF, getBars, getQuote, onTick, timeToIndex, initMarket, setWatchSymbols } from '../lib/data';
import { BUILTIN } from '../lib/pine/builtins';
import { mkIndicator, migrateIndicator, loadUserScripts, saveUserScripts, newUserScript, scriptIndex, libraryMap, scanDeclaration } from '../lib/pine/model';
import { DEFAULT_SETTINGS, uid } from '../lib/config';
import { DEFAULT_TZ, fmtPrice } from '../lib/format';

const KEY = 'tvclone.mt5.v1';
const OLD_KEYS = ['tvclone.v1']; // layouts from the old built-in sample feed
const LAYOUT_N = { 1: 1, 2: 2, '2h': 2, 4: 4 };
const mkChart = (symbol, tf, inds = []) => ({ id: uid(), symbol, tf, chartType: 'candles', indicators: inds.map((k) => mkIndicator(BUILTIN['builtin:' + k])), replay: null, range: null });
// saved charts may hold pre-PineTS indicators ({ type, params }): bring them onto the script model
const migrateChart = (c) => ({ ...c, replay: null, indicators: (c.indicators || []).map(migrateIndicator).filter(Boolean) });

// Saved symbol -> a symbol the broker lists: exact, any case, or with a broker suffix/prefix ("XAUUSD.a", "#AAPL").
function fitSymbol(s) {
  if (!s) return null;
  if (SYM[s]) return s;
  const up = String(s).toUpperCase();
  const names = SYMBOLS.map((x) => x.s);
  const norm = (n) => n.toUpperCase().replace(/^[#._]+/, '');
  return names.find((n) => norm(n) === up) || names.find((n) => norm(n).startsWith(up) && /^[._-]?[A-Z0-9]{0,4}$/.test(norm(n).slice(up.length))) || null;
}
const firstSymbol = () => (SYMBOLS.find((x) => x.visible !== false) || SYMBOLS[0]).s;
const pickSymbol = (s) => fitSymbol(s) || firstSymbol();

function loadSaved() {
  const read = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  OLD_KEYS.forEach((k) => { try { localStorage.removeItem(k); } catch {} });
  const sv = read(KEY) || {};
  // bring every symbol reference onto the broker's symbol list
  if (sv.charts) sv.charts = sv.charts.map((c) => ({ ...c, symbol: pickSymbol(c.symbol) }));
  if (sv.watch) sv.watch = [...new Set(sv.watch.map(fitSymbol).filter(Boolean))];
  if (sv.alerts) sv.alerts = sv.alerts.map((a) => ({ ...a, symbol: fitSymbol(a.symbol) })).filter((a) => a.symbol);
  // one-time: drop the two example drawings the old sample feed seeded on XAUUSD (they may have been carried over)
  if (sv.drawings && !sv.sampleCleaned) {
    const seeded = (dr) => (dr.type === 'rect' && dr.color === '#787b86' && dr.width === 1 && dr.style === 'solid') || (dr.type === 'hline' && dr.color === '#2962ff' && dr.width === 1.5 && dr.style === 'dashed');
    for (const k of Object.keys(sv.drawings)) if (/^XAUUSD/i.test(k)) sv.drawings[k] = sv.drawings[k].filter((dr) => !seeded(dr));
  }
  if (sv.drawings) { const d = {}; for (const [k, v] of Object.entries(sv.drawings)) { const f = fitSymbol(k); if (f) d[f] = [...(d[f] || []), ...v]; } sv.drawings = d; }
  return sv;
}
// Watchlist: the terminal's Market Watch (or the first symbols the broker lists).
function defaultWatch() {
  const mw = SYMBOLS.filter((x) => x.visible).slice(0, 40).map((x) => x.s);
  return mw.length ? mw : SYMBOLS.slice(0, 20).map((x) => x.s);
}
// First chart: XAUUSD; the extra charts of multi-chart layouts start on XAUUSD at other timeframes.
const defaultCharts = () => [mkChart(pickSymbol('XAUUSD'), '1h', ['vol']), mkChart(pickSymbol('XAUUSD'), '15m', ['ema']), mkChart(pickSymbol('XAUUSD'), '4h', ['bb']), mkChart(pickSymbol('XAUUSD'), 'D', ['rsi'])];
let audioCtx = null;
function beep() { try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); const o = audioCtx.createOscillator(), g = audioCtx.createGain(); o.frequency.value = 880; g.gain.setValueAtTime(0.15, audioCtx.currentTime); g.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.4); o.connect(g).connect(audioCtx.destination); o.start(); o.stop(audioCtx.currentTime + 0.4); } catch {} }

// Boot: connect to MT5 (bridge + EA) and load its symbols before the workspace reads any symbol.
export default function App() {
  const [boot, setBoot] = useState({ text: 'Starting…', hint: '', ok: false });
  useEffect(() => {
    let live = true;
    initMarket((p) => live && setBoot({ ...p, ok: false })).then(() => live && setBoot({ text: '', hint: '', ok: true }));
    return () => { live = false; };
  }, []);
  if (!boot.ok) return <div className="boot"><div className="boot-box"><div className="boot-spin" /><b>{boot.text}</b>{boot.hint && <p>{boot.hint}</p>}</div></div>;
  return <Workspace />;
}

function Workspace() {
  const saved = useRef(null); if (saved.current === null) saved.current = typeof window === 'undefined' ? {} : loadSaved();
  const sv = saved.current;
  const [ready, setReady] = useState(false);
  const [layout, setLayout] = useState(sv.layout || '1');
  const [charts, setCharts] = useState(() => (sv.charts && sv.charts.length ? sv.charts.map(migrateChart) : defaultCharts()));
  const [activeIdx, setActiveIdx] = useState(0);
  const [settings, setSettings] = useState({ ...DEFAULT_SETTINGS, ...(sv.settings || {}) });
  const [preview, setPreview] = useState(null);
  const [drawings, setDrawingsState] = useState(sv.drawings || {});
  const [hist, setHist] = useState({ undo: [], redo: [] });
  const [alerts, setAlerts] = useState(sv.alerts || []);
  const [alertLog, setAlertLog] = useState([]);
  const [toasts, setToasts] = useState([]);
  const [watch, setWatch] = useState(() => (sv.watch && sv.watch.length ? sv.watch : defaultWatch()));
  const [tz, setTz] = useState(sv.tz || DEFAULT_TZ);
  const [tool, setTool] = useState('cross');
  const [magnet, setMagnet] = useState(!!sv.magnet);
  const [stay, setStay] = useState(false);
  const [lockAll, setLockAll] = useState(false);
  const [hideAll, setHideAll] = useState(false);
  const [panel, setPanel] = useState(() => (typeof window !== 'undefined' && window.innerWidth < 860 ? null : 'watch'));
  const [sync, setSync] = useState(sv.sync || { symbol: false, tf: false });
  const [dlg, setDlg] = useState(null); // {type, ...}
  // ---------- Pine scripts (PineTS) ----------
  const [userScripts, setUserScripts] = useState(() => (typeof window === 'undefined' ? [] : loadUserScripts()));
  const [editor, setEditor] = useState(null); // { id } when the Pine Editor is open (id null = new script)
  const scripts = useMemo(() => scriptIndex(userScripts), [userScripts]);
  const libs = useMemo(() => libraryMap(userScripts), [userScripts]);
  useEffect(() => { saveUserScripts(userScripts); }, [userScripts]);
  const apis = useRef({});
  const pendingFit = useRef(null);

  useEffect(() => { setReady(true); }, []);
  useEffect(() => {
    const t = setTimeout(() => { try { localStorage.setItem(KEY, JSON.stringify({ layout, charts: charts.map((c) => ({ ...c, replay: null })), settings, drawings, alerts, watch, tz, magnet, sync, sampleCleaned: true })); } catch {} }, 400);
    return () => clearTimeout(t);
  }, [layout, charts, settings, drawings, alerts, watch, tz, magnet, sync]);

  const n = LAYOUT_N[layout];
  // live quotes for everything on screen: watchlist, open charts, active alerts (MT5 streams only these)
  const watchKey = [...watch, ...charts.slice(0, n).map((c) => c.symbol), ...alerts.filter((a) => a.status === 'active').map((a) => a.symbol)].join(',');
  useEffect(() => { setWatchSymbols(watchKey.split(',').filter(Boolean)); }, [watchKey]);
  const ai = Math.min(activeIdx, n - 1);
  const active = charts[ai];

  // ---------- chart updates ----------
  const updateChart = useCallback((idx, patch) => setCharts((cs) => cs.map((c, i) => (i === idx ? { ...c, ...(typeof patch === 'function' ? patch(c) : patch) } : c))), []);
  const setSymbol = (s, idx = ai) => setCharts((cs) => cs.map((c, i) => (i === idx || (sync.symbol && i < n) ? { ...c, symbol: s, replay: null } : c)));
  const setTf = (tf, idx = ai, range = null) => setCharts((cs) => cs.map((c, i) => (i === idx || (sync.tf && i < n) ? { ...c, tf, range: i === idx ? range : null } : c)));

  // ---------- drawings with undo/redo ----------
  const drawingsRef = useRef(drawings); drawingsRef.current = drawings;
  const commitDrawings = (next) => { setHist((h) => ({ undo: [...h.undo.slice(-60), drawingsRef.current], redo: [] })); setDrawingsState(next); };
  const forSym = (sym, fn) => commitDrawings({ ...drawingsRef.current, [sym]: fn(drawingsRef.current[sym] || []) });
  const undo = () => setHist((h) => { if (!h.undo.length) return h; const prev = h.undo[h.undo.length - 1]; const cur = drawingsRef.current; setDrawingsState(prev); return { undo: h.undo.slice(0, -1), redo: [...h.redo, cur] }; });
  const redo = () => setHist((h) => { if (!h.redo.length) return h; const nx = h.redo[h.redo.length - 1]; const cur = drawingsRef.current; setDrawingsState(nx); return { undo: [...h.undo, cur], redo: h.redo.slice(0, -1) }; });

  // ---------- alerts ----------
  const alertsRef = useRef(alerts); alertsRef.current = alerts;
  const metRef = useRef({});
  useEffect(() => onTick((sym, prev, price) => {
    const hits = [];
    for (const a of alertsRef.current) {
      if (a.symbol !== sym || a.status !== 'active') continue;
      const v = a.value; let hit = false;
      if (a.cond === 'cross') hit = (prev < v && price >= v) || (prev > v && price <= v);
      else if (a.cond === 'up') hit = prev < v && price >= v;
      else if (a.cond === 'down') hit = prev > v && price <= v;
      else { const met = a.cond === 'gt' ? price > v : price < v; hit = met && !metRef.current[a.id]; metRef.current[a.id] = met; }
      if (hit) hits.push({ a, price });
    }
    if (!hits.length) return;
    const now = Date.now() / 1000;
    setAlertLog((l) => [...hits.map(({ a, price: pr }) => ({ id: uid(), t: now, symbol: a.symbol, text: `${condText(a.cond)} ${fmtPrice(a.value, SYM[a.symbol].dp)} (price ${fmtPrice(pr, SYM[a.symbol].dp)})${a.message ? ' · ' + a.message : ''}` })), ...l].slice(0, 200));
    const pop = hits.filter((h) => h.a.popup).map(({ a, price: pr }) => ({ id: uid(), title: `Alert on ${a.symbol}`, text: `${a.message || condText(a.cond) + ' ' + fmtPrice(a.value, SYM[a.symbol].dp)} · price ${fmtPrice(pr, SYM[a.symbol].dp)}` }));
    if (pop.length) { setToasts((t) => [...pop, ...t].slice(0, 5)); pop.forEach((p) => setTimeout(() => setToasts((t) => t.filter((x) => x.id !== p.id)), 9000)); }
    if (hits.some((h) => h.a.sound)) beep();
    const once = new Set(hits.filter((h) => h.a.freq === 'once').map((h) => h.a.id));
    if (once.size) setAlerts((as) => as.map((a) => (once.has(a.id) ? { ...a, status: 'triggered' } : a)));
  }), []);
  const openAlert = (price, symbol = active.symbol) => {
    try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch {}
    const S = SYM[symbol]; const q = getQuote(symbol);
    setDlg({ type: 'alert', alert: { symbol, cond: 'cross', value: +(price ?? q.price).toFixed(S.dp), freq: 'once', message: '', popup: true, sound: true } });
  };
  const saveAlert = (a) => {
    if (a.id) setAlerts((as) => as.map((x) => (x.id === a.id ? { ...a, status: 'active' } : x)));
    else setAlerts((as) => [...as, { ...a, id: uid(), status: 'active', created: Date.now() }]);
    delete metRef.current[a.id]; setDlg(null); setPanel('alerts');
  };

  // ---------- replay playback ----------
  useEffect(() => {
    const playing = charts.map((c, i) => [c, i]).filter(([c, i]) => i < n && c.replay?.playing);
    if (!playing.length) return;
    const timers = playing.map(([c, i]) => setInterval(() => stepReplay(i, 1), 1000 / c.replay.speed));
    return () => timers.forEach(clearInterval);
  }, [charts.map((c) => (c.replay ? `${c.replay.playing}${c.replay.speed}` : '-')).join(), n]);
  function stepReplay(idx, dir) {
    updateChart(idx, (c) => {
      if (!c.replay || c.replay.t == null) return {};
      const bars = getBars(c.symbol, c.tf); const i = Math.floor(timeToIndex(bars, c.replay.t, TF[c.tf].s) + 1e-6);
      const j = i + dir;
      if (j >= bars.length - 1) return { replay: { ...c.replay, t: bars[bars.length - 1].t, playing: false } };
      if (j < 0) return {};
      return { replay: { ...c.replay, t: bars[j].t } };
    });
  }

  // ---------- Pine scripts ----------
  const addIndicator = (script, idx = ai) => {
    if (scanDeclaration(script.source).kind === 'library') { toast('Libraries can’t be added to a chart', `Import “${script.name}” from another script instead.`); return; }
    updateChart(idx, (c) => ({ indicators: [...c.indicators, mkIndicator(script)] }));
  };
  const saveScript = ({ id, name, source }) => {
    let saved;
    if (id) { saved = { ...scripts[id], name, source, updated: Date.now() }; setUserScripts((l) => l.map((x) => (x.id === id ? saved : x))); }
    else { saved = { ...newUserScript(source), name }; setUserScripts((l) => [...l, saved]); }
    setEditor({ id: saved.id });
    return saved;
  };
  const deleteScript = (id) => { setUserScripts((l) => l.filter((x) => x.id !== id)); setEditor({ id: null }); };
  function toast(title, text) {
    const t = { id: uid(), title, text }; setToasts((ts) => [t, ...ts].slice(0, 5));
    setTimeout(() => setToasts((ts) => ts.filter((x) => x.id !== t.id)), 9000);
  }
  // alert() calls from scripts: alerts log + popup
  const onScriptAlert = (c) => (ind, a) => {
    const name = ind.meta?.shorttitle || ind.meta?.title || scripts[ind.script]?.name || 'Script';
    setAlertLog((l) => [{ id: uid(), t: Date.now() / 1000, symbol: c.symbol, text: `${name}: ${a.message || a.title || 'alert'}` }, ...l].slice(0, 200));
    toast(`${name} · ${c.symbol}`, a.message || a.title || 'Alert');
  };
  // last run error per script, shown in the Pine Editor console
  const [scriptErrors, setScriptErrors] = useState({});

  // ---------- range buttons ----------
  const onRange = (r) => { pendingFit.current = { id: active.id, sec: r.sec }; setTf(r.tf, ai, r.k); };
  useEffect(() => { if (pendingFit.current) { const { id, sec } = pendingFit.current; pendingFit.current = null; apis.current[id]?.fit(sec); } });

  // ---------- keyboard ----------
  useEffect(() => {
    const k = (e) => {
      const tag = e.target.tagName; if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); undo(); }
      else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); redo(); }
      else if (e.altKey && e.code === 'KeyA') { e.preventDefault(); openAlert(); }
      else if (!mod && !e.altKey && !dlg && /^[a-zA-Z0-9]$/.test(e.key)) { setDlg({ type: 'search', mode: 'chart', initial: e.key.toUpperCase() }); e.preventDefault(); }
    };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  });

  const activeSettings = preview || settings;
  const curDrawings = drawings[active.symbol] || [];
  const editInd = dlg?.type === 'indset' ? charts[dlg.chart]?.indicators.find((i) => i.id === dlg.id) : null;
  const editState = editInd ? apis.current[charts[dlg.chart].id]?.pineState(editInd.id) : null;

  if (!ready) return <div className="boot">Loading market data…</div>;
  return (
    <div className="app">
      <TopBar cfg={active} onSearch={() => setDlg({ type: 'search', mode: 'chart', initial: '' })} onWatchAdd={(s) => setWatch((w) => (w.includes(s) ? w : [...w, s]))}
        setTf={(k) => setTf(k)} setChartType={(k) => updateChart(ai, { chartType: k })} onIndicators={() => setDlg({ type: 'indicators' })}
        layout={layout} setLayout={(l) => { setLayout(l); if (activeIdx >= LAYOUT_N[l]) setActiveIdx(0); }} sync={sync} setSync={setSync}
        editorOpen={!!editor} onPineEditor={() => setEditor(editor ? null : { id: null })}
        onAlert={() => openAlert()} onReplay={() => updateChart(ai, (c) => ({ replay: c.replay ? null : { mode: 'select', t: null, playing: false, speed: 1 } }))}
        onUndo={undo} onRedo={redo} canUndo={hist.undo.length > 0} canRedo={hist.redo.length > 0}
        onSettings={() => setDlg({ type: 'settings' })} onFullscreen={() => { try { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen().catch(() => {}); } catch {} }}
        onSnapshot={() => { const url = apis.current[active.id]?.snapshot(); if (url) setDlg({ type: 'snap', url }); }} />
      <div className={'main' + (panel ? '' : ' no-panel')}>
        <LeftBar tool={tool} setTool={setTool} magnet={magnet} setMagnet={setMagnet} stay={stay} setStay={setStay} lockAll={lockAll} setLockAll={setLockAll} hideAll={hideAll} setHideAll={setHideAll}
          onRemoveAll={() => forSym(active.symbol, () => [])} />
        <section className="center">
          <div className={'grid g' + layout}>
            {charts.slice(0, n).map((c, i) => (
              <ChartCanvas key={c.id} ref={(r) => { if (r) apis.current[c.id] = r; }} cfg={c} active={i === ai && n > 1} focused={i === ai} settings={activeSettings} tz={tz}
                drawings={drawings[c.symbol] || []} alerts={alerts} tool={tool} setTool={setTool} magnet={magnet} stayDrawing={stay} hideDrawings={hideAll} lockDrawings={lockAll}
                onActivate={() => { if (i !== activeIdx) setActiveIdx(i); }}
                addDrawing={(d) => forSym(c.symbol, (l) => [...l, d])}
                updateDrawing={(id, patch) => forSym(c.symbol, (l) => l.map((d) => (d.id === id ? { ...d, ...patch } : d)))}
                removeDrawing={(id) => forSym(c.symbol, (l) => l.filter((d) => d.id !== id))}
                removeAllDrawings={() => forSym(c.symbol, () => [])} setHideDrawings={setHideAll}
                setIndicatorsHidden={(h) => updateChart(i, (cc) => ({ indicators: cc.indicators.map((x) => ({ ...x, hidden: h })) }))}
                onAlertAt={(p) => openAlert(p, c.symbol)}
                onReplayPick={(t) => updateChart(i, (cc) => ({ replay: { ...cc.replay, mode: 'on', t } }))}
                onReplayCancel={() => updateChart(i, { replay: null })}
                onSymbolClick={() => { setActiveIdx(i); setDlg({ type: 'search', mode: 'chart', initial: '' }); }}
                onIndicatorChange={(id, patch) => updateChart(i, (cc) => ({ indicators: cc.indicators.map((x) => (x.id === id ? { ...x, ...patch } : x)) }))}
                onIndicatorRemove={(id) => updateChart(i, (cc) => ({ indicators: cc.indicators.filter((x) => x.id !== id) }))}
                onIndicatorEdit={(id) => setDlg({ type: 'indset', chart: i, id })}
                scripts={scripts} libs={libs} onScriptAlert={onScriptAlert(c)}
                onScriptError={(scriptId, err) => setScriptErrors((m) => (m[scriptId] === err ? m : { ...m, [scriptId]: err }))}
                onIndicatorSource={(ind) => setEditor({ id: ind.script })} />
            ))}
          </div>
          {active.replay && (
            <ReplayBar cfg={active} onSelect={() => updateChart(ai, (c) => ({ replay: { ...c.replay, mode: 'select', playing: false } }))}
              onPlay={() => updateChart(ai, (c) => ({ replay: { ...c.replay, playing: !c.replay.playing } }))}
              onStep={() => stepReplay(ai, 1)} onBack={() => stepReplay(ai, -1)} onSpeed={(s) => updateChart(ai, (c) => ({ replay: { ...c.replay, speed: s } }))}
              onExit={() => updateChart(ai, { replay: null })} />
          )}
          {editor && <PineEditor userScripts={userScripts} openId={editor.id} onOpen={(id) => setEditor({ id })} onSave={saveScript} onDelete={deleteScript}
            onAddToChart={(s) => addIndicator(s)} onClose={() => setEditor(null)} chartErrors={scriptErrors} />}
          <BottomBar range={active.range} onRange={onRange} tz={tz} setTz={setTz} symbol={active.symbol} />
        </section>
        {panel && (
          <div className="right">
            {panel === 'watch' && <Watchlist list={watch} active={active.symbol} onPick={(s) => setSymbol(s)} onRemove={(s) => setWatch((w) => w.filter((x) => x !== s))} onAdd={() => setDlg({ type: 'search', mode: 'watch', initial: '' })} />}
            {panel === 'alerts' && <AlertsPanel alerts={alerts} log={alertLog} tz={tz} onNew={() => openAlert()} onEdit={(a) => setDlg({ type: 'alert', alert: a })}
              onRemove={(id) => setAlerts((as) => as.filter((a) => a.id !== id))} onToggle={(id) => setAlerts((as) => as.map((a) => (a.id === id ? { ...a, status: a.status === 'active' ? 'stopped' : 'active' } : a)))} onClearLog={() => setAlertLog([])} />}
            {panel === 'objects' && <ObjectTree symbol={active.symbol} drawings={curDrawings} onRemove={(id) => forSym(active.symbol, (l) => l.filter((d) => d.id !== id))}
              onToggleLock={(id) => forSym(active.symbol, (l) => l.map((d) => (d.id === id ? { ...d, locked: !d.locked } : d)))} onRemoveAll={() => forSym(active.symbol, () => [])} />}
          </div>
        )}
        <RightStrip panel={panel} setPanel={setPanel} alertCount={alerts.filter((a) => a.status === 'active').length} />
      </div>

      {dlg?.type === 'search' && <SymbolSearch initial={dlg.initial} title={dlg.mode === 'watch' ? 'Add symbol to watchlist' : 'Symbol search'} onClose={() => setDlg(null)}
        onPick={(s) => { if (dlg.mode === 'watch') setWatch((w) => (w.includes(s) ? w : [...w, s])); else setSymbol(s); setDlg(null); }} />}
      {dlg?.type === 'indicators' && <IndicatorsDialog userScripts={userScripts} current={active.indicators} onClose={() => setDlg(null)}
        onAdd={(s) => { if (s.id === 'builtin:vol' && active.indicators.some((i) => i.script === s.id)) return; addIndicator(s); }}
        onEdit={(s) => { setEditor({ id: s.id }); setDlg(null); }} onNew={() => { setEditor({ id: null }); setDlg(null); }} />}
      {editInd && <IndicatorSettings key={editInd.id} ind={editInd} script={scripts[editInd.script]} state={editState} onClose={() => setDlg(null)}
        onSave={({ inputs, styles }) => { updateChart(dlg.chart, (c) => ({ indicators: c.indicators.map((x) => (x.id === dlg.id ? { ...x, inputs, styles } : x)) })); setDlg(null); }} />}
      {dlg?.type === 'settings' && <SettingsDialog settings={settings} chartType={active.chartType} onChartType={(k) => updateChart(ai, { chartType: k })}
        onPreview={setPreview} onSave={(s) => { setSettings(s); setPreview(null); setDlg(null); }} onClose={() => { setPreview(null); setDlg(null); }} />}
      {dlg?.type === 'alert' && <AlertDialog alert={dlg.alert} onClose={() => setDlg(null)} onSave={saveAlert} />}
      {dlg?.type === 'snap' && <SnapshotDialog url={dlg.url} onClose={() => setDlg(null)} />}
      <Toasts toasts={toasts} onClose={(id) => setToasts((t) => t.filter((x) => x.id !== id))} />
    </div>
  );
}
