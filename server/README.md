# MT5 bridge server

This server connects the TVBridge EA (`../mt5_ea`) to the web app (`../webapp`) and passes data both ways:

```
MetaTrader 5 + TVBridge EA  ──TCP :5555 (ndjson)──►  bridge  ◄──WebSocket :8787 (json)──  web app (any number of tabs)
```

- **web app → EA:** symbol list requests, history requests (latest page, then older pages as you scroll left), and subscribe/unsubscribe and watch messages.
- **EA → web app:** live bar updates and bid/ask quotes, sent only to the tabs that asked for them.

The server also:

- merges every tab's subscriptions into one set for the EA, and re-sends that set when the EA reconnects;
- de-duplicates identical history requests that are in flight at the same time;
- converts broker server time to UTC;
- builds timeframes MT5 doesn't have (45m, from M15);
- sorts symbols into Forex / Metals / Crypto / Indices / Stocks / Energy / Futures / Commodities / Bonds.

## Run

```bash
cd server
npm install
npm start            # bridge on ws://127.0.0.1:8787, waiting for the EA on 127.0.0.1:5555
```

Then attach the EA in MT5 (see `../mt5_ea/README.md`) and start the web app (`cd ../webapp && npm run dev`). On load, the web app connects to the bridge, reads the symbol list and shows **MT5 · your-server** in the top bar.

### No MT5 at hand?

```bash
npm run fake-ea      # a stand-in EA with synthetic data, same protocol
npm test             # end-to-end self-test: bridge + fake EA + a scripted web client
```

## Settings (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `HOST` | `127.0.0.1` | Interface for both listeners. Keep it on localhost unless you add your own protection |
| `EA_PORT` | `5555` | TCP port the EA connects to |
| `PORT` | `8787` | HTTP + WebSocket port for the web app |
| `MT5_TOKEN` | *(empty)* | When set, the EA must send the same `InpToken` |
| `MT5_TZ_MODE` | `auto` | Server time → UTC. `auto`: if the broker runs at UTC+2/+3, use the New York-close rule (+2 in winter, +3 during US summer time), otherwise the EA's reported offset. Other values: `nyclose`, `fixed`, `none` |
| `MT5_TZ_OFFSET` | *(EA's)* | Hours, for `fixed` mode |
| `MAX_HISTORY` | `5000` | Max bars per history request |
| `ALLOWED_ORIGINS` | *(any)* | Comma-separated list of web origins allowed to open the WebSocket |
| `VERBOSE` | — | `1` = log browser connections |

Daily, weekly and monthly bars keep the broker's trading date (00:00 UTC on that date), the way TradingView labels them.

## Browser protocol

All messages are JSON over `ws://HOST:PORT`. Bars are `[t, o, h, l, c, v]`, with `t` the bar open in UTC seconds, oldest first. Timeframes are `1m 3m 5m 15m 30m 45m 1h 2h 3h 4h D W M`; raw MT5 names (`M2`, `H6`, …) also work.

| client → server | reply / push |
|---|---|
| `{id, type:'symbols'}` | `{type:'symbols', id, list:[{s, n, ex, cat, dp, tick, spread, base, quote, path, visible, …}]}` |
| `{id, type:'history', symbol, tf, to?, count?}` | `{type:'history', id, symbol, tf, bars, done}`. `to` is exclusive; omit it for the latest bars. `done` means there is no older data |
| `{type:'subscribe' \| 'unsubscribe', symbol, tf}` | pushes `{type:'bar', symbol, tf, bars}` (the forming bar, plus the just-closed one on a new bar) |
| `{type:'watch', symbols:[…]}` | pushes `{type:'quote', symbol, time(ms UTC), bid, ask, last, dayO, dayH, dayL, prev, vol}` |
| | `{type:'status', ea, broker, time}` on connect and whenever the EA connects or disconnects |
| | `{type:'error', id?, message}` |

HTTP, for debugging: `GET /health`, `GET /api/symbols`, `GET /api/history?symbol=EURUSD&tf=1h&count=500&to=<utc sec>`.
