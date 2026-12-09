import {
  ArrowRight,
  ArrowUpRight,
  Clock,
  Code,
  FileSpreadsheet,
  Globe,
  Landmark,
  Link2,
  MousePointerClick,
  Network,
  Play,
  ScanSearch,
  ShieldCheck,
  UserCheck,
  type LucideIcon,
} from "lucide-react";
import RiskTriage from "@/components/RiskTriage";

const PORTFOLIO = "https://gunukim.com";
const GITHUB = "https://github.com/karlananding";
const VIDEO_SRC = "/videos/page2sheet-demo.mp4";
const POSTER_SRC = "/videos/page2sheet-demo-poster.jpg";

const badges: { icon: LucideIcon; label: string }[] = [
  { icon: Code, label: "Chrome Extension + Node/TypeScript" },
  { icon: Globe, label: "Sitemap + Live Web Grounding" },
  { icon: Landmark, label: "Global Registry Verification" },
  { icon: UserCheck, label: "Human-in-the-Loop" },
];

const steps: { icon: LucideIcon; title: string; body: string; detail: string[] }[] = [
  {
    icon: Network,
    title: "Sitemap-First Automated Discovery",
    body: "Scans robots.txt, /sitemap.xml (including child sitemap indexes), and multi-line footer blocks to surface hidden corporate and contact pages automatically.",
    detail: ["robots.txt", "sitemap index", "footer blocks", "Contact Form Only"],
  },
  {
    icon: Landmark,
    title: "Official Registry Cross-Grounding",
    body: "Dynamically resolves each company's country jurisdiction and cross-checks website claims against legitimate government registries, stock exchanges, and BBB records to prevent false-positive entity matches.",
    detail: ["Jurisdiction detection", "Entity gate: Exact / Ambiguous", "BBB & exchanges"],
  },
  {
    icon: MousePointerClick,
    title: "HITL ↗ Source Jump & Live Highlight",
    body: "Links every extracted field back to its exact source page, auto-scrolling and highlighting the supporting text on the live site for instant human verification.",
    detail: ["Per-field source URL", "Auto-scroll", "Evidence highlight"],
  },
  {
    icon: FileSpreadsheet,
    title: "One-Click Google Sheets Sync",
    body: "Unlocks export once verification finishes, writing structured firmographics, fit ratings, verification status, registry proof URLs, and field source URLs into a single clean row.",
    detail: ["Fit rating", "Legitimacy status", "Proof & source URLs"],
  },
];

const card = "rounded-2xl border border-neutral-300 bg-card shadow-sm";
const btnPrimary =
  "inline-flex items-center gap-2 rounded-xl bg-neutral-950 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-black";
const btnSecondary =
  "inline-flex items-center gap-2 rounded-xl border border-neutral-400 bg-white px-4 py-2.5 text-sm font-semibold text-black shadow-sm hover:border-black hover:bg-amber-50";

function SectionHeading({ id, eyebrow, title, subtitle }: { id?: string; eyebrow: string; title: string; subtitle?: string }) {
  return (
    <div id={id} className="scroll-mt-24">
      <p className="text-xs font-semibold uppercase tracking-[0.14em] text-accent">{eyebrow}</p>
      <h2 className="mt-1.5 text-2xl font-bold tracking-tight text-black sm:text-3xl">{title}</h2>
      {subtitle && <p className="mt-2 max-w-3xl text-neutral-900">{subtitle}</p>}
    </div>
  );
}

function Bullets({ items }: { items: string[] }) {
  return (
    <ul className="mt-2 space-y-1.5 text-sm text-neutral-900">
      {items.map((t) => (
        <li key={t} className="flex gap-2">
          <span aria-hidden className="text-accent">•</span>
          <span>{t}</span>
        </li>
      ))}
    </ul>
  );
}

function DemoVideo() {
  return (
    <section id="demo" aria-labelledby="demo-title" className="scroll-mt-24 space-y-4">
      {/* Callout header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:gap-4">
        <span className="inline-flex w-fit shrink-0 items-center gap-2 rounded-full bg-neutral-950 py-1.5 pr-3.5 pl-1.5 text-xs font-bold tracking-[0.12em] text-white shadow-sm">
          <span className="inline-flex size-6 items-center justify-center rounded-full bg-accent-bright text-neutral-950">
            <Play className="size-3.5 translate-x-px fill-current" aria-hidden />
          </span>
          <span id="demo-title">LIVE TEST DEMO (1:26)</span>
        </span>
        <p className="text-sm leading-relaxed text-neutral-900 sm:text-base">
          Watch an unedited live test run: sitemap extraction, official registry verification, source highlighting, and
          Google Sheets export.
        </p>
      </div>

      {/* Framed player */}
      <figure className="rounded-2xl border-2 border-stone-300/90 bg-stone-900 p-1.5 shadow-xl">
        <div className="flex items-center gap-2 px-2.5 pt-1 pb-2">
          <span className="hidden gap-1.5 sm:flex" aria-hidden>
            <span className="size-2.5 rounded-full bg-stone-600" />
            <span className="size-2.5 rounded-full bg-stone-600" />
            <span className="size-2.5 rounded-full bg-stone-600" />
          </span>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-red-600 px-2 py-0.5 text-[10px] font-bold tracking-wider text-white">
            <span className="size-1.5 rounded-full bg-white" aria-hidden /> LIVE TEST
          </span>
          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-stone-300">
            page2sheet-demo.mp4 · Chrome extension → Google Sheets
          </span>
          <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[11px] text-stone-300">
            <Clock className="size-3" aria-hidden /> 1:26
          </span>
        </div>
        <video
          className="block aspect-[1918/1028] w-full rounded-xl bg-black"
          src={VIDEO_SRC}
          poster={POSTER_SRC}
          controls
          playsInline
          preload="metadata"
          aria-label="Page2Sheet live test demo: extracting, verifying, and exporting a vendor to Google Sheets"
        >
          Your browser can&apos;t play this video.{" "}
          <a href={VIDEO_SRC} className="underline">
            Download the demo (MP4)
          </a>
          .
        </video>
      </figure>
    </section>
  );
}

export default function Home() {
  return (
    <>
      {/* Top bar */}
      <header className="sticky top-0 z-20 border-b border-neutral-300 bg-background/85 backdrop-blur">
        <nav className="mx-auto flex max-w-6xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
          <a href="#top" className="flex items-center gap-2 font-bold text-black">
            <span className="inline-flex size-7 items-center justify-center rounded-lg bg-neutral-950 text-white">
              <FileSpreadsheet className="size-4" aria-hidden />
            </span>
            Page2Sheet
          </a>
          <div className="flex items-center gap-1 text-sm font-medium text-black sm:gap-2">
            <a href="#demo" className="hidden rounded-lg px-2.5 py-1.5 hover:bg-stone-100 sm:inline">
              Demo
            </a>
            <a href="#risk-triage" className="hidden rounded-lg px-2.5 py-1.5 hover:bg-stone-100 md:inline">
              Risk triage
            </a>
            <a href="#workflow" className="hidden rounded-lg px-2.5 py-1.5 hover:bg-stone-100 sm:inline">
              Workflow
            </a>
            <a href="#why-it-exists" className="hidden rounded-lg px-2.5 py-1.5 hover:bg-stone-100 md:inline">
              Why HITL
            </a>
            <a
              href={PORTFOLIO}
              className="inline-flex items-center gap-1 rounded-lg border border-neutral-400 bg-white px-2.5 py-1.5 font-semibold hover:border-black"
            >
              gunukim.com <ArrowUpRight className="size-3.5" aria-hidden />
            </a>
          </div>
        </nav>
      </header>

      <main id="top" className="mx-auto w-full max-w-6xl flex-1 space-y-16 px-4 py-8 sm:px-6 sm:py-12">
        {/* 1. Hero */}
        <div className="space-y-8">
          <section className={`${card} p-5 sm:p-10`}>
            <p className="inline-flex items-center gap-1.5 rounded-full border border-neutral-300 bg-accent-soft px-3 py-1 text-xs font-semibold text-accent-ink">
              <ScanSearch className="size-3.5" aria-hidden /> AI procurement tool · built by Gunu Kim
            </p>
            <h1 className="mt-4 text-4xl font-bold tracking-tight text-black sm:text-6xl">Page2Sheet</h1>
            <p className="mt-3 max-w-3xl text-lg font-semibold text-neutral-950 sm:text-2xl">
              Verified B2B Vendor &amp; Lead Intelligence, Straight to Google Sheets
            </p>
            <p className="mt-4 max-w-3xl leading-relaxed text-neutral-900">
              Open any company website, click once, and Page2Sheet finds the contact details buried across subpages,
              checks the company against official registries, links every value to its evidence, and logs one reviewed
              row to your sourcing sheet.
            </p>

            <ul className="mt-5 flex flex-wrap gap-2" aria-label="Highlights">
              {badges.map(({ icon: Icon, label }) => (
                <li
                  key={label}
                  className="inline-flex items-center gap-1.5 rounded-full border border-neutral-300 bg-stone-100 px-3 py-1 text-xs font-semibold text-black"
                >
                  <Icon className="size-3.5 text-accent" aria-hidden /> {label}
                </li>
              ))}
            </ul>

            <div className="mt-6 flex flex-wrap gap-3">
              <a href="#demo" className={btnPrimary}>
                <Play className="size-4 fill-current" aria-hidden /> Watch the live test
              </a>
              <a href="#risk-triage" className={btnSecondary}>
                See risk triage <ArrowRight className="size-4" aria-hidden />
              </a>
              <a href={GITHUB} target="_blank" rel="noopener noreferrer" className={btnSecondary}>
                <Code className="size-4" aria-hidden /> GitHub
              </a>
            </div>
          </section>

          {/* 2. Framed live test demo */}
          <DemoVideo />
        </div>

        {/* 3. Legitimacy & risk triage */}
        <section className="space-y-6">
          <SectionHeading
            id="risk-triage"
            eyebrow="Legitimacy & risk verification"
            title="Legitimacy & Risk Triage: Three Real-World Outcomes"
            subtitle="Before anything is saved, the Entity Resolution Gate proves a registry record belongs to this website's company, then sorts the vendor into one of three outcomes so procurement teams know exactly where human attention is needed."
          />
          <RiskTriage />
          <p className="text-xs text-neutral-800">
            Review cards are illustrative previews of the extension UI with fictional companies and domains.
          </p>
        </section>

        {/* 4. Workflow */}
        <section className="space-y-6">
          <SectionHeading
            id="workflow"
            eyebrow="How it works"
            title="The 4-step core workflow"
            subtitle="From an open company website to one verified, source-linked row in Google Sheets."
          />
          <ol className="grid gap-5 md:grid-cols-2">
            {steps.map(({ icon: Icon, title, body, detail }, i) => (
              <li key={title} className={`${card} flex flex-col p-6`}>
                <div className="flex items-center gap-3">
                  <span className="inline-flex size-9 items-center justify-center rounded-lg border border-neutral-300 bg-amber-100 text-black">
                    <Icon className="size-5" aria-hidden />
                  </span>
                  <span className="font-mono text-sm font-semibold text-neutral-800">Step {i + 1}</span>
                </div>
                <h3 className="mt-3 text-lg font-semibold text-black">{title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-neutral-900">{body}</p>
                <div className="mt-auto flex flex-wrap gap-1.5 pt-4">
                  {detail.map((d) => (
                    <span
                      key={d}
                      className="rounded-md border border-neutral-300 bg-stone-100 px-2 py-0.5 font-mono text-xs text-black"
                    >
                      {d}
                    </span>
                  ))}
                </div>
              </li>
            ))}
          </ol>
        </section>

        {/* 5. Bottom story: why it exists + intentional HITL */}
        <section className="space-y-6">
          <SectionHeading
            id="why-it-exists"
            eyebrow="Why it exists"
            title="Built from real purchasing work, with a human kept in the loop on purpose"
          />
          <div className="grid gap-5 lg:grid-cols-5">
            <article className={`${card} p-6 lg:col-span-2`}>
              <span className="inline-flex size-9 items-center justify-center rounded-lg border border-neutral-300 bg-stone-100 text-black">
                <Clock className="size-5" aria-hidden />
              </span>
              <h3 className="mt-3 text-lg font-semibold text-black">Why it exists</h3>
              <p className="mt-2 text-sm leading-relaxed text-neutral-900">
                In B2B purchasing and operations, qualifying a new vendor meant hours of the same manual routine:
                finding candidates, hunting across About, Contact, FAQ and Privacy subpages for an email, a street
                address or an MOQ, then separately checking whether the company is legitimate at all.
              </p>
              <p className="mt-3 text-sm leading-relaxed text-neutral-900">
                Each supplier took several browser tabs, a registry search and a copy-paste into a spreadsheet, and
                none of it left a trail showing where each value came from.
              </p>
            </article>

            <article className="rounded-2xl border-2 border-accent bg-amber-50 p-6 shadow-sm lg:col-span-3">
              <div className="flex flex-wrap items-center gap-2">
                <span className="inline-flex size-9 items-center justify-center rounded-lg bg-neutral-950 text-white">
                  <UserCheck className="size-5" aria-hidden />
                </span>
                <span className="rounded-full border border-accent bg-white px-2.5 py-0.5 text-xs font-bold uppercase tracking-wide text-accent-ink">
                  Key differentiator
                </span>
              </div>
              <h3 className="mt-3 text-lg font-semibold text-black sm:text-xl">Intentional HITL design</h3>
              <p className="mt-2 leading-relaxed text-neutral-950">
                End-to-end vendor scraping could be fully automated. Page2Sheet deliberately doesn&apos;t, because{" "}
                <strong>vendor selection is a sensitive, high-stakes business decision</strong>: the wrong supplier
                means lost deposits, missed shipments or a compliance problem.
              </p>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-neutral-300 bg-white p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-black">Automated</p>
                  <Bullets items={["Multi-page extraction", "Registry cross-checking", "Citation links for every field"]} />
                </div>
                <div className="rounded-xl border border-neutral-300 bg-white p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-black">Kept human</p>
                  <Bullets
                    items={["Fast, transparent review of each value", "Edits before anything is saved", "The final save to the pipeline"]}
                  />
                </div>
              </div>
              <p className="mt-4 flex items-start gap-2 text-sm text-neutral-950">
                <ShieldCheck className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
                The repetitive research is automated, and a person still signs off on every row that enters the
                sourcing pipeline.
              </p>
            </article>
          </div>

          <div className={`${card} flex flex-col items-start justify-between gap-4 p-6 sm:flex-row sm:items-center sm:p-8`}>
            <div>
              <h2 className="text-xl font-bold text-black">More operations-driven AI tools</h2>
              <p className="mt-1 text-sm text-neutral-900">
                PO Lens, Statement Lens and the grounded AI assistant live on Gunu Kim&apos;s portfolio hub.
              </p>
            </div>
            <a href={PORTFOLIO} className={btnPrimary}>
              Visit gunukim.com <Link2 className="size-4" aria-hidden />
            </a>
          </div>
        </section>
      </main>

      {/* 6. Footer */}
      <footer className="border-t border-neutral-300 bg-card">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-8 text-sm sm:px-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="font-semibold text-black">Page2Sheet · designed and built by Gunu Kim</p>
            <div className="flex flex-wrap gap-2">
              <a href={PORTFOLIO} className={btnSecondary}>
                gunukim.com <ArrowUpRight className="size-4" aria-hidden />
              </a>
              <a href={GITHUB} target="_blank" rel="noopener noreferrer" className={btnSecondary}>
                <Code className="size-4" aria-hidden /> GitHub
              </a>
            </div>
          </div>
          <p className="max-w-4xl text-xs leading-relaxed text-neutral-800">
            Disclaimer: the public company websites shown in the demo video and the <code>.example</code> scenarios in
            the risk triage section are for illustrative demonstration purposes only. They imply no affiliation,
            endorsement or assessment of any business and do not constitute legal, financial, or procurement advice.
          </p>
          <p className="text-xs font-medium text-neutral-800">© 2026 Gunu Kim</p>
        </div>
      </footer>
    </>
  );
}
