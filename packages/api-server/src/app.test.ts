import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import pg from "pg";

// Minimal in-memory fake standing in for pg.Pool -- just enough SQL
// pattern-matching to exercise UserRepository/CredentialRepository
// without a real Postgres instance. Good enough for integration-
// testing the HTTP layer (status codes, validation, auth gating);
// NOT a substitute for testing the real SQL against a real DB.
class FakePool {
  users: Array<{ id: string; email: string; password_hash: string; created_at: Date }> = [];
  credentials: Array<{ user_id: string; is_paper: boolean; api_key_encrypted: string; api_secret_encrypted: string }> =
    [];
  private nextId = 1;

  async query(sql: string, params: unknown[] = []): Promise<{ rows: unknown[]; rowCount: number }> {
    const s = sql.trim();

    if (s.startsWith("INSERT INTO users")) {
      const [email, password_hash] = params as [string, string];
      const id = `user-${this.nextId++}`;
      const row = { id, email, password_hash, created_at: new Date() };
      this.users.push(row);
      return { rows: [row], rowCount: 1 };
    }
    if (s.startsWith("SELECT id, email, password_hash, created_at FROM users WHERE email")) {
      const [email] = params as [string];
      const row = this.users.find((u) => u.email === email);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.startsWith("SELECT id, email, password_hash, created_at FROM users WHERE id")) {
      const [id] = params as [string];
      const row = this.users.find((u) => u.id === id);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.startsWith("INSERT INTO alpaca_credentials")) {
      const [user_id, is_paper, api_key_encrypted, api_secret_encrypted] = params as [string, boolean, string, string];
      const existingIdx = this.credentials.findIndex((c) => c.user_id === user_id && c.is_paper === is_paper);
      const row = { user_id, is_paper, api_key_encrypted, api_secret_encrypted };
      if (existingIdx >= 0) this.credentials[existingIdx] = row;
      else this.credentials.push(row);
      return { rows: [], rowCount: 1 };
    }
    if (s.startsWith("SELECT api_key_encrypted, api_secret_encrypted FROM alpaca_credentials")) {
      const [user_id, is_paper] = params as [string, boolean];
      const row = this.credentials.find((c) => c.user_id === user_id && c.is_paper === is_paper);
      return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
    }
    if (s.startsWith("SELECT 1 FROM alpaca_credentials")) {
      const [user_id, is_paper] = params as [string, boolean];
      const found = this.credentials.some((c) => c.user_id === user_id && c.is_paper === is_paper);
      return { rows: found ? [{}] : [], rowCount: found ? 1 : 0 };
    }
    if (s.startsWith("DELETE FROM alpaca_credentials")) {
      const [user_id, is_paper] = params as [string, boolean];
      const before = this.credentials.length;
      this.credentials = this.credentials.filter((c) => !(c.user_id === user_id && c.is_paper === is_paper));
      return { rows: [], rowCount: before - this.credentials.length };
    }
    throw new Error(`FakePool: unhandled query: ${s}`);
  }
}

const APP_CONFIG = {
  jwtSecret: "test-secret",
  masterEncryptionKey: "test-master-encryption-key-long-enough",
  // Never actually spawned in these tests (no account-start routes are
  // exercised here) -- a placeholder path is fine since the Scheduler
  // only touches it inside startAccount().
  workerScriptPath: "/nonexistent/accountWorker.js",
};

describe("api-server integration (fake pool)", () => {
  let pool: FakePool;
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    pool = new FakePool();
    app = createApp(pool as unknown as pg.Pool, APP_CONFIG);
  });

  it("GET /api/health returns ok", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
  });

  it("registers a new user and returns a token", async () => {
    const res = await request(app).post("/api/auth/register").send({ email: "a@example.com", password: "password123" });
    expect(res.status).toBe(201);
    expect(res.body.token).toBeTypeOf("string");
    expect(res.body.userId).toBeTypeOf("string");
  });

  it("rejects registration with a weak password", async () => {
    const res = await request(app).post("/api/auth/register").send({ email: "a@example.com", password: "short" });
    expect(res.status).toBe(400);
  });

  it("rejects duplicate registration for the same email", async () => {
    await request(app).post("/api/auth/register").send({ email: "dup@example.com", password: "password123" });
    const res = await request(app).post("/api/auth/register").send({ email: "dup@example.com", password: "password456" });
    expect(res.status).toBe(409);
  });

  it("logs in with correct credentials and rejects wrong ones", async () => {
    await request(app).post("/api/auth/register").send({ email: "login@example.com", password: "password123" });

    const good = await request(app).post("/api/auth/login").send({ email: "login@example.com", password: "password123" });
    expect(good.status).toBe(200);
    expect(good.body.token).toBeTypeOf("string");

    const bad = await request(app).post("/api/auth/login").send({ email: "login@example.com", password: "wrongpass" });
    expect(bad.status).toBe(401);
  });

  it("rejects credential routes without a valid session", async () => {
    const res = await request(app).get("/api/credentials/alpaca/status");
    expect(res.status).toBe(401);
  });

  it("stores credentials and reports status without ever returning the raw values", async () => {
    const reg = await request(app).post("/api/auth/register").send({ email: "creds@example.com", password: "password123" });
    const token = reg.body.token;

    const put = await request(app)
      .put("/api/credentials/alpaca")
      .set("Authorization", `Bearer ${token}`)
      .send({ apiKey: "PKTEST123", apiSecret: "supersecret", isPaper: true });
    expect(put.status).toBe(204);

    const status = await request(app).get("/api/credentials/alpaca/status").set("Authorization", `Bearer ${token}`);
    expect(status.status).toBe(200);
    expect(status.body).toEqual({ hasPaper: true, hasLive: false });

    // Confirm the raw key/secret are genuinely encrypted at rest, not
    // just stored as plaintext in a differently-named column.
    expect(pool.credentials[0].api_key_encrypted).not.toContain("PKTEST123");
    expect(pool.credentials[0].api_secret_encrypted).not.toContain("supersecret");
  });

  it("deletes credentials", async () => {
    const reg = await request(app).post("/api/auth/register").send({ email: "del@example.com", password: "password123" });
    const token = reg.body.token;
    await request(app)
      .put("/api/credentials/alpaca")
      .set("Authorization", `Bearer ${token}`)
      .send({ apiKey: "k", apiSecret: "s", isPaper: true });

    const del = await request(app).delete("/api/credentials/alpaca/paper").set("Authorization", `Bearer ${token}`);
    expect(del.status).toBe(204);

    const status = await request(app).get("/api/credentials/alpaca/status").set("Authorization", `Bearer ${token}`);
    expect(status.body.hasPaper).toBe(false);
  });
});
