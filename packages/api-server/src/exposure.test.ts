import { describe, it, expect } from "vitest";
import request from "supertest";
import pg from "pg";
import { createApp } from "./app.js";

const noUsers = { query: async () => ({ rows: [], rowCount: 0 }) } as unknown as pg.Pool;
const app = createApp(noUsers, {
  jwtSecret: "test-secret",
  masterEncryptionKey: "test-master-encryption-key-long-enough",
  workerScriptPath: "/unused",
});
const signUp = { email: "stranger@example.com", password: "password123" };

describe("exposed to the internet through a proxy", () => {
  it("refuses sign-up from another address, even one claiming to be local", async () => {
    for (const forwarded of ["203.0.113.9", "127.0.0.1, 203.0.113.9"]) {
      const res = await request(app).post("/api/auth/register").set("X-Forwarded-For", forwarded).send(signUp);
      expect(res.status).toBe(403);
    }
  });

  it("limits one address guessing across many emails", async () => {
    let status = 0;
    for (let i = 0; i < 31; i++) {
      const res = await request(app)
        .post("/api/auth/login")
        .set("X-Forwarded-For", "203.0.113.20")
        .send({ email: `user${i}@example.com`, password: "wrong-password" });
      status = res.status;
    }
    expect(status).toBe(429);
  });
});
