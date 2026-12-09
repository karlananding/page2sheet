import { GoogleGenAI, Type, type Schema } from "@google/genai";
import { config } from "../config";
import { HttpError } from "../errors";

export const FIT_RATINGS = ["High Fit", "Medium Fit", "Low Fit"] as const;
export type FitRating = (typeof FIT_RATINGS)[number];

export interface ExtractInput {
  url: string;
  title: string;
  pageText: string;
  fields: string[];
  criteria: string;
  /** Absolute URLs of the pages whose text is in pageText (current page first). */
  sourcePages?: string[];
}

export interface ExtractedField {
  value: string;
  /** Page where the value is stated; "" when the value is "Not listed". */
  sourceUrl: string;
}

export interface ExtractResult {
  extracted: Record<string, ExtractedField>;
  fitRating: FitRating;
  rationale: string;
}

const NOT_LISTED = "Not listed";
/** Contact Email value when the site only offers a web form. */
export const CONTACT_FORM_ONLY = "Contact Form Only";

let client: GoogleGenAI | null = null;

function getClient(): GoogleGenAI {
  if (!config.geminiApiKey) {
    throw new HttpError(500, "GEMINI_API_KEY is not set in server/.env");
  }
  client ??= new GoogleGenAI({ apiKey: config.geminiApiKey });
  return client;
}

/** Cut text to a max length without splitting a surrogate pair, preferring a word boundary. */
export function truncateSafely(text: string, max: number): string {
  const clean = text.replace(/\s+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
  if (clean.length <= max) return clean;
  let cut = Array.from(clean.slice(0, max + 1)).join("").slice(0, max);
  const lastSpace = cut.lastIndexOf(" ");
  if (lastSpace > max * 0.9) cut = cut.slice(0, lastSpace);
  // Drop a dangling high surrogate if the cut landed mid-pair.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1);
  return `${cut}\n[...truncated]`;
}

/** Current page first, then each fetched subpage once; only http(s) URLs. */
export function allowedSources(input: ExtractInput): string[] {
  const out: string[] = [];
  for (const u of [input.url, ...(input.sourcePages ?? [])]) {
    try {
      const url = new URL(u);
      if (!/^https?:$/.test(url.protocol)) continue;
      url.hash = "";
      if (!out.includes(url.href)) out.push(url.href);
    } catch {
      /* skip invalid */
    }
  }
  return out.slice(0, 10);
}

function buildSchema(fields: string[], sources: string[]): Schema {
  const fieldProps: Record<string, Schema> = {};
  for (const f of fields) {
    fieldProps[f] = {
      type: Type.OBJECT,
      properties: {
        value: { type: Type.STRING },
        // Constrained to the pages actually sent, so a source can't be invented.
        sourceUrl: sources.length ? { type: Type.STRING, enum: sources } : { type: Type.STRING },
      },
      required: ["value", "sourceUrl"],
      propertyOrdering: ["value", "sourceUrl"],
    };
  }
  return {
    type: Type.OBJECT,
    properties: {
      extracted: {
        type: Type.OBJECT,
        properties: fieldProps,
        required: fields,
        propertyOrdering: fields,
      },
      fitRating: { type: Type.STRING, enum: [...FIT_RATINGS] },
      rationale: { type: Type.STRING },
    },
    required: ["extracted", "fitRating", "rationale"],
    propertyOrdering: ["extracted", "fitRating", "rationale"],
  };
}

function buildPrompt(input: ExtractInput, pageText: string, sources: string[]): string {
  const fieldList = input.fields.map((f) => `- ${f}`).join("\n");
  return `You are a careful research analyst. Read the WEBPAGE below and do two things.

1. EXTRACT a value for each of these fields:
${fieldList}
Rules:
- Use ONLY facts explicitly stated in the webpage text. Do not infer, guess, or use outside knowledge.
- If a field is not clearly stated on the page, return exactly "${NOT_LISTED}".
- Keep each value concise (a short phrase or list, no more than ~25 words).
- The page text may start with a "Detected Links & Contacts:" list. It holds emails (mailto:), phone numbers (tel:) and street addresses (address:) found in the page's links, attributes and text, and in the website's own subpages. Each entry may be followed by [context: "..."], up to ~120 characters of the text around it on the page (section heading > its own label - nearby description; "<email>" marks where the address sits in running text), and [from /path], the subpage it came from (no tag = the current page). Treat those as stated by the website. When you output an email, phone or address, give only the bare value: no "mailto:"/"tel:"/"address:" prefix, no [context] or [from] notes.
- Emails in that list are pre-sorted by likely relevance (general sales / customer / order inquiries first, operational or system addresses last). Use the order only as a hint; decide from the evidence.
- For a location/address field, prefer a full street address from the contacts list or page text; otherwise give the most specific location stated (city, state, country).
- Addresses in the contacts list may carry [heading: "..."], the heading or label shown just above the address on its page (e.g. "Headquarters", "Austin Office", "Managed IT Services in Dallas"). A [from ...] tag may also say how that page was linked, e.g. [from /dallas-it (linked as "Dallas (HQ)")].
- "Locations Menu (...)" lists the location/office pages found in the site's own Locations menu, with the count; an entry marked "(HQ)" or "Headquarters" names the head office.
- Choosing a value for a location/address field when the company has several locations:
  1. If an address is clearly designated as the headquarters (its heading, label, or the link that led to its page says Headquarters, HQ, Head Office, Corporate Office or Main Office), give that HQ's FULL street address as listed (street, district, city, postal code, country), not just its city. This rule wins over rule 2, however many other branches, plants or offices are listed. A "Registered Office" is the legal seat: when a Corporate Office / Head Office / Headquarters is also listed, give the Corporate / Head Office address; give the Registered Office only when no such office is listed.
  2. Otherwise, if 3 or more office/branch locations exist (several branch addresses, or a Locations Menu with 3+ entries) and none is designated as HQ, do NOT pick one branch arbitrarily. Write exactly: "Multiple locations (e.g., <primary or first City, State> — see Locations page)", where the city is the one marked HQ/main if any, else the first one listed.
  3. With one or two addresses and no HQ designation, give the main/first company address as usual.
- Choosing an email for a contact-email field (e.g. "Contact Email"):
  1. Inspect EVERY candidate email: its local part, its full [context] (heading, label, description before and after it, in any language, e.g. "Hubungi Kami" = "Contact us", "Order custom", "Customer Service") and its [from] page. Never just take the first one.
  2. Determine each address's role from that evidence, then choose the single address that represents PRIMARY customer, order or general business inquiries: e.g. custom@, cs@, sales@, info@, contact@, hello@, order(s)@, wholesale@, inquiry@/enquiry@, support@, whose context says customer service, orders, sales or general inquiries.
  3. Rank single-purpose operational or system addresses last, even if they appear first: upload@, file(s)@, artwork@, noreply@/no-reply@, billing@, invoice@, accounting@, hr@, jobs@/careers@, recruitment@, privacy@, legal@, abuse@, webmaster@, or contexts like "Upload file", "Billing", "Careers". Choose one only if nothing else exists.
  4. Prefer a main/general address over one limited to a single branch, outlet, store or department when a main one exists.
  5. Tie-break between equally suitable addresses: the one listed on the current page or a contact page, then the one whose context explicitly mentions orders or customer service, then alphabetical order. Apply the same choice every time for the same input.
  6. Put exactly ONE email in the field. If a second relevant inquiry email exists, you may mention it briefly in the rationale; never list several emails in the field.
  7. NEVER guess, construct or "complete" an email address (e.g. info@<their domain>, sales@<company>.com) that does not literally appear in the contacts list or page text. An email marked [context: "not visible on the page; found in the page source"] is real but hidden (hidden form field, structured data); use it only when no visible email fits. One marked [context: "written as '...'"] was obfuscated on the page (e.g. "name [at] domain [dot] com") and is valid as decoded.
  8. An email on a parent or group company's domain (e.g. name@welspun.com on welspunliving.com, where "Welspun" is the company/brand name) is the company's own address: never skip or downrank it for not matching the website's host. Company secretary, investor relations and corporate communications addresses (e.g. companysecretary_...@, investor@, ir@, corpcomm@) are real company contacts: rank them below a general inquiry address but always above "${CONTACT_FORM_ONLY}". Copy the address exactly as written on the page.
  9. If there is NO email address anywhere in the contacts list or page text, and the contacts list has a "- contact form: [Contact Form detected on <url>]" entry, set the field to exactly "${CONTACT_FORM_ONLY}" and its sourceUrl to that form page URL (the contact page), so the user can reach the company in one click. If there is no email and no contact form, use "${NOT_LISTED}".
- "Available Site Links:" lists the site's internal links (path | link text). It only tells you which pages exist; a link title alone is not evidence of a fact (e.g. a "Wholesale" link does not state an MOQ).
- The page text may end with "Linked Page (same website, ...):" sections: the same company's own contact, headquarters, locations/offices, about, legal (privacy, terms), careers or B2B/operations (wholesale, FAQ, shipping) pages, fetched because the current page lacked that information. Facts stated there count as stated by the website; use them when the current page is silent (company name, legal entity, address, contact details, MOQ, lead time, shipping). Long pages show their beginning and their end, separated by "[... middle of page omitted ...]".
- Legal pages often end with a "Contact us" section that names the legal entity, mailing address and customer-service email; use those for identity and contact fields.
- The "Footer:" section often holds the legal company name (e.g. in the copyright line), address and phone.
- SOURCE URL: for every field, set "sourceUrl" to the page where its value is stated, chosen from the allowed URLs:
  - a value from a contacts entry tagged [from /path] or from a "Linked Page (...): <url>" section -> that Linked Page's URL (match the path);
  - a value from an untagged contacts entry, the metadata, the footer, the Locations Menu or the "Main Content:" section -> the current page URL (${input.url});
  - "Multiple locations (...)" -> the fetched locations/offices page if there is one, else the contact page, else the current page;
  - "${CONTACT_FORM_ONLY}" -> the page named in "[Contact Form detected on <url>]";
  - a value combined from several pages -> the page holding its most important part;
  - "${NOT_LISTED}" -> the current page URL.

2. EVALUATE the page against this business criteria:
"${input.criteria}"
- fitRating must be exactly one of: "High Fit", "Medium Fit", "Low Fit".
- rationale: 1-2 concise sentences explaining how the page does or does not match the criteria, citing evidence from the page.

Return JSON only, matching the provided schema. Use the field names exactly as given as keys of "extracted"; each one is an object { "value": "...", "sourceUrl": "..." }.

ALLOWED SOURCE URLS (current page first):
${sources.map((u) => `- ${u}`).join("\n")}

WEBPAGE
URL: ${input.url}
Title: ${input.title}
---
${pageText}
---`;
}

export async function extractFromPage(input: ExtractInput): Promise<ExtractResult> {
  const ai = getClient();
  const pageText = truncateSafely(input.pageText, config.maxPageChars);
  const sources = allowedSources(input);

  let raw: string | undefined;
  try {
    const response = await ai.models.generateContent({
      model: config.geminiModel,
      contents: buildPrompt(input, pageText, sources),
      config: {
        responseMimeType: "application/json",
        responseSchema: buildSchema(input.fields, sources),
        // Deterministic: the same page should produce the same row every time.
        temperature: 0,
        topP: 1,
        topK: 1,
        seed: 7,
      },
    });
    raw = response.text;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HttpError(502, `Gemini request failed: ${msg}`);
  }

  if (config.debugExtract) {
    console.log(
      `[Page2Sheet][debug] /api/extract url=${input.url} fields=${JSON.stringify(input.fields)}\n` +
        `  pageText: ${input.pageText.length} chars received, ${pageText.length} sent to Gemini\n` +
        `  --- pageText (first 3000 chars) ---\n${pageText.slice(0, 3000)}\n` +
        `  --- Gemini raw response ---\n${raw ?? "(empty)"}`
    );
  }

  if (!raw) throw new HttpError(502, "Gemini returned an empty response");

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new HttpError(502, "Gemini returned invalid JSON");
  }

  return enforceGroundedEmails(normalize(parsed, input.fields, sources, input.url), pageText, sources, input.url);
}

const EMAIL_IN_VALUE_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi;
const FORM_NOTE_RE = /\[Contact Form detected on (https?:\/\/[^\]\s]+)\]/i;

/**
 * Safety net after the model: an email that does not literally appear in the
 * text we sent was invented, so it is dropped (falling back to "Contact Form
 * Only" when the site has a contact form). "Contact Form Only" always links to
 * the detected form page.
 */
function enforceGroundedEmails(
  result: ExtractResult,
  pageText: string,
  sources: string[],
  pageUrl: string
): ExtractResult {
  const haystack = pageText.toLowerCase();
  const formMatch = pageText.match(FORM_NOTE_RE);
  const formUrl = formMatch ? resolveSource(formMatch[1], sources, pageUrl) : "";
  // Where each detected email came from: "- mailto:x@y.com ... [from /contact]".
  const emailFrom = new Map<string, string>();
  for (const m of pageText.matchAll(/^- mailto:(\S+)[^\n]*?(?:\[from (\/[^\]\s]*)[^\]]*\])?$/gm)) {
    emailFrom.set(m[1].toLowerCase(), m[2] ?? "");
  }
  for (const [field, item] of Object.entries(result.extracted)) {
    const found = item.value.match(EMAIL_IN_VALUE_RE) ?? [];
    // A single detected email: its source is the page it was found on.
    if (found.length === 1 && emailFrom.has(found[0].toLowerCase())) {
      const path = emailFrom.get(found[0].toLowerCase()) ?? "";
      item.sourceUrl = path ? resolveSource(path, sources, pageUrl) : pageUrl;
    }
    const invented = found.filter((e) => !haystack.includes(e.toLowerCase()));
    if (invented.length && invented.length === found.length) {
      console.warn(`[Page2Sheet] dropped ungrounded email(s) for "${field}": ${invented.join(", ")}`);
      result.extracted[field] = formUrl
        ? { value: CONTACT_FORM_ONLY, sourceUrl: formUrl }
        : { value: NOT_LISTED, sourceUrl: "" };
    } else if (item.value === CONTACT_FORM_ONLY && formUrl) {
      result.extracted[field] = { value: CONTACT_FORM_ONLY, sourceUrl: formUrl };
    }
  }
  return preferHeadOffice(result, pageText, sources, pageUrl);
}

const HEAD_OFFICE_RE = /\bHQ\b|head ?quarters?|head office|corporate office|main office|kantor pusat/i;
const REGISTERED_OFFICE_RE = /registered office|regd\.? office|registered address/i;
const addrKey = (v: string) => v.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

/**
 * A location field set to a Registered Office (legal seat) address while the
 * page lists a Corporate / Head Office: use the head office instead (the
 * prompt asks for this, but the model doesn't always follow it).
 */
function preferHeadOffice(result: ExtractResult, pageText: string, sources: string[], pageUrl: string): ExtractResult {
  const entries = [...pageText.matchAll(/^- address: (.+?)(?: \[heading: "([^"]*)"\])?(?: \[from (\/[^\]\s]*)[^\]]*\])?$/gm)].map((m) => ({
    value: m[1].trim(),
    heading: m[2] ?? "",
    from: m[3] ?? "",
  }));
  const head = entries.find((e) => HEAD_OFFICE_RE.test(e.heading) && !REGISTERED_OFFICE_RE.test(e.heading));
  if (!head) return result;
  for (const [field, item] of Object.entries(result.extracted)) {
    if (!/location|address|headquarter|\bhq\b/i.test(field)) continue;
    const key = addrKey(item.value);
    if (key.length < 10) continue;
    const registered = entries.some((e) => {
      const k = addrKey(e.value);
      return REGISTERED_OFFICE_RE.test(e.heading) && !HEAD_OFFICE_RE.test(e.heading) && (key.includes(k) || k.includes(key));
    });
    if (!registered) continue;
    result.extracted[field] = { value: head.value, sourceUrl: head.from ? resolveSource(head.from, sources, pageUrl) : pageUrl };
  }
  return result;
}

/** Match a model-given URL (absolute, or a bare path) to one of the allowed sources. */
function resolveSource(raw: unknown, sources: string[], pageUrl: string): string {
  if (typeof raw !== "string" || !raw.trim()) return sources[0] ?? pageUrl;
  const key = (u: URL) => `${u.origin}${u.pathname.replace(/\/+$/, "") || "/"}`;
  try {
    const wanted = key(new URL(raw.trim(), sources[0] || pageUrl || undefined));
    const hit = sources.find((s) => key(new URL(s)) === wanted);
    if (hit) return hit;
  } catch {
    /* fall through */
  }
  return sources[0] ?? pageUrl;
}

function normalize(data: unknown, fields: string[], sources: string[], pageUrl: string): ExtractResult {
  const obj = (data && typeof data === "object" ? data : {}) as Record<string, unknown>;
  const ext = (obj.extracted && typeof obj.extracted === "object" ? obj.extracted : {}) as Record<
    string,
    unknown
  >;

  const text = (v: unknown) => (typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim());
  const extracted: Record<string, ExtractedField> = {};
  for (const f of fields) {
    const v = ext[f];
    // Older/odd replies may give a bare string instead of { value, sourceUrl }.
    const item = (v && typeof v === "object" ? v : { value: v }) as Record<string, unknown>;
    const value = text(item.value) || NOT_LISTED;
    const sourceUrl = value === NOT_LISTED ? "" : resolveSource(item.sourceUrl, sources, pageUrl);
    extracted[f] = { value, sourceUrl };
  }

  const fitRating = FIT_RATINGS.includes(obj.fitRating as FitRating)
    ? (obj.fitRating as FitRating)
    : "Low Fit";
  const rationale =
    typeof obj.rationale === "string" && obj.rationale.trim()
      ? obj.rationale.trim()
      : "No rationale provided.";

  return { extracted, fitRating, rationale };
}
