import pg from "pg";
import { CredentialCipher } from "../credentials.js";

export interface AlpacaCredentialPlain {
  apiKey: string;
  apiSecret: string;
  isPaper: boolean;
}

// Stores/retrieves Alpaca credentials encrypted at rest -- decryption
// only ever happens in-process, immediately before use (placing an
// order, fetching a quote), never surfaced back through any API
// response. See credentials.ts for the encryption scheme itself.
export class CredentialRepository {
  constructor(
    private pool: pg.Pool,
    private cipher: CredentialCipher
  ) {}

  async upsert(userId: string, cred: AlpacaCredentialPlain): Promise<void> {
    const encryptedKey = this.cipher.encrypt(cred.apiKey);
    const encryptedSecret = this.cipher.encrypt(cred.apiSecret);
    await this.pool.query(
      `INSERT INTO alpaca_credentials (user_id, is_paper, api_key_encrypted, api_secret_encrypted)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, is_paper)
       DO UPDATE SET api_key_encrypted = $3, api_secret_encrypted = $4`,
      [userId, cred.isPaper, encryptedKey, encryptedSecret]
    );
  }

  async get(userId: string, isPaper: boolean): Promise<AlpacaCredentialPlain | null> {
    const result = await this.pool.query<{ api_key_encrypted: string; api_secret_encrypted: string }>(
      "SELECT api_key_encrypted, api_secret_encrypted FROM alpaca_credentials WHERE user_id = $1 AND is_paper = $2",
      [userId, isPaper]
    );
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return {
      apiKey: this.cipher.decrypt(row.api_key_encrypted),
      apiSecret: this.cipher.decrypt(row.api_secret_encrypted),
      isPaper,
    };
  }

  async has(userId: string, isPaper: boolean): Promise<boolean> {
    const result = await this.pool.query(
      "SELECT 1 FROM alpaca_credentials WHERE user_id = $1 AND is_paper = $2",
      [userId, isPaper]
    );
    return (result.rowCount ?? 0) > 0;
  }

  async remove(userId: string, isPaper: boolean): Promise<void> {
    await this.pool.query("DELETE FROM alpaca_credentials WHERE user_id = $1 AND is_paper = $2", [userId, isPaper]);
  }
}
