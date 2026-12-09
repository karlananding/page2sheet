import fs from "fs";
import { google, type sheets_v4 } from "googleapis";
import { config } from "../config";
import { HttpError } from "../errors";
import { TtlCache } from "./cache";

/**
 * The sheet's header row, cached for 10 minutes per spreadsheet tab, so most
 * saves skip the read and the save is one append call. Cleared after any
 * failed save; a column renamed by hand is picked up within 10 minutes.
 */
const headerCache = new TtlCache<string[]>(10 * 60 * 1000, 20);

export interface SaveInput {
  url: string;
  extracted: Record<string, string>;
  fitRating: string;
  rationale: string;
  /** From /api/verify; empty when the user did not run a legitimacy check. */
  legitimacyStatus?: string;
  verificationSummary?: string;
  /** Official registry / evidence URLs from /api/verify (one per line in the sheet). */
  verificationLinks?: string[];
  /** field -> page where its value was found (per-field audit trail). */
  sourceUrls?: Record<string, string>;
}

/**
 * One line per source page, listing the fields found there:
 *   https://acme.com/contact: Contact Email, Phone
 *   https://acme.com/locations: Location
 * Fields left "Not listed" have no source and are skipped.
 */
export function formatFieldSources(input: SaveInput): string {
  const byUrl = new Map<string, string[]>();
  for (const [field, url] of Object.entries(input.sourceUrls ?? {})) {
    const value = (input.extracted[field] ?? "").trim();
    if (!url || !value || /^not listed$/i.test(value)) continue;
    byUrl.set(url, [...(byUrl.get(url) ?? []), field]);
  }
  return [...byUrl]
    .map(([url, fields]) => `${url}: ${fields.join(", ")}`)
    .join("\n")
    .slice(0, 5000);
}

let sheetsClient: sheets_v4.Sheets | null = null;

function getSheets(): sheets_v4.Sheets {
  if (!config.sheetId) throw new HttpError(500, "GOOGLE_SHEET_ID is not set in server/.env");
  if (!fs.existsSync(config.credentialsPath)) {
    throw new HttpError(
      500,
      `Service account file not found at ${config.credentialsPath}. See README for setup.`
    );
  }
  if (!sheetsClient) {
    const auth = new google.auth.GoogleAuth({
      keyFile: config.credentialsPath,
      scopes: ["https://www.googleapis.com/auth/spreadsheets"],
    });
    sheetsClient = google.sheets({ version: "v4", auth });
  }
  return sheetsClient;
}

/** Quote a tab name for A1 notation: 'My Tab'!A1 */
function tabRef(tab: string): string {
  return `'${tab.replace(/'/g, "''")}'`;
}

/** 1-based column index -> letters (1 -> A, 27 -> AA). */
function columnLetter(n: number): string {
  let s = "";
  while (n > 0) {
    const r = (n - 1) % 26;
    s = String.fromCharCode(65 + r) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

const norm = (s: string) => s.trim().toLowerCase();

function todayStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(
    d.getMinutes()
  )}`;
}

export async function saveRow(input: SaveInput): Promise<{ rowNumber: number }> {
  const sheets = getSheets();
  const spreadsheetId = config.sheetId;
  const tab = tabRef(config.sheetTab);

  // Desired columns in order, with their values.
  const record = new Map<string, string>();
  record.set("Evaluated Date", todayStamp());
  for (const [k, v] of Object.entries(input.extracted)) {
    const key = k.trim();
    if (key) record.set(key, v ?? "");
  }
  record.set("Fit Rating", input.fitRating);
  record.set("Rationale", input.rationale);
  record.set("Legitimacy Status", input.legitimacyStatus ?? "");
  record.set("Verification Summary", input.verificationSummary ?? "");
  record.set("Verification Links", (input.verificationLinks ?? []).join("\n").slice(0, 5000));
  record.set("Field Source URLs", formatFieldSources(input));
  record.set("Source URL", input.url);
  const desired = [...record.keys()];

  const cacheKey = `${spreadsheetId}|${tab}`;
  try {
    // 1. Header row: from the cache when it already has every column this row
    //    needs (the save is then a single append call); otherwise read it.
    const cached = headerCache.get(cacheKey);
    const cachedKnown = new Set((cached ?? []).map(norm));
    const existing =
      cached && desired.every((c) => cachedKnown.has(norm(c)))
        ? cached
        : (
            (await sheets.spreadsheets.values.get({ spreadsheetId, range: `${tab}!1:1` })).data.values?.[0] ?? []
          ).map((h) => String(h ?? ""));
    const hasHeaders = existing.some((h) => h.trim() !== "");

    // 2. Decide final header list: write fresh, or append any missing columns.
    let headers: string[];
    if (!hasHeaders) {
      headers = desired;
    } else {
      headers = [...existing];
      const known = new Set(existing.map(norm));
      for (const col of desired) {
        if (!known.has(norm(col))) {
          headers.push(col);
          known.add(norm(col));
        }
      }
    }

    if (!hasHeaders || headers.length !== existing.length) {
      await sheets.spreadsheets.values.update({
        spreadsheetId,
        range: `${tab}!A1:${columnLetter(headers.length)}1`,
        valueInputOption: "RAW",
        requestBody: { values: [headers] },
      });
    }

    headerCache.set(cacheKey, headers);

    // 3. Align values to header order.
    const lookup = new Map<string, string>();
    for (const [k, v] of record) lookup.set(norm(k), v);
    const row = headers.map((h) => lookup.get(norm(h)) ?? "");

    // 4. Append.
    const appendRes = await sheets.spreadsheets.values.append({
      spreadsheetId,
      range: `${tab}!A1`,
      valueInputOption: "RAW",
      insertDataOption: "INSERT_ROWS",
      requestBody: { values: [row] },
    });

    const updatedRange = appendRes.data.updates?.updatedRange ?? "";
    const match = updatedRange.match(/![A-Z]+(\d+)/);
    const rowNumber = match ? Number(match[1]) : NaN;
    if (!Number.isFinite(rowNumber)) {
      throw new HttpError(502, `Row appended but row number could not be read (${updatedRange})`);
    }
    return { rowNumber };
  } catch (err) {
    headerCache.delete(cacheKey); // re-read the header row next time
    if (err instanceof HttpError) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    throw new HttpError(
      502,
      `Google Sheets error: ${msg}. Check the sheet ID, tab name, and that the sheet is shared with the service account email.`
    );
  }
}
