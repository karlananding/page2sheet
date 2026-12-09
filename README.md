# Page2Sheet

A human-in-the-loop Chrome extension plus a local Node.js/TypeScript API. It extracts the fields you choose from any webpage, scores the page against your business rubric with Gemini, lets you check and edit every value, then logs one verified row to Google Sheets.

```
page2sheet/
├── server/      Express + TypeScript API (Gemini + Google Sheets)
└── extension/   Chrome extension (Manifest V3 popup)
```

## How it works

1. **Configure.** Pick a preset (Vendor Sourcing, B2B Lead / Partner, Competitor Monitor), add or remove field chips, and set the evaluation criteria. Your setup is saved in `chrome.storage.local`.
2. **Extract & Evaluate.** The popup injects a content script into the active tab, then calls `POST /api/extract`. The page text (up to 100,000 characters) is built in priority order: a `Detected Links & Contacts` block (every email with a short context label, phone and street address, tagged with the page it came from), the title and meta descriptions, an `Available Site Links` list (up to 30 internal links, including collapsed menus), the footer, then the main content with nav, header, scripts and menus stripped out. When the page lacks an email, phone or street address (or the rubric asks about MOQ, lead time or sourcing), it fetches up to 3 of the site's own pages in parallel (4-second timeout each): the two best of contact, headquarters (a link labeled "HQ" or "Headquarters"), locations/offices/branches/find-us and about pages first, then a privacy/terms page if the address or email is still missing (otherwise the next of those pages), then wholesale/FAQ/shipping pages. Every street address is tagged with the page it came from and the heading above it (for example `[heading: "Headquarters"] [from /locations]`), and a site menu named "Locations" is summarized with its count and any entry marked HQ. For the Location field, an address marked as the HQ wins; with 3 or more locations and no HQ, Location reads `Multiple locations (e.g., Columbus, OH — see Locations page)`. Emails are also found in the raw HTML (hidden inputs, data attributes, inline JSON, HTML/URL-encoded) and in obfuscated text such as `name [at] domain [dot] com`, with tracker and library addresses (Sentry, Wix, example.com, package versions) filtered out. Pages with a web contact form are noted as `[Contact Form detected on <url>]`. If no email turns up on the contact page, privacy, terms, about and careers pages are tried next (their usual URLs are probed when the site does not link them, and one extra page is allowed). Gemini never invents an email: with no email anywhere and a contact form present, Contact Email is `Contact Form Only` and its Source link opens the form page. The server also drops any email that is not literally in the scanned text. Contacts are scanned on full texts before trimming, and long subpages keep both their beginning and their last 4,000 characters. Gemini (JSON mode) returns only facts grounded in that text (`"Not listed"` when a field isn't there), each with the URL of the page it was found on, plus a fit rating and a short rationale. The review screen shows a **↗ Source** link next to each field label (with the subpage path when the value came from another page), so you can open that page and check the value before saving.
3. **Legitimacy check (automatic).** The check starts on its own as soon as extraction finishes (a small spinner on the card), and its result is kept in the draft. A **↻ Re-check** button runs it again, e.g. after you edit Company Name or Location (the button is highlighted then). The API detects the country (and US state) from the extracted location and the domain's TLD, looks up the domain's age over RDAP, then asks Gemini with Google Search grounding to run two tracks: a US check (state Secretary of State records, BBB, US import footprint) and a local-country check (for example AHU in Indonesia, Companies House in the UK, DART in Korea, VIES in the EU, OpenCorporates, and local-language scam reports). The card shows a status badge (Verified, Needs Review or High Risk), domain age, both summaries, red flags,, direct links to the registries and the search sources. Search sources are resolved from Google's redirect links to the real pages; all proof links are deduplicated https URLs, official registries / BBB / OpenCorporates first. "Verified" is only kept when an official registry record backs it up. The check also receives every extracted field. It **cross-checks** Company Name, Location and Contact Email against the official records, listing each ✓ confirmation or ✗ mismatch with its source on the card (mismatches also become red flags; website values are never overwritten). It **fills gaps**: a field still empty, `Not listed`, `Unknown` or `Contact Form Only` that you haven't typed in gets the value an official source states (registry, BBB, OpenCorporates, stock exchange, government site or a known trade directory), tagged **Enriched from registry** with its ↗ Source pointing at that page. An enriched value is only kept when Google's citation data shows the searched answer stating it in a sentence cited to that page; the registry's own help-desk contacts and the company's own site never count. A **Location** holding only a city/country (no street number or postal code, e.g. "Seoul, South Korea") also counts as upgradable to a verified street-level address; a street address from the website is never replaced (a mismatch is flagged instead). Korea's DART (dart.fss.or.kr) and KRX KIND (kind.krx.co.kr) count as official records, and the gate matches English or local-script names (Youngone Corporation / 영원무역; 주식회사, PT, Tbk... ignored). **Entity resolution gate:** a registry / BBB / OpenCorporates / stock exchange record only counts once it is proven to be this website's company: (a) the record page lists the website's domain (checked in Google's citation data), or the website names that entity as its parent / operator; or (b) the same core name (legal suffixes such as PT, Tbk, LLC, Inc. ignored) plus the same country and US state plus a stated industry on both sides. The server re-checks the model's claim and returns `entityMatchConfidence` (`Exact`, `Ambiguous` or `No Match`) with the reason, shown on the card. Fields are enriched, and "Verified" is allowed, only on `Exact`, and only from the matched record or pages that name the website's domain; `Ambiguous` keeps the status at "Needs Review" with the red flag "Similar entity names found in registry without domain/address match — verify manually".
4. **Review & Save.** Your review is kept as a draft in `chrome.storage.local` (`page2sheet_active_draft`) after extraction, after each edit and after a legitimacy check, so closing the popup (for example by clicking a ↗ Source link) loses nothing. Reopening the popup restores it without calling Gemini again, with a "Restored draft from <domain>" banner. If you reopen it on a different tab, you can finish and save the draft or choose **Extract Current Tab Instead**. The draft is cleared only by **Reset** or a successful save. Edit any value, change the fit rating, tweak the rationale, and click **Save to Google Sheet**. The API writes headers if the sheet is empty, aligns to existing headers (adding new columns when needed), and appends the row. You'll see `Saved to Row #X ✓`.

## Prerequisites

- Node.js 18 or newer
- Google Chrome
- A Gemini API key from [Google AI Studio](https://aistudio.google.com/app/apikey)
- A Google Cloud service account with the Google Sheets API enabled

## 1. Google Sheets setup

1. In the [Google Cloud Console](https://console.cloud.google.com/), create (or pick) a project and enable the **Google Sheets API**.
2. Go to **IAM & Admin → Service Accounts**, create a service account, then under **Keys → Add key → Create new key** download a **JSON** key.
3. Save that file as `server/credentials/service-account.json`. It is git-ignored; never commit it.
4. Create a Google Sheet. Copy its ID from the URL: `https://docs.google.com/spreadsheets/d/<THIS_IS_THE_ID>/edit`.
5. **Share the sheet with the service account.** Open the JSON key, copy the `client_email` value (it looks like `name@project.iam.gserviceaccount.com`), click **Share** in the Google Sheet and give that email **Editor** access. Without this step every save fails with a permission error.

## 2. Server setup

```bash
cd server
cp .env.example .env     # on Windows PowerShell: Copy-Item .env.example .env
npm install
```

Fill in `server/.env`:

| Variable | Description |
| --- | --- |
| `PORT` | API port. Default `3457`. If you change it, also update `API_BASE` in `extension/popup.js` and `host_permissions` in `extension/manifest.json`. |
| `GEMINI_API_KEY` | Your Gemini API key. |
| `GOOGLE_SHEET_ID` | The sheet ID from step 1.4. |
| `GOOGLE_SHEET_TAB` | Tab name to write to. Default `Sheet1`. |
| `GOOGLE_APPLICATION_CREDENTIALS` | Path to the service account JSON, relative to `server/`. Default `./credentials/service-account.json`. |
| `GEMINI_VERIFY_MODEL` | Optional. Model for `/api/verify` (needs Google Search grounding). Default `gemini-3.5-flash-lite`. |
| `DEBUG_EXTRACT` | Set to `true` to log each `/api/verify` raw reply and each `/api/extract` payload (first 3,000 chars) and Gemini's raw JSON to the server console. Default `false`. |

Run it:

```bash
npm run dev        # watch mode with tsx
# or
npm run build && npm start
```

Check it's up: open <http://localhost:3457/health>. You should see `{"status":"ok","service":"Page2Sheet API"}`.

Other scripts: `npm run typecheck` (no emit) and `npm run build` (compiles to `dist/`).

## 3. Load the Chrome extension

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and select the `extension/` folder.
4. Pin **Page2Sheet** from the puzzle-piece menu.
5. Open any regular web page, click the icon, and press **Extract & Evaluate Page**.

The header dot shows whether the local API is reachable (green means connected).

## API reference

### `GET /health`
```json
{ "status": "ok", "service": "Page2Sheet API" }
```

### `POST /api/extract`
Request:
```json
{
  "url": "https://example.com",
  "title": "Example Co",
  "pageText": "visible page text...",
  "fields": ["Company Name", "Location"],
  "criteria": "US-based supplier with reasonable MOQ",
  "sourcePages": ["https://example.com/", "https://example.com/contact"]
}
```
`sourcePages` (optional) lists the pages whose text is in `pageText`, current page first; each field's `sourceUrl` is always one of them. `pageText` is trimmed to 100,000 characters before it goes to the model. The JSON body limit is 1 MB.

Response:
```json
{
  "extracted": {
    "Company Name": { "value": "Example Co", "sourceUrl": "https://example.com/" },
    "Contact Email": { "value": "sales@example.com", "sourceUrl": "https://example.com/contact" },
    "Location": { "value": "Not listed", "sourceUrl": "" }
  },
  "fitRating": "Medium Fit",
  "rationale": "Clear product specs are listed, but no US location or MOQ is stated."
}
```

### `POST /api/verify`
Request (`companyName` or `domain` is required):
```json
{ "companyName": "Example Co", "domain": "example.com", "location": "Newark, NJ", "email": "sales@example.com" }
```
Response:
```json
{
  "legitimacyStatus": "Verified | Needs Review | High Risk",
  "detectedCountry": "United States (New Jersey)",
  "domainAge": "12.4 years (registered 2014-07-01)",
  "usRegistryCheck": "...",
  "localRegistryCheck": "N/A (US-based)",
  "redFlags": [],
  "verificationLinks": { "usRegistryUrl": "...", "localRegistryUrl": "", "openCorporatesUrl": "...", "bbbOrScamSearchUrl": "..." },
  "sources": [{ "title": "...", "url": "..." }],
  "proofLinks": ["https://...", "..."],  // deduplicated https evidence URLs -> Verification Links column
  "summary": "one-line text that goes into the Verification Summary column"
}
```
When the location and TLD don't reveal a country (a `.com` with no address), the country Gemini finds in its search is used instead.

### `POST /api/save`
Request:
```json
{
  "url": "https://example.com",
  "extracted": { "Company Name": "Example Co", "Location": "Not listed" },
  "fitRating": "Medium Fit",
  "rationale": "...",
  "legitimacyStatus": "Needs Review",
  "verificationSummary": "United States (New Jersey) | Domain age: ... | US: ... | Local: ... | Red flags: ...",
  "sourceUrls": { "Company Name": "https://example.com/" }
}
```
`legitimacyStatus`, `verificationSummary` and `verificationLinks` (array of https URLs, written one per line) are optional (left blank when no check ran). A field saved as `Contact Form Only` is written to the sheet as the contact form URL instead (its `sourceUrls` entry, or `url` as fallback, without any `#` fragment), so the cell is a clickable link; the popup still shows `Contact Form Only`. `sourceUrls` (optional, field -> page URL) fills the **Field Source URLs** column with one line per page, e.g. `https://example.com/contact: Contact Email, Phone`. `extracted` may also be sent as the `{ value, sourceUrl }` objects returned by `/api/extract`. Columns are ordered `Evaluated Date, ...fields, Fit Rating, Rationale, Legitimacy Status, Verification Summary, Verification Links, Field Source URLs, Source URL`. Header matching is case-insensitive.

Response:
```json
{ "success": true, "rowNumber": 5 }
```

## Troubleshooting

- **"API offline" in the popup:** start the server with `npm run dev` in `server/`.
- **`GEMINI_API_KEY is not set`:** fill in `server/.env` and restart the server.
- **Google Sheets 403 / permission error:** share the sheet with the service account's `client_email` as Editor.
- **"Unable to parse range":** `GOOGLE_SHEET_TAB` must exactly match the tab name at the bottom of the sheet.
- **Can't extract on a page:** Chrome blocks scripts on `chrome://` pages and the Chrome Web Store. Use a normal http(s) page.

## Security notes

- `.env` and `server/credentials/*.json` are git-ignored. Keep your keys out of version control.
- The API only accepts browser requests from `chrome-extension://` and `localhost` origins.


### Sitemap discovery

Besides the links on the current page, the content script reads the site's `/sitemap.xml` (or the `Sitemap:` lines of `/robots.txt`; from a sitemap index, the 2 most relevant child sitemaps; 3 s timeout each). Listed pages the current page doesn't link to, such as `/news/connect-with-us/`, join the subpage candidates when they look like contact, headquarters, about, privacy, legal or careers pages (keywords include connect-with-us, connect, reach-us, get-in-touch, office, headquarters, corporate). Pages linked from the current page still win a tie.

### Performance notes

- **Server caches (in memory, per process):** RDAP domain age and Google grounding redirect targets for 1 hour per domain/URL; whole legitimacy-check results for 1 hour per exact input (same domain, company, location, email, page title and fields), so a reopened page or an unedited Re-check returns instantly while any edit runs a fresh check; the sheet's header row for 10 minutes, so a save is a single `values.append` call (the header is re-read when a new column is needed or after any failed save). Restarting the server clears all caches.
- **Prefetch:** `/api/extract` starts the domain-age lookup while Gemini extracts, so the automatic check finds it ready.
- **Structured output:** both Gemini steps use `responseSchema`; the verification prompt no longer spells out the JSON format.
- **Smaller payloads:** linked pages drop header/menu/footer lines already sent (lines with digits, `@` or address/phone words are always kept); sitemap requests are cancelled when no subpages are needed.

### Pipeline order and official-record priority

1. **Sitemap first:** every extraction reads the sitemap (and `robots.txt`) in parallel with the page's own links, so deep pages such as `/news/connect-with-us/` or `/corporate-contact/` are candidates from the start. Footer contact lines are always kept.
2. **Official records:** the legitimacy check returns the official record's value for any field it states. On an `Exact` entity match, a value that agrees with the website's (same phone digits, same email, a street address containing the website's city/country or street numbers, the same core company name, an equal year or ticker) takes priority and is tagged **Verified / Official Record** with its ↗ Source on the registry page; when the official text is less complete than the website's (e.g. "Eratex Djaja Tbk" vs "PT. Eratex Djaja, Tbk."), the website's fuller text stays, confirmed. A conflicting value never replaces the website's: it shows as a ✗ cross-check and red flag. Empty, "Not listed", "Contact Form Only" and city/country-only values are filled as before. A value you typed is never replaced.
3. **Website gap-fill:** everything official records don't hold (MOQ, products, B2B fit, the contact-form URL when no official email exists...) comes from the website and its sitemap-discovered subpages.

### Any-country verification and source tiers

- **Jurisdiction:** taken from the Location (any country's name, a known city, or a US state), then the website phone's international code (+82, +62, +49, +81...), the domain's ccTLD (any country; generic ones like .io, .ai, .co are ignored), then country names elsewhere on the page. Countries without a built-in registry entry get a generic one.
- **Registry discovery:** the check asks Gemini to work out the country's own government corporate registry, financial-regulator filing portal, national stock exchange and the native-language terms for "registered office / headquarters address" and "corporate registration" (e.g. 본사 소재지 / DART / KRX, alamat kantor pusat / AHU / IDX, 本社所在地 / 法人番号 / EDINET, Sitz / Handelsregister, siège social / Infogreffe), and to search in both English and the local language. Non-Latin addresses are written romanized, keeping street numbers, building names and postal codes.
- **Tier 1 (any field, Exact match only):** government domains of any country (`.gov`, `.gov.xx`, `.go.xx`, `.gob.xx`, `.gouv.xx`, `.gv.xx`, `admin.ch`), known registries and exchanges (state SOS, DART/KRX, AHU/IDX, Companies House, NTA/EDINET/JPX, MOEA/TWSE, HKEX, SGX, GLEIF...), OpenCorporates and BBB.
- **Tier 2 (Location only, Exact match only):** Reuters, Bloomberg, Investing.com, Yahoo Finance, MarketWatch, D&B and Kompass may upgrade a city/country-only Location to a street address when a sentence Google cites to that page names the company and the address lies in the website's city/country. Other directories no longer fill fields.
- A value is accepted from any page Google cites for the sentence that states it, not only the source number the model picked; it must still pass the tier, entity-tie and "stated in cited text" checks.

### Footer offices and group email domains

- **Office blocks:** an office heading on its own line ("Registered Office Details", "Corporate Office", "Head Office", "Headquarters", "Kantor Pusat"...) followed by the address over several lines is captured as one address entry with that heading, up to the line ending in a postal code. Company-name and CIN/VAT/tax-number lines are skipped. A long footer keeps its beginning and its end.
- **Head office first:** when the page lists both a Registered Office (legal seat) and a Corporate / Head Office, Location gets the Corporate / Head Office; the server enforces this after the model.
- **Group email domains:** an address on a parent or group domain (e.g. `@welspun.com` on welspunliving.com) counts as the company's own. Company-secretary, investor-relations and corporate-communications addresses rank below a general inquiry address but always above "Contact Form Only".
- **Email source:** a chosen email's ↗ Source is set to the page it was detected on.

### Calibrated legitimacy status

- **Exact identity** (any one): the website's domain on a record page; a registration ID / CIN / ticker the website states (sent by `/api/extract` as `identifiers`) found in text cited to a registry, exchange, BBB, major financial portal or registry-data mirror (Zauba, Tofler, North Data...), or in that page's URL; the website's full legal entity name on a cited record; the record's entity named on the website as its operator; core name + same country + industry with no other same-name entity in that country; or an established domain (5+ years) with a street address on the site, search sources found and no negative findings.
- **Verified** = Exact identity and no serious negative finding (scam/fraud, dissolved/revoked, sanctions...); warnings about third parties impersonating the company don't count. "High Risk" from the research stands. Minor notes (a BBB complaint, several offices, a brand vs legal-name difference) no longer block Verified.
- **Needs Review / Ambiguous** is kept for a record in another country, other same-name entities in the same country, or nothing tying a record or the domain to the company.
- Registry mirrors and quote portals help prove identity only; they never fill field values.
