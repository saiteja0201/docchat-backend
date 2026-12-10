// Types shared across layers.

/** The authenticated user, attached to the request by requireAuth. */
declare global {
  // Augmenting Express.Request is only possible via a global namespace.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: { id: string; email: string };
    }
  }
}

export {};
