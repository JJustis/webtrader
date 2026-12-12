import pg from "pg";

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  createdAt: Date;
}

export class UserRepository {
  constructor(private pool: pg.Pool) {}

  async create(email: string, passwordHash: string): Promise<UserRecord> {
    const result = await this.pool.query<{
      id: string;
      email: string;
      password_hash: string;
      created_at: Date;
    }>("INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id, email, password_hash, created_at", [
      email,
      passwordHash,
    ]);
    const row = result.rows[0];
    return { id: row.id, email: row.email, passwordHash: row.password_hash, createdAt: row.created_at };
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const result = await this.pool.query<{
      id: string;
      email: string;
      password_hash: string;
      created_at: Date;
    }>("SELECT id, email, password_hash, created_at FROM users WHERE email = $1", [email]);
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return { id: row.id, email: row.email, passwordHash: row.password_hash, createdAt: row.created_at };
  }

  async findById(id: string): Promise<UserRecord | null> {
    const result = await this.pool.query<{
      id: string;
      email: string;
      password_hash: string;
      created_at: Date;
    }>("SELECT id, email, password_hash, created_at FROM users WHERE id = $1", [id]);
    if (result.rows.length === 0) return null;
    const row = result.rows[0];
    return { id: row.id, email: row.email, passwordHash: row.password_hash, createdAt: row.created_at };
  }
}
