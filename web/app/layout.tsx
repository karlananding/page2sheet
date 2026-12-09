import type { Metadata, Viewport } from "next";
import { Analytics } from "@vercel/analytics/next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";

const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

const TITLE = "Page2Sheet — Verified B2B Vendor & Lead Intelligence, Straight to Google Sheets";
const DESCRIPTION =
  "A human-in-the-loop Chrome extension by Gunu Kim: sitemap-first contact discovery, official registry cross-grounding with Gemini, per-field source links, and one-click Google Sheets export.";

export const viewport: Viewport = {
  themeColor: "#faf9f6",
  colorScheme: "light",
};

export const metadata: Metadata = {
  metadataBase: new URL("https://page2sheet.gunukim.com"),
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "https://page2sheet.gunukim.com",
    siteName: "Page2Sheet",
    type: "website",
    images: [{ url: "/videos/page2sheet-demo-poster.jpg", width: 1280, height: 686 }],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: ["/videos/page2sheet-demo-poster.jpg"],
  },
  alternates: { canonical: "/" },
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}>
      <body className="flex min-h-full flex-col bg-background text-foreground">
        {children}
        <Analytics />
      </body>
    </html>
  );
}
