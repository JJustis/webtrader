import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";

// Envelope encryption for Alpaca API key/secret at rest. Uses
// AES-256-GCM (authenticated encryption -- tampering with the
// ciphertext is detected, not just silently decrypted wrong) with a
// per-value random IV. The master key is derived once from an
// environment-provided secret (never hardcoded, never logged), NOT
// stored anywhere in the database -- if the DB is compromised alone,
// the encrypted credentials are useless without this process's
// MASTER_ENCRYPTION_KEY env var.
const ALGORITHM = "aes-256-gcm";

function deriveKey(masterSecret: string): Buffer {
  // scrypt with a fixed, application-specific salt (not a secret
  // itself -- its purpose is domain separation, not secrecy) is a
  // deliberate, standard choice for deriving a single long-lived key
  // from one high-entropy secret, cheaper than re-deriving per value
  // while still being resistant to brute force if the secret is weak.
  return scryptSync(masterSecret, "cpptrader-credential-encryption-v1", 32);
}

export class CredentialCipher {
  private key: Buffer;

  constructor(masterSecret: string) {
    if (!masterSecret || masterSecret.length < 16) {
      throw new Error(
        "MASTER_ENCRYPTION_KEY must be set and at least 16 characters -- refusing to encrypt credentials with a weak/missing key"
      );
    }
    this.key = deriveKey(masterSecret);
  }

  encrypt(plaintext: string): string {
    const iv = randomBytes(12); // 96-bit IV, standard for GCM
    const cipher = createCipheriv(ALGORITHM, this.key, iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf-8"), cipher.final()]);
    const authTag = cipher.getAuthTag();
    // iv:authTag:ciphertext, all base64 -- self-contained, so a single
    // TEXT column holds everything needed to decrypt.
    return `${iv.toString("base64")}:${authTag.toString("base64")}:${encrypted.toString("base64")}`;
  }

  decrypt(stored: string): string {
    const parts = stored.split(":");
    if (parts.length !== 3) throw new Error("Malformed encrypted credential value");
    const [ivB64, authTagB64, dataB64] = parts;
    const iv = Buffer.from(ivB64, "base64");
    const authTag = Buffer.from(authTagB64, "base64");
    const data = Buffer.from(dataB64, "base64");
    const decipher = createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
    return decrypted.toString("utf-8");
  }
}
