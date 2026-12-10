// Types shared across layers.

/** The authenticated user, attached to the request by requireAuth. */
declare global {
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

export {};
