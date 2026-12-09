import { Router, type Request, type Response } from "express";
import { CONTACT_FORM_ONLY, extractFromPage } from "../services/gemini";
import { saveRow } from "../services/sheets";
import { lookupDomainAge, verifyCompany } from "../services/verify";
import { extractIdentifiers } from "../services/identifiers";
import { HttpError } from "../errors";

export const apiRouter = Router();

const isNonEmptyString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";

/** An http(s) URL without its #fragment (e.g. a #:~:text= highlight), or "". */
function cleanHttpUrl(v: unknown): string {
  if (typeof v !== "string" || !v.trim()) return "";
  try {
    const u = new URL(v.trim());
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    u.hash = "";
    return u.href;
  } catch {
    return "";
  }
}

apiRouter.post("/extract", async (req: Request, res: Response) => {
  const { url, title, pageText, fields, criteria, sourcePages } = req.body ?? {};

  if (!isNonEmptyString(pageText)) throw new HttpError(400, "pageText is required");
  if (!Array.isArray(fields) || fields.length === 0) {
    throw new HttpError(400, "fields must be a non-empty array of strings");
  }
  const cleanFields = [
    ...new Set(fields.filter(isNonEmptyString).map((f: string) => f.trim())),
  ].slice(0, 30);
  if (cleanFields.length === 0) throw new HttpError(400, "fields must contain at least one name");

  // The legitimacy check starts right after extraction and needs the domain's
  // age: look it up now, in parallel with Gemini (cached for an hour).
  if (typeof url === "string") {
    try {
      void lookupDomainAge(new URL(url).hostname).catch(() => undefined);
    } catch {
      /* not a URL: nothing to prefetch */
    }
  }

  const result = await extractFromPage({
    url: typeof url === "string" ? url : "",
    title: typeof title === "string" ? title : "",
    pageText,
    fields: cleanFields,
    criteria: isNonEmptyString(criteria) ? criteria.trim() : "General business relevance",
    sourcePages: Array.isArray(sourcePages) ? sourcePages.filter(isNonEmptyString).slice(0, 10) : [],
  });

  // Registration IDs the site states (CIN, company number, ticker...), for the legitimacy check.
  res.json({ ...result, identifiers: extractIdentifiers(pageText) });
});

apiRouter.post("/save", async (req: Request, res: Response) => {
  const { url, extracted, fitRating, rationale, legitimacyStatus, verificationSummary, verificationLinks, sourceUrls } =
    req.body ?? {};

  if (!extracted || typeof extracted !== "object" || Array.isArray(extracted)) {
    throw new HttpError(400, "extracted must be an object of field -> value");
  }
  const cleanExtracted: Record<string, string> = {};
  const cleanSources: Record<string, string> = {};
  for (const [k, v] of Object.entries(extracted as Record<string, unknown>)) {
    // Accept plain strings or the { value, sourceUrl } objects /api/extract returns.
    if (v && typeof v === "object") {
      const o = v as Record<string, unknown>;
      cleanExtracted[k] = o.value == null ? "" : String(o.value);
      if (typeof o.sourceUrl === "string") cleanSources[k] = o.sourceUrl;
    } else {
      cleanExtracted[k] = v == null ? "" : String(v);
    }
  }
  if (sourceUrls && typeof sourceUrls === "object" && !Array.isArray(sourceUrls)) {
    for (const [k, v] of Object.entries(sourceUrls as Record<string, unknown>)) {
      if (typeof v === "string" && /^https?:\/\//i.test(v)) cleanSources[k] = v.slice(0, 2000);
    }
  }

  // "Contact Form Only" is shown as-is in the popup, but the sheet gets the
  // form's URL instead, so the cell is a one-click link to reach the company.
  const pageUrl = typeof url === "string" ? url : "";
  for (const [field, value] of Object.entries(cleanExtracted)) {
    if (value.trim().toLowerCase() !== CONTACT_FORM_ONLY.toLowerCase()) continue;
    const formUrl = cleanHttpUrl(cleanSources[field]) || cleanHttpUrl(pageUrl);
    if (formUrl) cleanExtracted[field] = formUrl;
  }

  const { rowNumber } = await saveRow({
    url: typeof url === "string" ? url : "",
    extracted: cleanExtracted,
    fitRating: typeof fitRating === "string" ? fitRating : "",
    rationale: typeof rationale === "string" ? rationale : "",
    legitimacyStatus: typeof legitimacyStatus === "string" ? legitimacyStatus : "",
    verificationSummary: typeof verificationSummary === "string" ? verificationSummary.slice(0, 5000) : "",
    verificationLinks: Array.isArray(verificationLinks)
      ? [...new Set(verificationLinks.map(cleanHttpUrl).filter((u) => u.startsWith("https://")))].slice(0, 20)
      : [],
    sourceUrls: cleanSources,
  });

  res.json({ success: true, rowNumber });
});

apiRouter.post("/verify", async (req: Request, res: Response) => {
  const { companyName, domain, location, email, pageTitle, extractedFields, identifiers } = req.body ?? {};
  const s = (v: unknown) => (typeof v === "string" && !/^(not listed|contact form only)$/i.test(v.trim()) ? v.trim() : "");
  // All extracted fields (name -> value; { value } objects tolerated), for
  // cross-checking and filling gaps from official records.
  const fields: Record<string, string> = {};
  if (extractedFields && typeof extractedFields === "object" && !Array.isArray(extractedFields)) {
    for (const [k, v] of Object.entries(extractedFields as Record<string, unknown>).slice(0, 40)) {
      const value = v && typeof v === "object" ? (v as { value?: unknown }).value : v;
      if (k.trim() && typeof value === "string") fields[k.trim().slice(0, 80)] = value.trim().slice(0, 500);
    }
  }
  const pick = (re: RegExp) => s(Object.entries(fields).find(([k, v]) => re.test(k) && s(v))?.[1]);
  const input = {
    companyName: (s(companyName) || pick(/company|brand|business|vendor|supplier|legal name/i)).slice(0, 200),
    domain: s(domain).slice(0, 255),
    location: (s(location) || pick(/location|address|country|city|headquarter/i)).slice(0, 300),
    email: (s(email) || pick(/e-?mail/i)).slice(0, 200),
    pageTitle: s(pageTitle).slice(0, 200),
    fields,
    identifiers: Array.isArray(identifiers)
      ? identifiers.filter((v): v is string => typeof v === "string" && !!v.trim()).map((v) => v.trim().slice(0, 60)).slice(0, 8)
      : [],
  };
  if (!input.companyName && !input.domain) {
    throw new HttpError(400, "companyName or domain is required");
  }
  res.json(await verifyCompany(input));
});
