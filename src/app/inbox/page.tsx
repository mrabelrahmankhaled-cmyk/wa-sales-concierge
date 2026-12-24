import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import InboxClient from "@/components/InboxClient";
import { plexArabic } from "@/components/landing/fonts";
import {
  INBOX_COOKIE_NAME,
  isInboxPasswordConfigured,
  verifyInboxSessionToken,
} from "@/lib/inbox-auth";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "صندوق محادثات رَدّك | إدارة المحادثات والتدخل البشري",
  description: "لوحة متابعة محادثات واتساب لردّك مع إمكانية إيقاف واستئناف الرد الذكي والرد البشري المباشر.",
  applicationName: "صندوق رَدّك",
  manifest: "/inbox.webmanifest",
  appleWebApp: {
    capable: true,
    title: "صندوق رَدّك",
    statusBarStyle: "black-translucent",
  },
  icons: {
    icon: [
      { url: "/icons/inbox-192.png", sizes: "192x192", type: "image/png" },
      { url: "/icons/inbox-512.png", sizes: "512x512", type: "image/png" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180", type: "image/png" }],
  },
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  themeColor: "#04251C",
  interactiveWidget: "resizes-content",
};

export default async function InboxPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(INBOX_COOKIE_NAME)?.value;
  const passwordConfigured = isInboxPasswordConfigured();
  const initialAuthenticated = passwordConfigured && verifyInboxSessionToken(token);

  return (
    <div
      dir="rtl"
      className={`${plexArabic.className} fixed inset-0 w-full overflow-hidden overscroll-none bg-[#04251C] text-[#04251C]`}
    >
      <InboxClient
        initialAuthenticated={initialAuthenticated}
        passwordConfigured={passwordConfigured}
      />
    </div>
  );
}
