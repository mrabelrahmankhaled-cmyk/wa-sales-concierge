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
  robots: { index: false, follow: false },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  interactiveWidget: "resizes-content",
};

export default async function InboxPage() {
  const cookieStore = await cookies();
  const token = cookieStore.get(INBOX_COOKIE_NAME)?.value;
  const passwordConfigured = isInboxPasswordConfigured();
  const initialAuthenticated = passwordConfigured && verifyInboxSessionToken(token);

  return (
    <div dir="rtl" className={`${plexArabic.className} min-h-screen w-full overflow-x-hidden bg-[#F6F8F7] text-[#04251C]`}>
      <InboxClient
        initialAuthenticated={initialAuthenticated}
        passwordConfigured={passwordConfigured}
      />
    </div>
  );
}
