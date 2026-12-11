# AdvancedMetaTrader5

A free, 100% self-hosted TradingView-style UI for MetaTrader 5. Modern charting and trade management powered by your own MT5 terminal — no subscriptions, no third-party servers.

---

## How it works

```mermaid
flowchart LR
    A["📈 MetaTrader 5<br/>+ TVBridge EA"] <-->|"prices & history"| B["🔌 Bridge server<br/>(Node.js)"]
    B <-->|"live updates"| C["🖥️ Web app<br/>(your browser)"]
```

1. **MT5 + EA**: the EA reads prices from your MT5 terminal.
2. **Bridge**: a small local server passes the data along.
3. **Web app**: draws the charts in your browser.

Everything runs on **your computer**. Nothing goes to the internet.

---

## What happens when you open it

```mermaid
flowchart TD
    S(["Open the web app"]) --> L["Get the symbol list from MT5"]
    L --> X["Open XAUUSD"]
    X --> H["Load the last 1000 candles"]
    H --> LIVE["Candles update live ⚡"]
    LIVE --> D{"Drag the chart left?"}
    D -->|yes| M["Load 1000 older candles"]
    M --> LIVE
```

---

## What you get

| | |
|---|---|
| 📊 **Charts** | Candles, zoom, pan, multiple charts |
| ✏️ **Drawings** | Lines, rectangles, Fibonacci, text… |
| 🎯 **Long / Short tools** | Plan trades with risk, target, stop and R/R |
| 📜 **Pine Script** | Run TradingView-style indicators |
| 🔔 **Alerts & replay** | Price alerts, bar replay |
| 👀 **Watchlist** | Your MT5 symbols with live prices |

---

## Folders

```
AdvancedMetaTrader5/
├── mt5_ea/    →  the EA you put in MetaTrader 5
├── server/    →  the bridge
└── webapp/    →  the chart app
```

---

## Get started in 3 steps

### 1️⃣ Start the bridge
```bash
cd server
npm install
npm start
```

### 2️⃣ Add the EA to MT5
- Copy `mt5_ea/TVBridge.mq5` to `MQL5/Experts/` and compile it in MetaEditor.
- Go to **Tools → Options → Expert Advisors**. Tick **Allow WebRequest** and add `127.0.0.1`.
- Drag **TVBridge** onto any chart.

### 3️⃣ Start the app
```bash
cd webapp
npm install
npm run dev
```
Open **http://localhost:3000** 🎉

> Want more detail? Each folder has its own README.

---

## Notes

- Requires **MetaTrader 5** and **Node.js 18 or newer**.
- The EA **only reads data** and never places trades.
- Pine Script support uses [PineTS](https://github.com/LuxAlgo/PineTS) (AGPL-3.0).
- Not affiliated with TradingView or MetaQuotes.
