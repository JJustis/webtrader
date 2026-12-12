import { describe, it, expect } from "vitest";
import { CredentialCipher } from "./credentials.js";

describe("CredentialCipher", () => {
  it("round-trips encrypt/decrypt exactly", () => {
    const cipher = new CredentialCipher("a-sufficiently-long-master-secret");
    const plaintext = "PKABC123XYZ";
    const encrypted = cipher.encrypt(plaintext);
    expect(cipher.decrypt(encrypted)).toBe(plaintext);
  });

  it("produces different ciphertext for the same plaintext each time (random IV)", () => {
    const cipher = new CredentialCipher("a-sufficiently-long-master-secret");
    const a = cipher.encrypt("same-value");
    const b = cipher.encrypt("same-value");
    expect(a).not.toBe(b);
    expect(cipher.decrypt(a)).toBe("same-value");
    expect(cipher.decrypt(b)).toBe("same-value");
  });

  it("rejects a master secret that's missing or too short", () => {
    expect(() => new CredentialCipher("")).toThrow();
    expect(() => new CredentialCipher("short")).toThrow();
  });

  it("fails to decrypt with the wrong key (authentication failure, not silent garbage)", () => {
    const cipherA = new CredentialCipher("master-secret-number-one-long");
    const cipherB = new CredentialCipher("master-secret-number-two-long");
    const encrypted = cipherA.encrypt("secret-value");
    expect(() => cipherB.decrypt(encrypted)).toThrow();
  });

  it("fails to decrypt tampered ciphertext (GCM auth tag catches it)", () => {
    const cipher = new CredentialCipher("a-sufficiently-long-master-secret");
    const encrypted = cipher.encrypt("secret-value");
    const [iv, authTag, data] = encrypted.split(":");
    // Flip a byte in the ciphertext.
    const tampered = Buffer.from(data, "base64");
    tampered[0] ^= 0xff;
    const tamperedEncrypted = `${iv}:${authTag}:${tampered.toString("base64")}`;
    expect(() => cipher.decrypt(tamperedEncrypted)).toThrow();
  });

  it("rejects malformed stored values", () => {
    const cipher = new CredentialCipher("a-sufficiently-long-master-secret");
    expect(() => cipher.decrypt("not-the-right-format")).toThrow(/Malformed/);
  });
});
