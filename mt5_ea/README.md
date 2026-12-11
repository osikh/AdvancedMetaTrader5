# TVBridge: MT5 Expert Advisor

`TVBridge.mq5` sends MetaTrader 5 market data to the bridge server in `../server`. The web app reads it from there.

What it provides:

1. **Symbol list.** Every symbol the broker offers, with name, description, path, digits, tick size, spread, currencies, calculation mode and Market Watch status.
2. **Live data.** Bar updates for each subscribed symbol and timeframe, plus bid/ask quotes with day open, high, low, previous close and volume for each watched symbol. The server decides what to subscribe to, based on what the web app has open.
3. **Historical data.** Any symbol, any MT5 timeframe (M1 … MN1), paged backwards up to 5000 bars per request. Symbols outside Market Watch are added automatically. If the terminal is still downloading history, the EA waits for it.

The EA is a TCP **client**. It connects to the server at `127.0.0.1:5555` and reconnects every 3 s if the server isn't running, so you can start the server and MT5 in either order.

## Install

1. In MT5, open **File → Open Data Folder**. Copy `TVBridge.mq5` into `MQL5/Experts/`.
2. Open it in MetaEditor (F4) and press **Compile** (F7). It should compile with 0 errors.
3. In MT5, open **Tools → Options → Expert Advisors**:
   - tick **Allow algorithmic trading** (the EA never trades, but MT5 only runs EAs with this on);
   - tick **Allow WebRequest for listed URL** and add `127.0.0.1` (or the server's host).
     MT5 also uses this list for raw sockets. If the host isn't listed, the Experts log shows `socket functions are not allowed`.
4. Drag **TVBridge** from the Navigator onto **any one chart**. The chart's symbol doesn't matter.
   On the *Common* tab, keep *Allow Algo Trading* ticked.
5. The **Experts** tab should show `TVBridge: connected to 127.0.0.1:5555` once the server is running.

Attach the EA **once**. Its data covers all symbols and timeframes, whatever chart it sits on.

## Inputs

| Input | Default | Meaning |
|---|---|---|
| `InpHost` | `127.0.0.1` | Bridge server host |
| `InpPort` | `5555` | Bridge server EA port (`EA_PORT` on the server) |
| `InpToken` | *(empty)* | Shared secret; must equal `MT5_TOKEN` on the server when that is set |
| `InpTimerMs` | `50` | How often bars, quotes and commands are polled |
| `InpQuoteMs` | `200` | Minimum gap between two quotes of one symbol |
| `InpMaxHistory` | `5000` | Cap on bars per history request |
| `InpVerbose` | `false` | Log every command in the Experts tab |

## Notes

- **How far back history goes** is limited by MT5 itself. Raise **Tools → Options → Charts → Max bars in chart**, which the EA reports as `maxBars`, for deeper history. The broker's own history depth also applies.
- **Times.** The EA sends bar times in broker server time and reports the server's UTC offset. The server converts them to UTC; see `MT5_TZ_MODE` in `../server/README.md`.
- **Volume.** Real volume is used where the broker provides it, otherwise tick volume.
- **Protocol** (newline-delimited JSON):
  - EA → server: `hello`, `pong`, `symbols` (sent in parts of 250), `history`, `symbol`, `bar`, `quote`, `error`.
  - server → EA: `ping`, `symbols`, `history {symbol, tf, to, count}`, `symbol`, `subs {list:"SYM|TF,..."}`, `watch {symbols:"A,B"}`.
  - Bars are `[time, open, high, low, close, volume]`.
