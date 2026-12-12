import { Router, Request, Response } from "express";
import { UserRepository } from "../db/userRepository.js";
import { asyncRoute } from "../middleware/errors.js";
import { hashPassword, verifyPassword, signSessionToken, isValidEmail, isValidPassword } from "../auth.js";

// New logins can only be made from this computer, so strangers who find
// the page cannot give themselves an account.
const isThisComputer = (ip: string | undefined) => ip === "127.0.0.1" || ip === "::1" || ip === "::ffff:127.0.0.1";

export function createAuthRoutes(users: UserRepository, jwtSecret: string): Router {
  const router = Router();

  // Slows down password guessing: 10 failed logins per address and email per 15 minutes.
  const failures = new Map<string, { count: number; resetAt: number }>();

  router.post("/register", asyncRoute(async (req: Request, res: Response) => {
    if (!isThisComputer(req.ip)) {
      return res.status(403).json({ error: "new accounts can only be created on the computer running the app" });
    }
    const { email, password } = req.body ?? {};
    if (typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ error: "email and password are required" });
    }
    if (!isValidEmail(email)) {
      return res.status(400).json({ error: "invalid email address" });
    }
    if (!isValidPassword(password)) {
      return res.status(400).json({ error: "password must be at least 8 characters" });
    }

    const normalized = email.toLowerCase();
    const existing = await users.findByEmail(normalized);
    if (existing) {
      return res.status(409).json({ error: "an account with this email already exists" });
    }

    const passwordHash = await hashPassword(password);
    const user = await users.create(normalized, passwordHash);
    const token = signSessionToken({ userId: user.id }, jwtSecret);
    res.status(201).json({ token, userId: user.id });
  }));

  router.post("/login", asyncRoute(async (req: Request, res: Response) => {
    const { email, password } = req.body ?? {};
    if (typeof email !== "string" || typeof password !== "string") {
      return res.status(400).json({ error: "email and password are required" });
    }

    const key = `${req.ip}|${email.toLowerCase()}`;
    const now = Date.now();
    let record = failures.get(key);
    if (record && now > record.resetAt) record = undefined;
    let fromAddress = failures.get(String(req.ip));
    if (fromAddress && now > fromAddress.resetAt) fromAddress = undefined;
    if ((record && record.count >= 10) || (fromAddress && fromAddress.count >= 30)) {
      return res.status(429).json({ error: "too many failed logins, try again in 15 minutes" });
    }

    const user = await users.findByEmail(email.toLowerCase());
    // Same error message/status for "no such user" and "wrong password"
    // -- distinguishing them lets an attacker enumerate valid emails.
    if (!user || !(await verifyPassword(password, user.passwordHash))) {
      if (failures.size > 10_000) failures.clear();
      failures.set(key, { count: (record?.count ?? 0) + 1, resetAt: record?.resetAt ?? now + 15 * 60_000 });
      failures.set(String(req.ip), { count: (fromAddress?.count ?? 0) + 1, resetAt: fromAddress?.resetAt ?? now + 15 * 60_000 });
      return res.status(401).json({ error: "invalid email or password" });
    }

    const token = signSessionToken({ userId: user.id }, jwtSecret);
    failures.delete(key);
    res.json({ token, userId: user.id });
  }));

  return router;
}
