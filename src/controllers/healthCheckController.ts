import { Router } from "express";

const healthRouter: Router = Router();

healthRouter.get("/", (_req, res) => {
  res.json({ ok: true });
});

export default healthRouter;
