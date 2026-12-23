<div align="center">

# 📈 webtrader

### c++traderonline — the swing-hunting autotrader

*A TypeScript port of the desktop "C++ Trader": one trading bot per account in its own worker thread, a React dashboard that shows every decision — and a built-in **Simulation Lab** that replays the market to train itself.*

**Simulation on Yahoo prices · Alpaca paper mirroring · optional Alpaca live**

</div>

> ⚠️ **Read [Risks and limitations](#-risks-and-limitations) before connecting a live account.** This software can place real-money orders. It comes with no guarantee of profit and is **not financial advice**.

---

## ✨ What makes it interesting

### 🔬 The Simulation Lab — replay the market before you trade it

Hover **any ticker** on the dashboard and a preview pops up:

- **Every possible buy/sell pair** the previous day's price action could have produced — a zig-zag pivot detector finds each spike down (buy) and spike up (sell), with penny-level noise folded away
- **Highest achievable profit** ($/share) the window's swings could have captured, and the **swing grade** (% of value) — the wider the swings, the better the stock is graded for trading
- **Spike-swing average**: the expected swing size, built from **the day's own open-to-now swings (weighted most)** blended with the live 25-minute tape
- **Arm swing trade** — type your own buy-low / sell-high / amount and the bot rests your orders, **overriding the auto strategy**
- Switch windows: **current 24 hours · 5 days · 20 weeks**

The same training data appears as **◇◆ blue diamonds** on every Price History chart in a stock tab — right next to your real fills, so you can see what the bot *should* have done versus what it did.

### 🧬 A genetic algorithm that trains on everything it could have traded

Most tuners learn only from trades that happened. This one doesn't:

- **Every possible pair becomes a fitness sample.** Each ideal swing leg is replayed under the tuner's current genome — `buffer_pct`, `cooldown_sec`, `momentum_guard_pct` — and misses count against it: a guard that skips real swings scores zero, a cooldown that eats overlapping swings scores zero, a sloppy buffer captures less.
- **"Start training"** turns any account into a self-training machine: it replays a **full week of 1-minute trading days**, performing the spike trades in dollars — buy each spike down, sell each spike up — for **every genome in the population**. One GA generation per replayed day, five generations per pass.
- **The Simulation-only account type** hammers the previous day's full data every 30 seconds, turning over dozens of generations per hour.

### ⚡ Hyper-trade mode — trade every spike pair

Flip the **Hyper trading** switch and the pace changes completely:

- **Buy at market the moment a spike low prints** — no waiting on a resting lowball to be touched
- **The next sell rests immediately** at the expected swing high — the 10-minute minimum hold is waived
- **Quarter-length cooldowns** between trades on the same ticker
- Losses past the allotment still hit the **hard stop** — hyper is faster, not looser

### ⏱️ Trades the swings, not the noise

- **The day's swing history is what we weight most.** Every low and high printed from the open to right now becomes the swing history for that ticker; the previous day only backs it up while the session is young, and the live 25-minute tape adapts the expectation to right now. Quotes prefetch in parallel every tick, so decisions track the market in seconds — **"not enough swing history" only happens when a ticker has no bars at all**.
- **Warmup that ends when the data's ready** — no fixed wait: the moment 30 minutes of today's history exists (provider bars or our tape), trading starts.
- **Spike-swing proportion gate** — a buy is only placed while the stock's live swings are within **±10 percentage points** of the expected swing. A spike acting out of character is logged and skipped — **but the gate never blocks the actual spike-down**: sitting at the bottom of the recent window *is* the trade, so the entry always fires there.
- **Lowball entries anchored to the 20-minute low, highball exits into the 25-minute high**, with the GA's genes deciding how tight each side sits.

### 🧭 Sentiment that tells the truth about direction

Sentiment is a blend of news-keyword scoring, level-repeat analysis, and **trend grading**:

- **Flat or up over the last 24 hours grades positive** — always above a stock that fell during the last trading day; **down moves weigh 1.5× harder** than equal up moves
- **20-week trend pays big**: +5% or better over the 20 weeks earns **+10**, plus **+1 more for every additional 5%** (+10% → 11, +15% → 12, +20% → 13…)
- **A positive week's history earns +5** — the stock just paid whoever held it
- **The day's swing average earns credit** — the wider the swings it made today, the better it grades
- **Every profitable completed trade earns that ticker +1, permanently** — winners accumulate reputation; a confirmed 20-week downtrend still nullifies all the short-term green and grades strongly negative
- **The past week's average swing adds up to ~+4.5** — swing width is earning power

### 🪓 Ticker culling — the watchlist earns its keep

Every 10 minutes the worst ranked tickers are shown the door, deepest 20-week drop first (positions, resting orders, and your own picks are immune; the list never falls below 10):

- **−25% or worse over the past 20 weeks** → culled, no other check — the depth alone ends it
- **−10%+ over the past 20 weeks** → culled when the passed week is also down
- **Down 20-week trend + a losing week** → culled
- **−40% or worse** → culled **immediately** the moment the trend report shows it — no waiting for the next pass

### 🛡️ Guardrails

- **Hard stop loss** (default −$5/share, configurable) — positions past the threshold are sold at market immediately, ignoring every other rule
- Daily realized-loss kill switch, per-stock concentration caps, max 10 orders/minute, and a **Panic button** (cancels everything, sells at market, disables trading — **your prices and the panic button always override the auto strategy**)
- Protective and user-commanded orders (panic, sell-now, your manual prices) always fill — the green-only rule only constrains the strategy's own exits
- **Every decision is logged twice**: the live dashboard panel for now, and **durable daily log files** (`logs/account-<id>-<date>.log`) so you can diagnose exactly why the bot did or didn't trade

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

### 📡 Live == paper, exactly

A `live_mirror` account runs the **same engine, same code path, same every decision** as paper — the only differences are the API base URL and your credentials. The bot you watched on paper is the bot that trades live. (And since FINRA retired the old Pattern Day Trader rules in 2026, a small live account can trade as often as its equity supports — no trade-count limits, no $25k hurdle.)

---

## ⚙️ How it works

Every 3 seconds each running account checks its watchlist (**up to 1,000 symbols**, tiered ticking — your own stocks, positions, and anything with a resting order are checked **every cycle**; the rest rotate in fast parallel-prefetched slices of ~30, a full rotation in about 90 seconds).

Every decision and fill is computed **locally** against the Yahoo price; Alpaca accounts then receive a matching market order. If Alpaca rejects one, buys pause automatically and a warning shows. Nothing trades when a stock hasn't printed in 3 minutes (market closed), and unfilled orders expire at day's end.

**Default settings:** $1,000 per trade · 5 max positions (× feed aggressiveness) · $0.50 sell-at-profit · 3% take-profit · aggressiveness 0.3 · hard stop −$5/share.
**Fixed limits:** no stock over 50% of equity · max 10 orders/minute · daily realized-loss kill switch.

**The full sentiment stack, summed:** 24-hour trend grade + bounce + news keywords + 20-week trend bonus (+10 at 5%, +1 per extra 5%) + positive-week bonus (+5) + day-swing credit (up to +2.5) + weekly swing average (up to +4.5) + **+1 per profitable trade that ticker has ever paid you**.

## ⚠️ Risks and limitations

- **The simulation is optimistic.** Fills are assumed at the observed price — no spread, slippage or fees. The backtest is a replay, not a promise: past swings don't guarantee future ones.
- **Hyper-trade mode trades fast.** Fast means more exposure to spread and slippage on the live account; the hard stop caps single-position damage but not portfolio-wide drawdown.
- **Losses happen.** The daily kill switch only counts *realized* losses.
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

**Where data lives:** secrets in `~/.cpptrader/secrets.json` (delete it and stored keys become unreadable); the embedded database in `trader/.pgdata` — back that folder up if you care about account history; the decision logs in `logs/`.

**Production:** `packages/api-server/dist/main.js` runs against your own PostgreSQL (`DATABASE_URL`, `JWT_SECRET`, `MASTER_ENCRYPTION_KEY` required; live trading off unless `ALLOW_LIVE_TRADING=1`; `CORS_ORIGIN` for other origins). It serves the API only — host `packages/frontend/dist` separately.

## 🔒 Security

Passwords are bcrypt-hashed · Alpaca keys are AES-256-GCM encrypted and never returned to the browser · failed logins are rate limited · sessions die if the user record disappears · registration is localhost-only.

---

<div align="center">

*Paper trading is a game. Live trading is not. Play accordingly.*

</div>
