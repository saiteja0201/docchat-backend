import { Router } from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { requireAuth } from "../middleware/auth";
import { answerQuestion } from "../services/answer";
import {
  addMessage,
  conversationExists,
  createConversation,
  deleteConversation,
  getMessages,
  listConversations,
  recentHistory,
} from "../services/conversations";
import { getLlm } from "../services/llm-instance";

export const chatRouter = Router();
chatRouter.use(requireAuth);

const chatLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anon",
});

const body = z.object({
  question: z.string().trim().min(1, "Ask a question.").max(2000, "Question is too long."),
  conversationId: z.string().uuid().optional(),
});

chatRouter.post("/chat", chatLimiter, async (req, res, next) => {
  try {
    const parsed = body.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? "Invalid input" });
    const userId = req.user!.id;
    const { question } = parsed.data;

    let conversationId = parsed.data.conversationId;
    if (conversationId) {
      if (!(await conversationExists(userId, conversationId))) return res.status(404).json({ error: "Not found" });
    } else {
      conversationId = (await createConversation(userId, question)).id;
    }

    const history = await recentHistory(userId, conversationId);
    await addMessage(userId, conversationId, "user", question, null);

    const result = await answerQuestion(getLlm(), userId, question, history);

    const content = result.refused ? result.message : result.answer;
    // Refusals are stored without citations; answers only ever carry server-verified ones.
    const saved = await addMessage(userId, conversationId, "assistant", content, result.refused ? null : result.citations);

    res.json({
      conversationId,
      message: {
        ...saved,
        citations: result.refused ? null : result.citations.map((c) => ({ ...c, stale: false })),
        refused: result.refused,
        reason: result.refused ? result.reason : undefined,
      },
    });
  } catch (err) {
    next(err);
  }
});

chatRouter.get("/conversations", async (req, res, next) => {
  try {
    res.json({ conversations: await listConversations(req.user!.id) });
  } catch (err) {
    next(err);
  }
});

chatRouter.get("/conversations/:id/messages", async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success || !(await conversationExists(req.user!.id, id.data))) {
      return res.status(404).json({ error: "Not found" });
    }
    res.json({ messages: await getMessages(req.user!.id, id.data) });
  } catch (err) {
    next(err);
  }
});

chatRouter.delete("/conversations/:id", async (req, res, next) => {
  try {
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success || !(await deleteConversation(req.user!.id, id.data))) {
      return res.status(404).json({ error: "Not found" });
    }
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
