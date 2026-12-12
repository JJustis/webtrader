import { Request, Response, NextFunction } from "express";
import { verifySessionToken } from "../auth.js";

export interface AuthedRequest extends Request {
  userId?: string;
}

export function requireAuth(jwtSecret: string) {
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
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
    req.userId = payload.userId;
    next();
  };
}
