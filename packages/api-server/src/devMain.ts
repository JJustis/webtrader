import { fileURLToPath } from "node:url";
import { startDevDb, DEV_DATABASE_URL } from "./devDb.js";
import { createPool } from "./db/pool.js";
import { runMigrations } from "./db/migrate.js";
import { createApp } from "./app.js";
import { loadDevSecrets } from "./devSecrets.js";

// Entry point for local/zero-install runs (e.g. the Windows run.bat /
// Linux/Mac run.sh included in the distributed zip) -- starts the
// embedded Postgres, runs migrations, and serves the API, all from one
// process with no external services required. Production deployments
// should use main.ts directly against a real managed Postgres instead.
const WORKER_SCRIPT_PATH = fileURLToPath(new URL("../../worker-pool/dist/accountWorker.js", import.meta.url));

async function main(): Promise<void> {
  console.log("Starting embedded Postgres (first run downloads the binary, may take a minute)...");
  const pg = await startDevDb();
  console.log(`Embedded Postgres ready on ${DEV_DATABASE_URL}`);

  const pool = createPool({ connectionString: DEV_DATABASE_URL });
  const applied = await runMigrations(pool);
  if (applied.length > 0) {
    console.log(`Applied ${applied.length} migration(s): ${applied.join(", ")}`);
  }

  const secrets = loadDevSecrets();
  const jwtSecret = process.env.JWT_SECRET ?? secrets.jwtSecret;
  const masterEncryptionKey = process.env.MASTER_ENCRYPTION_KEY ?? secrets.masterEncryptionKey;
  // Listen on every interface so the app can be opened as
  // http://0.0.0.0:3737 (or from another device on the LAN); override
  // with HOST=127.0.0.1 to keep it local-only.
  const host = process.env.HOST ?? "0.0.0.0";
  const allowLiveTrading = process.env.ALLOW_LIVE_TRADING !== "0";
  // Not 3000: that port is commonly taken, and proxied to the web, by other apps.
  const port = Number(process.env.PORT ?? 3737);

  const app = createApp(pool, { jwtSecret, masterEncryptionKey, workerScriptPath: WORKER_SCRIPT_PATH,
    allowLiveTrading,
    webRoot: fileURLToPath(new URL("../../frontend/dist", import.meta.url)),
  });
  const server = app.listen(port, host, () => {
    console.log(`api-server listening on ${host}:${port}`);
    if (allowLiveTrading) console.warn("LIVE (real money) trading is ENABLED.");
    console.log(`Web app: http://localhost:${port}  (or the built frontend dev server on :5173)`);
  });

  server.on("error", (e) => {
    console.error("Could not start the web server:", e);
    pg.stop().finally(() => process.exit(1));
  });

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    console.log("\nShutting down...");
    server.close();
    await app.locals.shutdown();
    await pool.end();
    await pg.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

main().catch((e) => {
  const detail = e instanceof Error ? e.message : e == null ? String(e) : JSON.stringify(e);
  console.error("Fatal startup error:", detail || "(no details from the embedded Postgres library)", e);
  process.exit(1);
});
