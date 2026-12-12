import pg from "pg";

const { Pool } = pg;

export interface DbConfig {
  connectionString: string;
}

export function createPool(config: DbConfig): pg.Pool {
  const pool = new Pool({ connectionString: config.connectionString });
  // Without a listener, a dropped idle connection would crash the process.
  pool.on("error", (e) => console.error("database connection lost:", e.message));
  return pool;
}
