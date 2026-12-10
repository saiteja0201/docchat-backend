import crypto from "node:crypto";
import { SESSION_DAYS } from "../../constants/limits";
import { pool } from "../../utils/dbUtil";

const hash = (token: string) => crypto.createHash("sha256").update(token).digest("hex");

export async function createSession(userId: string) {
  const token = crypto.randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await pool.query("INSERT INTO sessions(token_hash, user_id, expires_at) VALUES ($1,$2,$3)", [
    hash(token),
    userId,
    expiresAt,
  ]);
  return { token, expiresAt };
}

export async function getSessionUser(token: string) {
  const { rows } = await pool.query(
    `SELECT u.id, u.email FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hash(token)],
  );
  return (rows[0] as { id: string; email: string } | undefined) ?? null;
}

export async function destroySession(token: string) {
  await pool.query("DELETE FROM sessions WHERE token_hash = $1", [hash(token)]);
}
