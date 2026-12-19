import { existsSync, rmSync } from "node:fs";
import net from "node:net";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import EmbeddedPostgres from "embedded-postgres";

// Zero-install local Postgres for development/testing -- downloads
// and runs a real, self-contained Postgres binary as a plain user
// process (no apt/sudo, no system service). NOT used in production
// (main.ts expects a real DATABASE_URL there) -- this is purely so the
// app can be unzipped and run on a fresh machine with nothing
// pre-installed beyond Node itself.
//
// Deliberately NOT placed under this project's own folder: real
// Postgres refuses to run its server process as root, so this library
// creates/uses a separate unprivileged "postgres" system user to
// actually run it as (createPostgresUser below) -- but that user can
// only traverse into directories that are world-readable/executable
// along the whole path. A project checked out under a private home
// directory (mode 700, common and good practice) would block that
// separate user from ever reaching the data dir OR the installed
// binary itself. /var/tmp is traversable by any user and survives
// reboots (unlike /tmp on some systems), making it a safe, portable
// choice for this specific need.
// -- now INSIDE the project folder: the Postgres binaries can no
// longer create files in C:\var\tmp on this machine (permission
// denied), while the project folder demonstrably works. Override with
// CPPTRADER_PGDATA if you need it elsewhere. Copy the old
// C:\var\tmp\cpptrader-pgdata here once to keep the account history.
const thisDir = dirname(fileURLToPath(import.meta.url)); // packages/api-server/dist
const DATA_DIR = process.env.CPPTRADER_PGDATA ?? join(thisDir, "../../..", ".pgdata");

export const DEV_DB_PORT = 54329; // unlikely to collide with a real system Postgres on 5432
export const DEV_DB_USER = "cpptrader";
export const DEV_DB_PASSWORD = "cpptrader-dev";
export const DEV_DB_NAME = "cpptrader";
export const DEV_DATABASE_URL = `postgres://${DEV_DB_USER}:${DEV_DB_PASSWORD}@localhost:${DEV_DB_PORT}/${DEV_DB_NAME}`;

// Is anything actually accepting connections on the embedded DB port?
// Used to tell a real running Postgres apart from a stale postmaster.pid
// left behind when the previous run was closed abruptly (closing the
// console window, a crash, or Task Manager) -- in that case Postgres
// refuses to start with "lock file postmaster.pid already exists" and
// the whole app never comes up. If nothing is listening, the lock is
// dead and safe to remove.
function dbPortInUse(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    const finish = (inUse: boolean) => {
      socket.destroy();
      resolve(inUse);
    };
    socket.setTimeout(1200);
    socket.once("connect", () => finish(true));
    socket.once("timeout", () => finish(false));
    socket.once("error", () => finish(false));
  });
}

export async function startDevDb(): Promise<EmbeddedPostgres> {
  const pidFile = join(DATA_DIR, "postmaster.pid");
  if (existsSync(pidFile) && !(await dbPortInUse(DEV_DB_PORT))) {
    try {
      rmSync(pidFile, { force: true });
      console.warn("Removed a stale Postgres lock from a previous run that did not shut down cleanly.");
    } catch (e) {
      console.warn(`Could not remove stale Postgres lock: ${(e as Error).message}`);
    }
  }

  const pg = new EmbeddedPostgres({
    databaseDir: DATA_DIR,
    user: DEV_DB_USER,
    password: DEV_DB_PASSWORD,
    port: DEV_DB_PORT,
    persistent: true,
    // The platform-specific binary package's postinstall script
    // creates native symlinks; npm blocks third-party install scripts
    // by default (the same gate bcrypt hit earlier in this project).
    // Rather than approve/trust that script, this option recreates the
    // needed symlinks at runtime instead -- avoids the install-script
    // trust question entirely while still working out of the box.
    autoRehydrateSymlinks: true,
    // Real Postgres refuses to run as root specifically -- any normal,
    // non-root OS user (which is how an end user will always run this
    // app anyway, never as root/Administrator) works without any
    // special handling. createPostgresUser (spawning a SEPARATE system
    // user just to drop privileges) is only needed as a fallback for
    // the unusual case of running this whole process as root (e.g. a
    // container), and that fallback has its own sharp edge: the
    // separate user must be able to traverse every directory down to
    // node_modules, which breaks if the project lives under a private
    // (mode 700) home directory. Left disabled by default; set
    // EMBEDDED_PG_CREATE_USER=1 to opt back in if you specifically
    // need to run this as root AND can't avoid a locked-down path.
    createPostgresUser: process.env.EMBEDDED_PG_CREATE_USER === "1",
  });

  // Only a brand new data directory needs initialising; any error from it is real.
  if (!existsSync(join(DATA_DIR, "PG_VERSION"))) await pg.initialise();

  await pg.start();

  // Create the app's own database on first run (the default
  // "postgres" superuser database always exists; this app's named DB
  // does not until we create it).
  const client = await pg.getPgClient();
  await client.connect();
  const exists = await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [DEV_DB_NAME]);
  if (exists.rows.length === 0) {
    await client.query(`CREATE DATABASE ${DEV_DB_NAME}`);
  }
  await client.end();

  return pg;
}
