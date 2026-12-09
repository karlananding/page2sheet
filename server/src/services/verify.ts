import { GoogleGenAI, ThinkingLevel, Type, type Schema } from "@google/genai";
import { config } from "../config";
import { HOUR_MS, TtlCache } from "./cache";
import { HttpError } from "../errors";
import {
  buildVerificationLinks,
  detectCountry,
  registrableDomain,
  type CountryDetection,
  type VerificationLinks,
} from "./country";

export const LEGITIMACY_STATUSES = ["Verified", "Needs Review", "High Risk"] as const;
export type LegitimacyStatus = (typeof LEGITIMACY_STATUSES)[number];

export interface VerifyInput {
  companyName: string;
  domain: string;
  location: string;
  email: string;
  pageTitle?: string;
  /** All extracted fields as currently shown in the popup (field name -> value). */
  fields?: Record<string, string>;
  /** Registration IDs / CIN / tickers stated on the website, e.g. "CIN: L17110GJ1985PLC033271". */
  identifiers?: string[];
}

export interface EnrichedField {
  value: string;
  sourceUrl: string;
  /**
   * "filled": the website had no value (or only a city/country); "official":
   * the website had a compatible value and the official record's (equal or
   * more complete) value takes priority.
   */
  mode: "filled" | "official";
  /** For "official": the website's value it replaces or confirms. */
  websiteValue?: string;
}

export type EntityMatchConfidence = "Exact" | "Ambiguous" | "No Match";

export interface EntityMatch {
  confidence: EntityMatchConfidence;
  /** How the link was proven (or why it was not), in one line. */
  reason: string;
  recordName: string;
  recordLocation: string;
  sourceUrl: string;
}

export interface GroundingNote {
  kind: "confirmed" | "mismatch";
  note: string;
  sourceUrl: string;
}

export interface VerifyResult {
  legitimacyStatus: LegitimacyStatus;
  detectedCountry: string;
  domainAge: string;
  usRegistryCheck: string;
  localRegistryCheck: string;
  redFlags: string[];
  verificationLinks: VerificationLinks;
  /** Web pages Google Search grounding used (title + URL). */
  sources: { title: string; url: string }[];
  /** Deduplicated https proof/evidence links: official sources found, registry links, other sources. */
  proofLinks: string[];
  /** Values found in official sources for fields the website left empty / Not listed. */
  enrichedFields: Record<string, EnrichedField>;
  /** Extracted values confirmed by, or contradicting, official records. */
  groundingNotes: GroundingNote[];
  /** Whether the registry / BBB / exchange record is proven to be this website's company. */
  entityMatchConfidence: EntityMatchConfidence;
  entityMatch: EntityMatch;
  /** One-line summary for the Google Sheet. */
  summary: string;
}

// ---------- RDAP domain age ----------

export interface DomainAge {
  domain: string;
  createdAt: string | null; // ISO date
  ageYears: number | null;
  text: string; // e.g. "12.4 years (registered 2013-07-02)"
}

const domainAgeCache = new TtlCache<DomainAge>(HOUR_MS);

/**
 * Domain age over RDAP, cached for an hour per registrable domain (only real
 * answers are cached, not timeouts). /api/extract starts it early so the
 * legitimacy check finds it ready.
 */
export async function lookupDomainAge(domain: string): Promise<DomainAge> {
  const key = registrableDomain(domain);
  const hit = domainAgeCache.get(key);
  if (hit) return hit;
  const pending = domainAgeInflight.get(key);
  if (pending) return pending;
  const p = lookupDomainAgeUncached(domain)
    .then((age) => {
      if (age.createdAt || /no RDAP record|no registration date|no domain/.test(age.text)) domainAgeCache.set(key, age);
      return age;
    })
    .finally(() => domainAgeInflight.delete(key));
  domainAgeInflight.set(key, p);
  return p;
}
const domainAgeInflight = new Map<string, Promise<DomainAge>>();

async function lookupDomainAgeUncached(domain: string): Promise<DomainAge> {
  const reg = registrableDomain(domain);
  if (!reg || !reg.includes(".")) {
    return { domain: reg, createdAt: null, ageYears: null, text: "Unknown (no domain)" };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 4000);
  try {
    const res = await fetch(`https://rdap.org/domain/${encodeURIComponent(reg)}`, {
      // rdap.org (behind Cloudflare) answers 403 to requests without a User-Agent.
      headers: { Accept: "application/rdap+json, application/json", "User-Agent": "Page2Sheet/1.0 (RDAP domain-age lookup)" },
      redirect: "follow",
      signal: controller.signal,
    });
    if (!res.ok) {
      return {
        domain: reg,
        createdAt: null,
        ageYears: null,
        text: res.status === 404 ? `Unknown (no RDAP record for .${reg.split(".").pop()})` : `Unknown (RDAP HTTP ${res.status})`,
      };
    }
    const data = (await res.json()) as { events?: { eventAction?: string; eventDate?: string }[] };
    const reg_ev = (data.events || []).find((e) => /registration|created/i.test(e.eventAction || ""));
    const created = reg_ev?.eventDate ? new Date(reg_ev.eventDate) : null;
    if (!created || Number.isNaN(created.getTime())) {
      return { domain: reg, createdAt: null, ageYears: null, text: "Unknown (no registration date in RDAP)" };
    }
    const ageYears = (Date.now() - created.getTime()) / (365.25 * 24 * 3600 * 1000);
    const iso = created.toISOString().slice(0, 10);
    return {
      domain: reg,
      createdAt: iso,
      ageYears: Math.round(ageYears * 10) / 10,
      text: `${ageYears < 1 ? `${Math.max(0, Math.round(ageYears * 12))} months` : `${ageYears.toFixed(1)} years`} (registered ${iso})`,
    };
  } catch (err) {
    const aborted = err instanceof Error && err.name === "AbortError";
    return { domain: reg, createdAt: null, ageYears: null, text: aborted ? "Unknown (RDAP timed out)" : "Unknown (RDAP unavailable)" };
  } finally {
    clearTimeout(timer);
  }
}

// ---------- Gemini + Google Search ----------

let client: GoogleGenAI | null = null;
function getClient(): GoogleGenAI {
  if (!config.geminiApiKey) throw new HttpError(500, "GEMINI_API_KEY is not set in server/.env");
  client ??= new GoogleGenAI({ apiKey: config.geminiApiKey });
  return client;
}

/** Placeholder values meaning "the website didn't give this". */
export const EMPTY_VALUE_RE = /^(|not listed|unknown|n\/a|none|contact form only)$/i;

const fieldEntries = (input: VerifyInput) => Object.entries(input.fields ?? {});
/** Address-type fields (Location, Address, Headquarters...). */
export const LOCATION_FIELD_RE = /location|address|headquarter|\bhq\b/i;

/**
 * A location with no street number and no postal code ("Seoul, South Korea",
 * "Jakarta, Indonesia"): a verified street address may replace it.
 */
export const isCoarseLocation = (v: string) => !!v.trim() && !EMPTY_VALUE_RE.test(v.trim()) && !/\d/.test(v);

/** Fields a verified record may fill: empty / Not listed / Contact Form Only, or a city/country-only location. */
const missingFields = (input: VerifyInput) =>
  fieldEntries(input)
    .filter(([k, v]) => EMPTY_VALUE_RE.test(v.trim()) || (LOCATION_FIELD_RE.test(k) && isCoarseLocation(v)))
    .map(([k]) => k);

function fieldsSection(input: VerifyInput): string {
  const present = fieldEntries(input).filter(([, v]) => !EMPTY_VALUE_RE.test(v.trim()));
  if (!fieldEntries(input).length) return "";
  return `EXTRACTED FROM THE WEBSITE${input.pageTitle ? ` (page: ${input.pageTitle})` : ""}
${present.map(([k, v]) => `- ${k}: ${v.replace(/\s+/g, " ").slice(0, 300)}`).join("\n") || "(nothing)"}
MISSING FIELDS (the website gave no value, or only a city/country for a location: find the full street address): ${missingFields(input).join(", ") || "(none)"}

`;
}

function trackC(input: VerifyInput): string {
  if (!fieldEntries(input).length) return "";
  return `Track C - Cross-check and gaps: compare the extracted Company Name, Location and Contact Email with what the official records (registry, BBB, OpenCorporates, stock exchange) say, and note each match or mismatch with its source (e.g. "Website lists a NY office, but the registry lists a NJ headquarters"). For each MISSING FIELD, look for the value in official registries, BBB or reputable trade directories and note it exactly as written there, with its source. For the fields the website did give, also note the official record's own value where it states one (legal name, full registered address, phone, email, founded year, ticker...), exactly as written, with its source. If no official registry / exchange / BBB / OpenCorporates source states the full head-office street address, you may take it from a company profile on Reuters, Bloomberg, Investing.com, Yahoo Finance, MarketWatch, D&B or Kompass, only when that page is clearly the same company (same name, city/country and industry); say which site it came from. Never report a registry's own help-desk contacts as the company's.
`;
}

const RESEARCH_OUTPUT = `OUTPUT
Run the Google searches first. Then write short plain-text research notes (no JSON): one section per track, each finding with the source it came from (site name and URL), the country where the company is actually based, and a list of red flags (or "none").`;

/**
 * Output rules for the format step. The keys, types and allowed values are in
 * the responseSchema (buildVerifySchema), not spelled out in the prompt.
 */
const FORMAT_RULES = `entityMatch: "Exact" only with one of the Track D proofs from the notes, from a registry / BBB / OpenCorporates / stock exchange source; "Ambiguous" when only similar names were found; "No Match" when no record was found. Never upgrade a name-only match to Exact.
"source" is the number of the SOURCES entry the finding comes from. groundingNotes: one entry per extracted field you could compare (Company Name, Location, Contact Email...), only when a source supports it. enrichedFields: any listed field (MISSING FIELDS, or a field the website gave) whose value a listed official source (registry, BBB, OpenCorporates, stock exchange, government site) states explicitly (a Reuters / Bloomberg / Investing.com / Yahoo Finance / MarketWatch / D&B / Kompass profile only for a city/country-only Location, with the street address); never guess, never use the registry's own admin/help-desk contacts, never the website itself; leave enrichedFields empty when nothing qualifies.`;

/** Gemini responseSchema for the format step; enrichedFields lists only the fields a record may fill. */
function buildVerifySchema(fieldNames: string[]): Schema {
  const source: Schema = { type: Type.INTEGER, description: "number of the SOURCES entry" };
  const str = (description: string): Schema => ({ type: Type.STRING, description });
  const schema: Schema = {
    type: Type.OBJECT,
    properties: {
      legitimacyStatus: { type: Type.STRING, enum: ["Verified", "Needs Review", "High Risk"] },
      country: str('where the company is actually based per the searches, with US state if US, e.g. "United States, New Jersey"; empty if unknown'),
      usRegistryCheck: str("1-2 concise sentences: Track A findings"),
      localRegistryCheck: str('1-2 concise sentences: Track B findings, or "N/A (US-based)"'),
      redFlags: { type: Type.ARRAY, items: str("short phrase") },
      groundingNotes: {
        type: Type.ARRAY,
        items: {
          type: Type.OBJECT,
          properties: {
            kind: { type: Type.STRING, enum: ["confirmed", "mismatch"] },
            note: str("short sentence, e.g. Legal entity name and NJ address confirmed via NJ registry"),
            source,
          },
          required: ["kind", "note", "source"],
        },
      },
      entityMatch: {
        type: Type.OBJECT,
        properties: {
          confidence: { type: Type.STRING, enum: ["Exact", "Ambiguous", "No Match"] },
          proof: { type: Type.STRING, enum: ["domain", "parent", "name+location+industry", "none"] },
          recordName: str("entity name exactly as the record shows it"),
          recordNameOther: str("the entity's name in its other language/script if shown (e.g. 영원무역 for Youngone Corporation), else empty"),
          recordLocation: str("city, state/province, country on the record"),
          recordIndustry: str("industry/sector on the record"),
          websiteIndustry: str("industry/sector of the website's company"),
          evidence: str("exact text proving the link, e.g. the record line showing the domain"),
          sameNameConflicts: str("names of OTHER, distinct entities with the same core name in the same country found in the searches; empty when none (offices, plants or subsidiaries of this same company are not conflicts)"),
          source,
        },
        required: ["confidence", "proof", "recordName", "recordLocation", "recordIndustry", "websiteIndustry", "evidence"],
      },
    },
    required: ["legitimacyStatus", "country", "usRegistryCheck", "localRegistryCheck", "redFlags", "groundingNotes", "entityMatch"],
    propertyOrdering: ["legitimacyStatus", "country", "usRegistryCheck", "localRegistryCheck", "redFlags", "groundingNotes", "entityMatch", "enrichedFields"],
  };
  if (fieldNames.length) {
    schema.properties!.enrichedFields = {
      type: Type.OBJECT,
      description: "for any listed field: the value an official source states explicitly for it; leave a field out otherwise",
      properties: Object.fromEntries(
        fieldNames.map((name) => [
          name,
          {
            type: Type.OBJECT,
            properties: { value: str("the value exactly as the source states it"), source },
            required: ["value", "source"],
          } as Schema,
        ])
      ),
    };
  }
  return schema;
}

function formatOutput(notes: string, sourceList: string): string {
  return `RESEARCH NOTES (from the Google searches already run; base every finding on these only)
${notes}

SOURCES (pages the searches actually returned)
${sourceList || "(none)"}

Fill the response schema from these notes only.
${FORMAT_RULES}`;
}

function buildPrompt(
  input: VerifyInput,
  detection: CountryDetection,
  age: DomainAge,
  notes?: string,
  sourceList = ""
): string {
  const { country, usState } = detection;
  const isUs = country?.code === "us";
  const usScope = usState
    ? `${usState.name} (${usState.code}) Secretary of State business entity records`
    : "the relevant US state's Secretary of State business entity records (check Delaware too)";
  const localScope = isUs
    ? "N/A: the company appears to be US-based. Answer exactly \"N/A (US-based)\" for localRegistryCheck."
    : country
      ? `${country.country}: ${country.registries.join(", ")}. ${jurisdictionResearch(country.country)} Also search local-language and English reports using terms like: ${country.scamTerms.join(", ")}.`
      : `Country unknown: first find where the company is actually based (from search results). ${jurisdictionResearch("that country")} Also check scam/fraud reports. Start localRegistryCheck with the country you found, e.g. "United States (NJ): ...".`;

  return `You are a due-diligence analyst checking whether a vendor is a legitimate, registered business. You MUST use Google Search (several queries) before answering; never answer from memory.

VENDOR
- Company name: ${input.companyName || "(unknown)"}
- Website domain: ${age.domain || input.domain || "(unknown)"}
- Stated location: ${input.location || "(unknown)"}
- Contact email: ${input.email || "(unknown)"}
- Detected country: ${country?.country || "Unknown"}${usState ? `, state: ${usState.name}` : ""} (basis: ${detection.basis})
- Domain age from RDAP: ${age.text}
- Registration IDs stated on the website: ${input.identifiers?.length ? input.identifiers.join("; ") : "(none found)"}

${fieldsSection(input)}RUN THREE TRACKS
Track A - US check: search ${usScope} for an entity with this name (LLC, Inc., Corp., Co.), its status (active / dissolved), the BBB profile and rating/complaints, and any US import or business footprint (importer records, US warehouse/office, US distributors). For a non-US company, report whether it has any US entity or footprint at all.
Track B - Local country check: ${localScope} Also check OpenCorporates.
${trackC(input)}Track D - Entity resolution (most important): for the main registry / BBB / OpenCorporates / stock exchange record you rely on, prove it is THIS company and not a similarly named one. Search the registration IDs stated on the website (CIN, registration number, ticker) and quote the record line that shows the same ID. Report which proof holds: (a) the record's page lists the website domain ${age.domain || input.domain || "(unknown)"}; (b) the website itself names that record's entity as its legal parent / operator (e.g. "a brand of X Co., Ltd."); (c) the core name matches (ignoring PT, Tbk, LLC, Inc., Corp., Co., Ltd.) AND the record's country/state/city AND its industry both match the website's. Names may appear in English or in the local script (e.g. Youngone Corporation / 영원무역; PT / Tbk / 주식회사 are legal forms); Korea's DART (dart.fss.or.kr) and KRX KIND (kind.krx.co.kr) disclosures count as official records, as do other stock exchanges. Say "ambiguous" when only similar names were found (other state/country, other industry, or no location/domain on the record), and "no record" when none was found. Quote the record's entity name, location, industry and the exact text that proves the link, with its source.

RULES
- Only official registries count as registry evidence (Secretary of State / state business records, Companies House, AHU/OSS, DART, GSXT, ABN Lookup, OpenCorporates mirrors of them, etc.). Business directories, job sites, LinkedIn, marketplaces, EMIS/D&B-style listings and the company's own website show an operating footprint, NOT a registration: say so explicitly.
- Report only what your searches actually show. Never invent registration numbers, dates, ratings or registry results. If you could not confirm something, say "Not confirmed" plainly.
- Name the source of each finding briefly (e.g. "NJ business records via OpenCorporates", "BBB", "AHU").
- A mismatch between the company name, domain, email domain and location is a red flag worth listing, as are: very new domain (< 1 year), free-mail contact address (gmail, yahoo...) for a supposed manufacturer, dissolved/revoked registration, credible scam or fraud reports, no trace in any registry.
- legitimacyStatus:
  - "Verified": the company is identified, by any one of: a registration ID / CIN / ticker or the full legal entity name the website states matching an official registry, stock exchange, BBB or major financial/corporate record (Bloomberg, Reuters, D&B, Yahoo Finance, Investing.com); OR the core name + country/city + industry matching such a record with no other same-name entity in that country; OR an established domain (5+ years) with a physical office on the website; AND no credible scam/fraud reports or dissolved/revoked registration.
  - "High Risk": credible scam/fraud reports, OR dissolved/revoked/fake registration, OR several serious red flags together (e.g. brand-new domain + no registry trace + mismatched identity).
  - "Needs Review": only for real risk signals: a brand-new domain (< 1 year) with no external footprint, several distinct same-name entities in the same country that can't be told apart, or a direct country contradiction.
- Several offices of the same company (registered office vs corporate office, HQ vs factory or warehouse, marketing address vs operations) are complementary, not a mismatch. A brand name differing from the legal entity name is normal. Report a location mismatch only when the country differs.

${notes === undefined ? RESEARCH_OUTPUT : formatOutput(notes, sourceList)}`;
}

/**
 * Any country: the model works out the jurisdiction's own registry, filing
 * portal, exchange and native-language terms, then searches in English and
 * in that language.
 */
function jurisdictionResearch(where: string): string {
  return `Jurisdiction research: for ${where}, work out (1) the official government corporate registry, (2) the financial-regulator filing / disclosure portal, (3) the national stock exchange, and (4) the exact native-language administrative terms for "registered office / headquarters address" and "corporate registration" (for example Korean 본사 소재지 / 법인등록 / DART / KRX, Indonesian alamat kantor pusat / AHU / IDX, Japanese 本社所在地 / 法人番号 / EDINET, Chinese 公司登記地址 / 注册地址, German Sitz / Handelsregister, French siège social / Infogreffe, Spanish domicilio fiscal / registro mercantil). Then run searches both in English and in that country's official language and script, using the company's local-language name too. Name the registry, portal and exchange you used in localRegistryCheck. When a record gives an address in a non-Latin script, write it in clear English / Latin script (romanized), keeping the street numbers, building name and postal code exactly as on the record.`;
}

/** Pull the first JSON object out of a model reply (handles ```json fences). */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  const cleaned = raw.replace(/```(?:json)?/gi, "").trim();
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const v = JSON.parse(cleaned.slice(start, end + 1));
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (v: unknown, fallback: string) => (typeof v === "string" && v.trim() ? v.trim() : fallback);

const verifyCache = new TtlCache<VerifyResult>(HOUR_MS, 200);

/**
 * The legitimacy check, cached for an hour per exact input (domain, company,
 * location, email, page title and every extracted field): reopening the same
 * page, or a Re-check with nothing edited, returns at once. Any edited field
 * makes a new key and a fresh check. Failures are not cached.
 */
export async function verifyCompany(input: VerifyInput): Promise<VerifyResult> {
  const fields = Object.entries(input.fields ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const key = JSON.stringify([
    registrableDomain(input.domain || input.email.split("@")[1] || ""),
    input.companyName,
    input.location,
    input.email,
    input.pageTitle ?? "",
    fields,
    input.identifiers ?? [],
  ]);
  return verifyCache.getOrCompute(key, () => verifyCompanyUncached(input));
}

async function verifyCompanyUncached(input: VerifyInput): Promise<VerifyResult> {
  const domain = registrableDomain(input.domain || input.email.split("@")[1] || "");
  // Jurisdiction: location, then the website's phone code, ccTLD, other text.
  const websiteFields = input.fields ?? {};
  const phone = Object.entries(websiteFields).find(([k, v]) => /phone|tel\b|mobile|whatsapp/i.test(k) && /\d/.test(v))?.[1] ?? "";
  let detection = detectCountry(input.location, domain, {
    phone,
    text: [input.pageTitle ?? "", ...Object.values(websiteFields)].join("\n"),
  });
  const age = await lookupDomainAge(domain);

  let raw = "";
  let sources: { title: string; url: string }[] = [];
  let resolvedSources: { title: string; url: string }[] = [];
  let supports: { text: string; urls: string[] }[] = [];
  const resolvedUrl = new Map<string, string>(); // grounding redirect URL -> real page URL
  try {
    // Step 1, research: grounded Google Search, free-text notes. (Asked for
    // JSON directly, the model often skips searching and answers from
    // memory.) No sources at all: ask once more, insisting on the search.
    let notes = "";
    for (let attempt = 1; attempt <= 2 && !sources.length; attempt++) {
      const response = await getClient().models.generateContent({
        model: config.geminiVerifyModel,
        // Rules as the system instruction, a short "search now" request as the
        // message: with everything in one long message the model usually
        // skipped the search tool entirely.
        contents:
          `Search Google now: is "${input.companyName || domain}" (${domain || "unknown domain"}` +
          `${input.location ? `, ${input.location}` : ""}) a registered, legitimate business? ` +
          `Check the country's official registry, filing portal and stock exchange (search in English and in the local language), OpenCorporates, BBB and scam/fraud reports` +
          (missingFields(input).length ? `; also look for its ${missingFields(input).join(", ")} in those official records` : "") +
          (missingFields(input).some((f) => LOCATION_FIELD_RE.test(f))
            ? ` (quote the full registered head-office street address exactly as the registry / exchange record shows it, romanized into Latin script if written in another script)`
            : "") +
          `, then write the research notes.` +
          (attempt === 1 ? "" : " Run several Google Search queries; do not answer from memory."),
        config: {
          systemInstruction: buildPrompt({ ...input, domain }, detection, age),
          tools: [{ googleSearch: {} }],
          temperature: 0,
          // More thinking on the retry makes the model actually call the search.
          ...(attempt === 1 ? {} : { thinkingConfig: { thinkingLevel: ThinkingLevel.HIGH } }),
        },
      });
      const chunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
      if (config.debugExtract) {
        const gm = response.candidates?.[0]?.groundingMetadata;
        console.log(`[Page2Sheet][debug] /api/verify research ${attempt}: ${chunks.length} sources, queries=${JSON.stringify(gm?.webSearchQueries ?? [])}`);
      }
      const seen = new Set<string>();
      sources = chunks
        .map((c) => ({ title: c.web?.title ?? "", url: c.web?.uri ?? "" }))
        .filter((s) => s.url && !seen.has(s.url) && seen.add(s.url))
        .slice(0, 8);
      // Which sentence of the answer each search result supports (Google's own
      // citation data): an enriched value must be stated in a sentence cited
      // to the page it is attributed to.
      supports = (response.candidates?.[0]?.groundingMetadata?.groundingSupports ?? []).map((g) => ({
        text: g.segment?.text ?? "",
        urls: (g.groundingChunkIndices ?? []).map((i) => chunks[i]?.web?.uri ?? "").filter(Boolean),
      }));
      if (attempt === 1 || sources.length) notes = response.text ?? "";
    }

    // Grounding citations are Google redirect URLs: resolve them to the real
    // pages now, so the format step can cite them by number and enrichment
    // can only point at pages the search really returned.
    const allCited = [...new Set([...sources.map((x) => x.url), ...supports.flatMap((g) => g.urls)])];
    await Promise.all(allCited.map(async (u) => resolvedUrl.set(u, cleanHttps(await resolveRedirect(u)))));
    resolvedSources = await resolveSources(sources.map((x) => ({ ...x, url: resolvedUrl.get(x.url) || x.url })));
    supports = supports.map((g) => ({ text: g.text, urls: g.urls.map((u) => resolvedUrl.get(u) || "").filter(Boolean) }));
    const sourceList = resolvedSources.map((s, i) => `[${i + 1}] ${s.title ? `${s.title} - ` : ""}${s.url}`).join("\n");

    // Step 2, format: the notes into the fixed JSON shape (no search).
    const formatted = await getClient().models.generateContent({
      model: config.geminiVerifyModel,
      contents: buildPrompt({ ...input, domain }, detection, age, notes.slice(0, 12000) || "(no findings)", sourceList),
      config: {
        temperature: 0,
        responseMimeType: "application/json",
        responseSchema: buildVerifySchema(Object.keys(input.fields ?? {})),
      },
    });
    raw = formatted.text ?? "";
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new HttpError(502, `Gemini verification failed: ${msg}`);
  }

  if (config.debugExtract) {
    console.log(`[Page2Sheet][debug] /api/verify ${input.companyName} (${domain})\n${raw}`);
  }

  const parsed = parseJsonObject(raw);
  if (!parsed) throw new HttpError(502, "Gemini returned no usable verification result");

  // Location/TLD gave no country (e.g. a .com with no address): fall back to the
  // country the grounded search found, so links and the local track still fit.
  if (!detection.country && typeof parsed.country === "string" && parsed.country.trim()) {
    const found = detectCountry(parsed.country, "");
    if (found.country) detection = { ...found, basis: "web search" };
  }
  const links = buildVerificationLinks(input.companyName || domain, detection);
  const isUs = detection.country?.code === "us";

  let status: LegitimacyStatus = LEGITIMACY_STATUSES.includes(parsed.legitimacyStatus as LegitimacyStatus)
    ? (parsed.legitimacyStatus as LegitimacyStatus)
    : "Needs Review";

  const redFlags = Array.isArray(parsed.redFlags)
    ? parsed.redFlags.filter((f): f is string => typeof f === "string" && f.trim() !== "").map((f) => f.trim()).slice(0, 8)
    : [];
  // Deterministic flags we can state ourselves.
  if (age.ageYears !== null && age.ageYears < 1 && !redFlags.some((f) => /domain/i.test(f))) {
    redFlags.unshift(`Domain registered less than a year ago (${age.createdAt})`);
  }
  if (/@(gmail|yahoo|hotmail|outlook|aol|qq|163|126|naver|daum)\./i.test(input.email || "")) {
    if (!redFlags.some((f) => /free|gmail|yahoo|webmail/i.test(f))) redFlags.push("Free webmail contact address");
  }

  // Cross-grounding and gap filling, both tied to a numbered search source.
  const groundingNotes = parseGroundingNotes(parsed.groundingNotes, resolvedSources);
  // Entity resolution gate: a registry / BBB / exchange record only counts
  // when it is proven to be this company, not a similarly named one.
  // Serious findings about the company itself; warnings about third parties
  // impersonating it (recruitment scams, fake sites) don't count against it.
  const negative = redFlags.some(
    (f) =>
      SERIOUS_FLAG_RE.test(f) &&
      !/falsely|impersonat|third[- ]part|bad actors|pos(e|ing) as|in (the|its) name|using (the |its )?(company|brand)('s)? name|warns? (customers|users|against)|consumer warning|\bno\b[^.]{0,40}(scam|fraud)/i.test(f)
  );
  const entityMatch = resolveEntity(parsed.entityMatch, resolvedSources, input, domain, detection, supports, { age, negative });
  // Enrichment only on Exact, and only from pages tied to this company: the
  // matched record, a page whose cited text names the website's domain, or a
  // Tier 1 / Tier 2 page whose cited text names the matched entity.
  const enrichedFields =
    entityMatch.confidence === "Exact"
      ? parseEnrichedFields(parsed.enrichedFields, resolvedSources, input, domain, supports, (url) =>
          sameUrl(url, entityMatch.sourceUrl) ||
          citedTextMentions(domain, url, supports) ||
          ((OFFICIAL_SOURCE_RE.test(url) || TIER2_PORTAL_RE.test(url)) &&
            [entityMatch.recordName, input.companyName].some((n) => !!n && citedTextNamesCompany(n, url, supports)))
        )
      : {};
  if (entityMatch.confidence === "Ambiguous") {
    redFlags.push("Similar entity names found in registry without domain/address match — verify manually");
  } else if (entityMatch.confidence === "No Match") {
    redFlags.push("No registry, BBB or exchange record could be tied to this website");
  }
  // Calibrated status: an identity resolved by one of the gate's paths and no
  // serious negative finding is "Verified"; "High Risk" from the research
  // stands; everything else is "Needs Review". Minor notes (a BBB complaint,
  // several offices, a brand vs legal-name difference) don't block Verified.
  if (status !== "High Risk") {
    status = entityMatch.confidence === "Exact" && !negative ? "Verified" : "Needs Review";
  }
  for (const n of groundingNotes) {
    if (n.kind !== "mismatch" || redFlags.length >= 10) continue;
    // Skip it when the model already listed the same mismatch as a red flag.
    const words = new Set(n.note.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []);
    const dup = redFlags.some((f) => (f.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? []).filter((w) => words.has(w)).length >= 3);
    if (!dup) redFlags.push(`Cross-check: ${n.note}`);
  }

  if (!sources.length) {
    if (status === "Verified") status = "Needs Review";
    redFlags.push("Search returned no citable sources; registry status not confirmed");
  }

  const detectedCountry = detection.country
    ? `${detection.country.country}${detection.usState ? ` (${detection.usState.name})` : ""}`
    : "Unknown";
  const usRegistryCheck = str(parsed.usRegistryCheck, "Not confirmed");
  const localRegistryCheck = isUs ? "N/A (US-based)" : str(parsed.localRegistryCheck, "Not confirmed");

  const summary = [
    detectedCountry,
    `Domain age: ${age.text}`,
    `US: ${usRegistryCheck}`,
    `Local: ${localRegistryCheck}`,
    `Entity match: ${entityMatch.confidence}${entityMatch.confidence === "Exact" ? ` (${entityMatch.reason})` : ""}`,
    redFlags.length ? `Red flags: ${redFlags.join("; ")}` : "Red flags: none found",
    ...(groundingNotes.some((n) => n.kind === "confirmed")
      ? [`Confirmed: ${groundingNotes.filter((n) => n.kind === "confirmed").map((n) => n.note).join("; ")}`]
      : []),
    ...(Object.keys(enrichedFields).length
      ? [`Official record values: ${Object.entries(enrichedFields).map(([k, e]) => `${k}${e.mode === "filled" ? " (filled)" : ""} from ${hostOf(e.sourceUrl)}`).join("; ")}`]
      : []),
  ]
    .join(" | ")
    .slice(0, 1500);

  // Proof links: valid https URLs only, official registries first.
  const verificationLinks: VerificationLinks = {
    usRegistryUrl: cleanHttps(links.usRegistryUrl),
    localRegistryUrl: cleanHttps(links.localRegistryUrl),
    openCorporatesUrl: cleanHttps(links.openCorporatesUrl),
    bbbOrScamSearchUrl: cleanHttps(links.bbbOrScamSearchUrl),
  };
  const proofLinks = dedupeUrls([
    ...resolvedSources.filter((s) => OFFICIAL_SOURCE_RE.test(s.url)).map((s) => s.url),
    verificationLinks.usRegistryUrl,
    verificationLinks.localRegistryUrl,
    verificationLinks.openCorporatesUrl,
    verificationLinks.bbbOrScamSearchUrl,
    ...resolvedSources.map((s) => s.url),
  ]).slice(0, MAX_PROOF_LINKS);

  return {
    legitimacyStatus: status,
    detectedCountry,
    domainAge: age.text,
    usRegistryCheck,
    localRegistryCheck,
    redFlags,
    verificationLinks,
    sources: resolvedSources,
    proofLinks,
    enrichedFields,
    entityMatchConfidence: entityMatch.confidence,
    entityMatch,
    groundingNotes,
    summary,
  };
}

// ---------- cross-grounding & enrichment ----------

/** Reputable directories that may fill a missing field, besides official sources. */
const TRUSTED_DIRECTORY_RE =
  /^https:\/\/([a-z0-9-]+\.)*(dnb\.com|kompass\.com|thomasnet\.com|zoominfo\.com|bloomberg\.com|reuters\.com|idx\.co\.id|marketscreener\.com|panjiva\.com|importyeti\.com|importgenius\.com|crunchbase\.com|manta\.com|bizapedia\.com|yellowpages\.com|chamberofcommerce\.com|indonesia-investments\.com)(\/|$)/i;

const hostOf = (url: string) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** The resolved URL of the 1-based "source" number the model cited, or "". */
function sourceAt(n: unknown, sources: { url: string }[]): string {
  const i = typeof n === "number" ? n : typeof n === "string" ? parseInt(n.replace(/\D/g, ""), 10) : NaN;
  return Number.isInteger(i) && i >= 1 && i <= sources.length ? sources[i - 1].url : "";
}

function parseGroundingNotes(raw: unknown, sources: { url: string }[]): GroundingNote[] {
  if (!Array.isArray(raw)) return [];
  const out: GroundingNote[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const kind = o.kind === "confirmed" || o.kind === "mismatch" ? o.kind : null;
    const note = typeof o.note === "string" ? o.note.trim().slice(0, 300) : "";
    const sourceUrl = sourceAt(o.source, sources);
    // A confirmation or mismatch only counts when a real search result backs it.
    if (kind && note && sourceUrl) out.push({ kind, note, sourceUrl });
    if (out.length >= 8) break;
  }
  return out;
}

// ---------- entity resolution gate ----------

const LEGAL_SUFFIX_RE =
  /^(pt|tbk|cv|llc|l\.l\.c|inc|incorporated|corp|corporation|co|company|ltd|limited|plc|gmbh|ag|sa|sas|srl|bv|nv|pte|sdn|bhd|kk|oy|ab|the|dba|d\/b\/a|주식회사|주|유한회사|㈜)$/i;

/** Core name tokens without legal suffixes: "PT. Eratex Djaja Tbk" -> ["eratex", "djaja"]. */
function coreNameTokens(name: string): string[] {
  // Dots go first so "L.L.C." / "P.T." become one suffix token.
  return (name.toLowerCase().normalize("NFKD").replace(/\./g, "").match(/[\p{L}\p{N}]+/gu) ?? []).filter(
    (t) => !LEGAL_SUFFIX_RE.test(t)
  );
}

/** Same core name, ignoring legal suffixes, order and punctuation. */
function sameCoreName(a: string, b: string): boolean {
  const x = coreNameTokens(a);
  const y = coreNameTokens(b);
  if (!x.length || !y.length) return false;
  return x.length === y.length && x.every((t) => y.includes(t));
}

/** True when a sentence Google cites to url names the website's domain. */
function citedTextMentions(domain: string, url: string, supports: { text: string; urls: string[] }[]): boolean {
  const d = registrableDomain(domain).toLowerCase();
  if (!d || !url) return false;
  return supports.some((g) => g.urls.some((u) => sameUrl(u, url)) && g.text.toLowerCase().includes(d));
}

/**
 * Identity only (never a source for filled values): sites that republish
 * government registry data under the registration number (India's MCA data on
 * Zauba / Tofler, Germany's Handelsregister on North Data...), and stock-quote
 * portals.
 */
const REGISTRY_MIRROR_RE =
  /^https:\/\/([a-z0-9-]+\.)*(zaubacorp\.com|tofler\.in|thecompanycheck\.com|instafinancials\.com|northdata\.(com|de)|companieshouse\.id|morningstar\.com|screener\.in|moneycontrol\.com|wsj\.com|ft\.com|lei-lookup\.com|leiinfo\.com|openleis\.com)(\/|$)/i;

const isRecordSource = (url: string) =>
  OFFICIAL_SOURCE_RE.test(url) || TRUSTED_DIRECTORY_RE.test(url) || TIER2_PORTAL_RE.test(url) || REGISTRY_MIRROR_RE.test(url);

/** Negative findings that keep a company out of "Verified" (and block the established-domain path). */
const SERIOUS_FLAG_RE =
  /scam|fraud|phish|impersonat|counterfeit|fake|dissolv|revok|struck off|strike[- ]off|deregister|inactive|suspend|liquidat|bankrupt|insolven|sanction|blacklist|warning list|ponzi|money laundering/i;

/** Alphanumeric key of a registration ID / CIN / ticker ("L17110GJ1985PLC033271"). */
const idKey = (v: string) => v.toUpperCase().replace(/[^A-Z0-9]/g, "");

/** IDs the website states ("CIN: L17110GJ1985PLC033271" -> "L17110GJ1985PLC033271"), digits required. */
function websiteIds(input: VerifyInput): string[] {
  return (input.identifiers ?? [])
    .map((s) => idKey(s.includes(":") ? s.slice(s.indexOf(":") + 1) : s))
    .filter((k) => k.length >= 4 && /\d/.test(k));
}

const LEGAL_FORM_RE =
  /\b(limited|ltd|llc|l\.l\.c|inc|incorporated|corp|corporation|co\.?,? ltd|company|plc|gmbh|ag|s\.?a\.?|sas|srl|b\.?v\.?|n\.?v\.?|pte|sdn bhd|bhd|k\.?k\.?|tbk|pt|oy|ab)\.?$|^pt\.?\s|주식회사|㈜|株式会社|有限公司/i;

/** A street-level address (has a number, not the "Multiple locations" summary). */
const isStreetAddress = (v: string) => /\d/.test(v) && v.trim().length >= 12 && !/^multiple locations/i.test(v.trim());

/**
 * Decide whether the company behind the website is resolved to a real entity.
 * Every path is re-checked against Google's citations, never the model's word:
 *  - domain: a sentence cited to a record page names the website's domain;
 *  - id: a registration ID / CIN / ticker the website states appears in text
 *    cited to a registry, exchange, BBB or major financial/corporate portal;
 *  - legal name: the website's full legal entity name (with its legal form)
 *    is the record's name, in text cited to that record;
 *  - parent: the record's entity is named on the website as its operator;
 *  - name + place + industry: same core name, same country, both industries
 *    stated, and no other same-name entity in that country;
 *  - established: domain 5+ years old, a street address on the website, search
 *    sources found and no negative findings.
 * "Ambiguous" is kept for real conflicts: a record in another country, other
 * same-name entities in the same country, or nothing that ties a record.
 * Several offices of one company (registered vs corporate office, HQ vs
 * factory) are not a conflict: only the country is compared.
 */
function resolveEntity(
  raw: unknown,
  sources: { url: string }[],
  input: VerifyInput,
  domain: string,
  detection: CountryDetection,
  supports: { text: string; urls: string[] }[],
  context: { age: DomainAge; negative: boolean }
): EntityMatch {
  const o = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const text = (k: string) => (typeof o[k] === "string" ? (o[k] as string).replace(/\s+/g, " ").trim().slice(0, 200) : "");
  const claimed: EntityMatchConfidence =
    o.confidence === "Exact" || o.confidence === "Ambiguous" ? o.confidence : "No Match";
  const recordName = text("recordName");
  const recordNameOther = text("recordNameOther");
  // The record may name the company in English and/or the local script.
  const nameMatches = (name: string) => !!name && (sameCoreName(recordName, name) || sameCoreName(recordNameOther, name));
  const recordLocation = text("recordLocation");
  const cited = sourceAt(o.source, sources);
  const ownSite = (u: string) => registrableDomain(hostOf(u)) === registrableDomain(domain);
  const names = [recordName, recordNameOther, input.companyName].filter(Boolean);
  // The model sometimes numbers the wrong source for the record. Then use a
  // registry / exchange / portal page whose cited text names the entity.
  const sourceUrl =
    cited && isRecordSource(cited) && !ownSite(cited)
      ? cited
      : (sources.find((s) => isRecordSource(s.url) && !ownSite(s.url) && names.some((n) => citedTextNamesCompany(n, s.url, supports)))
          ?.url ?? "");
  const base = { recordName, recordLocation, sourceUrl };

  // Domain listed on a record page: the strongest proof, checked even when the model didn't claim it.
  if (sourceUrl && citedTextMentions(domain, sourceUrl, supports)) {
    return { ...base, confidence: "Exact", reason: `${hostOf(sourceUrl)} record lists ${registrableDomain(domain)}` };
  }

  // Real conflicts: the record is in another country, or other same-name entities exist there.
  const recCountry = detectCountry(recordLocation, "");
  const countryClash =
    !!recordName &&
    nameMatches(input.companyName) &&
    !!detection.country &&
    !!recCountry.country &&
    recCountry.country.code !== detection.country.code;
  const conflictText = text("sameNameConflicts");
  const sameNameConflicts = !!conflictText && !/^(none|no|n\/a|not found|empty|-)\.?$/i.test(conflictText);

  // A registration ID / CIN / ticker stated on the website and on a record page.
  const recordPages = sources.filter((s) => isRecordSource(s.url) && !ownSite(s.url)).map((s) => s.url);
  for (const id of websiteIds(input)) {
    // In text Google cites to a record page, or in that page's own address
    // (registry pages are often keyed by the number, e.g. .../L17110GJ1985PLC033271).
    const page = recordPages.find(
      (u) => (id.length >= 8 && idKey(u).includes(id)) || supports.some((g) => g.urls.some((x) => sameUrl(x, u)) && idKey(g.text).includes(id))
    );
    if (page) {
      return { ...base, sourceUrl: page, confidence: "Exact", reason: `registration ID ${id} on the website matches ${hostOf(page)}` };
    }
  }

  if (sourceUrl && recordName && !countryClash) {
    // The website's full legal entity name (legal form included) on the record.
    if (
      LEGAL_FORM_RE.test(input.companyName.trim()) &&
      LEGAL_FORM_RE.test(recordName) &&
      nameMatches(input.companyName) &&
      citedTextNamesCompany(input.companyName, sourceUrl, supports)
    ) {
      return { ...base, confidence: "Exact", reason: `legal entity name ${recordName} on ${hostOf(sourceUrl)}` };
    }
    // Parent entity named on the website itself.
    const ownDomain = registrableDomain(domain);
    const websiteTexts = [
      input.pageTitle ?? "",
      ...Object.values(input.fields ?? {}),
      ...supports.filter((g) => g.urls.some((u) => registrableDomain(hostOf(u)) === ownDomain)).map((g) => g.text),
    ];
    const onWebsite = [recordName, recordNameOther].some((n) => {
      const core = coreNameTokens(n);
      return core.length > 0 && websiteTexts.some((t) => core.every((c) => coreNameTokens(t).includes(c)));
    });
    if (o.proof === "parent" && onWebsite && !nameMatches(input.companyName)) {
      return { ...base, confidence: "Exact", reason: `the website names ${recordName} as its company` };
    }
    // Same core name + same country + industry, with no other same-name entity there.
    const sameCountry = !!detection.country && !!recCountry.country && recCountry.country.code === detection.country.code;
    const industries = !!text("recordIndustry") && !!text("websiteIndustry");
    if ((nameMatches(input.companyName) || onWebsite) && sameCountry && industries && !sameNameConflicts) {
      const named = nameMatches(input.companyName) ? "same name" : `the website names ${recordName}`;
      return { ...base, confidence: "Exact", reason: `${named}, same country (${recordLocation}) and industry on ${hostOf(sourceUrl)}` };
    }
  }

  // An established website with a physical office and a clean search record.
  const years = context.age.ageYears;
  const siteAddress = Object.entries(input.fields ?? {}).find(([k, v]) => LOCATION_FIELD_RE.test(k) && isStreetAddress(v))?.[1] ?? (isStreetAddress(input.location) ? input.location : "");
  if (!countryClash && !sameNameConflicts && years !== null && years >= 5 && siteAddress && sources.length > 0 && !context.negative) {
    return {
      ...base,
      confidence: "Exact",
      reason: `established domain (${years.toFixed(1)} years), office address on the website, no negative reports`,
    };
  }

  if (countryClash) {
    return { ...base, confidence: "Ambiguous", reason: `record "${recordName}" is in ${recordLocation || recCountry.country?.country}, not ${detection.country?.country}` };
  }
  if (sameNameConflicts) {
    return { ...base, confidence: "Ambiguous", reason: `other entities with the same name in ${detection.country?.country || "the same country"}: ${conflictText}` };
  }
  if (claimed === "No Match" && !recordName) {
    return { ...base, confidence: "No Match", reason: "No registry, BBB or exchange record found" };
  }
  if (claimed !== "No Match" || recordName) {
    const where = recordLocation ? ` (${recordLocation})` : "";
    return {
      ...base,
      confidence: "Ambiguous",
      reason: recordName
        ? `record "${recordName}"${where} found${sourceUrl ? "" : " outside any registry, exchange or financial-portal page"}, but not tied to this website by domain, registration ID, legal name or name + country + industry`
        : "Only similarly named records found",
    };
  }
  return { ...base, confidence: "No Match", reason: "No registry, BBB or exchange record found" };
}

const EMAIL_RE = /^[^\s@]+@([^\s@]+\.[a-z]{2,})$/i;

function parseEnrichedFields(
  raw: unknown,
  sources: { url: string }[],
  input: VerifyInput,
  domain: string,
  supports: { text: string; urls: string[] }[],
  allowSource: (url: string) => boolean = () => true
): Record<string, EnrichedField> {
  const out: Record<string, EnrichedField> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  const missing = new Set(missingFields(input));
  const websiteFields = input.fields ?? {};
  const byLower = new Map(Object.keys(websiteFields).map((f) => [f.toLowerCase(), f]));
  const ownDomain = registrableDomain(domain);
  for (const [name, item] of Object.entries(raw as Record<string, unknown>)) {
    const field = byLower.get(name.trim().toLowerCase());
    if (!field || !item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const value = typeof o.value === "string" ? o.value.replace(/\s+/g, " ").trim().slice(0, 300) : "";
    if (!value || EMPTY_VALUE_RE.test(value) || /not (found|confirmed|available)/i.test(value)) continue;
    // A field the website filled: the official value only takes priority
    // when it agrees with it (equal or more complete); a conflict keeps the
    // website's value (the mismatch is flagged in the cross-checks).
    const websiteValue = (websiteFields[field] ?? "").trim();
    const mode: EnrichedField["mode"] = missing.has(field) ? "filled" : "official";
    if (mode === "official" && !officialCompatible(field, websiteValue, value)) continue;
    // A location is only upgraded to a street-level address (number or postal code).
    if (LOCATION_FIELD_RE.test(field) && !/\d/.test(value)) continue;
    // An email field only takes an email address.
    if (/e-?mail/i.test(field) && !EMAIL_RE.test(value)) continue;
    const cited = sourceAt(o.source, sources);
    if (!cited) continue; // never guessed: must come from a page the search returned
    // The model's source number first, then any other page Google cites for a
    // sentence stating this value (the model sometimes numbers a secondary
    // site when the same sentence is also cited to the registry).
    const candidates = [
      cited,
      ...supports.flatMap((g) => g.urls).filter((u, i, all) => all.indexOf(u) === i && !sameUrl(u, cited)),
    ];
    const eligible = (sourceUrl: string): boolean => {
      if (!OFFICIAL_SOURCE_RE.test(sourceUrl)) {
        // Tier 2 (financial / corporate portals): only to upgrade a city/country-
        // only Location to a street address, and only when a sentence cited to
        // that page names the company and the address lies in the website's
        // city/country. (Enrichment as a whole already requires an Exact match.)
        if (!TIER2_PORTAL_RE.test(sourceUrl) || !LOCATION_FIELD_RE.test(field) || !isCoarseLocation(websiteValue)) return false;
        if (!officialCompatible(field, websiteValue, value)) return false;
        if (!citedTextNamesCompany(input.companyName, sourceUrl, supports)) return false;
      }
      if (!allowSource(sourceUrl)) return false; // a record not tied to this website
      if (ownDomain && registrableDomain(hostOf(sourceUrl)) === ownDomain) return false; // the website itself
      const email = value.match(EMAIL_RE);
      if (email) {
        // A registry's or directory's own contact address is not the company's.
        const mailDomain = registrableDomain(email[1]);
        if (mailDomain === registrableDomain(hostOf(sourceUrl)) || OFFICIAL_SOURCE_RE.test(`https://${email[1]}/`)) return false;
      }
      return statedInCitedText(value, sourceUrl, supports);
    };
    const sourceUrl = candidates.find(eligible);
    if (!sourceUrl) continue;
    if (mode === "official") {
      // Equal or more complete: the official text wins. Less complete (e.g.
      // "Eratex Djaja Tbk" vs the website's "PT. Eratex Djaja, Tbk."): the
      // website's fuller text stays, confirmed by the official record.
      const isPhone = /phone|tel\b|mobile|fax|whatsapp/i.test(field);
      const size = (v: string) => (isPhone ? v.replace(/\D/g, "").length : wordTokens(v).length);
      out[field] = { value: size(value) >= size(websiteValue) ? value : websiteValue, sourceUrl, mode, websiteValue };
    } else {
      out[field] = { value, sourceUrl, mode };
    }
  }
  return out;
}

/** Tier 2: major financial and corporate portals, used only for a coarse Location on an Exact match. */
const TIER2_PORTAL_RE =
  /^https:\/\/([a-z0-9-]+\.)*(reuters\.com|bloomberg\.com|investing\.com|finance\.yahoo\.com|marketwatch\.com|dnb\.com|kompass\.com)(\/|$)/i;

/** A sentence cited to this page names the company (all core name words). */
function citedTextNamesCompany(name: string, url: string, supports: { text: string; urls: string[] }[]): boolean {
  const core = coreNameTokens(name);
  if (!core.length) return false;
  return supports.some((g) => {
    if (!g.urls.some((u) => sameUrl(u, url))) return false;
    const tokens = coreNameTokens(g.text);
    return core.every((t) => tokens.includes(t));
  });
}

const alnum = (v: string) => v.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, "");
const wordTokens = (v: string) => v.toLowerCase().normalize("NFKD").match(/[\p{L}\p{N}]+/gu) ?? [];

/**
 * Does the official value agree with the website's (same thing, equal or more
 * complete)? Then it may replace it. Otherwise it is a conflict and the
 * website's value stays.
 *  - phone: same digits (last 8);
 *  - email: the same address;
 *  - location: a city/country-only website value whose words all appear in a
 *    street-level official address; or a street address whose numbers all
 *    appear in the official one, with most of its words;
 *  - names: same core name, or the website's core name inside the official one
 *    ("Youngone" -> "Youngone Corporation"; "Outre" vs "Sun Taiyang" conflicts);
 *  - anything else (founded year, ticker...): equal letters and digits.
 */
function officialCompatible(field: string, website: string, official: string): boolean {
  if (!website) return true;
  if (/phone|tel\b|mobile|fax|whatsapp/i.test(field)) {
    const a = website.replace(/\D/g, "");
    const b = official.replace(/\D/g, "");
    return a.length >= 7 && b.length >= 7 && a.slice(-8) === b.slice(-8);
  }
  if (/e-?mail/i.test(field)) return website.toLowerCase() === official.toLowerCase();
  if (LOCATION_FIELD_RE.test(field)) {
    const off = new Set(wordTokens(official));
    const web = wordTokens(website).filter((t) => t.length >= 2);
    if (!web.length || !/\d/.test(official)) return false;
    if (isCoarseLocation(website)) return web.every((t) => off.has(t) || /^(south|north|republic|of|the)$/.test(t));
    const numbers = web.filter((t) => /\d/.test(t));
    const hits = web.filter((t) => off.has(t)).length;
    return numbers.every((n) => off.has(n)) && hits / web.length >= 0.6;
  }
  if (/name|company|brand|legal|entity|business|vendor|supplier/i.test(field)) {
    if (sameCoreName(website, official)) return true;
    const web = coreNameTokens(website);
    const off = coreNameTokens(official);
    return web.length > 0 && web.every((t) => off.includes(t)) && off.length - web.length <= 2;
  }
  return alnum(website) === alnum(official);
}

const sameUrl = (a: string, b: string) => a.replace(/\/+$/, "").toLowerCase() === b.replace(/\/+$/, "").toLowerCase();

/**
 * True when the grounded answer states this value in a sentence that Google
 * cites to sourceUrl. Phones compare digits (at least 7), other values
 * compare letters and digits.
 */
function statedInCitedText(value: string, sourceUrl: string, supports: { text: string; urls: string[] }[]): boolean {
  const cited = supports.filter((g) => g.urls.some((u) => sameUrl(u, sourceUrl))).map((g) => g.text);
  if (!cited.length) return false;
  const digits = value.replace(/\D/g, "");
  const isPhone = /^[+()\d\s.\-\/ext]+$/i.test(value) && digits.length >= 7;
  if (isPhone) return cited.some((t) => t.replace(/\D/g, "").includes(digits.slice(-7)));
  const norm = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}@.]+/gu, " ").trim();
  const v = norm(value);
  if (v.length >= 2 && cited.some((t) => norm(t).includes(v))) return true;
  // Longer values (street addresses) are often re-worded slightly ("Seoul,
  // Republic of Korea"): every number in the value must appear, plus at least
  // 75% of its words.
  const tokens = v.split(" ").filter((t) => t.length >= 2);
  if (tokens.length < 4) return false;
  const numbers = tokens.filter((t) => /\d/.test(t));
  return cited.some((t) => {
    const have = new Set(norm(t).split(" "));
    const hits = tokens.filter((x) => have.has(x)).length;
    return numbers.every((n) => have.has(n)) && hits / tokens.length >= 0.75;
  });
}

// ---------- proof links ----------

const MAX_PROOF_LINKS = 12;
const REDIRECT_TIMEOUT_MS = 3000;

/**
 * Tier 1: any country's government domains (.gov, .gov.xx, .go.xx, .gob.xx,
 * .gouv.xx, .gv.xx, admin.ch), known corporate / financial registries and
 * stock exchanges, OpenCorporates and BBB. Listed first in the proof links.
 */
const OFFICIAL_SOURCE_RE =
  /^https:\/\/([a-z0-9-]+\.)*(gov|gov\.[a-z]{2}|go\.[a-z]{2}|gob\.[a-z]{2}|gouv\.[a-z]{2}|gv\.[a-z]{2}|admin\.ch|europa\.eu|gleif\.org|edinet-fsa\.go\.jp|jpx\.co\.jp|twse\.com\.tw|tpex\.org\.tw|hkex\.com\.hk|hkexnews\.hk|sgx\.com|bursamalaysia\.com|set\.or\.th|pse\.com\.ph|nseindia\.com|bseindia\.com|asx\.com\.au|sse\.com\.cn|szse\.cn|cninfo\.com\.cn|infogreffe\.fr|bundesanzeiger\.de|registradores\.org|cnmv\.es|londonstockexchange\.com|nyse\.com|euronext\.com|tmx\.com|b3\.com\.br|bmv\.com\.mx|opencorporates\.com|bbb\.org|sunbiz\.org|company-information\.service\.gov\.uk|ahu\.go\.id|dart\.fss\.or\.kr|krx\.co\.kr|fss\.or\.kr|ftc\.go\.kr|idx\.co\.id|abr\.business\.gov\.au|acra\.gov\.sg|bizfile\.gov\.sg|ssm\.com\.my|cipc\.co\.za|kvk\.nl|handelsregister\.de|unternehmensregister\.de|gsxt\.gov\.cn|sos\.[a-z]{2}\.gov|sec\.gov)(\/|$)/i;

/** A valid https URL without its #fragment, or "" (http, junk and other schemes are dropped). */
function cleanHttps(raw: string | undefined): string {
  if (!raw) return "";
  try {
    const u = new URL(raw.trim());
    if (u.protocol !== "https:") return "";
    u.hash = "";
    return u.href.replace(/\?$/, "");
  } catch {
    return "";
  }
}

/** Unique URLs in order; "https://x.com/a/" and "https://x.com/a" count as one. */
function dedupeUrls(urls: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of urls) {
    const u = cleanHttps(raw);
    if (!u) continue;
    const key = u.replace(/\/+$/, "").replace(/^https:\/\/www\./i, "https://").toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(u);
  }
  return out;
}

/** Follow one Google grounding redirect (vertexaisearch...grounding-api-redirect/...) to its target. */
const redirectCache = new TtlCache<string>(HOUR_MS, 2000);

async function resolveRedirect(url: string): Promise<string> {
  const hit = redirectCache.get(url);
  if (hit) return hit;
  const target = await resolveRedirectUncached(url);
  if (target !== url) redirectCache.set(url, target);
  return target;
}

async function resolveRedirectUncached(url: string): Promise<string> {
  if (!/^https:\/\/vertexaisearch\.cloud\.google\.com\/grounding-api-redirect\//i.test(url)) return url;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REDIRECT_TIMEOUT_MS);
  try {
    const res = await fetch(url, { method: "HEAD", redirect: "manual", signal: controller.signal });
    const location = res.headers.get("location");
    return location ? new URL(location, url).href : url;
  } catch {
    return url; // still a working https link, just not the final one
  } finally {
    clearTimeout(timer);
  }
}

async function resolveSources(sources: { title: string; url: string }[]): Promise<{ title: string; url: string }[]> {
  const resolved = await Promise.all(sources.map(async (s) => ({ title: s.title, url: cleanHttps(await resolveRedirect(s.url)) })));
  const seen = new Set<string>();
  return resolved.filter((s) => {
    if (!s.url) return false;
    const key = s.url.replace(/\/+$/, "").toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
