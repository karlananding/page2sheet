// Injected on demand into the active tab. The value of the last expression
// (a Promise here) is awaited by chrome.scripting.executeScript and returned
// to the popup. The popup may first set window.__page2sheetRequest =
// { fields, criteria } so subpage selection can follow what the user asks for.
//
// pageText (max 100,000 chars) is built in priority order:
//   1. Detected Links & Contacts: every email (with a short context label),
//      phone and street address found on this page AND on fetched subpages,
//      each tagged with its source, e.g. [from /privacy-policy].
//   2. Page metadata (title, site name, meta / og descriptions)
//   3. Available Site Links: up to 30 internal links (nav, footer, main,
//      including collapsed dropdown menus)
//   4. Footer text, including Shopify footer groups
//   5. Main content: a clone of <body> with nav/header/footer/scripts removed
//   4b. Locations Menu: the cities/offices listed under a "Locations" menu
//   6. Linked pages: same-origin subpages, fetched in hops (max 6 in total,
//      3.5 s timeout each). Hop 1: up to 3 pages chosen by topic tier (below).
//      Hops 2-3 run only while no contact email has been found: the 2 best
//      contact-looking links on the pages of the previous hop, scored by URL
//      path, link text, the heading before the link and the sentence around
//      it (About Us -> "Corporate Contact: Please Click Here to email us" ->
//      /corporate-contact/). The search stops as soon as an email turns up.
//      - Tier 1: contact / headquarters (a link labeled "HQ") / locations,
//        offices, branches, find-us / about, our-story, who-we-are
//      - Tier 2: privacy / terms / legal / imprint (address and CS email
//        fallback; fetched when tier 1 is missing or did not supply them)
//      - Tier 3: wholesale / b2b / bulk / faq / shipping / custom /
//        capabilities (when the fields or rubric ask about MOQ, lead time,
//        sourcing...)
//      Long subpages keep their intro AND their last 4,000 chars, where
//      "Contact us" sections of legal pages usually are.
// Contacts are scanned on full texts BEFORE anything is truncated.
(async () => {
  const MAX_CHARS = 100000; // matches the server's limit for the model
  const MAX_CONTACTS_CHARS = 5000;
  const MAX_CONTEXT_CHARS = 120; // surrounding text kept next to each detected email
  const MAX_META_CHARS = 1500;
  const MAX_SITE_LINKS = 30;
  const MAX_FOOTER_CHARS = 5000;
  const MAX_SUBPAGES = 3; // hop 1
  const MAX_TOTAL_SUBPAGES = 6; // hard cap across all hops
  const MAX_HOPS = 3;
  const MAX_LINKS_PER_HOP = 2; // hops 2 and 3
  const MAX_SUBPAGE_CHARS = 20000; // per fetched subpage
  const SUBPAGE_TAIL_CHARS = 4000; // always kept from the end of a long subpage
  const FETCH_TIMEOUT_MS = 3500;
  const MAX_EMAILS = 20;
  const MAX_PHONES = 10;
  const MAX_ADDRESSES = 12;
  const MAX_LOCATIONS_MENU_CHARS = 1500;
  // Usual URLs tried when the site doesn't link these pages.
  const FALLBACK_PROBE_PATHS = [
    { path: "/privacy-policy", kind: "privacy" },
    { path: "/privacy", kind: "privacy" },
    { path: "/terms", kind: "legal" },
    { path: "/terms-and-conditions", kind: "legal" },
    { path: "/about", kind: "about" },
    { path: "/about-us", kind: "about" },
    { path: "/careers", kind: "careers" },
  ];

  // ---------- request (fields / criteria from the popup) ----------

  const request = (typeof window !== "undefined" && window.__page2sheetRequest) || {};
  try {
    delete window.__page2sheetRequest;
  } catch (e) {
    /* ignore */
  }
  const requestText = [
    ...(Array.isArray(request.fields) ? request.fields : []),
    typeof request.criteria === "string" ? request.criteria : "",
  ].join(" ");

  // ---------- selectors & patterns ----------

  // Page-level footers. Shopify themes often put the copyright / legal name in
  // a <footer-group> or "footer-group" section that sits outside <footer>.
  const FOOTER_SELECTOR = [
    "footer",
    "[role='contentinfo']",
    "footer-group",
    ".shopify-section-group-footer-group",
  ].join(",");

  const NAV_SELECTOR = "header, nav, [role='navigation'], [role='menu'], [role='menubar']";

  // Removed before reading the main text.
  const NOISE_SELECTOR = [
    "nav",
    "header",
    FOOTER_SELECTOR, // sent separately in its own section
    "script",
    "style",
    "noscript",
    "template",
    "iframe",
    "object",
    "embed",
    "svg",
    "canvas",
    "video",
    "audio",
    "img",
    "picture",
    "[role='navigation']",
    "[role='menu']",
    "[role='menubar']",
    "[aria-hidden='true']",
    "select", // e.g. 250 country names in a contact form
    "datalist",
  ].join(",");

  // Never part of any text.
  const CODE_SELECTOR =
    "script, style, noscript, template, svg, iframe, object, embed, canvas, select, datalist";

  const BLOCK_SELECTOR =
    "p, div, li, tr, td, th, h1, h2, h3, h4, h5, h6, section, article, aside, blockquote, dt, dd, address, footer, header, main, nav, ul, ol, table, form";

  const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,24}/gi;
  // Common false positives: asset names like logo@2x.png, and placeholder addresses.
  const IGNORE_EMAIL_RE =
    /\.(png|jpe?g|gif|svg|webp|avif|ico|css|js)$|^(you|your|name|user|email|example)@|@(example|domain|email|sentry[^.]*)\.(com|org|net|io)$/i;
  // Phone numbers in plain text are only taken when labeled, to avoid SKUs etc.
  const LABELED_PHONE_RE =
    /\b(?:tel|telephone|phone|call(?: us)?|ph|mobile|fax|toll[- ]free|hotline)\.?\s*[:\-]?\s*(\+?[\d(][\d\s().-]{6,}\d)/gi;
  // US-style street address: "123 Main St, Suite 4, Columbus, OH 43215".
  // Scanned on text where line breaks became ", " so multi-line addresses match.
  const STREET_ADDRESS_RE =
    /\b\d{1,6}[A-Za-z]?\s+(?:[A-Za-z0-9.'#-]+\s+){0,5}?(?:Street|St|Avenue|Ave|Road|Rd|Boulevard|Blvd|Drive|Dr|Lane|Ln|Way|Court|Ct|Parkway|Pkwy|Highway|Hwy|Place|Pl|Plaza|Circle|Cir|Terrace|Ter|Square|Sq|Trail|Trl|Route|Rte|Pike|Turnpike|Broadway)\b\.?[ ,]+[^|]{0,80}?\b[A-Z]{2}\s+\d{5}(?:-\d{4})?\b/g;
  // Street-name-first formats on one line, e.g. Indonesian "Jl. Kepu Selatan No.66, ... 10460".
  const STREET_PREFIX_ADDRESS_RE = /\b(?:Jl|Jln|Jalan)\.?\s+[^\n]{5,150}?\d[^\n]{0,120}/g;
  // Any script: a line explicitly labeled as an address.
  const LABELED_ADDRESS_RE =
    /\b(mailing address|address|headquarters|head office|corporate office|main office|registered office|office|alamat|kantor pusat)\s*[:\-]\s*([^\n]{8,160})/gi;
  // Marks a headquarters (vs a branch) in a label, heading or link text.
  const HQ_RE = /\bHQ\b|head ?quarters?|head office|corporate office|main office|kantor pusat/i;

  // value -> { source, context? } ("" source means this page)
  const emails = new Map();
  const phones = new Map();
  const addresses = new Map();

  // ---------- text helpers ----------

  const NBSP_RE = new RegExp(String.fromCharCode(160), "g");
  const cleanText = (t) =>
    String(t || "")
      .replace(NBSP_RE, " ")
      .replace(/[ \t\f\v\r]+/g, " ")
      .replace(/ *\n */g, "\n")
      .replace(/\n{3,}/g, "\n\n")
      .trim();

  function dropDanglingSurrogate(s) {
    const last = s.charCodeAt(s.length - 1);
    return last >= 0xd800 && last <= 0xdbff ? s.slice(0, -1) : s;
  }

  /** Cut at a word/line boundary near max. */
  function clip(t, max) {
    if (max <= 0) return "";
    if (t.length <= max) return t;
    let cut = t.slice(0, max);
    const boundary = Math.max(cut.lastIndexOf("\n"), cut.lastIndexOf(" "));
    if (boundary > max * 0.8) cut = cut.slice(0, boundary);
    return dropDanglingSurrogate(cut).trimEnd();
  }

  /** Keep the start AND the last `tail` chars of a long text. */
  function headTail(t, max, tail) {
    if (t.length <= max) return t;
    const marker = "\n[... middle of page omitted ...]\n";
    const tailSize = Math.min(tail, Math.floor(max / 2));
    let end = t.slice(t.length - tailSize);
    const firstBreak = end.search(/[\n ]/);
    if (firstBreak > 0 && firstBreak < 200) end = end.slice(firstBreak + 1);
    const headSize = max - marker.length - end.length;
    return clip(t, headSize) + marker + end.trimStart();
  }

  function safeDecode(s) {
    try {
      return decodeURIComponent(s);
    } catch (e) {
      return s;
    }
  }

  /** Keep only outermost matches (drop elements nested inside another match). */
  function outermost(elements, selector) {
    return elements.filter((el) => !el.parentElement || !el.parentElement.closest(selector));
  }

  const textOf = (el) => (el ? el.innerText || el.textContent || "" : "");

  // ---------- email context ----------
  // Each email keeps up to ~120 chars of surrounding text (section heading,
  // its own label, nearby description) so the model can tell "upload@"
  // (Upload file) from "custom@" (Order custom) or "cs@" (Customer service).
  // Every context has a quality: 3 = from the email's own element and
  // specific, 2 = from plain text and specific, 1 = generic ("Email us"),
  // 0 = none. When an email shows up again, the better context wins.

  const GENERIC_LABEL_RE =
    /^(e-?mail( us| address)?|mail( us)?|send( us)?( an)? e-?mail|kirim e-?mail|click here|here|contact|write to us|e-?mail protected)$/i;

  /** Remove emails, mailto: and edge punctuation; cap at `max` chars. */
  function cleanLabel(text, max = MAX_CONTEXT_CHARS) {
    let t = String(text || "")
      .replace(EMAIL_RE, " ")
      .replace(/mailto:\S*/gi, " ")
      .replace(/\[?\s*e-?mail\s+protected\s*\]?/gi, " ") // Cloudflare placeholder text
      .replace(/<[a-z!\/][^>]*(>|$)/gi, " ") // HTML that leaked into text (noscript images)
      .replace(/\s+/g, " ")
      // Trim bullets, dashes, colons etc. at either end (any script's letters survive).
      .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}.!?)']+$/gu, "")
      .replace(/"/g, "'")
      .trim();
    if (!/\p{L}{2,}/u.test(t)) return "";
    // A neighbouring phone line ("Tel: 201-460-7260") is not a label for an email.
    const digits = (t.match(/\d/g) || []).length;
    if (digits >= 7 && digits / t.length > 0.35) return "";
    return capText(t, max);
  }

  function capText(t, max) {
    if (t.length <= max) return t;
    const cut = t.slice(0, max);
    const sp = cut.lastIndexOf(" ");
    return dropDanglingSurrogate(sp > max * 0.5 ? cut.slice(0, sp) : cut).trim() + "...";
  }

  const isGeneric = (label) => !label || GENERIC_LABEL_RE.test(label);

  /** Most specific label among candidates (non-generic first). */
  function bestLabel(candidates, max) {
    let fallback = "";
    for (const c of candidates) {
      const label = cleanLabel(c, max);
      if (!label) continue;
      if (!isGeneric(label)) return label;
      fallback ||= label;
    }
    return fallback;
  }

  function normalizeEmail(raw) {
    return String(raw || "").trim().replace(/^mailto:/i, "").toLowerCase();
  }

  /** True if text mentions an email other than `email` (it belongs to that one instead). */
  function mentionsOtherEmail(text, email) {
    const found = String(text || "").match(EMAIL_RE) || [];
    return found.some((m) => normalizeEmail(m) !== email);
  }

  const HEADING_SELECTOR =
    "h1, h2, h3, h4, h5, h6, [role='heading'], legend, dt, strong, b, [class*='title' i], [class*='heading' i]";

  /** Short heading of the section that holds `el` (e.g. "Hubungi Kami"). */
  function sectionHeading(section, item) {
    // The heading is often a sibling of the list (<h3>Hubungi Kami</h3><ul>...),
    // so look in the section and up to two levels above it. The closest
    // heading before the item wins.
    for (let box = section, i = 0; box && i < 3; box = box.parentElement, i++) {
      if (textOf(box).length > 3000) break;
      let found = "";
      for (const h of box.querySelectorAll(HEADING_SELECTOR)) {
        if (item.contains(h) || h.contains(item)) continue;
        // Only headings that come before the item.
        if (!(h.compareDocumentPosition(item) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
        const t = cleanLabel(textOf(h), 60);
        if (t && !isGeneric(t)) found = t;
      }
      if (found) return found;
    }
    // Fallback: a short first line of the section ("Contact Us").
    const firstLine = cleanText(textOf(section)).split("\n")[0] || "";
    const t = firstLine.length <= 40 ? cleanLabel(firstLine, 40) : "";
    return t && !isGeneric(t) ? t : "";
  }

  /**
   * Context for an email found on an element (mailto link, button...):
   * "<section heading> > <own label> - <item description>". An attribute that
   * itself contains the email (title="Careers: jobs@x.com") is the most
   * explicit label. Text that names a different email belongs to that email.
   */
  function contextForElement(el, email) {
    const own = [el.getAttribute("aria-label"), el.getAttribute("title")];
    const ownLabel = bestLabel(
      [...own.filter((v) => v && v.toLowerCase().includes(email)), textOf(el), ...own],
      MAX_CONTEXT_CHARS
    );

    // The email's "item": the largest ancestor (<= 300 chars) about this email only.
    let item = el;
    let section = null;
    for (let node = el.parentElement, i = 0; node && node !== el.ownerDocument.body && i < 6; node = node.parentElement, i++) {
      const t = textOf(node);
      if (mentionsOtherEmail(t, email) || t.length > 300) {
        section = node;
        break;
      }
      item = node;
    }
    if (!section && item.parentElement) section = item.parentElement;

    const itemText = item === el ? "" : cleanLabel(textOf(item), MAX_CONTEXT_CHARS);
    const heading = section ? sectionHeading(section, item) : "";

    const parts = [];
    if (heading) parts.push(heading);
    const body = [];
    if (ownLabel) body.push(ownLabel);
    if (itemText && !itemText.toLowerCase().includes(ownLabel.toLowerCase())) body.push(itemText);
    else if (itemText && itemText.length > ownLabel.length) body.splice(0, 1, itemText);
    if (body.length) parts.push(body.join(" - "));
    const text = capText(parts.join(" > "), MAX_CONTEXT_CHARS);
    const specific = !isGeneric(ownLabel) || (itemText && !isGeneric(itemText));
    return { text, quality: !text ? 0 : specific ? 3 : heading ? 2 : 1 };
  }

  /**
   * Context for an email in plain text: ~70 chars before and ~50 after,
   * never crossing into another email's text. Lines become " / ".
   */
  function contextFromText(text, email) {
    const flat = cleanText(text).replace(/\n+/g, " / ");
    const at = flat.toLowerCase().indexOf(email);
    if (at < 0) return { text: "", quality: 0 };
    let before = flat.slice(0, at);
    let after = flat.slice(at + email.length);

    // Stop at the previous / next other email.
    let lastEnd = -1;
    for (const m of before.matchAll(EMAIL_RE)) lastEnd = m.index + m[0].length;
    if (lastEnd >= 0) before = before.slice(lastEnd);
    const next = after.search(EMAIL_RE);
    if (next >= 0) after = after.slice(0, next);

    before = before.slice(-70);
    const sp = before.indexOf(" ");
    if (before.length === 70 && sp > 0 && sp < 20) before = before.slice(sp + 1);
    after = capText(after.trim(), 50).replace(/\.\.\.$/, "");

    const strip = (s) =>
      s
        .replace(/\[?\s*e-?mail\s+protected\s*\]?/gi, " ")
        .replace(/\s+/g, " ")
        .replace(/^[\s/|:,;-]+|[\s/|,;-]+$/g, "")
        .replace(/"/g, "'")
        .trim();
    const b = strip(before);
    const a = strip(after);
    const label = cleanLabel(`${b} ${a}`, MAX_CONTEXT_CHARS);
    if (!label) return { text: "", quality: 0 };
    const out = capText(`${b ? `${b} ` : ""}<email>${a ? ` ${a}` : ""}`, MAX_CONTEXT_CHARS + 10);
    return { text: out, quality: isGeneric(label) ? 1 : 2 };
  }

  // ---------- email relevance (for a stable, meaningful list order) ----------

  const STRONG_LOCAL_RE =
    /^(sales|info|contact|contacts|cs|custom|customer|customers|customerservice|customer[._-]?service|customer[._-]?care|order|orders|wholesale|inquiry|inquiries|enquiry|enquiries|hello)$/i;
  const MEDIUM_LOCAL_RE =
    /^(support|help|care|business|partner|partners|partnership|marketing|office|admin|mail|ecommerce|shop|store)$/i;
  const OPERATIONAL_LOCAL_RE =
    /^(upload|uploads|file|files|artwork|art|design|noreply|no[._-]?reply|donotreply|do[._-]?not[._-]?reply|billing|invoice|invoices|accounting|accounts|finance|payment|payments|hr|jobs|job|career|careers|recruit|recruitment|privacy|legal|abuse|webmaster|postmaster|press|media|unsubscribe)$/i;
  const GOOD_CONTEXT_RE =
    /customer|service|order|pesan|pemesanan|sales|penjualan|inquir|enquir|hubungi|contact|kontak|general|wholesale|grosir|custom|business|partnership|kerja ?sama/i;
  const BAD_CONTEXT_RE =
    /upload|unggah|kirim file|artwork|career|karir|lowongan|\bjobs?\b|billing|invoice|tagihan|privacy|unsubscribe|no-?reply/i;
  const BRANCH_CONTEXT_RE = /\bbranch|cabang|outlet|showroom|\bstore\b|\btoko\b/i;

  function emailRelevance(email, entry) {
    const local = email.split("@")[0];
    const ctx = entry.context || "";
    let score = 0;
    if (STRONG_LOCAL_RE.test(local)) score += 30;
    else if (MEDIUM_LOCAL_RE.test(local)) score += 15;
    if (OPERATIONAL_LOCAL_RE.test(local)) score -= 40;
    if (GOOD_CONTEXT_RE.test(ctx)) score += 15;
    if (BAD_CONTEXT_RE.test(ctx)) score -= 20;
    if (BRANCH_CONTEXT_RE.test(ctx)) score -= 10;
    if (!entry.source || /contact/i.test(entry.source)) score += 2;
    return score;
  }

  // ---------- contact collection ----------

  /** context: {text, quality} or a function(email) -> {text, quality}. */
  function addEmail(raw, source, context) {
    if (!raw) return;
    const e = normalizeEmail(raw);
    if (!e || e.length > 100 || IGNORE_EMAIL_RE.test(e) || isJunkEmail(e)) return;
    const ctx = (typeof context === "function" ? context(e) : context) || { text: "", quality: 0 };
    const existing = emails.get(e);
    if (existing) {
      // Same email seen again: keep the first source, but the most descriptive context.
      const better =
        ctx.quality > existing.quality ||
        (ctx.quality === existing.quality && ctx.quality > 0 && ctx.text.length > existing.context.length);
      if (better) {
        existing.context = ctx.text;
        existing.quality = ctx.quality;
      }
      return;
    }
    if (emails.size < MAX_EMAILS) {
      emails.set(e, { source, context: ctx.text, quality: ctx.quality });
    }
  }

  /** Emails in a string; context is {text, quality} or a function of the email. */
  function addEmailsFromText(text, source, context) {
    if (!text) return;
    const matches = String(text).match(EMAIL_RE);
    if (!matches) return;
    for (const m of matches) addEmail(m, source, context);
  }

  // ---------- deep email scan (raw HTML, obfuscated text) ----------

  // Emails that belong to tools, trackers, CDNs or placeholders, not the company.
  const TECH_EMAIL_DOMAIN_RE =
    /@(?:[a-z0-9-]+\.)*(?:sentry\.io|sentry-next\.wixpress\.com|wixpress\.com|wix\.com|example\.(?:com|org|net)|schema\.org|w3\.org|domain\.com|email\.com|mail\.com|yourdomain\.com|yoursite\.com|yourcompany\.com|company\.com|test\.com|sentry\.[a-z]+|cloudflare\.com|gstatic\.com|googleapis\.com|jsdelivr\.net|unpkg\.com|godaddy\.com|squarespace\.com|shopify\.com|wordpress\.(?:com|org)|wpengine\.com|gravatar\.com|github\.com|npmjs\.com)$/i;

  function isJunkEmail(e) {
    const [local, domain] = e.split("@");
    if (!local || !domain) return true;
    if (TECH_EMAIL_DOMAIN_RE.test(e)) return true;
    if (/^[0-9a-f]{16,}$/i.test(local)) return true; // tracker / DSN hashes
    if (!/[a-z]/i.test(domain.split(".")[0])) return true; // "lib@5.3.min.js"-style package versions
    if (/^(user|username|name|your\.?name|first\.?last|firstname\.?lastname|john\.?doe|jane\.?doe|test|xxx|someone)@/i.test(e)) return true;
    return false;
  }

  // Registrable part of a host: "www.busanagroup.com" -> "busanagroup.com", "x.co.id" -> "x.co.id".
  function baseDomain(host) {
    const parts = String(host || "").toLowerCase().replace(/^www\./, "").split(".");
    if (parts.length <= 2) return parts.join(".");
    const sld = parts[parts.length - 2];
    const twoLevel = parts[parts.length - 1].length === 2 && /^(co|com|net|org|ac|go|or|gov|edu|biz|web|my|ne)$/.test(sld);
    return parts.slice(twoLevel ? -3 : -2).join(".");
  }
  const SITE_DOMAIN = baseDomain(location.hostname);
  /**
   * The site's own domain, or a parent / group domain whose name is part of
   * the site's or contains it (welspun.com on welspunliving.com,
   * busanagroup.com on busana.co.id).
   */
  function relatedDomain(host) {
    const d = baseDomain(host || "");
    if (!d) return false;
    if (d === SITE_DOMAIN) return true;
    const a = d.split(".")[0];
    const b = SITE_DOMAIN.split(".")[0];
    return a.length >= 4 && b.length >= 4 && (b.startsWith(a) || a.startsWith(b));
  }

  const HIDDEN_CONTEXT = { text: "not visible on the page; found in the page source", quality: 0 };
  // Raw-HTML spots where an address is meant as a contact, whatever its domain.
  const CONTACT_SLOT_RE =
    /(?:mailto:|["']?e-?mail(?:address)?["']?\s*[:=]\s*["']?|value\s*=\s*["']|data-[\w-]*mail[\w-]*\s*=\s*["']|content\s*=\s*["'])$/i;

  /**
   * Emails in the raw HTML (attributes, hidden inputs, inline JSON / scripts),
   * after undoing simple encodings (&#64;, %40, @). An address on another
   * domain is kept only when it sits in a contact slot (mailto:, "email": "...",
   * value="...", data-*mail*), so script/library junk stays out.
   */
  function scanRawHtml(html, source) {
    if (!html) return;
    const decoded = String(html)
      .slice(0, 3000000)
      .replace(/&#0*64;|&#x0*40;|&commat;/gi, "@")
      .replace(/&#0*46;|&#x0*2e;|&period;/gi, ".")
      .replace(/\\u0040/gi, "@")
      .replace(/\\u002e/gi, ".")
      .replace(/([A-Z0-9._-])%40([A-Z0-9-])/gi, "$1@$2");
    for (const m of decoded.matchAll(EMAIL_RE)) {
      const e = normalizeEmail(m[0]);
      if (!e || emails.has(e)) continue;
      const before = decoded.slice(Math.max(0, m.index - 40), m.index);
      const sameSite = relatedDomain(e.split("@")[1]);
      if (sameSite || CONTACT_SLOT_RE.test(before)) addEmail(e, source, HIDDEN_CONTEXT);
    }
    scanObfuscated(decoded.replace(/<[^>]+>/g, " "), source);
  }

  // "name [at] domain [dot] com", "name(at)domain.com", "name @ domain.com",
  // "name at domain dot com" (plain "at" only together with a spelled-out "dot").
  const OBF_AT = "(?:\\s*(?:\\[\\s*at\\s*\\]|\\(\\s*at\\s*\\)|\\{\\s*at\\s*\\}|<\\s*at\\s*>|\\[@\\])\\s*|\\s+@\\s+)";
  const OBF_DOT = "(?:\\s*(?:\\.|\\[\\s*dot\\s*\\]|\\(\\s*dot\\s*\\)|\\{\\s*dot\\s*\\})\\s*|\\s+dot\\s+)";
  const OBF_RE = new RegExp(`\\b([a-z0-9._%+-]{1,64})${OBF_AT}([a-z0-9-]+(?:${OBF_DOT}[a-z0-9-]+)+)`, "gi");
  const OBF_SPELLED_RE = new RegExp(
    `\\b([a-z0-9._%+-]{1,64})\\s+at\\s+([a-z0-9-]+(?:\\s*(?:\\[\\s*dot\\s*\\]|\\(\\s*dot\\s*\\)|\\s+dot\\s+)\\s*[a-z0-9-]+)+)`,
    "gi"
  );

  function scanObfuscated(text, source) {
    if (!text) return;
    for (const re of [OBF_RE, OBF_SPELLED_RE]) {
      for (const m of String(text).matchAll(re)) {
        const domain = m[2].replace(/\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\)|\{\s*dot\s*\}|\s+dot\s+)\s*/gi, ".").replace(/\s+/g, "");
        if (!/\.[a-z]{2,24}$/i.test(domain)) continue;
        const e = `${m[1]}@${domain}`;
        if (emails.has(normalizeEmail(e))) continue;
        addEmail(e, source, { text: `written as '${cleanLabel(m[0], 60)}'`, quality: 1 });
      }
    }
  }

  // ---------- contact form detection ----------

  const FORM_EMBED_RE = /hsforms|hubspot|typeform|jotform|formstack|wufoo|google\.com\/forms|forms\.gle|cognitoforms|formsite|tally\.so|paperform|123formbuilder/i;

  /** True when root holds an interactive contact form (not search / newsletter-only). */
  function hasContactForm(root) {
    try {
      for (const form of root.querySelectorAll("form")) {
        if (form.closest("[role='search']") || form.getAttribute("role") === "search") continue;
        const fields = [...form.querySelectorAll("input, textarea, select")].filter(
          (f) => !/^(hidden|submit|button|image|reset|search|checkbox|radio)$/i.test(f.type || "")
        );
        const hay = (f) =>
          `${f.name || ""} ${f.id || ""} ${f.getAttribute("placeholder") || ""} ${f.getAttribute("aria-label") || ""} ${f.type || ""}`;
        const hasMessage = !!form.querySelector("textarea");
        const hasEmail = fields.some((f) => /e-?mail/i.test(hay(f)));
        const hasName = fields.some((f) => /name|nama|company|perusahaan|phone|tel|subject|subjek/i.test(hay(f)));
        const hasSubmit = !!form.querySelector("button, input[type='submit'], input[type='button'], [role='button']");
        if (hasSubmit && (hasMessage || (hasEmail && hasName && fields.length >= 3))) return true;
      }
      // Embedded form services (iframe, or the script that renders the form).
      for (const el of root.querySelectorAll("iframe[src], script[src]")) {
        if (FORM_EMBED_RE.test(el.getAttribute("src") || "")) return true;
      }
      if (root.querySelector(".wpcf7, .wpforms-container, .gform_wrapper, .hs-form, .elementor-form, .nf-form-cont, [class*='contact-form' i]")) {
        return true;
      }
    } catch (e) {
      /* ignore */
    }
    return false;
  }

  // Pages with a contact form: [{ url, path }]
  const contactForms = [];
  function noteContactForm(root, url) {
    if (!hasContactForm(root)) return;
    const path = normPath(new URL(url).pathname);
    if (!contactForms.some((f) => f.path === path)) contactForms.push({ url: url.split("#")[0], path });
  }

  // ---------- multi-line addresses ----------

  /**
   * A street line is often followed by its district / city / postal code on
   * the next one or two lines ("Jalan Prof. Dr. Satrio Kav. 18," / "Kuningan,
   * Setiabudi," / "Jakarta 12940, Indonesia"). Append those lines when one of
   * them carries a postal code and none looks like a heading, phone or email.
   */
  function withContinuation(text, index, value) {
    const rest = text.slice(index + value.length).split("\n");
    const sameLineTail = rest.shift() || "";
    if (sameLineTail.trim().replace(/^[,.\s]+/, "")) return value; // the line continues: keep the match
    // Fetched pages put blank lines between blocks: skip them.
    const lines = rest.map((l) => l.trim()).filter(Boolean).slice(0, 2);
    for (let j = 0; j < lines.length; j++) {
      const l = lines[j];
      if (!l || l.length > 80 || /@|https?:|\b(phone|tel|telp|fax|email|e-mail|whatsapp|hp)\b/i.test(l)) return value;
      if (!/,|\d/.test(l)) return value; // a bare word line is the next heading ("Ungaran")
      if (/\b\d{5}\b/.test(l)) return `${value}, ${lines.slice(0, j + 1).join(", ")}`;
    }
    return value;
  }

  function addPhone(raw, source) {
    if (!raw) return;
    const cleaned = safeDecode(String(raw))
      .replace(/^tel:/i, "")
      .split(/[;,?]/)[0] // drop extensions/params like ;ext=12 or ?call
      .replace(/[^\d+()\-.\s]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    const digits = cleaned.replace(/\D/g, "");
    if (digits.length < 7 || digits.length > 15) return;
    const known = [...phones.keys()].some((p) => p.replace(/\D/g, "") === digits);
    if (!known && phones.size < MAX_PHONES) phones.set(cleaned, { source });
  }

  // "6600 Chase Oaks Blvd, Ste 100" and "6600 Chase Oaks Blvd #100" are one address.
  const addressKey = (v) =>
    v
      .toLowerCase()
      .replace(/\b(suite|ste|unit|apt|no|room|rm|floor|fl)\b\.?/g, "")
      .replace(/[^a-z0-9]/g, "");

  /** label: heading/label of the address on its page ("Headquarters", "Austin Office"). */
  function addAddress(raw, source, label) {
    const value = String(raw || "")
      .replace(/\s*,\s*(,\s*)+/g, ", ")
      .replace(/\s+/g, " ")
      .replace(/^[\s,;:-]+|[\s,;:-]+$/g, "")
      .trim();
    if (value.length < 8 || value.length > 160 || !/\d/.test(value)) return;
    const key = addressKey(value);
    const isHq = HQ_RE.test(`${label || ""} ${source || ""}`);
    for (const [k, entry] of addresses) {
      const kk = addressKey(k);
      if (!(kk.includes(key) || key.includes(kk))) continue;
      // Same address seen again: an HQ label, or any label, beats none.
      const wasHq = HQ_RE.test(`${entry.label || ""} ${entry.source || ""}`);
      if ((isHq && !wasHq) || (label && !entry.label && isHq === wasHq)) {
        addresses.set(k, { source, label: label || entry.label });
      }
      return;
    }
    if (addresses.size < MAX_ADDRESSES) addresses.set(value, { source, label: label || "" });
  }

  const ADDRESS_GENERIC_LINE_RE =
    /^(address|addresses|our address|mailing address|location|locations|contact|contact us|contact info(rmation)?|get in touch|visit us|find us|directions|get directions|map|view map|schedule a call|call us|phone|tel|email|e-mail|hours|office hours|alamat)$/i;

  /**
   * Heading/label of an address in plain text: the nearest short line just
   * above it (up to 3 lines up). A line naming an HQ wins over a closer line.
   */
  function addressLabel(text, value) {
    const firstLine = value.split(",")[0].trim();
    if (firstLine.length < 5) return "";
    const pos = text.indexOf(firstLine);
    if (pos < 0) return "";
    const before = text.slice(Math.max(0, pos - 600), pos).split("\n");
    // The address may start mid-line ("Headquarters 123 Main St"): keep that prefix too.
    const sameLine = before.pop().trim();
    const lines = before.map((l) => l.trim()).filter(Boolean).slice(-3).reverse();
    const candidates = [sameLine, ...lines]
      .map((l) => cleanLabel(l, 70))
      .filter(
        (l) =>
          l &&
          l.length >= 2 &&
          !ADDRESS_GENERIC_LINE_RE.test(l.replace(/[:.]$/, "")) &&
          !/\b[A-Z]{2}\s+\d{5}\b/.test(l) && // another address
          (l.match(/\d/g) || []).length <= 4
      );
    return candidates.find((l) => HQ_RE.test(l)) || candidates[0] || "";
  }

  /** Plain-text scan: emails (with context), labeled phones, street addresses. */
  function scanContactText(text, source) {
    if (!text) return;
    addEmailsFromText(text, source, (email) => contextFromText(text, email));
    scanObfuscated(text, source);
    for (const m of String(text).matchAll(LABELED_PHONE_RE)) addPhone(m[1], source);
    const flat = String(text).replace(/\s*\n\s*/g, ", ");
    const t = String(text);
    for (const m of t.matchAll(LABELED_ADDRESS_RE)) {
      // Only keep labeled lines that look like an address (have a number).
      // Scanned first so an explicit "Headquarters:" label is kept.
      const label = /^(mailing address|address|alamat)$/i.test(m[1]) ? addressLabel(t, m[2]) : m[1];
      if (/\d/.test(m[2]) && !EMAIL_RE.test(m[2])) addAddress(m[2], source, label);
      EMAIL_RE.lastIndex = 0;
    }
    for (const m of flat.matchAll(STREET_ADDRESS_RE)) addAddress(m[0], source, addressLabel(t, m[0]));
    for (const m of t.matchAll(STREET_PREFIX_ADDRESS_RE)) {
      addAddress(withContinuation(t, m.index, m[0]), source, addressLabel(t, m[0]));
    }
    scanOfficeBlocks(t, source);
  }

  // An office heading on its own line, followed by the address on the next
  // lines (common in footers, any country):
  //   Corporate Office Details / Welspun Living Limited / 6th Floor, Kamala City, / ... / Mumbai - 400013
  const OFFICE_HEADING_RE =
    /^(?:our\s+)?(?:(?:registered|regd\.?|corporate|head|main|principal|global|group|administrative)\s+office|head ?quarters?|hq|registered address|office address|kantor pusat|alamat kantor(?: pusat)?)(?:\s+(?:details|address|location))?(?:\s*[&/,]\s*[\w .]{1,24})?\s*:?$/i;
  // A line that ends the address: it ends with a postal code (optionally followed by a country).
  const POSTAL_END_RE = /(?:\b\d{3}\s?\d{3}|\b\d{5}(?:-\d{4})?|\b\d{4}|\b[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2})\.?(?:\s*,?\s*[A-Za-z][A-Za-z .()]{1,30})?\.?$/;
  const ENTITY_LINE_RE = /\b(limited|ltd|llc|inc|corp(?:oration)?|pvt|gmbh|co\.|company|tbk|plc|s\.a\.|b\.v\.)\.?\s*$|^pt\.?\s/i;
  const REG_NUMBER_LINE_RE = /^(cin|gst(?:in)?|pan|tax id|vat(?: no)?|npwp|nib|reg(?:istration)?\.? no|company no|ein|abn|uen)\b/i;

  function scanOfficeBlocks(text, source) {
    const lines = String(text || "").split("\n").map((l) => l.trim());
    for (let i = 0; i < lines.length; i++) {
      const heading = lines[i];
      if (!heading || heading.length > 60 || !OFFICE_HEADING_RE.test(heading)) continue;
      const parts = [];
      let blanks = 0;
      for (let j = i + 1; j < lines.length && j <= i + 12; j++) {
        const l = lines[j];
        if (!l) {
          if (parts.length && ++blanks >= 2) break;
          continue;
        }
        if (OFFICE_HEADING_RE.test(l) || l.includes("@") || /^(?:tel|phone|fax|e-?mail|mobile)\b/i.test(l) || /^\+?[\d\s()./-]{7,}$/.test(l)) break;
        if (REG_NUMBER_LINE_RE.test(l)) continue; // CIN / VAT / tax numbers: not part of the address
        if (!parts.length && ENTITY_LINE_RE.test(l) && !/\d/.test(l)) continue; // the company name above the address
        parts.push(l.replace(/[,;]\s*$/, ""));
        blanks = 0; // only two blank lines in a row end the block
        if (POSTAL_END_RE.test(l) || parts.length >= 6) break;
      }
      const value = parts.join(", ");
      if (parts.length && /\d/.test(value)) addAddress(value, source, heading.replace(/\s*:$/, ""));
    }
  }

  // Cloudflare "email protection": <a data-cfemail="hex"> or href="/cdn-cgi/l/email-protection#hex"
  function decodeCfEmail(hex) {
    try {
      const key = parseInt(hex.slice(0, 2), 16);
      let out = "";
      for (let i = 2; i < hex.length; i += 2) {
        out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
      }
      return out;
    } catch (e) {
      return "";
    }
  }

  /** Scan links and attributes under root (a Document or Element). */
  function scanContactLinks(root, source) {
    try {
      for (const a of root.querySelectorAll("a[href]")) {
        const href = (a.getAttribute("href") || "").trim();
        const lower = href.toLowerCase();
        const linkContext = (email) => contextForElement(a, email);

        if (lower.startsWith("mailto:")) {
          // mailto:a@x.com,b@x.com?subject=...
          safeDecode(href.slice(7).split("?")[0])
            .split(/[,;]/)
            .forEach((part) => addEmailsFromText(part, source, linkContext));
        } else if (lower.startsWith("tel:") || lower.startsWith("callto:")) {
          addPhone(href.replace(/^callto:/i, "tel:"), source);
        } else if (lower.includes("/cdn-cgi/l/email-protection#")) {
          const cf = normalizeEmail(decodeCfEmail(href.split("#")[1] || ""));
          addEmail(cf, source, linkContext(cf));
        } else if (href.includes("@")) {
          addEmailsFromText(safeDecode(href), source, linkContext);
        }

        for (const attr of ["aria-label", "title", "data-email"]) {
          const v = a.getAttribute(attr);
          if (v && v.includes("@")) addEmailsFromText(v, source, linkContext);
        }
      }

      for (const el of root.querySelectorAll("[data-cfemail]")) {
        const cf = normalizeEmail(decodeCfEmail(el.getAttribute("data-cfemail") || ""));
        addEmail(cf, source, contextForElement(el, cf));
      }

      // Buttons and other elements sometimes carry the address only in aria-label/title.
      for (const el of root.querySelectorAll("[aria-label*='@'], [title*='@']")) {
        const elContext = (email) => contextForElement(el, email);
        addEmailsFromText(el.getAttribute("aria-label"), source, elContext);
        addEmailsFromText(el.getAttribute("title"), source, elContext);
      }
    } catch (e) {
      /* never block extraction on contact scanning */
    }
  }

  // ---------- this page: contacts (full text, before any truncation) ----------

  let visibleText = "";
  try {
    visibleText = cleanText((document.body && document.body.innerText) || "");
  } catch (e) {
    visibleText = "";
  }
  scanContactLinks(document, "");
  scanContactText(visibleText, "");

  // ---------- this page: metadata ----------

  function metaContent(selector) {
    const el = document.querySelector(selector);
    return cleanText(el && el.getAttribute("content"));
  }

  const metaLines = [];
  const pageTitle = cleanText(document.title);
  const siteName = metaContent("meta[property='og:site_name']");
  const metaDesc = metaContent("meta[name='description' i]");
  const ogDesc = metaContent("meta[property='og:description']");
  if (pageTitle) metaLines.push(`Page Title: ${pageTitle}`);
  if (siteName && siteName !== pageTitle) metaLines.push(`Site Name: ${siteName}`);
  if (metaDesc) metaLines.push(`Meta Description: ${metaDesc}`);
  if (ogDesc && ogDesc !== metaDesc && ogDesc !== siteName && ogDesc !== pageTitle) {
    metaLines.push(`OG Description: ${ogDesc}`);
  }
  const metaBlock = metaLines.length ? clip(metaLines.join("\n"), MAX_META_CHARS) : "";

  // ---------- this page: footer ----------

  let footerText = "";
  try {
    const footers = outermost([...document.querySelectorAll(FOOTER_SELECTOR)], FOOTER_SELECTOR);
    // Footers inside an <article> belong to a post, not the site.
    const pageFooters = footers.filter((el) => !el.closest("article"));
    const chosen = pageFooters.length ? pageFooters : footers;
    footerText = cleanText(chosen.map((el) => el.innerText || el.textContent || "").join("\n\n"));
  } catch (e) {
    footerText = "";
  }
  // A long footer keeps its beginning and its end: registered / corporate
  // office addresses and legal lines usually sit at the bottom.
  if (footerText.length > MAX_FOOTER_CHARS) footerText = headTail(footerText, MAX_FOOTER_CHARS, Math.floor(MAX_FOOTER_CHARS / 2));

  // ---------- this page: main content ----------

  function readMainText() {
    if (!document.body) return "";
    const clone = document.body.cloneNode(true);
    clone.querySelectorAll(NOISE_SELECTOR).forEach((el) => el.remove());

    // innerText only respects CSS (line breaks, display:none menus) on rendered
    // nodes, so mount the cleaned clone off-screen for one synchronous read.
    const host = document.createElement("div");
    host.setAttribute("aria-hidden", "true");
    host.style.cssText =
      "position:absolute!important;left:-100000px!important;top:0!important;" +
      "width:" + Math.max(document.documentElement.clientWidth, 1024) + "px!important;" +
      "pointer-events:none!important;contain:layout style paint;";
    try {
      // Move the clone's children into the host so page CSS still applies.
      while (clone.firstChild) host.appendChild(clone.firstChild);
      document.body.appendChild(host);
      const t = host.innerText;
      if (t && t.trim()) return t;
      return host.textContent || "";
    } catch (e) {
      return host.textContent || clone.textContent || "";
    } finally {
      host.remove();
    }
  }

  let mainText = "";
  try {
    mainText = cleanText(readMainText());
  } catch (e) {
    mainText = "";
  }
  // Fallback: only if stripping left essentially nothing (e.g. a site that puts
  // all content inside <header>).
  if (mainText.length < 20) mainText = visibleText;

  // ---------- internal link discovery ----------

  const ASSET_RE = /\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|zip|mp4|mp3|css|js|json|xml|txt)$/i;
  const SKIP_PATH_RE =
    /(^|\/)(cart|checkout|account|login|log-in|signin|sign-in|logout|register|signup|sign-up|search|wishlist|password|cdn-cgi)(\/|$)/i;

  const TIER_RULES = [
    // A link labeled "Dallas (HQ)" / "Headquarters": its page usually holds the HQ address.
    { tier: 1, kind: "hq", weight: 35, re: HQ_RE, textOnly: true },
    // Path-only HQ pages (/headquarters, /corporate-office).
    { tier: 1, kind: "hq", weight: 33, re: /headquarters?|head-office|corporate-office|kantor-pusat/i, pathOnly: true },
    {
      tier: 1,
      kind: "contact",
      weight: 30,
      re: /contact|get-in-touch|reach-us|connect-with-us|(^|\/)connect(\/|$)|^\s*connect( with us)?\s*$/i,
    },
    {
      tier: 1,
      kind: "locations",
      weight: 28,
      re: /\blocations?\b|\boffices?\b|\bbranch(es)?\b|find-us|find us|where-to-find|kantor-cabang/i,
    },
    {
      tier: 1,
      kind: "about",
      weight: 25,
      re: /about|our-story|who-we-are|(^|\/)(our-)?company(\/|$)|^\s*(our )?company\s*$|(^|\/)corporate(\/|$)/i,
    },
    { tier: 2, kind: "privacy", weight: 20, re: /privacy/i },
    { tier: 2, kind: "legal", weight: 18, re: /imprint|impressum|legal|terms|conditions|disclaimer/i },
    { tier: 2, kind: "careers", weight: 16, re: /careers?|\bjobs\b|karir|karier|lowongan|recruit|join-us|work-with-us/i },
    {
      tier: 3,
      kind: "b2b",
      weight: 15,
      re: /wholesale|b2b|bulk|capabilit|oem|odm|private-label|private label|custom|moq|faq|shipping|fulfil/i,
    },
  ];

  const normPath = (p) => (p.length > 1 ? p.replace(/\/+$/, "") : p) || "/";

  /**
   * Resolve an href. Some sites write their own links without a scheme
   * ("outre.com/privacy-policy"), which a browser would resolve to a bogus
   * relative path ("/contact/outre.com/privacy-policy"): treat a leading
   * host of this same site as absolute.
   */
  function resolveHref(raw, base) {
    const href = String(raw || "").trim();
    const m = href.match(/^((?:[a-z0-9-]+\.)+[a-z]{2,24})(?=[\/?#]|$)/i);
    if (m && baseDomain(m[1]) === SITE_DOMAIN) return new URL(`https://${href}`);
    return new URL(href, base);
  }

  function regionOf(a) {
    if (a.closest(FOOTER_SELECTOR)) return "footer";
    if (a.closest(NAV_SELECTOR)) return "nav";
    return "main";
  }

  function classifyLink(link) {
    const text = `${link.text} ${link.label}`;
    const depth = link.path.split("/").filter(Boolean).length;
    // A link labeled HQ wins; otherwise a rule matching the path beats one
    // matching only the link text; shallow paths beat deep ones.
    const inPath = TIER_RULES.find((r) => !r.textOnly && r.re.test(link.path));
    const inText = TIER_RULES.find((r) => !r.pathOnly && r.re.test(text));
    const hq = TIER_RULES[0].re.test(text) ? TIER_RULES[0] : null;
    const rule = hq || inPath || inText;
    if (!rule) return { tier: 0, kind: "", score: 0 };
    const bonus = rule === inPath ? 5 : 0;
    return { tier: rule.tier, kind: rule.kind, score: rule.weight + bonus - depth };
  }

  /** All same-origin links on the page, including hidden dropdown menus. */
  function discoverSiteLinks() {
    const here = new URL(location.href);
    const herePath = normPath(here.pathname);
    const byPath = new Map();
    let order = 0;
    for (const a of document.querySelectorAll("a[href]")) {
      let url;
      try {
        url = resolveHref(a.getAttribute("href"), location.href);
      } catch (e) {
        continue;
      }
      if (url.origin !== here.origin || !/^https?:$/.test(url.protocol)) continue;
      const path = normPath(url.pathname);
      if (path === herePath || ASSET_RE.test(path) || SKIP_PATH_RE.test(path)) continue;
      // textContent, not innerText: collapsed menus are display:none.
      const text = cleanLabel(a.textContent, 40);
      const label = cleanLabel(a.getAttribute("aria-label") || a.getAttribute("title") || "", 40);
      const existing = byPath.get(path);
      if (existing) {
        if (!existing.text && text) existing.text = text;
        if (!existing.label && label) existing.label = label;
        continue;
      }
      byPath.set(path, {
        url: url.origin + url.pathname,
        path,
        text,
        label,
        region: regionOf(a),
        order: order++,
      });
    }
    const links = [...byPath.values()];
    for (const l of links) Object.assign(l, classifyLink(l));
    return links;
  }

  // ---------- sitemap.xml discovery ----------

  const SITEMAP_TIMEOUT_MS = 3000;
  const MAX_SITEMAP_URLS = 3000;
  const MAX_SITEMAP_LINKS = 40; // classified sitemap pages added to the site links
  const SITEMAP_KINDS = new Set(["contact", "hq", "locations", "about", "privacy", "legal", "careers"]);
  const SITEMAP_LOCATIONS_RE = /^(our-)?(locations?|offices?|branches|find-us|kantor-cabang)$/i;

  async function fetchText(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SITEMAP_TIMEOUT_MS);
    try {
      const res = await fetch(url, { credentials: "omit", redirect: "follow", signal: controller.signal });
      if (!res.ok) return "";
      return await res.text();
    } catch (e) {
      return "";
    } finally {
      clearTimeout(timer);
    }
  }

  /** Parse a sitemap; returns { kind: "index" | "urlset" | "", locs: [...] }. */
  function parseSitemap(xml) {
    if (!xml || !/<(urlset|sitemapindex)\b/i.test(xml)) return { kind: "", locs: [] };
    const doc = new DOMParser().parseFromString(xml, "text/xml");
    const locs = [...doc.getElementsByTagName("loc")].map((n) => (n.textContent || "").trim()).filter(Boolean);
    return { kind: doc.getElementsByTagName("sitemapindex").length ? "index" : "urlset", locs };
  }

  // Child sitemaps worth reading in an index: pages first; posts, products,
  // images, tags... last.
  const sitemapRank = (u) =>
    /page/i.test(u) ? 0 : /(post|product|image|video|tag|categor|author|news|blog|attachment)/i.test(u) ? 2 : 1;

  /**
   * Every same-origin page listed in the site's sitemap: /sitemap.xml, or the
   * "Sitemap:" lines of /robots.txt; from a sitemap index, the 2 most relevant
   * child sitemaps. 3 s timeout per request. Finds deep pages the current
   * page doesn't link to, e.g. /news/connect-with-us/.
   */
  async function discoverSitemapUrls() {
    let sm = parseSitemap(await fetchText(`${location.origin}/sitemap.xml`));
    if (!sm.kind) {
      const robots = await fetchText(`${location.origin}/robots.txt`);
      const listed = [...robots.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map((m) => m[1]);
      for (const u of listed.slice(0, 3)) {
        try {
          if (new URL(u).origin !== location.origin) continue;
        } catch (e) {
          continue;
        }
        sm = parseSitemap(await fetchText(u));
        if (sm.kind) break;
      }
    }
    if (sm.kind === "index") {
      const children = sm.locs
        .filter((u) => {
          try {
            return new URL(u).origin === location.origin;
          } catch (e) {
            return false;
          }
        })
        .sort((a, b) => sitemapRank(a) - sitemapRank(b))
        .slice(0, 2);
      const parts = await Promise.all(children.map(async (u) => parseSitemap(await fetchText(u))));
      sm = { kind: "urlset", locs: parts.flatMap((p) => (p.kind === "urlset" ? p.locs : [])) };
    }
    const out = [];
    for (const raw of sm.locs.slice(0, MAX_SITEMAP_URLS)) {
      try {
        const u = new URL(raw);
        if (u.origin === location.origin) out.push(u);
      } catch (e) {
        /* skip */
      }
    }
    return out;
  }

  const siteLinks = discoverSiteLinks();
  // Started now, read later (only if subpages are needed): overlaps the work in between.
  const sitemapPromise = discoverSitemapUrls().catch(() => []);

  // Summary: topic links first (by tier), then nav, footer and main links in page order.
  const REGION_RANK = { nav: 0, footer: 1, main: 2 };
  const summaryLinks = [...siteLinks]
    .sort((x, y) => {
      const tx = x.tier || 9;
      const ty = y.tier || 9;
      if (tx !== ty) return tx - ty;
      if (x.tier && x.score !== y.score) return y.score - x.score;
      if (REGION_RANK[x.region] !== REGION_RANK[y.region]) {
        return REGION_RANK[x.region] - REGION_RANK[y.region];
      }
      return x.order - y.order;
    })
    .slice(0, MAX_SITE_LINKS);
  const siteLinksBlock = summaryLinks.length
    ? "Available Site Links:\n" +
      summaryLinks
        .map((l) => {
          const name = l.text || l.label;
          return `- ${l.path}${name ? ` | ${name}` : ""}`;
        })
        .join("\n")
    : "";

  // ---------- locations menu ----------

  // Multi-location companies often list their offices under a "Locations"
  // menu (the toggle itself is usually href="#"). Summarize that submenu so
  // the model sees how many locations exist and which one is marked HQ.
  const LOCATIONS_TOGGLE_RE =
    /^(our )?(locations?|offices|branches|service areas?|find us|where to find us|where we are|kantor cabang)$/i;

  function locationsMenuBlock() {
    const toggles = [...document.querySelectorAll("a, button, span, div, li > p")].filter((el) => {
      if (el.children.length > 2) return false;
      const t = cleanLabel(el.textContent, 40);
      return t && LOCATIONS_TOGGLE_RE.test(t);
    });
    const here = new URL(location.href);
    for (const toggle of toggles) {
      const box = toggle.closest("li") || toggle.parentElement;
      if (!box) continue;
      const names = [];
      const seen = new Set();
      for (const a of box.querySelectorAll("a[href]")) {
        if (a === toggle) continue;
        let url;
        try {
          url = resolveHref(a.getAttribute("href"), location.href);
        } catch (e) {
          continue;
        }
        if (url.origin !== here.origin || normPath(url.pathname) === normPath(here.pathname)) continue;
        const name = cleanLabel(a.textContent, 40);
        if (!name || seen.has(name.toLowerCase())) continue;
        seen.add(name.toLowerCase());
        names.push(HQ_RE.test(name) ? `${name} [${normPath(url.pathname)}]` : name);
      }
      if (names.length < 3) continue;
      // HQ entries first so they survive the length cap.
      names.sort((x, y) => (HQ_RE.test(y) ? 1 : 0) - (HQ_RE.test(x) ? 1 : 0));
      const head = `Locations Menu (site menu "${cleanLabel(toggle.textContent, 40)}", ${names.length} location pages):\n`;
      return head + clip(names.join(", "), MAX_LOCATIONS_MENU_CHARS - head.length);
    }
    return "";
  }

  let locationsBlock = "";
  try {
    locationsBlock = locationsMenuBlock();
  } catch (e) {
    /* best-effort */
  }

  // ---------- what is missing on this page? ----------

  const B2B_TOPIC_RE =
    /\bmoq\b|minimum order|lead ?time|turnaround|sourcing|supplier|wholesale|bulk|b2b|oem|odm|private label|capabilit|custom|fulfil|shipping/i;
  const B2B_ON_PAGE_RE = /\bmoq\b|minimum order|lead ?time|wholesale|bulk order|oem|private label/i;

  // Raw HTML is scanned last (after every page's visible text), so an email
  // shown on some page keeps that page as its source and its visible context.
  const rawQueue = [];
  try {
    noteContactForm(document, location.href);
    rawQueue.push({ html: document.documentElement.outerHTML, source: "" });
  } catch (e) {
    /* ignore */
  }

  const isHomepage = normPath(location.pathname) === "/" || /^\/index\.\w+$/.test(location.pathname);
  const missing = {
    email: emails.size === 0,
    phone: phones.size === 0,
    address: addresses.size === 0,
    b2b: B2B_TOPIC_RE.test(requestText) && !B2B_ON_PAGE_RE.test(visibleText),
  };
  const needsContactPages = isHomepage || missing.email || missing.phone || missing.address;
  // Pages listed in the sitemap but not linked from this page join the
  // candidates (not the "Available Site Links" summary).
  // The sitemap is always read (started in parallel with link collection), so
  // deep pages such as /news/connect-with-us/ or /corporate-contact/ are
  // known up front whatever this page links to.
  try {
    {
      const seenPaths = new Set([normPath(location.pathname), ...siteLinks.map((l) => l.path)]);
      const fromSitemap = [];
      for (const u of await sitemapPromise) {
        const path = normPath(u.pathname);
        if (seenPaths.has(path) || ASSET_RE.test(path) || SKIP_PATH_RE.test(path)) continue;
        seenPaths.add(path);
        const link = { url: u.origin + u.pathname, path, text: "", label: "", region: "sitemap", order: 100000 + fromSitemap.length };
        Object.assign(link, classifyLink(link));
        if (!SITEMAP_KINDS.has(link.kind)) continue;
        // Unlinked pages are only trusted for an unmistakable locations page
        // ("/multi-location-businesses" is a service page, not an office list).
        if (link.kind === "locations" && !SITEMAP_LOCATIONS_RE.test(path.split("/").pop() || "")) continue;
        link.fromSitemap = true;
        link.score -= 3; // a page the site links to directly wins a tie
        fromSitemap.push(link);
      }
      fromSitemap.sort((x, y) => x.tier - y.tier || y.score - x.score || x.order - y.order);
      siteLinks.push(...fromSitemap.slice(0, MAX_SITEMAP_LINKS));
    }
  } catch (e) {
    /* the sitemap is best-effort */
  }

  // ---------- subpage fetching ----------

  /** Text of a parsed (not rendered) document: full body (for scanning) and main content (for display). */
  function parsedDocTexts(doc) {
    const body = doc.body;
    if (!body) return { bodyText: "", mainText: "" };
    body.querySelectorAll(CODE_SELECTOR).forEach((el) => el.remove());
    body.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
    body.querySelectorAll(BLOCK_SELECTOR).forEach((el) => {
      el.prepend("\n");
      el.append("\n");
    });
    const bodyText = cleanText(body.textContent);
    const root = doc.querySelector("main, [role='main'], #MainContent, #main-content") || body;
    root.querySelectorAll(NOISE_SELECTOR).forEach((el) => el.remove());
    const main = cleanText(root.textContent);
    return { bodyText, mainText: main || bodyText };
  }

  /** Download and parse one subpage. Contacts are NOT scanned here (see processSubpage). */
  async function fetchSubpage(link) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const res = await fetch(link.url, {
        credentials: "same-origin",
        signal: controller.signal,
        headers: { Accept: "text/html" },
      });
      if (!res.ok || !/text\/html/i.test(res.headers.get("content-type") || "")) return null;
      const html = (await res.text()).slice(0, 3000000);
      const doc = new DOMParser().parseFromString(html, "text/html");
      if (link.probe) {
        // Guessed URL: reject soft 404s (redirect to the homepage, "not found" pages).
        const finalPath = normPath(new URL(res.url || link.url).pathname);
        if (finalPath === "/" || finalPath === normPath(location.pathname)) return null;
        if (/not found|404|tidak ditemukan|halaman tidak/i.test(doc.title || "")) return null;
      }
      return { link, doc, html };
    } catch (e) {
      return null; // timeouts, network errors, blocked requests: just skip
    } finally {
      clearTimeout(timer);
    }
  }

  const KIND_ORDER = { contact: 0, hq: 1, locations: 2, about: 3, privacy: 4, legal: 5, careers: 6, b2b: 7 };
  const bySubpageOrder = (x, y) => {
    const kx = KIND_ORDER[x.link.kind] ?? 9;
    const ky = KIND_ORDER[y.link.kind] ?? 9;
    return kx - ky || (x.link.path < y.link.path ? -1 : x.link.path > y.link.path ? 1 : 0);
  };

  /** Scan a fetched subpage's contacts on the FULL document, then extract its text. */
  function processSubpage({ link, doc, html }) {
    // A page reached through an HQ link keeps that link text in its source
    // tag: [from /dallas-it-services (linked as "Dallas (HQ)")].
    const linkName = link.text || link.label;
    const source = link.kind === "hq" && linkName ? `${link.path} (linked as "${linkName}")` : link.path;
    noteContactForm(doc, link.url); // before parsedDocTexts strips iframes/scripts
    const contactLinks = collectContactLinks(doc, link.url); // for the next hop
    rawQueue.push({ html, source });
    scanContactLinks(doc, source);
    const { bodyText, mainText: text } = parsedDocTexts(doc);
    scanContactText(bodyText, source);
    if (!text) return null;
    return { ...link, linkName, contactLinks, title: cleanText(doc.title), text };
  }

  // Pages linked from the current page first; sitemap-only pages fill kinds it doesn't link.
  const best = (pred) =>
    siteLinks
      .filter(pred)
      .sort((x, y) => (x.fromSitemap ? 1 : 0) - (y.fromSitemap ? 1 : 0) || y.score - x.score || x.order - y.order)[0];

  // ---------- context-aware contact link scoring (for hops 2-3) ----------

  const CONTACT_WORD_RE =
    /contact|e-?mail|inquir|enquir|get in touch|reach us|connect with us|write to us|hubungi|kontak|customer (service|care)|corporate secretary|investor relations|head ?quarters|head office/i;
  const LOW_VALUE_PATH_RE =
    /(^|\/)(blog|news|tag|tags|category|product|products|shop|store|collections?|portfolio|gallery|wp-content|feed|events?)(\/|$)/i;

  /**
   * How likely a link leads to contact details, from its URL path, its own
   * text, the heading just before it and the sentence around it. So a bare
   * "Click Here" under "Corporate Contact" ("Please Click Here to email us")
   * pointing at /corporate-contact/ scores high.
   */
  function contactLinkScore(path, text, heading, sentence) {
    let s = 0;
    if (/contact|inquiry|enquiry|get-in-touch|reach-us|connect-with-us|(^|\/)connect(\/|$)|e-?mail|kontak|hubungi/i.test(path)) s += 40;
    else if (/headquarters?|head-office|corporate-office|kantor-pusat/i.test(path)) s += 35;
    else if (/(^|\/)offices?(\/|$)|(^|\/)corporate(\/|$)/i.test(path)) s += 20;
    else if (/privacy|legal|terms|imprint|impressum|disclaimer/i.test(path)) s += 15;
    else if (/about|company|who-we-are|our-story|corporate/i.test(path)) s += 10;
    else if (/careers?|jobs|karir/i.test(path)) s += 5;
    if (CONTACT_WORD_RE.test(text)) s += 30;
    else if (/privacy|legal|terms/i.test(text)) s += 10;
    if (CONTACT_WORD_RE.test(heading)) s += 25;
    if (CONTACT_WORD_RE.test(sentence)) s += 15;
    if (LOW_VALUE_PATH_RE.test(path)) s -= 30;
    return s;
  }

  const HEADING_TAGS = "h1, h2, h3, h4, strong, b";

  /** Nearest heading-like element before the link (up to 4 levels up, 4 siblings back). */
  function precedingHeading(a) {
    let node = a;
    for (let depth = 0; node && depth < 4; depth++, node = node.parentElement) {
      let sib = node.previousElementSibling;
      for (let k = 0; sib && k < 4; k++, sib = sib.previousElementSibling) {
        let h = sib.matches(HEADING_TAGS) ? sib : null;
        if (!h && (sib.textContent || "").length < 300) {
          const all = sib.querySelectorAll(HEADING_TAGS);
          h = all.length ? all[all.length - 1] : null;
        }
        const t = h ? cleanLabel(h.textContent, 80) : "";
        if (t) return t;
      }
    }
    return "";
  }

  /** The short block of text around the link ("Please Click Here to email us."). */
  function surroundingSentence(a) {
    let el = a.parentElement;
    for (let i = 0; el && i < 3; i++, el = el.parentElement) {
      const t = el.textContent || "";
      if (t.length > 300) break;
      if (t.trim().length > (a.textContent || "").trim().length) return cleanLabel(t, 200);
    }
    return "";
  }

  const MIN_HOP_LINK_SCORE = 20;

  /** Same-origin links in root (a page or a fetched document) that look like contact routes. */
  function collectContactLinks(root, baseUrl) {
    const out = new Map();
    let base;
    try {
      base = new URL(baseUrl);
    } catch (e) {
      return [];
    }
    for (const a of root.querySelectorAll("a[href]")) {
      const raw = (a.getAttribute("href") || "").trim();
      if (!raw || raw.startsWith("#") || /^(mailto|tel|javascript|data):/i.test(raw)) continue;
      let url;
      try {
        url = resolveHref(raw, base);
      } catch (e) {
        continue;
      }
      if (url.origin !== location.origin || !/^https?:$/.test(url.protocol)) continue;
      const path = normPath(url.pathname);
      if (ASSET_RE.test(path) || SKIP_PATH_RE.test(path)) continue;
      const text = cleanLabel(a.textContent || a.getAttribute("aria-label") || a.getAttribute("title") || "", 60);
      const heading = precedingHeading(a);
      const sentence = surroundingSentence(a);
      const score = contactLinkScore(path, text, heading, sentence);
      if (score < MIN_HOP_LINK_SCORE) continue;
      const key = url.origin + path;
      const prev = out.get(key);
      if (!prev || prev.score < score) {
        out.set(key, { url: url.origin + url.pathname, path, text, label: heading, score });
      }
    }
    return [...out.values()];
  }

  // A found email ends the search, unless it's only a system / HR / privacy mailbox.
  const NON_CONTACT_LOCAL_RE =
    /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|abuse|webmaster|jobs|careers?|hr|recruit(ment|ing)?|privacy|dpo|gdpr)$/i;
  const hasContactEmail = () => [...emails.keys()].some((e) => !NON_CONTACT_LOCAL_RE.test(e.split("@")[0]));

  // ---------- fetching (hops) ----------

  const fetched = [];
  const urlKey = (u) => {
    try {
      const x = new URL(u, location.href);
      return x.origin + normPath(x.pathname);
    } catch (e) {
      return String(u);
    }
  };
  // Normalized (no hash, no trailing slash) URLs already fetched or tried, current page included.
  const visitedUrls = new Set([urlKey(location.href)]);
  // Subpages fetched (or attempted from a real link); failed URL guesses don't count.
  let subpageCount = 0;
  const fetchCount = () => subpageCount;

  async function fetchAll(links, maxTotal = MAX_SUBPAGES) {
    const fresh = [];
    for (const l of links) {
      if (!l || fetchCount() + fresh.length >= maxTotal) continue;
      const key = urlKey(l.url);
      if (visitedUrls.has(key) || fresh.some((f) => urlKey(f.url) === key)) continue;
      fresh.push(l);
    }
    fresh.forEach((l) => visitedUrls.add(urlKey(l.url)));
    subpageCount += fresh.length;
    const results = (await Promise.all(fresh.map(fetchSubpage))).filter(Boolean);
    // Network timing must never change the result: process pages in a fixed
    // order (contact, HQ, locations, about, privacy, legal, careers, B2B; then
    // by path) before their contacts are scanned and merged.
    results.sort(bySubpageOrder);
    const pages = [];
    for (const r of results) {
      const page = processSubpage(r);
      if (page) {
        fetched.push(page);
        pages.push(page);
      }
    }
    return pages;
  }

  /** Guessed URLs (/privacy-policy, /about...) when nothing better is linked; only real pages count. */
  async function probeCommonPages(room) {
    if (room <= 0) return [];
    const covered = new Set(fetched.map((p) => p.kind));
    const probes = FALLBACK_PROBE_PATHS.filter(
      (p) => !covered.has(p.kind) && !visitedUrls.has(urlKey(p.path))
    ).map((p) => ({ url: `${location.origin}${p.path}`, path: p.path, kind: p.kind, tier: 2, text: "", label: "", probe: true }));
    const found = (await Promise.all(probes.map(fetchSubpage))).filter(Boolean);
    const seenKinds = new Set();
    const keep = found
      .filter((r) => !visitedUrls.has(urlKey(r.link.url)) && !seenKinds.has(r.link.kind) && seenKinds.add(r.link.kind))
      .slice(0, room);
    probes.forEach((p) => visitedUrls.add(urlKey(p.url))); // tried, found or not
    subpageCount += keep.length;
    keep.sort(bySubpageOrder);
    const pages = [];
    for (const r of keep) {
      const page = processSubpage(r);
      if (page) {
        fetched.push(page);
        pages.push(page);
      }
    }
    return pages;
  }

  try {
    const contact = best((l) => l.kind === "contact");
    const hq = best((l) => l.kind === "hq");
    const locationsPage = best((l) => l.kind === "locations");
    const about = best((l) => l.kind === "about");
    const legal = best((l) => l.kind === "privacy") || best((l) => l.kind === "legal");
    const b2b = best((l) => l.tier === 3);
    const wantB2b = missing.b2b && b2b;

    // Hop 1 (up to 3 pages, in parallel, 3.5 s timeout each): contact, HQ
    // page, locations/offices, about; a free slot goes to the privacy/legal
    // page (often lists the email), then to the B2B page (when the
    // fields/rubric ask about MOQ, lead time...).
    const tier1 = [contact, hq, locationsPage, about].filter(Boolean);
    let hopPages = [];
    if (needsContactPages) {
      const hop1 = tier1.slice(0, MAX_SUBPAGES);
      if (hop1.length < MAX_SUBPAGES && legal) hop1.push(legal);
      if (hop1.length < MAX_SUBPAGES && wantB2b) hop1.push(b2b);
      hopPages = await fetchAll(hop1, MAX_SUBPAGES);
    } else if (wantB2b) {
      await fetchAll([b2b], MAX_SUBPAGES);
    }

    // Hops 2 and 3, only while no contact email has been found: follow the
    // best contact-looking links found on the pages of the previous hop (and
    // the current page), e.g. About Us -> "Corporate Contact: Please Click
    // Here to email us" -> /corporate-contact/. Max 2 pages per hop and 6
    // subpages in total; stop as soon as an email turns up.
    let hopSources = [{ root: document, url: location.href }];
    for (let hop = 2; hop <= MAX_HOPS && needsContactPages && !hasContactEmail(); hop++) {
      if (fetchCount() >= MAX_TOTAL_SUBPAGES) break;
      const pool = new Map();
      const addCandidates = (list, bonus) => {
        for (const c of list) {
          const key = urlKey(c.url);
          if (visitedUrls.has(key)) continue;
          const score = c.score + bonus;
          const prev = pool.get(key);
          if (!prev || prev.score < score) pool.set(key, { ...c, score });
        }
      };
      // Links on the pages fetched in the previous hop rank above the current page's.
      for (const p of hopPages) addCandidates(p.contactLinks || [], 5);
      for (const s of hopSources) addCandidates(collectContactLinks(s.root, s.url), 0);
      // Still-unfetched legal / careers pages the site links to.
      for (const k of ["privacy", "legal", "careers"]) {
        const l = best((x) => x.kind === k);
        if (l) addCandidates([{ url: l.url, path: l.path, text: l.text, label: l.label, score: MIN_HOP_LINK_SCORE }], 0);
      }
      const picks = [...pool.values()]
        .sort((x, y) => y.score - x.score || (x.path < y.path ? -1 : x.path > y.path ? 1 : 0))
        .slice(0, MAX_LINKS_PER_HOP)
        .map((c) => ({ ...c, ...classifyLink(c), hop }));
      hopSources = [];
      if (picks.length) {
        hopPages = await fetchAll(picks, MAX_TOTAL_SUBPAGES);
      } else {
        // Nothing linked looks like a contact route: try the usual URLs once.
        hopPages = await probeCommonPages(Math.min(MAX_LINKS_PER_HOP, MAX_TOTAL_SUBPAGES - fetchCount()));
        if (!hopPages.length) break;
      }
    }

    // B2B page if still wanted (hop 1 may have been full): one extra page.
    if (wantB2b && fetchCount() < MAX_TOTAL_SUBPAGES) await fetchAll([b2b], Math.min(MAX_TOTAL_SUBPAGES, fetchCount() + 1));
  } catch (e) {
    /* subpages are best-effort */
  }

  // Hidden emails (attributes, hidden inputs, inline JSON/scripts, encoded).
  for (const { html, source } of rawQueue) {
    try {
      scanRawHtml(html, source);
    } catch (e) {
      /* ignore */
    }
  }

  // ---------- contacts block ----------

  // One entry per line, so labels containing commas stay unambiguous:
  //   Detected Links & Contacts:
  //   - mailto:cs@acme.com [context: "Order inquiries"] [from /pages/contact]
  //   - tel:201-460-7260 [from /pages/about]
  //   - address: 100 Main St, Columbus, OH 43215 [heading: "Headquarters"] [from /locations]
  // Addresses: HQ-labeled ones first, then in the order found.
  // Emails: most relevant first (general sales / customer / order inquiries),
  // operational, branch-only or system addresses last; ties alphabetical.
  const rankedEmails = [...emails]
    .map(([e, entry]) => [e, entry, emailRelevance(e, entry)])
    .sort((x, y) => y[2] - x[2] || (x[0] < y[0] ? -1 : x[0] > y[0] ? 1 : 0))
    .map(([e, entry]) => [e, entry]);

  const isHqAddress = ([, { source, label }]) => HQ_RE.test(`${label || ""} ${source || ""}`);
  const rankedAddresses = [...addresses].sort((x, y) => (isHqAddress(y) ? 1 : 0) - (isHqAddress(x) ? 1 : 0));

  let contactsBlock = "";
  if (emails.size || phones.size || addresses.size || contactForms.length) {
    const from = (source) => (source ? ` [from ${source}]` : "");
    const noEmailNote = emails.size ? "" : " (no public email address found on any scanned page)";
    const entries = [
      ...rankedEmails.map(
        ([e, { source, context }]) =>
          `- mailto:${e}${context ? ` [context: "${context}"]` : ""}${from(source)}`
      ),
      // Contact pages that only offer a web form: the form page is the way to reach them.
      ...contactForms.map((f) => `- contact form: [Contact Form detected on ${f.url}]${noEmailNote}`),
      ...[...phones].map(([p, { source }]) => `- tel:${p}${from(source)}`),
      ...rankedAddresses.map(
        ([a, { source, label }]) => `- address: ${a}${label ? ` [heading: "${label}"]` : ""}${from(source)}`
      ),
    ];
    contactsBlock = "Detected Links & Contacts:";
    for (const entry of entries) {
      if (contactsBlock.length + 1 + entry.length > MAX_CONTACTS_CHARS) break;
      contactsBlock += `\n${entry}`;
    }
  }

  const KIND_NAMES = {
    contact: "contact",
    hq: "headquarters page",
    locations: "locations/offices",
    about: "about",
    privacy: "legal",
    legal: "legal",
    careers: "careers",
    b2b: "B2B/operations",
  };
  fetched.sort((x, y) => bySubpageOrder({ link: x }, { link: y }));
  // Each linked page gets an equal share of the room left (max 20,000 chars).
  // Subpages repeat the site's header, menu and footer text. Drop lines
  // already sent (in the main content or an earlier linked page) so the same
  // budget carries more new text. Lines that could hold contact data (digits,
  // @, address/phone words) are always kept, so source attribution is unchanged.
  const KEEP_LINE_RE = /[\d@]|address|alamat|e-?mail|phone|tel\b|fax|contact|office|head ?quarter|kantor|street|road|suite|floor|jl\./i;
  const lineKey = (l) => l.toLowerCase().replace(/\s+/g, " ").trim();
  const seenLines = new Set(String(mainText || "").split("\n").map(lineKey).filter((k) => k.length >= 12));
  for (const p of fetched) {
    const out = [];
    let prevBlank = false;
    for (const line of String(p.text || "").split("\n")) {
      const k = lineKey(line);
      if (!k) {
        if (!prevBlank && out.length) out.push("");
        prevBlank = true;
        continue;
      }
      prevBlank = false;
      if (k.length >= 12 && !KEEP_LINE_RE.test(line)) {
        if (seenLines.has(k)) continue;
        seenLines.add(k);
      }
      out.push(line);
    }
    p.text = out.join("\n").trim();
  }

  const makeLinkedBlocks = (perPage) => fetched.map((p) => {
    const header =
      `Linked Page (same website, ${KIND_NAMES[p.kind] || "related"}` +
      (p.kind === "hq" && p.linkName ? `, linked as "${p.linkName}"` : "") +
      `): ${p.url}` +
      (p.title ? `\nTitle: ${p.title}` : "");
    const room = perPage - header.length - 1;
    return `${header}\n${headTail(p.text, room, SUBPAGE_TAIL_CHARS)}`;
  });

  // ---------- assemble in priority order, capped at MAX_CHARS ----------

  const SEP = "\n\n";
  const head = [
    contactsBlock,
    metaBlock,
    siteLinksBlock,
    locationsBlock,
    footerText && `Footer:\n${footerText}`,
  ].filter(Boolean);

  let pageText = "";
  const append = (section, max) => {
    const prefix = pageText ? SEP : "";
    const room = Math.min(max, MAX_CHARS - pageText.length - prefix.length);
    if (room < 40) return; // not worth a stub section
    pageText += prefix + (section.length > room ? headTail(section, room, SUBPAGE_TAIL_CHARS) : section);
  };

  for (const section of head) append(section, Infinity);

  // Up to 6 subpages must fit the 100,000-char budget too: keep room for the
  // main content (up to 20,000 chars), share the rest between linked pages.
  const MIN_MAIN_CHARS = 20000;
  const mainWant = mainText ? Math.min(mainText.length + 20, MIN_MAIN_CHARS) : 0;
  const linkedRoom = MAX_CHARS - pageText.length - mainWant - SEP.length * (fetched.length + 1);
  const perPage = fetched.length
    ? Math.max(1500, Math.min(MAX_SUBPAGE_CHARS, Math.floor(linkedRoom / fetched.length)))
    : 0;
  const linkedBlocks = makeLinkedBlocks(perPage);

  // Main content gets whatever is left after reserving room for linked pages.
  const reservedForLinked = linkedBlocks.reduce((n, s) => n + s.length + SEP.length, 0);
  if (mainText) {
    const mainRoom = MAX_CHARS - pageText.length - SEP.length - reservedForLinked;
    const section = `Main Content:\n${mainText}`;
    if (mainRoom >= 40) {
      pageText += (pageText ? SEP : "") + clip(section, mainRoom);
    }
  }
  for (const section of linkedBlocks) append(section, Infinity);

  const src = (source) => source || "this page";
  return {
    title: document.title || "",
    url: window.location.href,
    pageText,
    contacts: {
      emails: rankedEmails.map(([value, { source, context }]) => ({ value, context, source: src(source) })),
      phones: [...phones].map(([value, { source }]) => ({ value, source: src(source) })),
      addresses: rankedAddresses.map(([value, { source, label }]) => ({ value, label, source: src(source) })),
    },
    siteLinks: summaryLinks.map((l) => l.path),
    linkedPages: fetched.map((p) => p.path),
    // Pages whose text was sent: valid per-field source URLs for the server.
    sourcePages: [window.location.href, ...fetched.map((p) => p.url)],
    contactForms: contactForms.map((f) => f.url),
    missingOnPage: missing,
  };
})();
