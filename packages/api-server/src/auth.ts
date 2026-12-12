import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";

const BCRYPT_ROUNDS = 12;

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_ROUNDS);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export interface JwtPayload {
  userId: string;
}

export function signSessionToken(payload: JwtPayload, jwtSecret: string, expiresInSec = 7 * 24 * 3600): string {
  return jwt.sign(payload, jwtSecret, { expiresIn: expiresInSec });
}

// Returns null (not a thrown error) on an invalid/expired token -- the
// caller (auth middleware) treats both identically: "not authenticated,"
// no need to distinguish the reason at the call site.
export function verifySessionToken(token: string, jwtSecret: string): JwtPayload | null {
  try {
    const decoded = jwt.verify(token, jwtSecret);
    if (typeof decoded === "object" && decoded !== null && "userId" in decoded) {
      return { userId: (decoded as { userId: string }).userId };
    }
    return null;
  } catch {
    return null;
  }
}

// Basic email format + password strength check, enforced at
// registration -- not a full RFC 5322 validator (not needed here),
// just enough to reject obvious garbage before it reaches the DB.
export function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

export function isValidPassword(password: string): boolean {
  return password.length >= 8;
}
