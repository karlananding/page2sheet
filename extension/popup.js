"use strict";

const API_BASE = "http://localhost:3457";
const STORAGE_KEY = "page2sheet.config";
// Unsaved review (extraction + edits + legitimacy check). Survives the popup
// closing; cleared only by Reset or a successful save.
const DRAFT_KEY = "page2sheet_active_draft";
const DRAFT_DEBOUNCE_MS = 250;

const PRESETS = [
  {
    id: "vendor",
    name: "Vendor Sourcing",
    fields: ["Company Name", "Core Products", "MOQ / Pricing", "Location", "Contact Email"],
    criteria: "US-based or reliable supplier with clear product specs and reasonable MOQ",
  },
  {
    id: "b2b",
    name: "B2B Lead / Partner",
    fields: ["Company Name", "Service Summary", "Target Market", "Location", "Contact Email"],
    criteria: "Mid-market B2B company with strong operations or distribution fit",
  },
  {
    id: "competitor",
    name: "Competitor Monitor",
    fields: ["Brand Name", "Key Offering", "Pricing / Positioning", "Location", "Differentiator"],
    criteria: "Direct competitor offering overlapping products or faster fulfillment",
  },
];

const FIT_CLASS = { "High Fit": "high", "Medium Fit": "medium", "Low Fit": "low" };

const $ = (id) => document.getElementById(id);
const els = {
  status: $("server-status"),
  viewConfig: $("view-config"),
  viewReview: $("view-review"),
  preset: $("preset"),
  chips: $("chips"),
  addForm: $("add-field-form"),
  newField: $("new-field"),
  criteria: $("criteria"),
  configError: $("config-error"),
  extractBtn: $("extract-btn"),
  loading: $("loading"),
  reviewContent: $("review-content"),
  sourceTitle: $("source-title"),
  sourceUrl: $("source-url"),
  fitBadge: $("fit-badge"),
  fitSelect: $("fit-select"),
  extractedFields: $("extracted-fields"),
  rationale: $("rationale"),
  reviewError: $("review-error"),
  saveSuccess: $("save-success"),
  backBtn: $("back-btn"),
  saveBtn: $("save-btn"),
  verifyBtn: $("verify-btn"),
  verifyHint: $("verify-hint"),
  verifyLoading: $("verify-loading"),
  verifyCard: $("verify-card"),
  verifyBadge: $("verify-badge"),
  verifyCountry: $("verify-country"),
  verifyAge: $("verify-age"),
  verifyUs: $("verify-us"),
  verifyLocal: $("verify-local"),
  verifyFlagsWrap: $("verify-flags-wrap"),
  verifyFlags: $("verify-flags"),
  verifyLinks: $("verify-links"),
  verifySourcesWrap: $("verify-sources-wrap"),
  verifySources: $("verify-sources"),
  verifyEntity: $("verify-entity"),
  verifyGroundingWrap: $("verify-grounding-wrap"),
  verifyGrounding: $("verify-grounding"),
  verifyEnrichedWrap: $("verify-enriched-wrap"),
  verifyError: $("verify-error"),
  draftBanner: $("draft-banner"),
  draftTitle: $("draft-title"),
  draftSub: $("draft-sub"),
  draftExtractBtn: $("draft-extract-btn"),
  draftResetBtn: $("draft-reset-btn"),
};

const LEGITIMACY_CLASS = { Verified: "verified", "Needs Review": "review", "High Risk": "risk" };

/** Active configuration (persisted). */
let state = { presetId: PRESETS[0].id, fields: [...PRESETS[0].fields], criteria: PRESETS[0].criteria };
/** Current review session. */
let review = null; // { url, title, fields: string[], verification: object | null, saved?: boolean }
let requestToken = 0;
let verifyToken = 0;
let isVerifying = false; // legitimacy check running: Save waits for it
let isSaving = false;
const SAVE_LABEL = "Save to Google Sheet";

/**
 * While /api/verify runs, the Save button is disabled and shows a spinner with
 * "Verifying Legitimacy...", so the row can't be saved without the check's
 * result. Left alone while a save is in progress or after a successful save.
 */
function setVerifyingSaveState(on) {
  isVerifying = on;
  const btn = els.saveBtn;
  if (isSaving || (review && review.saved)) return;
  if (on) {
    const spinner = document.createElement("span");
    spinner.className = "spinner btn-spinner";
    spinner.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.textContent = "Verifying Legitimacy...";
    btn.replaceChildren(spinner, label);
    btn.classList.add("is-loading");
    btn.setAttribute("aria-busy", "true");
    btn.disabled = true;
  } else if (btn.classList.contains("is-loading")) {
    btn.classList.remove("is-loading");
    btn.removeAttribute("aria-busy");
    btn.textContent = SAVE_LABEL;
    btn.disabled = !review || els.reviewContent.hidden; // nothing to save yet
  }
}

// ---------- persistence ----------

async function loadState() {
  const data = await chrome.storage.local.get(STORAGE_KEY);
  const saved = data[STORAGE_KEY];
  if (saved && Array.isArray(saved.fields)) {
    state = {
      presetId: PRESETS.some((p) => p.id === saved.presetId) ? saved.presetId : PRESETS[0].id,
      fields: saved.fields.filter((f) => typeof f === "string" && f.trim()),
      criteria: typeof saved.criteria === "string" ? saved.criteria : "",
    };
  }
}

function saveState() {
  return chrome.storage.local.set({ [STORAGE_KEY]: state });
}

// ---------- active draft (survives the popup closing) ----------

let draftTimer = null;

/** Snapshot of the review form as the user sees it now (edits included). */
function buildDraft() {
  const extractedFields = {};
  const sourceUrls = {};
  const originalValues = {};
  els.extractedFields.querySelectorAll("input[data-field]").forEach((input) => {
    extractedFields[input.dataset.field] = input.value;
    sourceUrls[input.dataset.field] = input.dataset.sourceUrl || "";
    originalValues[input.dataset.field] = input.dataset.originalValue || "";
  });
  return {
    sourcePageUrl: review.url,
    pageTitle: review.title,
    fields: [...review.fields],
    extractedFields,
    sourceUrls,
    originalValues,
    fitRating: els.fitSelect.value,
    rationale: els.rationale.value,
    legitimacyResult: review.verification || null,
    identifiers: review.identifiers || [],
    savedAt: new Date().toISOString(),
  };
}

/** Write the draft now. No-op while nothing is extracted or after a save. */
async function saveDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  if (!review || review.saved || !review.url || els.reviewContent.hidden) return;
  try {
    await chrome.storage.local.set({ [DRAFT_KEY]: buildDraft() });
  } catch (err) {
    console.warn("Page2Sheet: could not save draft", err);
  }
}

function scheduleDraftSave() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, DRAFT_DEBOUNCE_MS);
}

async function clearDraft() {
  clearTimeout(draftTimer);
  draftTimer = null;
  try {
    await chrome.storage.local.remove(DRAFT_KEY);
  } catch (err) {
    console.warn("Page2Sheet: could not clear draft", err);
  }
}

async function loadDraft() {
  try {
    const data = await chrome.storage.local.get(DRAFT_KEY);
    const d = data[DRAFT_KEY];
    if (!d || typeof d !== "object" || !d.sourcePageUrl || !d.extractedFields) return null;
    if (!Array.isArray(d.fields) || !d.fields.length) d.fields = Object.keys(d.extractedFields);
    return d;
  } catch {
    return null;
  }
}

/** URL of the tab the popup was opened on ("" if Chrome doesn't say). */
async function activeTabUrl() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return (tab && tab.url) || "";
  } catch {
    return "";
  }
}

const sameUrl = (a, b) => {
  try {
    const x = new URL(a);
    const y = new URL(b);
    const strip = (p) => p.replace(/\/+$/, "") || "/";
    return x.origin === y.origin && strip(x.pathname) === strip(y.pathname) && x.search === y.search;
  } catch {
    return false;
  }
};

const hostOf = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return u;
  }
};

function savedAgo(iso) {
  const ms = Date.now() - Date.parse(iso);
  if (!Number.isFinite(ms) || ms < 0) return "";
  const min = Math.round(ms / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  const h = Math.round(min / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(iso).toLocaleDateString();
}

function hideDraftBanner() {
  els.draftBanner.hidden = true;
  els.draftBanner.classList.remove("other-tab");
  els.draftExtractBtn.hidden = true;
}

/** Rebuild the review screen from a stored draft: no page capture, no Gemini call. */
async function restoreDraft(draft) {
  review = {
    fields: draft.fields,
    url: draft.sourcePageUrl,
    title: draft.pageTitle || "",
    verification: draft.legitimacyResult || null,
    identifiers: Array.isArray(draft.identifiers) ? draft.identifiers : [],
  };
  const extracted = {};
  for (const f of draft.fields) {
    const value = draft.extractedFields[f] ?? "Not listed";
    const original = (draft.originalValues || {})[f];
    extracted[f] = { value, original: original ?? value, sourceUrl: (draft.sourceUrls || {})[f] || "" };
  }
  resetVerification();
  showView("review");
  els.saveBtn.textContent = "Save to Google Sheet";
  showError(els.reviewError, "");
  els.saveSuccess.hidden = true;
  renderReview(
    { url: draft.sourcePageUrl, title: draft.pageTitle },
    { extracted, fitRating: draft.fitRating || "Low Fit", rationale: draft.rationale || "" }
  );
  if (review.verification) {
    restoreEnrichedMarks(review.verification);
    renderVerification(review.verification);
    els.verifyHint.hidden = true;
    els.verifyBtn.hidden = false;
  } else {
    onVerify(); // the popup closed before the automatic check finished
  }

  // Banner: where the draft is from, and whether this popup is on another tab.
  const host = hostOf(draft.sourcePageUrl);
  const when = savedAgo(draft.savedAt);
  const current = await activeTabUrl();
  const otherTab = !!current && !sameUrl(current, draft.sourcePageUrl);
  els.draftTitle.textContent = `Restored draft from ${host}`;
  els.draftSub.textContent = otherTab
    ? `Unsaved. You're now on ${hostOf(current)}: finish and save this draft, or extract the current tab.`
    : `Unsaved${when ? ` · last edited ${when}` : ""}`;
  els.draftBanner.classList.toggle("other-tab", otherTab);
  // Offer extracting the current tab when it differs (or when Chrome hides its URL).
  els.draftExtractBtn.hidden = !(otherTab || !current);
  els.draftBanner.hidden = false;
}

// ---------- config view ----------

function renderPresets() {
  els.preset.innerHTML = "";
  for (const p of PRESETS) {
    const opt = document.createElement("option");
    opt.value = p.id;
    opt.textContent = p.name;
    els.preset.appendChild(opt);
  }
  els.preset.value = state.presetId;
}

function renderChips() {
  els.chips.innerHTML = "";
  if (state.fields.length === 0) {
    const empty = document.createElement("span");
    empty.className = "chips-empty";
    empty.textContent = "No fields yet. Add at least one below.";
    els.chips.appendChild(empty);
  }
  state.fields.forEach((field, i) => {
    const chip = document.createElement("span");
    chip.className = "chip";
    const label = document.createElement("span");
    label.textContent = field;
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "×";
    remove.title = `Remove ${field}`;
    remove.setAttribute("aria-label", `Remove ${field}`);
    remove.addEventListener("click", () => {
      state.fields.splice(i, 1);
      renderChips();
      saveState();
    });
    chip.append(label, remove);
    els.chips.appendChild(chip);
  });
}

function renderConfig() {
  renderPresets();
  renderChips();
  els.criteria.value = state.criteria;
}

function showError(el, message) {
  el.textContent = message;
  el.hidden = !message;
}

// ---------- server status ----------

async function checkServer() {
  const label = els.status.querySelector(".label");
  try {
    const res = await fetch(`${API_BASE}/health`, { cache: "no-store" });
    if (!res.ok) throw new Error();
    els.status.className = "server-status ok";
    label.textContent = "API connected";
  } catch {
    els.status.className = "server-status down";
    label.textContent = "API offline";
  }
}

// ---------- page capture ----------

async function capturePage(request) {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || tab.id == null) throw new Error("No active tab found.");
  if (!/^https?:/i.test(tab.url || "")) {
    throw new Error("Open a regular web page (http/https) to extract from it.");
  }
  // Tell the content script what the user is looking for, so it can pick
  // relevant subpages (e.g. a wholesale page when the rubric asks about MOQ).
  // Both scripts run in the extension's isolated world and share `window`.
  await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    func: (fields, criteria) => {
      window.__page2sheetRequest = { fields, criteria };
    },
    args: [request.fields, request.criteria],
  });
  const [injection] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    files: ["content.js"],
  });
  const result = injection && injection.result;
  if (!result || !result.pageText) throw new Error("Couldn't read any visible text on this page.");
  return result;
}

async function postJson(path, body) {
  let res;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch {
    throw new Error("Can't reach the Page2Sheet API. Start it with `npm run dev` in server/.");
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status})`);
  return data;
}

// ---------- review view ----------

function showView(name) {
  els.viewConfig.hidden = name !== "config";
  els.viewReview.hidden = name !== "review";
}

function setFitBadge(rating) {
  const cls = FIT_CLASS[rating] || "low";
  els.fitBadge.className = `badge ${cls}`;
  els.fitBadge.textContent = rating;
  els.fitSelect.value = rating;
}

// ---------- scroll-to-text source links ----------

const FRAGMENT_EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+[.][A-Z]{2,24}/i;
const FRAGMENT_MAX_CHARS = 45;
const FRAGMENT_MAX_WORDS = 5;

/**
 * A short, single-line piece of the value that is likely to appear verbatim
 * on the page: the email itself, or the first line / first clause (before a
 * comma) cut to ~5 words and ~45 chars. Text fragments can't match across
 * block elements, so "6600 Chase Oaks Blvd #100, Plano, TX" -> "6600 Chase Oaks Blvd #100".
 */
function fragmentSnippet(fieldValue) {
  const v = String(fieldValue || "").replace(/\s+/g, " ").trim();
  if (!v || /^(not listed|unknown|contact form only)$/i.test(v) || /^multiple locations/i.test(v)) return "";
  const email = v.match(FRAGMENT_EMAIL_RE);
  if (email) return email[0];
  // Phone: pages often omit the country code ("+1 972-461-0888" shown as "972-461-0888").
  if (/^\+?[\d\s().-]{7,}$/.test(v)) return v.replace(/^\+\d{1,3}[\s.-]+/, "").slice(0, FRAGMENT_MAX_CHARS);

  let line = String(fieldValue).split(/\r?\n| \| |; /)[0].replace(/\s+/g, " ").trim();
  const clause = line.split(",")[0].trim();
  if (clause.length >= 6) line = clause;
  line = line.replace(/\s*\([^)]*\)/g, " ").replace(/\s+/g, " ").trim(); // "(HQ)", "(est.)"

  let out = "";
  for (const word of line.split(" ").slice(0, FRAGMENT_MAX_WORDS)) {
    const next = out ? `${out} ${word}` : word;
    if (next.length > FRAGMENT_MAX_CHARS) break;
    out = next;
  }
  if (!out) out = line.slice(0, FRAGMENT_MAX_CHARS);
  // No punctuation at the edges ("Ltd.", "Inc.," or quotes rarely match the page exactly).
  out = out.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");
  return out.length >= 3 ? out : "";
}

/**
 * baseUrl (hash removed) + Chrome's Scroll-to-Text Fragment for the value, so
 * the page opens scrolled to the value with it highlighted. Falls back to the
 * clean URL when the value can't be anchored. Only used for the popup link;
 * the sheet keeps the clean URL.
 */
function buildHighlightedSourceUrl(baseUrl, fieldValue) {
  const clean = String(baseUrl || "").split("#")[0];
  if (!clean) return "";
  const snippet = fragmentSnippet(fieldValue);
  if (!snippet) return clean;
  // "-", "&" and "," have meaning inside a text directive: always percent-encode them.
  const encoded = encodeURIComponent(snippet).replace(/-/g, "%2D");
  return `${clean}#:~:text=${encoded}`;
}

/** "↗ Source" pill that opens the page a value was found on (path shown when it's a subpage). */
function sourceLink(url, pageUrl, fieldValue) {
  if (!url || !(url.startsWith("https://") || url.startsWith("http://"))) return null;
  const a = document.createElement("a");
  a.className = "source-link";
  a.href = buildHighlightedSourceUrl(url, fieldValue);
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.title = `Open the page this value came from:\n${url}`;
  a.textContent = "↗ Source";
  try {
    const u = new URL(url);
    const p = new URL(pageUrl);
    const strip = (s) => s.replace(/\/+$/, "") || "/";
    if (u.origin !== p.origin || strip(u.pathname) !== strip(p.pathname)) {
      const span = document.createElement("span");
      span.className = "source-path";
      span.textContent = u.origin === p.origin ? strip(u.pathname) : u.hostname;
      a.appendChild(span);
    }
  } catch {
    /* plain link */
  }
  return a;
}

function renderReview(page, result) {
  els.sourceTitle.textContent = page.title || "(untitled page)";
  els.sourceUrl.textContent = page.url;
  els.sourceUrl.title = page.url;
  setFitBadge(result.fitRating);

  els.extractedFields.innerHTML = "";
  review.fields.forEach((field, i) => {
    const id = `ex-${i}`;
    const label = document.createElement("label");
    label.className = "field-label";
    label.htmlFor = id;
    label.textContent = field;
    // /api/extract returns { value, sourceUrl } per field (plain strings tolerated).
    const item = result.extracted[field];
    const value = item && typeof item === "object" ? item.value : item;
    const sourceUrl = item && typeof item === "object" ? item.sourceUrl || "" : "";
    // The highlight uses the value as extracted (what is on the page), not later edits.
    const originalValue = item && typeof item === "object" && "original" in item ? item.original : value;

    const head = document.createElement("div");
    head.className = "field-head";
    head.appendChild(label);
    const link = sourceLink(sourceUrl, page.url, originalValue);
    if (link) head.appendChild(link);

    const input = document.createElement("input");
    input.id = id;
    input.className = "input";
    input.type = "text";
    input.dataset.field = field;
    input.dataset.sourceUrl = sourceUrl; // clean URL (no text fragment) for the sheet
    input.dataset.originalValue = originalValue ?? "";
    input.value = value ?? "Not listed";
    const markNotListed = () => input.classList.toggle("not-listed", input.value.trim() === "Not listed");
    markNotListed();
    input.addEventListener("input", markNotListed);
    els.extractedFields.append(head, input);
  });

  els.rationale.value = result.rationale || "";
  els.loading.hidden = true;
  els.reviewContent.hidden = false;
  els.saveBtn.disabled = false;
}

async function onExtract() {
  showError(els.configError, "");
  state.criteria = els.criteria.value.trim();
  await saveState();

  if (state.fields.length === 0) {
    showError(els.configError, "Add at least one extraction field.");
    return;
  }

  const token = ++requestToken;
  clearTimeout(draftTimer); // a pending edit save must not write the old review over the new one
  review = { fields: [...state.fields], url: "", title: "", verification: null, identifiers: [] };
  hideDraftBanner();
  resetVerification();
  showView("review");
  els.loading.hidden = false;
  els.reviewContent.hidden = true;
  els.saveBtn.disabled = true;
  els.saveBtn.textContent = "Save to Google Sheet";
  showError(els.reviewError, "");
  els.saveSuccess.hidden = true;

  try {
    const page = await capturePage({ fields: review.fields, criteria: state.criteria });
    review.url = page.url;
    review.title = page.title;
    const result = await postJson("/api/extract", {
      url: page.url,
      title: page.title,
      pageText: page.pageText,
      fields: review.fields,
      criteria: state.criteria,
      sourcePages: page.sourcePages || [page.url],
    });
    if (token !== requestToken) return; // user went back meanwhile
    review.identifiers = Array.isArray(result.identifiers) ? result.identifiers : [];
    renderReview(page, result);
    // Start the legitimacy check first (it locks Save until done and saves its
    // result to the draft), then write the draft: the popup may close any
    // moment now (e.g. a Source link).
    onVerify();
    await saveDraft();
  } catch (err) {
    if (token !== requestToken) return;
    els.loading.hidden = true;
    showError(els.reviewError, err.message || String(err));
  }
}

async function onSave() {
  if (!review || isVerifying || isSaving) return;
  isSaving = true;
  showError(els.reviewError, "");
  els.saveSuccess.hidden = true;

  const extracted = {};
  const sourceUrls = {};
  els.extractedFields.querySelectorAll("input[data-field]").forEach((input) => {
    extracted[input.dataset.field] = input.value.trim();
    if (input.dataset.sourceUrl) sourceUrls[input.dataset.field] = input.dataset.sourceUrl;
  });

  els.saveBtn.disabled = true;
  els.saveBtn.textContent = "Saving…";
  try {
    const data = await postJson("/api/save", {
      url: review.url,
      extracted,
      fitRating: els.fitSelect.value,
      rationale: els.rationale.value.trim(),
      legitimacyStatus: review.verification ? review.verification.legitimacyStatus : "",
      verificationSummary: review.verification ? review.verification.summary : "",
      verificationLinks: proofLinksOf(review.verification),
      sourceUrls,
    });
    els.saveSuccess.textContent = `Saved to Row #${data.rowNumber} ✓`;
    els.saveSuccess.hidden = false;
    els.saveBtn.textContent = "Saved ✓";
    review.saved = true; // later edits no longer recreate the draft
    hideDraftBanner();
    await clearDraft();
  } catch (err) {
    showError(els.reviewError, err.message || String(err));
    els.saveBtn.disabled = false;
    els.saveBtn.textContent = SAVE_LABEL;
  } finally {
    isSaving = false;
  }
}

function onBack() {
  requestToken++;
  clearDraft();
  hideDraftBanner();
  resetVerification();
  review = null;
  els.extractedFields.innerHTML = "";
  els.reviewContent.hidden = true;
  els.loading.hidden = true;
  showError(els.reviewError, "");
  els.saveSuccess.hidden = true;
  showView("config");
}

// ---------- legitimacy & risk check ----------

function resetVerification() {
  verifyToken++;
  if (isVerifying) setVerifyingSaveState(false); // a superseded check must not leave Save stuck
  els.verifyCard.hidden = true;
  els.verifyLoading.hidden = true;
  els.verifyHint.hidden = false;
  els.verifyBtn.disabled = false;
  els.verifyBtn.hidden = true;
  els.verifyBtn.classList.remove("attention");
  showError(els.verifyError, "");
}

/** Official registry / evidence URLs for the sheet: the server's list, or (older drafts) built from the parts. */
function proofLinksOf(v) {
  if (!v) return [];
  const links = v.verificationLinks || {};
  const all = Array.isArray(v.proofLinks) && v.proofLinks.length
    ? v.proofLinks
    : [links.usRegistryUrl, links.localRegistryUrl, links.openCorporatesUrl, links.bbbOrScamSearchUrl, ...(v.sources || []).map((s) => s.url)];
  const seen = new Set();
  return all.filter((u) => typeof u === "string" && u.startsWith("https://") && !seen.has(u) && seen.add(u));
}

// ---------- registry enrichment ----------

const EMPTY_FIELD_RE = /^(|not listed|unknown|n\/a|none|contact form only)$/i;

const LOCATION_FIELD_RE = /location|address|headquarter|\bhq\b/i;

/**
 * May a verified registry value replace this field's current value? Yes when
 * it's empty / Not listed / Contact Form Only, or (Location) only a city or
 * country with no street number or postal code ("Seoul, South Korea") and the
 * verified value is a street-level address. A street address from the website
 * is never replaced (a mismatch is flagged on the card instead).
 */
function isUpgradable(field, current, verified) {
  if (EMPTY_FIELD_RE.test(current)) return true;
  return LOCATION_FIELD_RE.test(field) && !/\d/.test(current) && /\d/.test(verified || "");
}

/** All review inputs as { field name: current value }. */
function currentFields() {
  const out = {};
  els.extractedFields.querySelectorAll("input[data-field]").forEach((input) => {
    out[input.dataset.field] = input.value.trim();
  });
  return out;
}

function fieldInput(field) {
  return [...els.extractedFields.querySelectorAll("input[data-field]")].find((i) => i.dataset.field === field) || null;
}

const hostLabel = (url) => {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
};

/** Tag a field as filled from an official record and point its ↗ Source link there. */
function markEnriched(input, enriched) {
  const head = input.previousElementSibling;
  input.dataset.sourceUrl = enriched.sourceUrl;
  input.dataset.originalValue = enriched.value; // highlight the value as the registry states it
  input.dataset.enriched = enriched.value;
  input.classList.add("enriched");
  input.classList.remove("not-listed");
  if (!head) return;
  head.querySelectorAll(".source-link, .enriched-tag").forEach((n) => n.remove());
  const tag = document.createElement("span");
  tag.className = "enriched-tag";
  tag.textContent = "Verified / Official Record";
  tag.title =
    enriched.mode === "official"
      ? `Official record on ${hostLabel(enriched.sourceUrl)}${
          enriched.websiteValue && enriched.websiteValue !== enriched.value ? ` (website said: ${enriched.websiteValue})` : ""
        }. Check it before saving.`
      : `Not on the website: found on ${hostLabel(enriched.sourceUrl)}. Check it before saving.`;
  head.appendChild(tag);
  const link = sourceLink(enriched.sourceUrl, review.url, enriched.value);
  if (link) head.appendChild(link);
}

function clearEnrichedMark(input) {
  if (!input.dataset.enriched) return;
  delete input.dataset.enriched;
  input.classList.remove("enriched");
  const head = input.previousElementSibling;
  if (head) head.querySelectorAll(".enriched-tag").forEach((n) => n.remove());
}

/**
 * Fill fields the website left empty with values /api/verify found in official
 * records: only while the field still shows an empty value the user hasn't
 * typed over. Returns the fields filled.
 */
function applyEnrichment(v) {
  const filled = [];
  for (const [field, enriched] of Object.entries((v && v.enrichedFields) || {})) {
    const input = fieldInput(field);
    if (!input || !enriched || !enriched.value || !enriched.sourceUrl) continue;
    if (input.dataset.edited === "1") continue; // never over a value the user typed
    if (enriched.mode === "official") {
      // The official record agrees with the website's value (equal or more
      // complete): it takes priority, as long as the field still shows that value.
      if (input.value.trim() !== (enriched.websiteValue || "").trim()) continue;
    } else if (!isUpgradable(field, input.value.trim(), enriched.value)) {
      continue;
    }
    input.value = enriched.value;
    markEnriched(input, enriched);
    filled.push(field);
  }
  return filled;
}

/** After restoring a draft: re-tag fields that still hold their enriched value. */
function restoreEnrichedMarks(v) {
  for (const [field, enriched] of Object.entries((v && v.enrichedFields) || {})) {
    const input = fieldInput(field);
    if (input && enriched && input.value.trim() === enriched.value) markEnriched(input, enriched);
  }
}

/** Editing Company Name or Location after a check: point at the Re-check button. */
function onFieldEdited(e) {
  const input = e.target;
  if (!input || !input.dataset || !input.dataset.field) return;
  input.dataset.edited = "1"; // typed by the user: enrichment never overwrites it
  if (input.dataset.enriched && input.value.trim() !== input.dataset.enriched) clearEnrichedMark(input);
  if (!review || !review.verification) return;
  if (/company|brand|business|vendor|supplier|legal name|location|address|country|city|headquarter/i.test(input.dataset.field)) {
    els.verifyBtn.classList.add("attention");
  }
}

/** Current (possibly user-edited) value of the first field whose name matches. */
function fieldValue(re) {
  for (const input of els.extractedFields.querySelectorAll("input[data-field]")) {
    if (re.test(input.dataset.field)) {
      const v = input.value.trim();
      if (v && !/^(not listed|contact form only)$/i.test(v)) return v;
    }
  }
  return "";
}

function makeLink(label, url) {
  if (!url || !(url.startsWith("https://") || url.startsWith("http://"))) return null;
  const a = document.createElement("a");
  a.href = url;
  a.target = "_blank";
  a.rel = "noopener noreferrer";
  a.textContent = label;
  a.title = url;
  return a;
}

function renderVerification(v) {
  const cls = LEGITIMACY_CLASS[v.legitimacyStatus] || "review";
  els.verifyBadge.className = `badge ${cls}`;
  els.verifyBadge.textContent = v.legitimacyStatus;
  els.verifyCountry.textContent = v.detectedCountry || "";
  els.verifyAge.textContent = v.domainAge || "Unknown";
  els.verifyUs.textContent = v.usRegistryCheck || "Not confirmed";
  els.verifyLocal.textContent = v.localRegistryCheck || "Not confirmed";
  // Whether the registry / BBB / exchange record is proven to be this company.
  const em = v.entityMatch || {};
  const conf = v.entityMatchConfidence || em.confidence || "";
  els.verifyEntity.textContent = conf ? `${conf}${em.reason ? `: ${em.reason}` : ""}` : "Not checked";
  els.verifyEntity.className = conf === "Exact" ? "entity-exact" : conf === "Ambiguous" ? "entity-ambiguous" : "";

  els.verifyFlags.innerHTML = "";
  (v.redFlags || []).forEach((flag) => {
    const li = document.createElement("li");
    li.textContent = flag;
    els.verifyFlags.appendChild(li);
  });
  els.verifyFlagsWrap.hidden = !(v.redFlags && v.redFlags.length);

  const links = v.verificationLinks || {};
  els.verifyLinks.innerHTML = "";
  [
    ["US registry", links.usRegistryUrl],
    ["Local registry", links.localRegistryUrl],
    ["OpenCorporates", links.openCorporatesUrl],
    [/bbb.org/i.test(links.bbbOrScamSearchUrl || "") ? "BBB" : "Scam search", links.bbbOrScamSearchUrl],
  ].forEach(([label, url]) => {
    const a = makeLink(label, url);
    if (a) els.verifyLinks.appendChild(a);
  });

  els.verifySources.innerHTML = "";
  (v.sources || []).slice(0, 6).forEach((src, i) => {
    const a = makeLink(src.title || `source ${i + 1}`, src.url);
    if (!a) return;
    if (els.verifySources.childNodes.length) els.verifySources.append(", ");
    els.verifySources.appendChild(a);
  });
  els.verifySourcesWrap.hidden = !els.verifySources.childNodes.length;

  // Cross-grounding: website values confirmed by / contradicting official records.
  els.verifyGrounding.innerHTML = "";
  (v.groundingNotes || []).forEach((n) => {
    const li = document.createElement("li");
    li.className = n.kind === "mismatch" ? "bad" : "ok";
    const mark = document.createElement("span");
    mark.className = "mark";
    mark.textContent = n.kind === "mismatch" ? "✗" : "✓";
    const text = document.createElement("span");
    text.textContent = n.note;
    li.append(mark, text);
    const a = makeLink(hostLabel(n.sourceUrl), n.sourceUrl);
    if (a) li.appendChild(a);
    els.verifyGrounding.appendChild(li);
  });
  els.verifyGroundingWrap.hidden = !els.verifyGrounding.childNodes.length;

  // Only the fields actually filled (a field the website or the user filled is left alone).
  const enriched = Object.entries(v.enrichedFields || {}).filter(([f]) => {
    const input = fieldInput(f);
    return input && input.dataset.enriched;
  });
  els.verifyEnrichedWrap.textContent = enriched.length
    ? `From official records (check before saving): ${enriched.map(([f, e]) => `${f} (${hostLabel(e.sourceUrl)})`).join(", ")}`
    : "";
  els.verifyEnrichedWrap.hidden = !enriched.length;

  els.verifyCard.hidden = false;
}

async function onVerify() {
  if (!review) return;
  const token = ++verifyToken;
  showError(els.verifyError, "");
  els.verifyCard.hidden = true;
  els.verifyHint.hidden = true;
  els.verifyLoading.hidden = false;
  els.verifyBtn.disabled = true;
  els.verifyBtn.classList.remove("attention");
  setVerifyingSaveState(true);

  let domain = "";
  try {
    domain = new URL(review.url).hostname;
  } catch {
    domain = "";
  }

  try {
    const v = await postJson("/api/verify", {
      companyName: fieldValue(/company|brand|business|vendor|supplier|legal name/i),
      domain,
      location: fieldValue(/location|address|country|city|headquarter/i),
      email: fieldValue(/e-?mail/i),
      pageTitle: review.title || "",
      extractedFields: currentFields(), // cross-checked and gap-filled against official records
      identifiers: review.identifiers || [], // registration IDs / CIN / ticker stated on the site
    });
    if (token !== verifyToken) return;
    review.verification = v;
    applyEnrichment(v);
    renderVerification(v);
    els.verifyBtn.hidden = false;
    saveDraft();
  } catch (err) {
    if (token !== verifyToken) return;
    showError(els.verifyError, err.message || String(err));
    els.verifyBtn.hidden = false; // let the user retry
  } finally {
    if (token === verifyToken) {
      els.verifyLoading.hidden = true;
      els.verifyBtn.disabled = false;
      setVerifyingSaveState(false);
    }
  }
}

// ---------- events ----------

els.extractedFields.addEventListener("input", onFieldEdited);

els.preset.addEventListener("change", () => {
  const preset = PRESETS.find((p) => p.id === els.preset.value) || PRESETS[0];
  state = { presetId: preset.id, fields: [...preset.fields], criteria: preset.criteria };
  renderConfig();
  saveState();
});

els.addForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const value = els.newField.value.trim();
  if (!value) return;
  if (state.fields.some((f) => f.toLowerCase() === value.toLowerCase())) {
    showError(els.configError, `"${value}" is already in the list.`);
    return;
  }
  showError(els.configError, "");
  state.fields.push(value);
  els.newField.value = "";
  renderChips();
  saveState();
});

els.criteria.addEventListener("change", () => {
  state.criteria = els.criteria.value.trim();
  saveState();
});

els.fitSelect.addEventListener("change", () => {
  setFitBadge(els.fitSelect.value);
  scheduleDraftSave();
});
// Edits to any extracted field or the rationale (debounced).
els.extractedFields.addEventListener("input", scheduleDraftSave);
els.extractedFields.addEventListener("change", saveDraft);
els.rationale.addEventListener("input", scheduleDraftSave);
els.rationale.addEventListener("change", saveDraft);
// Clicking a Source link closes the popup when the new tab opens: save first.
els.reviewContent.addEventListener("pointerdown", (e) => {
  if (e.target.closest("a[href]")) saveDraft();
});
// Last chance when the popup is closing (best-effort; storage writes are async).
document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden" && draftTimer) saveDraft();
});
window.addEventListener("pagehide", () => {
  if (draftTimer) saveDraft();
});
els.draftResetBtn.addEventListener("click", onBack);
els.draftExtractBtn.addEventListener("click", onExtract);
els.extractBtn.addEventListener("click", onExtract);
els.saveBtn.addEventListener("click", onSave);
els.verifyBtn.addEventListener("click", onVerify);
els.backBtn.addEventListener("click", onBack);

// ---------- init ----------

(async function init() {
  await loadState();
  renderConfig();
  checkServer();
  const draft = await loadDraft();
  if (draft) await restoreDraft(draft);
})();
