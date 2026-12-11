# WebApp (ChartingView)

A canvas-based trading chart workspace modelled on TradingView. No charting library: the renderer and all interactions are in `components/ChartCanvas.jsx`.

## Run

    npm install
    npm run dev        # http://localhost:3000

All data comes from MetaTrader 5 (there is no sample data). Until the bridge server and the TVBridge EA are running, the app waits on its start screen. See "MT5 data" below.

## Structure

    app/page.jsx              client-only entry (dynamic import, no SSR)
    app/globals.css           all styling (dark theme matching TradingView)
    components/App.jsx        app state: layouts, drawings + undo/redo, alerts, replay, persistence
    components/ChartCanvas.jsx  chart engine: rendering, pan/zoom, crosshair, drawing tools, snapping
    components/Bars.jsx       top bar, left drawing toolbar, bottom bar (ranges + timezone), replay bar
    components/Side.jsx       watchlist, alerts panel, object tree, right icon strip
    components/Dialogs.jsx    symbol search, chart settings, alert, snapshot
    components/PineUI.jsx     Pine Editor (docked), indicator picker, settings generated from each script
    lib/data.js               market data facade over MT5: symbols, bars, quotes, history paging
    lib/sources/mt5.js        MT5 client: WebSocket to the bridge server, series cache, live merge, older-page loading
    lib/timeframes.js         timeframes, time <-> bar index, bar close times
    lib/indicators.js         Heikin Ashi transform
    lib/pine/                 PineTS integration (see "Pine Script (PineTS)" below)
    lib/format.js             price/time formatting, timezone offsets, axis tick maths
    lib/config.js             default appearance settings, tool list, ranges
    lib/position.js           Long/Short position maths: qty from risk, R/R, P&L, fill/exit on real bars
    components/PositionUI.jsx Long/Short position settings dialog

## Controls

- Drag chart: pan both ways (vertical drag switches off auto-scale; click **A** or double-click the price axis to restore)
- Wheel: zoom anchored on the right-most visible candle (down compresses, up expands) · Ctrl+wheel: zoom around the crosshair · Shift+wheel: scroll time (down moves left, up moves right) · trackpad sideways: scroll time
- Drag the price axis to stretch prices, drag the time axis to stretch time
- Hold **Ctrl** (or turn on the magnet) to snap to the nearest Open/High/Low/Close
- Lines (trend, ray, extended, arrow): hold Shift while drawing or dragging an end point to snap to horizontal, vertical or 45°
- Long / Short position (left toolbar): click to place. Drag the left circle (or the body) to move the whole position, the right square to stretch it to the right, and the left squares to move the target and stop up or down. Hovering a position shows its handles. Double-click it (or use the gear) for TradingView's settings: account size, lot size, risk (% or amount), leverage, target/stop in ticks or price, qty precision, colours, stats, compact/always-show stats, per-timeframe visibility, and a saved default (Template). On the chart it fills when price trades through the entry inside the box, then shows open or closed P&L at the first target or stop touch
- Rectangle: corner handles resize freely (Shift: square); side handles move one edge (Shift: resize keeping the aspect ratio)
- Del removes the selected drawing · Esc cancels · Ctrl+Z / Ctrl+Y undo/redo · Alt+A new alert
- Start typing anywhere to open symbol search

## Pine Script (PineTS)

Indicators are Pine Script, executed by [PineTS](https://github.com/LuxAlgo/PineTS) (`pinets`, pinned to an exact version in `package.json`). The built-ins (MA, EMA, BB, VWAP, Volume, RSI, MACD, Stochastic, ATR) are Pine v6 scripts too, so they go through the same path as anything you paste from TradingView.

- **Pine Editor** (top bar): write or paste a v5/v6 script, see compile errors as you type, Ctrl+S to save, Ctrl+Enter to add it to the active chart. Saving a script updates every chart that uses it. Built-ins open read-only; "Make an editable copy" forks one.
- **Indicators** dialog: built-ins and your scripts. Each instance's gear opens Inputs and Style tabs generated from the script's `input.*()` calls and plots.
- **Libraries**: a script declaring `library("Name")` can be used by others with `import <anyone>/Name/<version>`.
- **Strategies**: `strategy()` scripts run with PineTS's broker emulator; entries/exits are drawn on the chart and net P/L, trade count and win rate show in the legend.
- `alert()` calls fire on real-time bars and show up as popups and in the alert log.

What is drawn: every `plot` style (line, linebr, stepline, histogram, columns, area, circles, cross), `hline`, `fill`, `bgcolor`, `barcolor`, `plotshape`, `plotchar`, `plotarrow`, `plotcandle`, `plotbar`, and `label` / `line` / `box` / `linefill` / `polyline` / `table` objects, with per-bar colours, `offset`, `display`, `force_overlay`, `precision` and `format`. Overlay scripts share the price scale (`scale=scale.none` gets its own scale at the bottom of the pane); other scripts get a pane each.

### How it fits together

    lib/pine/market.js       PineTS data model: Kline { openTime, closeTime, open, high, low, close, volume } (ms),
                             ISymbolInfo for syminfo.*, chart timeframe keys <-> Pine timeframes ("1h" <-> "60")
    lib/pine/pine.worker.js  Web Worker that owns all PineTS instances. ChartProvider (a PineTS BaseProvider) serves bars
                             from a mirror of the chart feed, so request.security() works for any symbol/timeframe
                             (unlisted timeframes such as "10" or "2D" are aggregated by PineTS). Runs use
                             PineTS stream(): only the last/new bars are recalculated on live ticks.
    lib/pine/engine.js       main thread: one shared worker, sends bars once and then only tails, assembles results
    lib/pine/render.js       canvas renderer for plots, drawings and strategy trades
    lib/pine/model.js        Script { id, name, source } and Indicator { id, script, inputs, styles, hidden, meta } models,
                             migration of pre-PineTS saved charts
    lib/pine/builtins.js     the built-in indicators as Pine v6

Scripts run on the most recent `PINE_MAX_BARS` (20,000) bars of a series, like TradingView's bar limit. Bar replay feeds scripts only the bars up to the replay point, so nothing looks ahead.

Upgrading PineTS: bump the exact version in `package.json`, then check the three places that read PineTS output in `pine.worker.js` (`ChartProvider`, `toOutput`, and the `stream()` call, which must start after `ready()`).

**License:** PineTS is AGPL-3.0 (or a commercial license from LuxAlgo). Running this app for yourself is fine; distributing it or offering it as a network service to others brings AGPL obligations for the whole app, unless you get a commercial license.

## MT5 data

MetaTrader 5 is the only data source. Three parts work together:

    mt5_ea/TVBridge.mq5  ──TCP──►  server/ (Node bridge)  ◄──WebSocket──  webapp

1. Start the bridge: `cd ../server && npm install && npm start`.
2. In MT5, compile and attach `../mt5_ea/TVBridge.mq5` to any chart, and allow `127.0.0.1` under *Tools → Options → Expert Advisors → Allow WebRequest*. Full steps: `../mt5_ea/README.md`.
3. Start or reload the web app.

What the app does on load:

- **Start-up:** connects to the bridge, reads the broker's full symbol list and fills symbol search with it. The watchlist starts with your Market Watch symbols.
- **Selected symbol:** loads the latest 1000 bars, then subscribes to live candle updates and bid/ask quotes.
- **Dragging back in time:** before you reach the first loaded bar, the next 1000 older bars are fetched and prepended. The view stays where it is, and Pine scripts re-run on the longer history.
- **Default chart:** XAUUSD (or the broker's variant, e.g. `XAUUSD.a`). After that, the saved layout and timeframe (`tvclone.mt5.v1`) are restored; saved symbols the broker doesn't list are matched by broker suffix (`XAUUSD` → `XAUUSD.a`).
- **Status:** the top bar shows **MT5 · server**, or **MT5 EA offline** / **MT5 bridge offline** while reconnecting. Subscriptions are restored and missed bars filled in when the connection returns.

Setting (in `.env.local`): `NEXT_PUBLIC_MT5_WS`, the bridge WebSocket URL (default `ws://127.0.0.1:8787`).

For development without MetaTrader, `cd ../server && npm run fake-ea` runs a stand-in EA (a test tool on the server side; the web app itself has no sample data).

Other feeds: everything reads bars through `getBars(symbol, tf)`, quotes through `getQuote(symbol)`, and live updates through `onTick` / `onData` in `lib/data.js`. A new source only needs to implement those functions, plus `loadMore` for history paging. Keep the bar shape `{ t, o, h, l, c, v }`, with `t` in Unix seconds.
