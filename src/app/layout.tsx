import { Analytics } from "@vercel/analytics/next";
import type { Metadata } from "next";
import TrackingScripts from "@/components/TrackingScripts";
import "./globals.css";

const ROOT_TITLE = "رَدّك | موظف واتساب ذكي للعيادات وحجز المواعيد بالذكاء الاصطناعي في السعودية";
const ROOT_DESCRIPTION =
  "موظف واتساب ذكي للعيادات ورد تلقائي واتساب لعيادات الأسنان والتجميل بالسعودية باللهجة السعودية 24/7؛ حجز مواعيد العيادات بالذكاء الاصطناعي وإرسالها للاستقبال. جرّبه مجاناً.";

export const metadata: Metadata = {
  metadataBase: new URL("https://raddak.app"),
  title: ROOT_TITLE,
  description: ROOT_DESCRIPTION,
  applicationName: "رَدّك",
  alternates: { canonical: "/" },
  verification: {
    google: "7X-4GDfykVxQOhfg_dZx8Qs7MSaaBwVsfWSeWxwjx7k",
    other: {
      "facebook-domain-verification": "uin83es2pbi2t9plgd0wgtw9bmudaa",
    },
  },
  openGraph: {
    title: ROOT_TITLE,
    description: ROOT_DESCRIPTION,
    url: "https://raddak.app",
    siteName: "رَدّك | Raddak",
    locale: "ar_SA",
    type: "website",
    images: [
      {
        url: "/opengraph-image",
        width: 1200,
        height: 630,
        alt: ROOT_TITLE,
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: ROOT_TITLE,
    description: ROOT_DESCRIPTION,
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
