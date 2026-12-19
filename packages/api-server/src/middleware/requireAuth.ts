import { Request, Response, NextFunction } from "express";
import { verifySessionToken } from "../auth.js";

export interface AuthedRequest extends Request {
  userId?: string;
}

export function requireAuth(jwtSecret: string, userExists?: (userId: string) => Promise<boolean>) {
  return async (req: AuthedRequest, res: Response, next: NextFunction): Promise<void> => {
    const header = req.headers.authorization;
    if (!header || !header.startsWith("Bearer ")) {
      res.status(401).json({ error: "missing or malformed Authorization header" });
      return;
    }
    const token = header.slice("Bearer ".length);
    const payload = verifySessionToken(token, jwtSecret);
    if (!payload) {
      res.status(401).json({ error: "invalid or expired session" });
      return;
    }
    // A token signed before the database was reset still verifies --
    // but its user no longer exists, which would surface as confusing
    // foreign-key errors on every request. Reject it cleanly so the
    // client logs out and signs up again.
    if (userExists && !(await userExists(payload.userId))) {
      res.status(401).json({ error: "session user no longer exists -- please log in again" });
      return;
    }
    req.userId = payload.userId;
    next();
  };
}
