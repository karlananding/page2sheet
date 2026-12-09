/**
 * Country / US-state detection from a free-text location and a domain, plus
 * the official registry to check for each country.
 */

export interface RegistryInfo {
  /** ISO 3166-1 alpha-2, lower case (also the OpenCorporates jurisdiction code, except "gb"). */
  code: string;
  country: string;
  /** Official registry names, as shown to the model and in the UI. */
  registries: string[];
  /** Registry search page; {q} is replaced with the URL-encoded company name. */
  registryUrl: string;
  /** Local-language words for scam/fraud searches. */
  scamTerms: string[];
}

export interface UsState {
  code: string; // "NJ"
  name: string; // "New Jersey"
}

export interface CountryDetection {
  country: RegistryInfo | null;
  usState: UsState | null;
  /** How the country was found, e.g. "location: NJ 07074" or "domain: .co.id". */
  basis: string;
}

const enc = encodeURIComponent;

export const REGISTRIES: Record<string, RegistryInfo> = {
  us: {
    code: "us",
    country: "United States",
    registries: ["State Secretary of State business entity search", "BBB", "OpenCorporates"],
    registryUrl: "https://opencorporates.com/companies/us?q={q}",
    scamTerms: ["scam", "fraud", "complaints"],
  },
  id: {
    code: "id",
    country: "Indonesia",
    registries: ["AHU Online (Kemenkumham) company profile search", "OSS / NIB", "OpenCorporates"],
    registryUrl: "https://ahu.go.id/pencarian/profil-pt",
    scamTerms: ["penipuan", "scam", "tipu"],
  },
  gb: {
    code: "gb",
    country: "United Kingdom",
    registries: ["Companies House", "OpenCorporates"],
    registryUrl: "https://find-and-update.company-information.service.gov.uk/search/companies?q={q}",
    scamTerms: ["scam", "fraud", "reviews"],
  },
  kr: {
    code: "kr",
    country: "South Korea",
    registries: ["DART (FSS electronic disclosure, dart.fss.or.kr)", "KRX listed-company disclosure (KIND, kind.krx.co.kr)", "KFTC business registration lookup", "OpenCorporates"],
    registryUrl: "https://dart.fss.or.kr/",
    scamTerms: ["사기", "피해", "scam"],
  },
  cn: {
    code: "cn",
    country: "China",
    registries: ["National Enterprise Credit Information Publicity System (GSXT)", "OpenCorporates"],
    registryUrl: "https://www.gsxt.gov.cn/",
    scamTerms: ["诈骗", "骗子", "scam"],
  },
  hk: {
    code: "hk",
    country: "Hong Kong",
    registries: ["Companies Registry (ICRIS / e-Search)", "OpenCorporates"],
    registryUrl: "https://www.e-services.cr.gov.hk/",
    scamTerms: ["騙案", "scam"],
  },
  tw: {
    code: "tw",
    country: "Taiwan",
    registries: ["MOEA Commerce Industrial Services Portal (findbiz)", "OpenCorporates"],
    registryUrl: "https://findbiz.nat.gov.tw/",
    scamTerms: ["詐騙", "scam"],
  },
  jp: {
    code: "jp",
    country: "Japan",
    registries: ["NTA Corporate Number Publication Site", "OpenCorporates"],
    registryUrl: "https://www.houjin-bangou.nta.go.jp/",
    scamTerms: ["詐欺", "scam"],
  },
  vn: {
    code: "vn",
    country: "Vietnam",
    registries: ["National Business Registration Portal", "OpenCorporates"],
    registryUrl: "https://dangkykinhdoanh.gov.vn/",
    scamTerms: ["lừa đảo", "scam"],
  },
  th: {
    code: "th",
    country: "Thailand",
    registries: ["DBD DataWarehouse (Department of Business Development)", "OpenCorporates"],
    registryUrl: "https://datawarehouse.dbd.go.th/",
    scamTerms: ["โกง", "scam"],
  },
  my: {
    code: "my",
    country: "Malaysia",
    registries: ["SSM (Companies Commission of Malaysia)", "OpenCorporates"],
    registryUrl: "https://www.ssm.com.my/",
    scamTerms: ["penipuan", "scam"],
  },
  sg: {
    code: "sg",
    country: "Singapore",
    registries: ["ACRA Bizfile", "OpenCorporates"],
    registryUrl: "https://www.bizfile.gov.sg/",
    scamTerms: ["scam", "fraud"],
  },
  ph: {
    code: "ph",
    country: "Philippines",
    registries: ["SEC Philippines company registration", "OpenCorporates"],
    registryUrl: "https://www.sec.gov.ph/",
    scamTerms: ["scam", "panloloko"],
  },
  in: {
    code: "in",
    country: "India",
    registries: ["Ministry of Corporate Affairs (MCA) company master data", "OpenCorporates"],
    registryUrl: "https://www.mca.gov.in/",
    scamTerms: ["scam", "fraud", "धोखाधड़ी"],
  },
  pk: {
    code: "pk",
    country: "Pakistan",
    registries: ["SECP company name search", "OpenCorporates"],
    registryUrl: "https://www.secp.gov.pk/",
    scamTerms: ["scam", "fraud"],
  },
  au: {
    code: "au",
    country: "Australia",
    registries: ["ABN Lookup", "ASIC Connect", "OpenCorporates"],
    registryUrl: "https://abr.business.gov.au/Search/ResultsActive?SearchText={q}",
    scamTerms: ["scam", "fraud"],
  },
  nz: {
    code: "nz",
    country: "New Zealand",
    registries: ["NZ Companies Office", "OpenCorporates"],
    registryUrl: "https://app.companiesoffice.govt.nz/companies/app/ui/pages/companies/search?q={q}",
    scamTerms: ["scam", "fraud"],
  },
  ca: {
    code: "ca",
    country: "Canada",
    registries: ["Corporations Canada federal search", "provincial registries", "OpenCorporates"],
    registryUrl: "https://ised-isde.canada.ca/cc/lgcy/fdrlCrpSrch.html",
    scamTerms: ["scam", "fraud", "arnaque"],
  },
  mx: {
    code: "mx",
    country: "Mexico",
    registries: ["SIGER (Registro Público de Comercio)", "SAT RFC", "OpenCorporates"],
    registryUrl: "https://rpc.economia.gob.mx/siger2/",
    scamTerms: ["fraude", "estafa"],
  },
  br: {
    code: "br",
    country: "Brazil",
    registries: ["Receita Federal CNPJ lookup", "OpenCorporates"],
    registryUrl: "https://solucoes.receita.fazenda.gov.br/servicos/cnpjreva/cnpjreva_solicitacao.asp",
    scamTerms: ["golpe", "fraude", "reclame aqui"],
  },
  de: {
    code: "de",
    country: "Germany",
    registries: ["Handelsregister", "EU VIES VAT check", "OpenCorporates"],
    registryUrl: "https://www.handelsregister.de/",
    scamTerms: ["betrug", "abzocke", "scam"],
  },
  fr: {
    code: "fr",
    country: "France",
    registries: ["Annuaire des Entreprises (INSEE / INPI)", "EU VIES VAT check", "OpenCorporates"],
    registryUrl: "https://annuaire-entreprises.data.gouv.fr/rechercher?terme={q}",
    scamTerms: ["arnaque", "escroquerie"],
  },
  it: {
    code: "it",
    country: "Italy",
    registries: ["Registro Imprese", "EU VIES VAT check", "OpenCorporates"],
    registryUrl: "https://www.registroimprese.it/",
    scamTerms: ["truffa", "scam"],
  },
  es: {
    code: "es",
    country: "Spain",
    registries: ["Registro Mercantil Central", "EU VIES VAT check", "OpenCorporates"],
    registryUrl: "https://www.rmc.es/",
    scamTerms: ["estafa", "fraude"],
  },
  nl: {
    code: "nl",
    country: "Netherlands",
    registries: ["KvK Handelsregister", "EU VIES VAT check", "OpenCorporates"],
    registryUrl: "https://www.kvk.nl/zoeken/?q={q}",
    scamTerms: ["oplichting", "scam"],
  },
  tr: {
    code: "tr",
    country: "Turkey",
    registries: ["Türkiye Ticaret Sicili Gazetesi", "OpenCorporates"],
    registryUrl: "https://www.ticaretsicil.gov.tr/",
    scamTerms: ["dolandırıcılık", "şikayet"],
  },
  ae: {
    code: "ae",
    country: "United Arab Emirates",
    registries: ["National Economic Register (NER)", "OpenCorporates"],
    registryUrl: "https://ner.economy.ae/",
    scamTerms: ["scam", "fraud"],
  },
  za: {
    code: "za",
    country: "South Africa",
    registries: ["CIPC", "OpenCorporates"],
    registryUrl: "https://www.cipc.co.za/",
    scamTerms: ["scam", "fraud"],
  },
};

/** EU members not listed above still get the EU VIES check. */
const EU_CODES = new Set([
  "at", "be", "bg", "hr", "cy", "cz", "dk", "ee", "fi", "fr", "de", "gr", "hu", "ie", "it", "lv",
  "lt", "lu", "mt", "nl", "pl", "pt", "ro", "sk", "si", "es", "se",
]);

export const US_STATES: UsState[] = [
  ["AL", "Alabama"], ["AK", "Alaska"], ["AZ", "Arizona"], ["AR", "Arkansas"], ["CA", "California"],
  ["CO", "Colorado"], ["CT", "Connecticut"], ["DE", "Delaware"], ["DC", "District of Columbia"],
  ["FL", "Florida"], ["GA", "Georgia"], ["HI", "Hawaii"], ["ID", "Idaho"], ["IL", "Illinois"],
  ["IN", "Indiana"], ["IA", "Iowa"], ["KS", "Kansas"], ["KY", "Kentucky"], ["LA", "Louisiana"],
  ["ME", "Maine"], ["MD", "Maryland"], ["MA", "Massachusetts"], ["MI", "Michigan"], ["MN", "Minnesota"],
  ["MS", "Mississippi"], ["MO", "Missouri"], ["MT", "Montana"], ["NE", "Nebraska"], ["NV", "Nevada"],
  ["NH", "New Hampshire"], ["NJ", "New Jersey"], ["NM", "New Mexico"], ["NY", "New York"],
  ["NC", "North Carolina"], ["ND", "North Dakota"], ["OH", "Ohio"], ["OK", "Oklahoma"], ["OR", "Oregon"],
  ["PA", "Pennsylvania"], ["RI", "Rhode Island"], ["SC", "South Carolina"], ["SD", "South Dakota"],
  ["TN", "Tennessee"], ["TX", "Texas"], ["UT", "Utah"], ["VT", "Vermont"], ["VA", "Virginia"],
  ["WA", "Washington"], ["WV", "West Virginia"], ["WI", "Wisconsin"], ["WY", "Wyoming"],
].map(([code, name]) => ({ code, name }));

/**
 * Official state business-entity search pages for the states where the URL
 * is stable. Other states fall back to a web search for the state's
 * Secretary of State business search.
 */
const US_STATE_REGISTRY_URLS: Record<string, string> = {
  CA: "https://bizfileonline.sos.ca.gov/search/business",
  DE: "https://icis.corp.delaware.gov/ecorp/entitysearch/namesearch.aspx",
  FL: "https://search.sunbiz.org/Inquiry/CorporationSearch/ByName",
  NJ: "https://www.njportal.com/DOR/BusinessNameSearch/",
  NY: "https://apps.dos.ny.gov/publicInquiry/",
  TX: "https://mycpa.cpa.state.tx.us/coa/",
  GA: "https://ecorp.sos.ga.gov/BusinessSearch",
  IL: "https://apps.ilsos.gov/businessentitysearch/",
  WA: "https://ccfs.sos.wa.gov/",
  NV: "https://esos.nv.gov/EntitySearch/OnlineEntitySearch",
  OH: "https://businesssearch.ohiosos.gov/",
  PA: "https://file.dos.pa.gov/search/business",
  MA: "https://corp.sec.state.ma.us/corpweb/CorpSearch/CorpSearch.aspx",
  MI: "https://mibusinessregistry.lara.state.mi.us/search/business",
  NC: "https://www.sosnc.gov/online_services/search/by_title/_Business_Registration",
  VA: "https://cis.scc.virginia.gov/EntitySearch/Index",
  CO: "https://www.coloradosos.gov/biz/BusinessEntityCriteriaExt.do",
  AZ: "https://ecorp.azcc.gov/EntitySearch/Index",
  WY: "https://wyobiz.wyo.gov/Business/FilingSearch.aspx",
};

const TLD_TO_CODE: Record<string, string> = {
  id: "id", uk: "gb", gb: "gb", kr: "kr", cn: "cn", hk: "hk", tw: "tw", jp: "jp", vn: "vn",
  th: "th", my: "my", sg: "sg", ph: "ph", in: "in", pk: "pk", au: "au", nz: "nz", ca: "ca",
  mx: "mx", br: "br", de: "de", fr: "fr", it: "it", es: "es", nl: "nl", tr: "tr", ae: "ae",
  za: "za", us: "us",
};

/** Country names / common spellings found in addresses -> code. */
const COUNTRY_NAMES: [RegExp, string][] = [
  [/\b(united states|u\.s\.a?\.?|usa)\b/i, "us"],
  [/\bindonesia\b|\bjakarta\b|\bsurabaya\b|\bbandung\b|\btangerang\b|\bbekasi\b|\bbogor\b/i, "id"],
  [/\b(united kingdom|england|scotland|wales|great britain|london)\b/i, "gb"],
  [/\b(south korea|korea|seoul|busan|incheon)\b/i, "kr"],
  [/\bhong kong\b/i, "hk"],
  [/\btaiwan\b|\btaipei\b/i, "tw"],
  [/\bchina\b|\bguangzhou\b|\bshenzhen\b|\bshanghai\b|\bbeijing\b|\byiwu\b|\bxuchang\b|\bqingdao\b/i, "cn"],
  [/\bjapan\b|\btokyo\b|\bosaka\b/i, "jp"],
  [/\bviet ?nam\b|\bhanoi\b|\bho chi minh\b/i, "vn"],
  [/\bthailand\b|\bbangkok\b/i, "th"],
  [/\bmalaysia\b|\bkuala lumpur\b/i, "my"],
  [/\bsingapore\b/i, "sg"],
  [/\bphilippines\b|\bmanila\b/i, "ph"],
  [/\bindia\b|\bmumbai\b|\bdelhi\b|\bbangalore\b|\bchennai\b/i, "in"],
  [/\bpakistan\b|\bkarachi\b|\blahore\b|\bsialkot\b/i, "pk"],
  [/\baustralia\b|\bsydney\b|\bmelbourne\b/i, "au"],
  [/\bnew zealand\b|\bauckland\b/i, "nz"],
  [/\bcanada\b|\btoronto\b|\bvancouver\b|\bmontreal\b/i, "ca"],
  [/\bmexico\b|\bméxico\b/i, "mx"],
  [/\bbrazil\b|\bbrasil\b|\bs[aã]o paulo\b/i, "br"],
  [/\bgermany\b|\bdeutschland\b|\bberlin\b|\bhamburg\b|\bmunich\b|\bmünchen\b/i, "de"],
  [/\bfrance\b|\bparis\b/i, "fr"],
  [/\bitaly\b|\bitalia\b|\bmilan\b|\bmilano\b/i, "it"],
  [/\bspain\b|\bespaña\b|\bmadrid\b|\bbarcelona\b/i, "es"],
  [/\bnetherlands\b|\bholland\b|\bamsterdam\b|\brotterdam\b/i, "nl"],
  [/\bturkey\b|\btürkiye\b|\bistanbul\b/i, "tr"],
  [/\bunited arab emirates\b|\buae\b|\bdubai\b|\babu dhabi\b/i, "ae"],
  [/\bsouth africa\b|\bjohannesburg\b|\bcape town\b/i, "za"],
];

/** "www.shop.example.co.id" -> "example.co.id" (handles common two-level suffixes). */
export function registrableDomain(input: string): string {
  let host = String(input || "").trim().toLowerCase();
  if (!host) return "";
  try {
    if (/^[a-z]+:\/\//.test(host)) host = new URL(host).hostname;
  } catch {
    /* keep as typed */
  }
  host = host.replace(/^www\./, "").replace(/[/:?#].*$/, "").replace(/\.$/, "");
  const labels = host.split(".").filter(Boolean);
  if (labels.length <= 2) return labels.join(".");
  const lastTwo = labels.slice(-2).join(".");
  const secondLevel = /^(co|com|net|org|or|ac|gov|go|ne|edu|biz|web|my|sch|ltd|plc)\.[a-z]{2}$/;
  return secondLevel.test(lastTwo) ? labels.slice(-3).join(".") : lastTwo;
}

function findUsState(location: string): UsState | null {
  const loc = location || "";
  // "City, NJ 07074" / "NJ 07074-1234" / ", NJ"
  const abbr = loc.match(/\b([A-Z]{2})\s+\d{5}(?:-\d{4})?\b/) || loc.match(/,\s*([A-Z]{2})\b(?!\s*[a-z])/);
  if (abbr) {
    const s = US_STATES.find((st) => st.code === abbr[1]);
    if (s) return s;
  }
  for (const s of US_STATES) {
    if (new RegExp(`\\b${s.name}\\b`, "i").test(loc)) return s;
  }
  return null;
}

/** ccTLDs widely used as generic names (.io, .ai, .co...): not a country signal. */
const VANITY_TLDS = new Set(["io", "ai", "co", "tv", "me", "ly", "fm", "gg", "cc", "ws", "to", "sh", "ac", "la", "so", "gl", "vc", "app", "dev", "xyz"]);

export interface CountryHints {
  /** A phone number from the website; its +country code is used. */
  phone?: string;
  /** Other website text (page title, extracted fields) that may name the country. */
  text?: string;
}

/**
 * The company's jurisdiction, from (in order): the location (country/city
 * name, US state, or any country's name at its end), the phone's
 * international code, the domain's ccTLD, then country names in other
 * website text.
 */
export function detectCountry(location: string, domain: string, hints: CountryHints = {}): CountryDetection {
  const loc = String(location || "").trim();
  const usable = loc && !/^not listed$/i.test(loc);

  // 1. An explicit country / city name in the location.
  if (usable) {
    for (const [re, code] of COUNTRY_NAMES) {
      if (re.test(loc)) {
        const usState = code === "us" ? findUsState(loc) : null;
        return { country: REGISTRIES[code], usState, basis: `location: ${loc}` };
      }
    }
    // 2. A US state + ZIP pattern.
    const usState = findUsState(loc);
    // ...or "City, ST" ending in an uppercase state code (e.g. "Austin, TX").
    if (
      usState &&
      (/\b\d{5}(?:-\d{4})?\b/.test(loc) ||
        new RegExp(`\\b${usState.name}\\b`, "i").test(loc) ||
        /,\s*[A-Z]{2}\.?\s*$/.test(loc))
    ) {
      return { country: REGISTRIES.us, usState, basis: `location: ${loc}` };
    }
    // Any other country named at the end ("Santiago, Chile").
    const named = registryFor(countryFromTrailingName(loc));
    if (named) return { country: named, usState: null, basis: `location: ${loc}` };
  }

  // 2b. The phone's international calling code (+82, +62, +49...).
  const byPhone = registryFor(countryFromPhone(hints.phone ?? ""));
  if (byPhone) return { country: byPhone, usState: null, basis: `phone: ${String(hints.phone).trim()}` };

  // 3. The domain's country-code TLD.
  const reg = registrableDomain(domain);
  const tld = reg.split(".").pop() || "";
  const code = TLD_TO_CODE[tld];
  if (code) return { country: REGISTRIES[code], usState: null, basis: `domain: .${reg.split(".").slice(1).join(".")}` };
  const byTld = VANITY_TLDS.has(tld) || EU_CODES.has(tld) ? null : registryFor(tld);
  if (byTld) return { country: byTld, usState: null, basis: `domain: .${reg.split(".").slice(1).join(".")}` };
  if (EU_CODES.has(tld)) {
    return {
      country: {
        code: tld,
        country: `EU member (.${tld})`,
        registries: ["National business register", "EU VIES VAT check", "OpenCorporates"],
        registryUrl: "https://ec.europa.eu/taxation_customs/vies/",
        scamTerms: ["scam", "fraud"],
      },
      usState: null,
      basis: `domain: .${tld}`,
    };
  }
  // 4. A country or city named elsewhere on the website.
  const text = String(hints.text || "");
  if (text) {
    for (const [re, c] of COUNTRY_NAMES) {
      if (c !== "us" && re.test(text)) return { country: REGISTRIES[c], usState: null, basis: "website content" };
    }
  }
  return { country: null, usState: null, basis: "unknown (generic domain, no usable location)" };
}

export interface VerificationLinks {
  usRegistryUrl: string;
  localRegistryUrl: string;
  openCorporatesUrl: string;
  bbbOrScamSearchUrl: string;
}

export function buildVerificationLinks(companyName: string, detection: CountryDetection): VerificationLinks {
  const q = enc(companyName || "");
  const { country, usState } = detection;
  const isUs = country?.code === "us";

  const usRegistryUrl = usState
    ? US_STATE_REGISTRY_URLS[usState.code] ||
      `https://www.google.com/search?q=${enc(`${usState.name} secretary of state business entity search "${companyName}"`)}`
    : `https://opencorporates.com/companies/us?q=${q}`;

  const localRegistryUrl =
    country && !isUs ? country.registryUrl.replace("{q}", q) : "";

  const ocJurisdiction = isUs ? (usState ? `us_${usState.code.toLowerCase()}` : "us") : country?.code || "";
  const openCorporatesUrl = ocJurisdiction
    ? `https://opencorporates.com/companies/${ocJurisdiction}?q=${q}`
    : `https://opencorporates.com/companies?q=${q}`;

  const bbbOrScamSearchUrl =
    isUs || !country
      ? `https://www.bbb.org/search?find_text=${q}&find_country=USA`
      : `https://www.google.com/search?q=${enc(
          `"${companyName}" ${country.scamTerms.map((t) => (t.includes(" ") ? `"${t}"` : t)).join(" OR ")}`
        )}`;

  return { usRegistryUrl, localRegistryUrl, openCorporatesUrl, bbbOrScamSearchUrl };
}

// ---------- any-country inference ----------

/** International calling codes -> ISO code (longest prefix wins; +1 is left out: US or Canada). */
const CALLING_CODES: Record<string, string> = {
  "7": "ru", "20": "eg", "27": "za", "30": "gr", "31": "nl", "32": "be", "33": "fr", "34": "es", "36": "hu",
  "39": "it", "40": "ro", "41": "ch", "43": "at", "44": "gb", "45": "dk", "46": "se", "47": "no", "48": "pl",
  "49": "de", "51": "pe", "52": "mx", "54": "ar", "55": "br", "56": "cl", "57": "co", "58": "ve", "60": "my",
  "61": "au", "62": "id", "63": "ph", "64": "nz", "65": "sg", "66": "th", "81": "jp", "82": "kr", "84": "vn",
  "86": "cn", "90": "tr", "91": "in", "92": "pk", "93": "af", "94": "lk", "95": "mm", "98": "ir",
  "212": "ma", "213": "dz", "216": "tn", "233": "gh", "234": "ng", "251": "et", "254": "ke", "255": "tz",
  "256": "ug", "351": "pt", "352": "lu", "353": "ie", "354": "is", "356": "mt", "357": "cy", "358": "fi",
  "359": "bg", "370": "lt", "371": "lv", "372": "ee", "380": "ua", "381": "rs", "385": "hr", "386": "si",
  "420": "cz", "421": "sk", "502": "gt", "503": "sv", "504": "hn", "505": "ni", "506": "cr", "507": "pa",
  "591": "bo", "593": "ec", "595": "py", "598": "uy", "852": "hk", "853": "mo", "855": "kh", "856": "la",
  "880": "bd", "886": "tw", "960": "mv", "961": "lb", "962": "jo", "965": "kw", "966": "sa", "968": "om",
  "971": "ae", "972": "il", "973": "bh", "974": "qa", "977": "np", "994": "az", "995": "ge", "998": "uz",
};

/** "+82 2-390-6114" / "0082 ..." -> "kr"; "" when there is no international prefix. */
export function countryFromPhone(phone: string): string {
  const m = String(phone || "").match(/(?:^|[^\d])(?:\+|00)\s*\(?(\d[\d\s().-]{6,})/);
  if (!m) return "";
  const digits = m[1].replace(/\D/g, "");
  for (const len of [3, 2, 1]) {
    const code = CALLING_CODES[digits.slice(0, len)];
    if (code) return code;
  }
  return "";
}

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" });
  } catch {
    return null;
  }
})();

/** English country name for an ISO code ("kr" -> "South Korea"), or the code in upper case. */
function countryName(code: string): string {
  try {
    const n = regionNames?.of(code.toUpperCase());
    if (n && n.toUpperCase() !== code.toUpperCase()) return n;
  } catch {
    /* unknown code */
  }
  return code.toUpperCase();
}

/**
 * Registry info for any country: a known entry, or a generic one that asks
 * the model to find the country's own registry, filing portal and exchange.
 */
export function registryFor(code: string): RegistryInfo | null {
  const c = String(code || "").toLowerCase();
  if (!/^[a-z]{2}$/.test(c)) return null;
  if (REGISTRIES[c]) return REGISTRIES[c];
  const name = countryName(c);
  if (name === c.toUpperCase()) return null;
  return {
    code: c,
    country: name,
    registries: [
      `${name}'s official government corporate registry`,
      "its financial-regulator filing portal and national stock exchange",
      ...(EU_CODES.has(c) ? ["EU VIES VAT check"] : []),
      "OpenCorporates",
    ],
    registryUrl: `https://opencorporates.com/companies/${c}?q={q}`,
    scamTerms: ["scam", "fraud"],
  };
}

/** Every country's English name -> code, for a location's last part ("..., Chile"). */
const ALL_COUNTRY_NAMES: [string, string][] = (() => {
  const out: [string, string][] = [];
  for (let a = 65; a <= 90; a++)
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b).toLowerCase();
      const name = countryName(code);
      if (name !== code.toUpperCase() && !/unknown|world|europe|union|nations/i.test(name)) out.push([name.toLowerCase(), code]);
    }
  return out.sort((x, y) => y[0].length - x[0].length);
})();

/** A location's trailing country name, for any country ("Santiago, Chile" -> "cl"). */
function countryFromTrailingName(text: string): string {
  const last = String(text || "").split(/[,\n]/).pop()?.trim().toLowerCase().replace(/[.\s]+$/, "") ?? "";
  if (!last) return "";
  const hit = ALL_COUNTRY_NAMES.find(([name]) => last === name || last.endsWith(` ${name}`));
  return hit ? hit[1] : "";
}
