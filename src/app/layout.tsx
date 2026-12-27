import { Analytics } from "@vercel/analytics/next";
import type { Metadata } from "next";
import TrackingScripts from "@/components/TrackingScripts";
import { SITE_DESCRIPTION, SITE_TITLE } from "@/components/landing/seo";
import "./globals.css";

export const metadata: Metadata = {
  metadataBase: new URL("https://raddak.app"),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  applicationName: "رَدّك",
  alternates: { canonical: "/" },
  verification: {
    google: "7X-4GDfykVxQOhfg_dZx8Qs7MSaaBwVsfWSeWxwjx7k",
    other: {
      "facebook-domain-verification": "uin83es2pbi2t9plgd0wgtw9bmudaa",
    },
  },
  openGraph: {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    url: "https://raddak.app",
    siteName: "رَدّك | Raddak",
    locale: "ar_SA",
    type: "website",
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: SITE_TITLE,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    images: ["/opengraph-image"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl">
      <body className="antialiased min-h-screen">
        {children}
        <Analytics />
        <TrackingScripts />
      </body>
    </html>
  );
}
