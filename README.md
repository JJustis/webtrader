<div align="center">

# 📈 webtrader

### c++traderonline — the swing-hunting autotrader

*A TypeScript port of the desktop "C++ Trader": one trading bot per account in its own worker thread, a React dashboard that shows every decision — and now a built-in **Simulation Lab** that replays the market to train itself.*

**Simulation on Yahoo prices · Alpaca paper mirroring · optional Alpaca live**

</div>

> ⚠️ **Read [Risks and limitations](#risks-and-limitations) before connecting a live account.** This software can place real-money orders. It comes with no guarantee of profit and is **not financial advice**.

---

## ✨ What makes it interesting

### 🔬 The Simulation Lab — replay the market before you trade it

Hover **any ticker** on the dashboard and a preview pops up:

- **Every possible buy/sell pair** the previous day's price action could have produced — a zig-zag pivot detector finds each spike down (buy) and spike up (sell), with penny-level noise folded away
- **Highest achievable profit** ($/share) the window's swings could have captured, and the **swing grade** (% of value) — the wider the swings, the better the stock is graded for trading
- **Spike-swing average**: the expected swing size, built from the previous day (weighted most) blended with the live 25-minute tape
- **Arm swing trade** — type your own buy-low / sell-high / amount and the bot rests your orders, **overriding the auto strategy**
- Switch windows: **current 24 hours · 5 days · 20 weeks**

The same training data appears as **◇◆ blue diamonds** on every Price History chart in a stock tab — right next to your real fills, so you can see what the bot *should* have done versus what it did.

### 🧬 A genetic algorithm that trains on everything it could have traded

Most tuners learn only from trades that happened. This one doesn't:

- **Every possible pair becomes a fitness sample.** Each ideal swing leg is replayed under the tuner's current genome — `buffer_pct`, `cooldown_sec`, `momentum_guard_pct` — and misses count against it: a guard that skips real swings scores zero, a cooldown that eats overlapping swings scores zero, a sloppy buffer captures less.
- **"Start training"** turns any account into a self-training machine: it replays a **full week of 1-minute trading days**, performing the spike trades in dollars — buy each spike down, sell each spike up — for **every genome in the population**. One GA generation per replayed day, five generations per pass.
- **The Simulation-only account type** hammers the previous day's full data every 30 seconds, turning over dozens of generations per hour.

### ⏱️ Trades the spikes, not the noise

- **20-minute market-open warmup** — the account watches the tape after the bell before its first automatic buys
- **Spike-swing proportion gate** — a buy is only placed while the stock's live swings are within **±10%** of the expected swing average. A spike acting out of character is logged and skipped.
- **Lowball entries anchored to the 20-minute low, highball exits into the 25-minute high**, with the GA's genes deciding how tight each side sits.

### 🧭 Sentiment that tells the truth about direction

Sentiment is a blend of news-keyword scoring, level-repeat analysis, and **trend grading**:

- **Flat or up over the last 24 hours grades positive** — always above a stock that fell during the last trading day
- **Down moves weigh 1.5× harder** than equal up moves — negative swings are no longer valued like positive ones
- **A negative 20-week trend is a strong penalty**; a confirmed weekly uptrend is a bonus
- **Swing width adds to the grade** — wide-swing stocks outrank penny-trend stocks, keeping buyability with the high earners

### 🛡️ Guardrails

- **Hard −$5/share stop loss** — positions past the threshold are sold at market immediately, ignoring every other rule
- Daily realized-loss kill switch, per-stock concentration caps, buy rate limits, and a **Panic button** (cancels everything, sells at market, disables trading)
- Protective and user-commanded orders (panic, sell-now, your manual prices) always fill — the green-only rule only constrains the strategy's own exits

### 🖥️ A dashboard that shows its work

Live price charts (**amber LIVE scheme with a pulsing dot when the market's open**, green/red when closed), trade timelines (click any SELL fill for the buy-to-sell story: hold time, entry position, what the price did after exit), positions and order tables, per-stock diagnostics, equity history, and a leaderboard of paper accounts.

---

## 🚀 Quick start

**Requirements:** [Node.js](https://nodejs.org/) 20+, internet (prices/news come from Yahoo Finance). Optional: [Alpaca](https://alpaca.markets/) API keys. No database install — the app runs its own embedded PostgreSQL.

### Windows

```bat
install.bat
run.bat
```

`install.bat` installs dependencies and builds every package. `run.bat` starts the backend and frontend, then open **http://localhost:3737**.

> **`run.bat` turns live trading on** (`ALLOW_LIVE_TRADING=1`). Set it to `0` to keep real-money orders blocked.

### Linux / macOS (untested, by hand)

```sh
npm install
npm run build
ALLOW_LIVE_TRADING=0 node packages/api-server/dist/devMain.js
```

Then open http://localhost:3737.

---

## 📖 First use

1. **Register** a login (email + password of 8+ characters). New logins can only be created from the computer running the app.
2. **Create a trading account** and pick its type:

   | Type | Prices | Orders |
   |---|---|---|
   | `yahoo_only` — **Simulation only (trains the GA)** | Yahoo | None — pure simulation & GA training |
   | `paper_mirror` | Yahoo | Mirrored to your Alpaca **paper** account |
   | `live_mirror` | Yahoo | Mirrored to your Alpaca **live** account — **real money** |

3. For an Alpaca account, add your API keys first.
4. Press **Start**, switch on **Automatic trading** (off by default), add stocks, set your own prices — or hit **Start training** and let it study the week first.

---

## ⚙️ How it works

Every 3 seconds each running account checks its watchlist (**up to 300 symbols**, priority-tiered ticking — your own stocks and active positions are checked far more often than discovery picks).

Decisions and fills are computed **locally** against the Yahoo price; Alpaca accounts then receive a matching market order. If Alpaca rejects one, buys pause automatically and a warning shows. Nothing trades when a stock hasn't printed in 3 minutes (market closed), and unfilled orders expire at day's end.

**Default settings:** $1,000 per trade · 5 max positions (× feed aggressiveness) · $0.50 sell-at-profit · 3% take-profit · aggressiveness 0.3.
**Fixed limits:** no stock over 50% of equity · max 10 buys/minute · daily realized-loss kill switch · **−$5/share hard stop**.

## ⚠️ Risks and limitations

- **The simulation is optimistic.** Fills are assumed at the observed price — no spread, slippage or fees. The backtest is a replay, not a promise: past swings don't guarantee future ones.
- **Losses happen.** The −$5/share hard stop caps single-position damage but not a portfolio-wide drawdown; the daily kill switch only counts *realized* losses.
- **Yahoo Finance's endpoints are unofficial** — they can be rate limited, delayed or changed without notice.
- **Headline sentiment is simple keyword matching.**
- **The local server listens on your whole network over plain HTTP.** Don't expose port 3737 or 54329 to the internet; use an HTTPS proxy or `HOST=127.0.0.1`.

## 🔧 Configuration

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3737` | Web server port |
| `HOST` | `0.0.0.0` | Use `127.0.0.1` to keep it local |
| `ALLOW_LIVE_TRADING` | **on** | Set `0` to block real-money trading |
| `JWT_SECRET` | generated | Signs login sessions |
| `MASTER_ENCRYPTION_KEY` | generated | Encrypts stored Alpaca keys |
| `CPPTRADER_PGDATA` | `trader/.pgdata` | Embedded Postgres data directory |

**Where data lives:** secrets in `~/.cpptrader/secrets.json` (delete it and stored keys become unreadable); the embedded database in `trader/.pgdata` — back that folder up if you care about account history.

**Production:** `packages/api-server/dist/main.js` runs against your own PostgreSQL (`DATABASE_URL`, `JWT_SECRET`, `MASTER_ENCRYPTION_KEY` required; live trading off unless `ALLOW_LIVE_TRADING=1`; `CORS_ORIGIN` for other origins). It serves the API only — host `packages/frontend/dist` separately.

## 🔒 Security

Passwords are bcrypt-hashed · Alpaca keys are AES-256-GCM encrypted and never returned to the browser · failed logins are rate limited · sessions die if the user record disappears · registration is localhost-only.

---

<div align="center">

*Paper trading is a game. Live trading is not. Play accordingly.*

</div>
