import express, { Express, RequestHandler } from "express";
import pg from "pg";
import { Scheduler } from "@cpptrader/worker-pool";
import { UserRepository } from "./db/userRepository.js";
import { CredentialRepository } from "./db/credentialRepository.js";
import { AccountRepository } from "./db/accountRepository.js";
import { CredentialCipher } from "./credentials.js";
import { createAuthRoutes } from "./routes/authRoutes.js";
import { createCredentialRoutes } from "./routes/credentialRoutes.js";
import { createAccountRoutes, LiveAccountFetcher } from "./routes/accountRoutes.js";
import { createLeaderboardRoutes } from "./routes/leaderboardRoutes.js";
import { errorHandler } from "./middleware/errors.js";

export interface AppConfig {
  jwtSecret: string;
  masterEncryptionKey: string;
  // Path to the compiled accountWorker.js (see @cpptrader/worker-pool).
  workerScriptPath: string;
  // How often running accounts are ticked.
  tickIntervalMs?: number;
  // Real-money trading stays off unless this is explicitly true.
  allowLiveTrading?: boolean;
  // Optional override for querying a user's live Alpaca account (tests).
  fetchLiveAccount?: LiveAccountFetcher;
  // Extra web origins allowed to call the API, besides local ones.
  corsOrigins?: string[];
  // Folder with the built web page, to serve it from this server.
  webRoot?: string;
}

const LOCAL_ORIGIN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function cors(extra: string[]): RequestHandler {
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && (LOCAL_ORIGIN.test(origin) || extra.includes(origin))) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
      res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE");
    }
    if (req.method === "OPTIONS") return void res.status(204).end();
    next();
  };
}

export function createApp(pool: pg.Pool, config: AppConfig): Express {
  const app = express();
  // Behind a proxy on this machine (Apache, Vite), req.ip is the real visitor.
  app.set("trust proxy", "loopback");
  app.disable("x-powered-by");
  app.use((_req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    next();
  });
  app.use(cors(config.corsOrigins ?? []));
  app.use(express.json());

  const users = new UserRepository(pool);
  const cipher = new CredentialCipher(config.masterEncryptionKey);
  const credentials = new CredentialRepository(pool, cipher);
  const accounts = new AccountRepository(pool);
  const scheduler = new Scheduler(config.workerScriptPath);
  const accountRoutes = createAccountRoutes(
    accounts,
    credentials,
    scheduler,
    config.jwtSecret,
    config.allowLiveTrading === true,
    config.fetchLiveAccount,
    users
  );
  scheduler.startTicking(config.tickIntervalMs ?? 3000);

  app.use("/api/auth", createAuthRoutes(users, config.jwtSecret));
  app.use("/api/credentials", createCredentialRoutes(credentials, config.jwtSecret, users));
  app.use("/api/accounts", accountRoutes.router);
  app.use("/api/leaderboard", createLeaderboardRoutes(accounts, scheduler, config.jwtSecret, users));

  app.get("/api/health", (_req, res) => res.json({ ok: true }));
  if (config.webRoot) app.use(express.static(config.webRoot));
  app.use(errorHandler);

  // Stops every account and waits for its state to reach the database.
  app.locals.shutdown = async () => {
    scheduler.stopTicking();
    await scheduler.stopAll();
    await accountRoutes.flushWrites();
  };

  return app;
}
