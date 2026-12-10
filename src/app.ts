import cookieParser from "cookie-parser";
import express, { NextFunction, Request, Response } from "express";
import helmet from "helmet";
import { checkOrigin } from "./middleware/auth";
import { authRouter } from "./routes/auth";
import { chatRouter } from "./routes/chat";
import { documentsRouter } from "./routes/documents";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(checkOrigin);

  app.get("/health", (_req, res) => res.json({ ok: true }));
  app.use("/auth", authRouter);
  app.use("/documents", documentsRouter);
  app.use("/", chatRouter);

  app.use((_req, res) => res.status(404).json({ error: "Not found" }));
  // Never leak internals to the client.
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error(err);
    res.status(500).json({ error: "Something went wrong" });
  });
  return app;
}
