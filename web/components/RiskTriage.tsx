import { Ban, ShieldAlert, ShieldCheck, ShieldQuestion, type LucideIcon } from "lucide-react";

/**
 * Static previews of the Page2Sheet extension's "Legitimacy & risk" review card
 * for its three outcomes. Companies, domains and findings are fictional; the
 * labels, badges and ✓/✗ rows mirror the real extension UI (extension/popup.js).
 */

type Tone = "green" | "amber" | "red";

type Check = { ok: boolean; text: string; src?: string };

type Scenario = {
  tone: Tone;
  status: "Verified" | "Needs Review" | "High Risk";
  icon: LucideIcon;
  caseLabel: string;
  headline: string;
  explain: string;
  outcome: string;
  company: string;
  domain: string;
  country: string;
  domainAge: string;
  entity: string;
  checks: Check[];
  redFlags: string[];
  summary: string;
};

const scenarios: Scenario[] = [
  {
    tone: "green",
    status: "Verified",
    icon: ShieldCheck,
    caseLabel: "Case 1",
    headline: "Official records match the website",
    explain:
      "An official corporate registry, CIN / registration ID or exchange filing matches the website, with zero severe red flags.",
    outcome: "Auto-enrichment from official records is enabled.",
    company: "Northwind Industrial Supply, Inc.",
    domain: "northwind-supply.example",
    country: "United States (New Jersey)",
    domainAge: "14.2 years",
    entity: "Exact: registry record lists the website's domain",
    checks: [
      { ok: true, text: "Company Name matches NJ business registry", src: "registry" },
      { ok: true, text: "Location matches registered office address", src: "registry" },
      { ok: true, text: "Contact Email domain matches website", src: "website" },
    ],
    redFlags: [],
    summary: "Active NJ corporation since 2011; registry, BBB profile and website agree.",
  },
  {
    tone: "amber",
    status: "Needs Review",
    icon: ShieldQuestion,
    caseLabel: "Case 2",
    headline: "Close, but not proven",
    explain:
      "Same-name entities in the same jurisdiction, a newly registered domain with a thin footprint, or a partial mismatch.",
    outcome: "A buyer confirms in seconds via the ↗ Source links.",
    company: "Harbor Point Trading Co.",
    domain: "harborpoint-trade.example",
    country: "Vietnam",
    domainAge: "0.4 years",
    entity: "Ambiguous: 2 registered entities share this name",
    checks: [
      { ok: true, text: "Company Name found in national business registry", src: "registry" },
      { ok: false, text: "No registry record lists this domain or address", src: "registry" },
    ],
    redFlags: ["Similar entity names found in registry without domain/address match — verify manually"],
    summary: "Likely legitimate trader, but the matching legal entity needs a human check.",
  },
  {
    tone: "red",
    status: "High Risk",
    icon: ShieldAlert,
    caseLabel: "Case 3",
    headline: "Serious findings surface first",
    explain:
      "Live search uncovers bankruptcy / default filings, dissolved or inactive corporate status, regulatory sanctions or fraud alerts.",
    outcome: "Registry enrichment is blocked and a risk warning is flagged immediately.",
    company: "Brightline Components Ltd.",
    domain: "brightline-components.example",
    country: "United Kingdom",
    domainAge: "6.8 years",
    entity: "Exact: company number stated on the website",
    checks: [
      { ok: false, text: "Registry status: Dissolved (struck off)", src: "registry" },
      { ok: false, text: "Liquidation notice found in official gazette", src: "gazette" },
    ],
    redFlags: ["Company dissolved; website still taking orders", "Insolvency filing in the last 12 months"],
    summary: "Do not onboard: the registered entity is dissolved and in liquidation.",
  },
];

const toneStyles: Record<Tone, { badge: string; ring: string; head: string; icon: string }> = {
  green: {
    badge: "border-green-200 bg-green-50 text-green-700",
    ring: "border-green-300",
    head: "bg-green-50",
    icon: "text-green-700",
  },
  amber: {
    badge: "border-amber-200 bg-amber-50 text-amber-700",
    ring: "border-amber-300",
    head: "bg-amber-50",
    icon: "text-amber-700",
  },
  red: {
    badge: "border-red-200 bg-red-50 text-red-700",
    ring: "border-red-300",
    head: "bg-red-50",
    icon: "text-red-700",
  },
};

/** Mirrors the extension's slate-on-white "Legitimacy & risk" card. */
function ReviewCardPreview({ s }: { s: Scenario }) {
  const t = toneStyles[s.tone];
  return (
    <div
      className="rounded-xl border border-slate-200 bg-white p-3 text-[12px] text-slate-700 shadow-sm"
      role="img"
      aria-label={`Example Page2Sheet review card with status ${s.status}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="font-semibold text-slate-900">Legitimacy &amp; risk</span>
        <span className="text-[11px] text-slate-500">↻ Re-check</span>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${t.badge}`}>{s.status}</span>
        <span className="font-semibold text-slate-700">{s.country}</span>
      </div>
      <p className="mt-1 truncate text-[11px] text-slate-500">
        {s.company} · {s.domain}
      </p>

      <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-2 gap-y-1">
        <dt className="font-semibold text-slate-500">Domain age</dt>
        <dd>{s.domainAge}</dd>
        <dt className="font-semibold text-slate-500">Entity match</dt>
        <dd className={s.tone === "amber" ? "text-amber-700" : s.tone === "green" ? "text-green-700" : ""}>{s.entity}</dd>
      </dl>

      <p className="mt-2.5 font-semibold text-slate-700">Cross-check vs. official records</p>
      <ul className="mt-1 space-y-1">
        {s.checks.map((c) => (
          <li key={c.text} className="flex items-baseline gap-1.5">
            <span className={`shrink-0 font-bold ${c.ok ? "text-green-700" : "text-red-700"}`} aria-hidden>
              {c.ok ? "✓" : "✗"}
            </span>
            <span className="min-w-0 flex-1">{c.text}</span>
            {c.src && <span className="shrink-0 text-[10px] text-slate-500">{c.src}</span>}
          </li>
        ))}
      </ul>

      {s.redFlags.length > 0 && (
        <>
          <p className="mt-2.5 font-semibold text-red-700">Red flags</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-4">
            {s.redFlags.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </>
      )}

      <div className="mt-2.5 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1.5">
        <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">Verification Summary</p>
        <p className="mt-0.5 text-slate-700">{s.summary}</p>
      </div>
    </div>
  );
}

export default function RiskTriage() {
  return (
    <div className="grid gap-5 lg:grid-cols-3">
      {scenarios.map((s) => {
        const t = toneStyles[s.tone];
        const Icon = s.icon;
        return (
          <article key={s.status} className={`flex flex-col overflow-hidden rounded-2xl border-2 ${t.ring} bg-card shadow-sm`}>
            <div className={`${t.head} border-b border-neutral-200 px-5 py-4`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs font-semibold text-neutral-800">{s.caseLabel}</span>
                <span className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-bold ${t.badge}`}>
                  <Icon className="size-3.5" aria-hidden /> {s.status}
                </span>
              </div>
              <h3 className="mt-2 text-lg font-semibold text-black">{s.headline}</h3>
              <p className="mt-1 text-sm leading-relaxed text-neutral-900">{s.explain}</p>
              <p className={`mt-2 flex items-start gap-1.5 text-sm font-semibold ${t.icon}`}>
                {s.tone === "red" ? (
                  <Ban className="mt-0.5 size-4 shrink-0" aria-hidden />
                ) : (
                  <Icon className="mt-0.5 size-4 shrink-0" aria-hidden />
                )}
                <span>{s.outcome}</span>
              </p>
            </div>
            <div className="flex flex-1 flex-col bg-stone-50 p-4">
              <ReviewCardPreview s={s} />
            </div>
          </article>
        );
      })}
    </div>
  );
}
