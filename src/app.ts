// Module Imports
import cookieParser from "cookie-parser";
import express from "express";
import helmet from "helmet";

// File Imports
import { config } from "../config/options";
import { checkOrigin } from "./utils/auth";
import { errorHandler, notFoundHandler } from "./utils/errorHandler";
import { migrate } from "./utils/migrate";

// Controller Imports
import healthRouter from "./controllers/healthCheckController";
import { authRouter } from "./controllers/auth/authController";
import { chatRouter } from "./controllers/chat/chatController";
import { documentsRouter } from "./controllers/documents/documentController";

// Job Imports
import { failInterruptedJobs } from "./jobs/failInterruptedJobs";

/** Builds the Express app. Exported separately from listen() so tests can start it on any port. */
export function createApp(): express.Express {
  const app = express();
  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "100kb" }));
  app.use(cookieParser());
  app.use(checkOrigin);

  app.use("/health", healthRouter);
  app.use("/auth", authRouter);
  app.use("/documents", documentsRouter);
  app.use("/", chatRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}

async function start() {
  await migrate();
  await failInterruptedJobs();
  createApp().listen(config.PORT, () => console.log(`api listening on :${config.PORT}`));
}

// Only listen when run directly (`npm run dev` / `npm start`), not when imported by tests.
if (require.main === module) {
  start().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
