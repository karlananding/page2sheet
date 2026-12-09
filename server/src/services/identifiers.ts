/**
 * Registration IDs a website states about itself (CIN, company / registration
 * numbers, tax IDs, tickers), found in the text sent for extraction. The
 * legitimacy check matches them against registry and exchange records.
 */

// India's Corporate Identification Number, e.g. L17110GJ1985PLC033271.
const INDIA_CIN_RE = /\b[LU]\d{5}[A-Z]{2}\d{4}[A-Z]{3}\d{6}\b/g;

// "<label>: <value>" for common registration labels, in several languages.
const LABELED_ID_RE = new RegExp(
  String.raw`(?:^|[\s(|,;])(CIN|LLPIN|GSTIN|CRN|Company\s+(?:Reg(?:istration)?\.?\s*)?(?:No|Number)|Reg(?:istration)?\.?\s*(?:No|Number)|Registered\s+(?:No|Number)|Corporate\s+Number|Business\s+Registration\s+(?:No|Number)|法人番号|사업자등록번호|법인등록번호|統一編號|统一社会信用代码|NIB|NPWP|ABN|ACN|UEN|EIN|KvK|HRB|HRA|SIREN|SIRET|CNPJ|RFC|NIF|CIF|VAT\s*(?:No|ID|Reg(?:istration)?\s*No)?|Stock\s+Code|Ticker|NSE|BSE|KRX|KOSPI|KOSDAQ|IDX|TSE|TWSE|SGX|HKEX|NYSE|NASDAQ|ISIN)\.?\s*[:#.\-]?\s*([A-Z0-9][A-Z0-9./-]*(?:[ ][0-9][A-Z0-9./-]*)*)`,
  "gim"
);

export function extractIdentifiers(pageText: string): string[] {
  const text = String(pageText || "").slice(0, 200000);
  const out = new Map<string, string>(); // key -> "LABEL: value"
  const add = (label: string, raw: string) => {
    // Stop at the next word-like label ("CIN L171... Tel +91 ..." keeps the ID only).
    const value = raw.trim().split(/\s{2,}|\s(?=[A-Za-z]{3,}\b)/)[0].replace(/[./-]+$/, "");
    const key = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
    if (key.length < 4 || key.length > 24 || !/\d/.test(key) || out.has(key)) return;
    out.set(key, `${label.replace(/\s+/g, " ").trim()}: ${value}`);
  };
  for (const m of text.matchAll(INDIA_CIN_RE)) add("CIN", m[0]);
  for (const m of text.matchAll(LABELED_ID_RE)) add(m[1], m[2]);
  return [...out.values()].slice(0, 8);
}
