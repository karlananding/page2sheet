import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import { config } from "./config";
import { apiRouter } from "./routes/api";
import { HttpError } from "./errors";

const app = express();

app.use(
  cors({
    // Allow the Chrome extension and local tools; block arbitrary websites.
    origin: (origin, cb) => {
      if (!origin || origin.startsWith("chrome-extension://") || /^https?:\/\/localhost(:\d+)?$/.test(origin)) {
        cb(null, true);
      } else {
        cb(null, false);
      }
    },
  })
);
app.use(express.json({ limit: "1mb" }));

app.get("/health", (_req, res) => {
  res.json({ status: "ok", service: "Page2Sheet API" });
});

app.use("/api", apiRouter);

app.use((_req, res) => {
  res.status(404).json({ error: "Not found" });
});

// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (err instanceof HttpError) {
    res.status(err.status).json({ error: err.message });
    return;
  }
  if (err && typeof err === "object" && "type" in err && (err as { type: string }).type === "entity.too.large") {
    res.status(413).json({ error: "Request body too large" });
    return;
  }
  console.error("[Page2Sheet] Unhandled error:", err);
  res.status(500).json({ error: "Internal server error" });
});

app.listen(config.port, (err?: Error) => {
  if (err) {
    const inUse = (err as NodeJS.ErrnoException).code === "EADDRINUSE";
    console.error(
      inUse
        ? `[Page2Sheet] Port ${config.port} is already in use. Is another Page2Sheet server running?`
        : `[Page2Sheet] Failed to start: ${err.message}`
    );
    process.exit(1);
  }
  console.log(`[Page2Sheet] API listening on http://localhost:${config.port}`);
  if (!config.geminiApiKey) console.warn("[Page2Sheet] GEMINI_API_KEY is empty: /api/extract will fail.");
  if (!config.sheetId) console.warn("[Page2Sheet] GOOGLE_SHEET_ID is empty: /api/save will fail.");
});
