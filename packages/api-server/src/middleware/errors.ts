import { ErrorRequestHandler, NextFunction, Request, Response } from "express";

// Express 4 does not catch rejected promises: without this, one failing
// query takes the whole server down.
export function asyncRoute<R extends Request>(handler: (req: R, res: Response) => Promise<unknown>) {
  return (req: R, res: Response, next: NextFunction): void => {
    handler(req, res).catch(next);
  };
}

export const errorHandler: ErrorRequestHandler = (err, _req, res, next) => {
  if (res.headersSent) return next(err);
  // Postgres error codes: unique violation, and malformed input such as a bad UUID.
  if (err.code === "23505") return void res.status(409).json({ error: "that name is already in use" });
  if (err.code === "22P02") return void res.status(404).json({ error: "not found" });
  const status = typeof err.status === "number" ? err.status : 500;
  if (status >= 500) console.error("request failed:", err);
  res.status(status).json({ error: status >= 500 ? "internal server error" : "bad request" });
};
