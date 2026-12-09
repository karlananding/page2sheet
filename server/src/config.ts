import path from "path";
import dotenv from "dotenv";

dotenv.config({ path: path.resolve(__dirname, "..", ".env"), quiet: true });

const serverRoot = path.resolve(__dirname, "..");

function resolveFromServerRoot(p: string): string {
  return path.isAbsolute(p) ? p : path.resolve(serverRoot, p);
}

export const config = {
  port: Number(process.env.PORT) || 3457,
  geminiApiKey: process.env.GEMINI_API_KEY?.trim() ?? "",
  geminiModel: "gemini-3.5-flash-lite",
  // Model for /api/verify (uses Google Search grounding).
  geminiVerifyModel: process.env.GEMINI_VERIFY_MODEL?.trim() || "gemini-3.5-flash-lite",
  sheetId: process.env.GOOGLE_SHEET_ID?.trim() ?? "",
  sheetTab: process.env.GOOGLE_SHEET_TAB?.trim() || "Sheet1",
  credentialsPath: resolveFromServerRoot(
    process.env.GOOGLE_APPLICATION_CREDENTIALS?.trim() || "./credentials/service-account.json"
  ),
  maxPageChars: 100000,
  // Logs the received pageText and Gemini's raw JSON for each /api/extract call.
  debugExtract: /^(1|true|yes)$/i.test(process.env.DEBUG_EXTRACT?.trim() ?? ""),
};
