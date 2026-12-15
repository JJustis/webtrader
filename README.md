# webtrader (c++traderonline)

A self-hosted web app for automated stock trading. It is a TypeScript port of the desktop "C++ Trader": a Node.js backend runs one trading bot per account, and a React page shows what each bot is doing and lets you control it.

It can run as a pure simulation on Yahoo Finance prices, or copy its trades to an Alpaca paper or live account.

> **Read [Risks and limitations](#risks-and-limitations) before connecting a live account.** This software can place real-money orders. It comes with no guarantee of profit and is not financial advice.

## Features

- **Several trading accounts per user**, each running in its own worker thread.
- **Three account types:** simulation only, Alpaca paper, or Alpaca live.
- **Automatic strategy** that buys near recent lows and sells into recent highs, using price swings, news-headline sentiment and 20-week trend.
- **Stock discovery** from Yahoo's trending list, with two sliders:
  - *Feed aggressiveness* (1x to 5x): scan more trending stocks, more often, and allow more positions.
  - *Stock diversifier* (off to 5x): also watch the stocks with the widest day range, without requiring positive news.
- **Self-tuning:** a small genetic algorithm adjusts the buy buffer, cooldown and momentum guard from each account's closed trades.
- **Manual control:** your own buy and sell prices per stock, limit orders, sell now, and a Panic button.
- **Dashboard** with positions, open and filled orders, price charts, news, profit history and a leaderboard of paper accounts.

## Requirements

- [Node.js](https://nodejs.org/) 20 or newer
- An internet connection (prices and news come from Yahoo Finance)
- Optional: [Alpaca](https://alpaca.markets/) API keys, for paper or live accounts

You do not need to install a database. The local setup downloads and runs its own PostgreSQL.

## Quick start

### Windows

```bat
install.bat
run.bat
```

`install.bat` installs the dependencies and builds every package. `run.bat` starts the backend and the frontend in two windows. Close both windows to stop.

Then open **http://localhost:3737**.

> **`run.bat` turns live trading on** (`ALLOW_LIVE_TRADING=1`). To keep it off, change that to `ALLOW_LIVE_TRADING=0` in `run.bat`.

`run.bat` also tries to open `https://secupgrade.com/c++traderonline/`, the author's own address. On another machine, use the localhost address above.

### Linux and macOS

There is no script for these, and they have not been checked. The same steps by hand are:

```sh
npm install
npm run build
ALLOW_LIVE_TRADING=0 node packages/api-server/dist/devMain.js
```

Then open http://localhost:3737.

## First use

1. **Register** a login (email, and a password of at least 8 characters). New logins can only be created from the computer running the app.
2. **Create a trading account** and choose its type and starting cash.

   | Type | Prices | Orders sent to Alpaca |
   |---|---|---|
   | `yahoo_only` | Yahoo | None (simulation) |
   | `paper_mirror` | Yahoo | Paper account |
   | `live_mirror` | Yahoo | **Live account, real money** |

3. For an Alpaca account, **add your API keys** first.
4. Press **Start**, then switch on **Automatic trading**. It is off for new accounts. You can also add stocks yourself and set your own prices.

A paper account can later be switched to live from the app, if live trading is enabled on the server.

## How it works

Every 3 seconds, each running account checks its watched stocks (30 at most).

The bot decides and records each fill **locally**, using the Yahoo price. For Alpaca accounts it then sends a matching **market order**. The price you get at Alpaca can therefore differ from the price the app shows. If Alpaca rejects an order, the app pauses new buys and shows a warning.

No orders are placed or filled when a stock has had no trade for 3 minutes, such as when the market is closed. Unfilled orders expire at the end of the day.

### Default settings

| Setting | Default |
|---|---|
| Amount per trade | $1,000 |
| Maximum positions | 5 (multiplied by feed aggressiveness) |
| Sell at profit | $0.50 |
| Take profit | 3% |
| Aggressiveness (0 to 1) | 0.3 |

Fixed safety limits:

- No single stock may exceed 50% of account equity.
- No more than 10 new buys per minute.
- New buys stop after $500 of realized loss in a day (see below for why this rarely applies).

## Risks and limitations

- **It does not sell at a loss.** A sell completes only when the price is above your average cost. There is no working stop-loss, and a falling stock is held for as long as it stays below cost.
- **This also applies to "sell now" and the Panic button.** They cancel orders and turn off automatic trading, but a position that is under water is not sold at that moment. The sell order waits for the price to recover, and expires at the end of the day.
- **The daily loss limit will rarely, if ever, trigger,** because it counts realized losses and the rule above prevents them. Unrealized losses are not limited.
- **The simulation is optimistic.** It assumes you are filled at the observed price, with no spread, slippage or fees. Losses that are never realized do not show in realized profit, so check equity.
- **Yahoo Finance's endpoints are unofficial.** They can be rate limited, delayed or changed without notice.
- **Headline sentiment is simple keyword matching.**

To get out of a losing position on a live account, sell it directly in Alpaca.

## Configuration

Environment variables for the local server (`devMain.js`):

| Variable | Default | Purpose |
|---|---|---|
| `PORT` | `3737` | Web server port |
| `HOST` | `0.0.0.0` | Listens on all network interfaces. Use `127.0.0.1` to keep it local |
| `ALLOW_LIVE_TRADING` | **on** | Set to `0` to block real-money trading |
| `JWT_SECRET` | generated | Signs login sessions |
| `MASTER_ENCRYPTION_KEY` | generated | Encrypts stored Alpaca keys |

### Where data is kept

- **Secrets:** `~/.cpptrader/secrets.json`, created on first run. If you delete it, everyone is logged out and saved Alpaca keys can no longer be read.
- **Database:** `/var/tmp/cpptrader-pgdata` (on Windows, `\var\tmp\cpptrader-pgdata` on the current drive). Some systems clean `/var/tmp`, so back it up if you care about the history.

### HTTPS for the development server

The Vite server on port 5173 uses HTTPS if it finds a certificate and key. It looks in XAMPP's default folders, or at `VITE_SSL_CERT` and `VITE_SSL_KEY`. Its allowed host names are listed in `packages/frontend/vite.config.ts`; add yours there.

### Production

`packages/api-server/dist/main.js` runs against your own PostgreSQL. It requires `DATABASE_URL`, `JWT_SECRET` and `MASTER_ENCRYPTION_KEY`, listens on `127.0.0.1:3000` by default, and keeps live trading off unless `ALLOW_LIVE_TRADING=1`. Set `CORS_ORIGIN` for other web origins. It serves the API only, so host `packages/frontend/dist` separately.

## Security

- Passwords are hashed with bcrypt.
- Alpaca keys are encrypted with AES-256-GCM and are never sent back to the browser.
- Failed logins are rate limited.
- The local server listens on your whole network over plain HTTP. Do not expose port 3737 to the internet; put it behind an HTTPS proxy or set `HOST=127.0.0.1`.
- The local database uses a fixed development password. Do not expose port 54329.

## Project layout

| Package | Contents |
|---|---|
| `packages/shared` | Data models and strategy settings |
| `packages/strategy-engine` | Trading decisions, local broker, risk checks, tuner, discovery |
| `packages/market-data` | Yahoo Finance client and cache |
| `packages/broker-adapter` | Alpaca API client |
| `packages/worker-pool` | One worker thread per trading account |
| `packages/api-server` | Express API, login, database and migrations |
| `packages/frontend` | React and Vite web page |

Use the `install.bat`, `run.bat` and `package.json` in the repository root. The copies inside `packages/` are older.

## Development

```sh
npm run build   # build every package
npm test        # run the tests (build first)
```

For frontend work, run `npx vite` in `packages/frontend` while the backend is running. Run `npm run build` again to update the page served on port 3737.
