// Indicator + script models.
//
// Script   { id, name, source, builtin?, updated }            id: 'builtin:<k>' | 'user:<uid>'
// Indicator (one instance on one chart)
//   { id, script, inputs, styles, hidden, meta }
//     script  — Script id; the source is resolved at run time, so saving a script in the
//               Pine Editor updates every chart that uses it
//     inputs  — overrides only, keyed by input title (PineTS accepts title / varId / in_N keys);
//               anything missing falls back to the script's defval
//     styles  — per-plot overrides, keyed by PineTS plot key: { visible, color, linewidth }
//     meta    — last known declaration { title, shorttitle, overlay }, so panes can be laid out
//               before the first run finishes (refreshed from every result)
import { uid } from '../config';
import { BUILTIN, LEGACY_MAP } from './builtins';

export const SCRIPTS_KEY = 'tvclone.pine.scripts.v1';

export const NEW_SCRIPT = `//@version=6
indicator("My script", overlay=false)

len = input.int(14, "Length", minval=1)
src = input.source(close, "Source")

value = ta.rsi(src, len)
plot(value, "Value", color=color.new(#2962FF, 0), linewidth=2)
hline(50, "Middle", color=color.gray, linestyle=hline.style_dotted)
`;

// Cheap static read of indicator()/strategy()/library() so a new pane appears before the run completes.
export function scanDeclaration(source) {
  const src = String(source || '');
  const m = src.match(/^\s*(indicator|strategy|library)\s*\(([\s\S]*?)\)\s*$/m);
  if (!m) return { kind: null, title: 'Script', shorttitle: '', overlay: false };
  const args = m[2];
  const str = (re) => { const r = args.match(re); return r ? r[1] : ''; };
  const title = str(/^\s*["']([^"']*)["']/) || str(/title\s*=\s*["']([^"']*)["']/) || 'Script';
  return { kind: m[1], title, shorttitle: str(/shorttitle\s*=\s*["']([^"']*)["']/), overlay: /overlay\s*=\s*true/.test(args) };
}

export function loadUserScripts() {
  try { const v = JSON.parse(localStorage.getItem(SCRIPTS_KEY)); return Array.isArray(v) ? v : []; } catch { return []; }
}
export function saveUserScripts(list) { try { localStorage.setItem(SCRIPTS_KEY, JSON.stringify(list)); } catch {} }

export function newUserScript(source = NEW_SCRIPT) {
  const d = scanDeclaration(source);
  return { id: 'user:' + uid(), name: d.title, source, updated: Date.now() };
}

// Script id -> script, across built-ins and the user's library.
export function scriptIndex(userScripts) {
  const idx = { ...BUILTIN };
  for (const s of userScripts) idx[s.id] = s;
  return idx;
}

export function mkIndicator(script, inputs = {}) {
  return { id: uid(), script: script.id, inputs: { ...inputs }, styles: {}, hidden: false, meta: scanDeclaration(script.source) };
}

// Accepts any saved indicator (current or pre-PineTS) and returns the current model, or null.
export function migrateIndicator(ind) {
  if (!ind) return null;
  if (ind.script) return { styles: {}, inputs: {}, hidden: false, ...ind, meta: ind.meta || scanDeclaration(BUILTIN[ind.script]?.source) };
  const legacy = LEGACY_MAP[ind.type];
  if (!legacy) return null;
  const script = BUILTIN[legacy.script];
  return { ...mkIndicator(script, legacy.inputs(ind.params || {})), id: ind.id || uid(), hidden: !!ind.hidden };
}

// Libraries the user wrote (`library("Name")`), offered to scripts via `import <user>/Name/<version>`.
export function libraryMap(userScripts) {
  const libs = {};
  for (const s of userScripts) { const d = scanDeclaration(s.source); if (d.kind === 'library') libs[d.title] = s.source; }
  return libs;
}
