import { describe, it, expect } from "vitest";
import {
  hashPassword,
  verifyPassword,
  signSessionToken,
  verifySessionToken,
  isValidEmail,
  isValidPassword,
} from "./auth.js";

describe("password hashing", () => {
  it("hashes and verifies correctly", async () => {
    const hash = await hashPassword("correct-horse-battery-staple");
    expect(await verifyPassword("correct-horse-battery-staple", hash)).toBe(true);
    expect(await verifyPassword("wrong-password", hash)).toBe(false);
  });

  it("never stores the plaintext password in the hash", async () => {
    const hash = await hashPassword("my-secret-password");
    expect(hash).not.toContain("my-secret-password");
  });
});

describe("session tokens", () => {
  const secret = "test-jwt-secret";

  it("round-trips a valid token", () => {
    const token = signSessionToken({ userId: "user-123" }, secret);
    const payload = verifySessionToken(token, secret);
    expect(payload).toEqual({ userId: "user-123" });
  });

  it("rejects a token signed with a different secret", () => {
    const token = signSessionToken({ userId: "user-123" }, secret);
    expect(verifySessionToken(token, "wrong-secret")).toBeNull();
  });

  it("rejects a garbage token", () => {
    expect(verifySessionToken("not-a-real-token", secret)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = signSessionToken({ userId: "user-123" }, secret, -1); // already expired
    expect(verifySessionToken(token, secret)).toBeNull();
  });
});

describe("validation helpers", () => {
  it("validates email format", () => {
    expect(isValidEmail("user@example.com")).toBe(true);
    expect(isValidEmail("not-an-email")).toBe(false);
    expect(isValidEmail("missing@domain")).toBe(false);
    expect(isValidEmail("@example.com")).toBe(false);
  });

  it("validates password length", () => {
    expect(isValidPassword("short")).toBe(false);
    expect(isValidPassword("longenoughpassword")).toBe(true);
  });
});
