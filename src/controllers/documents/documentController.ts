import { NextFunction, Request, Response, Router } from "express";
import rateLimit from "express-rate-limit";
import multer from "multer";
import { uuidSchema } from "../../schemas/commonSchemas";
import { config } from "../../../config/options";
import { requireAuth } from "../../utils/auth";
import {
  cleanFilename,
  createDocument,
  deleteDocument,
  listDocuments,
  UploadError,
} from "../../services/documents/documentService";
import { enqueueIngest } from "../../queues/ingestQueue";
import { sniffKind } from "../../helpers/parse";

export const documentsRouter = Router();
documentsRouter.use(requireAuth);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: config.MAX_UPLOAD_MB * 1024 * 1024, files: 1, fields: 4 },
}).single("file");

const uploadLimiter = rateLimit({
  windowMs: 60_000,
  limit: 20,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? "anon",
});

documentsRouter.get("/", async (req, res, next) => {
  try {
    res.json({ documents: await listDocuments(req.user!.id) });
  } catch (err) {
    next(err);
  }
});

function runUpload(req: Request, res: Response, next: NextFunction) {
  upload(req, res, (err: unknown) => {
    if (err instanceof multer.MulterError) {
      const tooBig = err.code === "LIMIT_FILE_SIZE";
      return res
        .status(tooBig ? 413 : 400)
        .json({ error: tooBig ? `File is larger than ${config.MAX_UPLOAD_MB} MB.` : "Invalid upload." });
    }
    next(err);
  });
}

documentsRouter.post("/", uploadLimiter, runUpload, async (req, res, next) => {
  try {
    const file = req.file;
    if (!file) return res.status(400).json({ error: "No file provided." });

    const name = cleanFilename(file.originalname);
    const kind = sniffKind(file.buffer, name);
    if (!kind) {
      return res.status(415).json({ error: "Unsupported file. Upload a PDF, DOCX, TXT or MD file." });
    }
    const replaceRaw = req.body?.replaceId;
    const replaceId = replaceRaw ? uuidSchema.safeParse(replaceRaw) : null;
    if (replaceId && !replaceId.success) return res.status(400).json({ error: "Invalid replaceId." });

    const { document, storagePath } = await createDocument(req.user!.id, {
      name,
      kind,
      buffer: file.buffer,
      replaceId: replaceId?.success ? replaceId.data : undefined,
    });
    enqueueIngest({ documentId: document.id, userId: req.user!.id, name, kind, storagePath });
    res.status(202).json({ document });
  } catch (err) {
    if (err instanceof UploadError) {
      return res.status(err.status).json({ error: err.message, ...err.extra });
    }
    next(err);
  }
});

documentsRouter.delete("/:id", async (req, res, next) => {
  try {
    const id = uuidSchema.safeParse(req.params.id);
    if (!id.success) return res.status(404).json({ error: "Not found" });
    const deleted = await deleteDocument(req.user!.id, id.data);
    if (!deleted) return res.status(404).json({ error: "Not found" });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});
