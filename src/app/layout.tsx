import type { Metadata } from "next";
import "./globals.css";

const SITE_TITLE = "رَدّك — مساعد الحجز الذكي لعيادات التجميل والأسنان على واتساب";
const SITE_DESCRIPTION =
  "رَدّك يرد على مراجعي عيادتكم باللهجة السعودية خلال ثوانٍ على مدار الساعة، ويجمع بيانات الحجز كاملة لتصل مباشرة إلى شيت وإيميل الاستقبال.";

export const metadata: Metadata = {
  metadataBase: new URL("https://raddak.app"),
  title: SITE_TITLE,
  description: SITE_DESCRIPTION,
  openGraph: {
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
    siteName: "رَدّك",
    locale: "ar_SA",
    type: "website",
    images: [{ url: "/og-raddak.jpg", width: 1200, height: 630, alt: "رَدّك — مساعد الحجز الذكي على واتساب" }],
  },
  twitter: {
    card: "summary_large_image",
    images: ["/og-raddak.jpg"],
    title: SITE_TITLE,
    description: SITE_DESCRIPTION,
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="ar" dir="rtl">
      <body className="antialiased min-h-screen">{children}</body>
    </html>
  );
}
