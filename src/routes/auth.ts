import { Router } from "express";
import rateLimit from "express-rate-limit";
import { hash, verify } from "@node-rs/argon2";
import { z } from "zod";
import { config } from "../config";
import { pool } from "../db/pool";
import { requireAuth } from "../middleware/auth";
import { createSession, destroySession, SESSION_COOKIE } from "../services/sessions";

export const authRouter = Router();

const limiter = rateLimit({
  windowMs: 15 * 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
});

const credentials = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  password: z.string().min(10, "Password must be at least 10 characters").max(200),
});

function setCookie(res: import("express").Response, token: string, expires: Date) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: config.COOKIE_SECURE,
    expires,
    path: "/",
  });
}

authRouter.post("/signup", limiter, async (req, res, next) => {
  try {
    const parsed = credentials.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    }
    const { email, password } = parsed.data;
    const passwordHash = await hash(password);
    const { rows } = await pool.query(
      `INSERT INTO users(email, password_hash) VALUES ($1,$2)
       ON CONFLICT (email) DO NOTHING RETURNING id, email`,
      [email, passwordHash],
    );
    const user = rows[0];
    if (!user) return res.status(409).json({ error: "An account with this email already exists" });
    const { token, expiresAt } = await createSession(user.id);
    setCookie(res, token, expiresAt);
    res.status(201).json({ user });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/login", limiter, async (req, res, next) => {
  try {
    const parsed = credentials.safeParse(req.body);
    // Same message for every failure so the response doesn't reveal which part was wrong.
    const fail = () => res.status(401).json({ error: "Invalid email or password" });
    if (!parsed.success) return fail();
    const { email, password } = parsed.data;
    const { rows } = await pool.query(
      "SELECT id, email, password_hash FROM users WHERE email = $1",
      [email],
    );
    const row = rows[0];
    if (!row || !(await verify(row.password_hash, password))) return fail();
    const { token, expiresAt } = await createSession(row.id);
    setCookie(res, token, expiresAt);
    res.json({ user: { id: row.id, email: row.email } });
  } catch (err) {
    next(err);
  }
});

authRouter.post("/logout", async (req, res, next) => {
  try {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) await destroySession(token);
    res.clearCookie(SESSION_COOKIE, { path: "/" });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

authRouter.get("/me", requireAuth, (req, res) => {
  res.json({ user: req.user });
});
