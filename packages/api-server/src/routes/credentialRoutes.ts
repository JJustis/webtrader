import { Router, Response } from "express";
import { CredentialRepository } from "../db/credentialRepository.js";
import { UserRepository } from "../db/userRepository.js";
import { requireAuth, AuthedRequest } from "../middleware/requireAuth.js";
import { asyncRoute } from "../middleware/errors.js";

export function createCredentialRoutes(creds: CredentialRepository, jwtSecret: string, users?: UserRepository): Router {
  const router = Router();
  router.use(requireAuth(jwtSecret, users ? (id) => users.findById(id).then((u) => u !== null) : undefined));

  // Set/replace this user's Alpaca credentials for paper or live.
  // Never returns the stored key/secret back to the client in any
  // response -- write-only from the API's perspective.
  router.put("/alpaca", asyncRoute<AuthedRequest>(async (req, res: Response) => {
    const { apiKey, apiSecret, isPaper } = req.body ?? {};
    if (typeof apiKey !== "string" || typeof apiSecret !== "string" || typeof isPaper !== "boolean") {
      return res.status(400).json({ error: "apiKey (string), apiSecret (string), isPaper (boolean) are required" });
    }
    await creds.upsert(req.userId!, { apiKey, apiSecret, isPaper });
    res.status(204).send();
  }));

  // Reports only WHETHER credentials are configured, never the values
  // themselves.
  router.get("/alpaca/status", asyncRoute<AuthedRequest>(async (req, res: Response) => {
    const [hasPaper, hasLive] = await Promise.all([creds.has(req.userId!, true), creds.has(req.userId!, false)]);
    res.json({ hasPaper, hasLive });
  }));

  router.delete("/alpaca/:kind", asyncRoute<AuthedRequest>(async (req, res: Response) => {
    const isPaper = req.params.kind === "paper";
    if (req.params.kind !== "paper" && req.params.kind !== "live") {
      return res.status(400).json({ error: "kind must be 'paper' or 'live'" });
    }
    await creds.remove(req.userId!, isPaper);
    res.status(204).send();
  }));

  return router;
}
