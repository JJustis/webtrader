import { fileURLToPath } from "node:url";
import { createPool } from "./db/pool.js";
import { runMigrations } from "./db/migrate.js";
import { createApp } from "./app.js";

const WORKER_SCRIPT_PATH = fileURLToPath(
  new URL("../../worker-pool/dist/accountWorker.js", import.meta.url)
);

async function main(): Promise<void> {
  const connectionString = process.env.DATABASE_URL;
  const jwtSecret = process.env.JWT_SECRET;
  const masterEncryptionKey = process.env.MASTER_ENCRYPTION_KEY;
  const port = Number(process.env.PORT ?? 3000);

  if (!connectionString) throw new Error("DATABASE_URL env var is required");
  if (!jwtSecret) throw new Error("JWT_SECRET env var is required");
  if (!masterEncryptionKey) throw new Error("MASTER_ENCRYPTION_KEY env var is required");

  const pool = createPool({ connectionString });
  const applied = await runMigrations(pool);
  if (applied.length > 0) {
    console.log(`Applied ${applied.length} migration(s): ${applied.join(", ")}`);
  }

  const app = createApp(pool, { jwtSecret, masterEncryptionKey, workerScriptPath: WORKER_SCRIPT_PATH,
    allowLiveTrading: process.env.ALLOW_LIVE_TRADING === "1",
    corsOrigins: process.env.CORS_ORIGIN?.split(","),
  });
  const host = process.env.HOST ?? "127.0.0.1";
  const server = app.listen(port, host, () => {
    console.log(`api-server listening on ${host}:${port}`);
  });

  const shutdown = async () => {
    server.close();
    await app.locals.shutdown();
    await pool.end();
    process.exit(0);
  };
  process.once("SIGINT", shutdown);
  process.once("SIGTERM", shutdown);
}

main().catch((e) => {
  console.error("Fatal startup error:", e);
  process.exit(1);
});
