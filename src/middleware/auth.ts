import type { NextFunction, Request, Response } from "express";
import { config } from "../config";
import { getSessionUser, SESSION_COOKIE } from "../services/sessions";

declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

/** Rejects the request unless it carries a valid session. Sets req.user. */
export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  try {
    const token = req.cookies?.[SESSION_COOKIE];
    const user = token ? await getSessionUser(token) : null;
    if (!user) return res.status(401).json({ error: "Not signed in" });
    req.user = user;
    next();
  } catch (err) {
    next(err);
  }
}

/**
 * CSRF defence in depth (cookie is also SameSite=Lax): state-changing requests
 * that carry an Origin header must come from our own web app.
 */
export function checkOrigin(req: Request, res: Response, next: NextFunction) {
  if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (origin && origin !== config.APP_ORIGIN) {
    return res.status(403).json({ error: "Bad origin" });
  }
  next();
}
