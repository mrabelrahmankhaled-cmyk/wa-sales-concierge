"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import BrandMark from "@/components/landing/BrandMark";
import {
  formatDeliveryErrorHint,
  type InboxConversation,
  type InboxMessage,
  type InboxStorageMode,
  type MessageDeliveryStatus,
  type PausedReason,
} from "@/lib/inbox-store";
import type { StoredOnboardingRecord } from "@/lib/onboarding-pipeline";
import { isRegisteredOrderText } from "@/lib/orderText";

function OrderBadge() {
  return (
    <span className="rounded-full bg-[#C9A44C] text-[#04251C] px-2 py-0.5 text-[10px] font-bold whitespace-nowrap">
      🛒 طلب مسجّل
    </span>
  );
}

function DeliveryStatusIndicator({
  status,
  errorCode,
  errorMessage,
  compact = false,
}: {
  status?: MessageDeliveryStatus;
  errorCode?: string;
  errorMessage?: string;
  compact?: boolean;
}) {
  if (!status) return null;

  if (status === "sent") {
    return (
      <span
        title="تم الإرسال"
        aria-label="تم الإرسال"
        dir="ltr"
        className="inline-flex items-center text-[11px] font-semibold text-slate-400 select-none leading-none shrink-0"
      >
        ✓
      </span>
    );
  }
  if (status === "delivered") {
    return (
      <span
        title="تم التسليم"
        aria-label="تم التسليم"
        dir="ltr"
        className="inline-flex items-center text-[11px] font-semibold tracking-[-0.18em] pr-0.5 text-slate-400 select-none leading-none shrink-0"
      >
        ✓✓
      </span>
    );
  }
  if (status === "read") {
    return (
      <span
        title="تمت القراءة"
        aria-label="تمت القراءة"
        dir="ltr"
        className="inline-flex items-center text-[11px] font-bold tracking-[-0.18em] pr-0.5 text-[#34B7F1] select-none leading-none shrink-0"
      >
        ✓✓
      </span>
    );
  }

  const hint = formatDeliveryErrorHint(errorCode, errorMessage);
  if (compact) {
    return (
      <span
        title={`فشل الإرسال — ${hint}`}
        aria-label="فشل الإرسال"
        className="inline-flex items-center text-[11px] text-red-600 shrink-0"
      >
        ⚠️
      </span>
    );
  }
  return (
    <span
      title={errorMessage || hint}
      className="inline-flex items-center gap-1 rounded-md border border-red-200 bg-red-50 px-1.5 py-0.5 text-[10px] font-semibold text-red-700"
    >
      ⚠️ فشل الإرسال ({hint})
    </span>
  );
}

function downloadJsonFile(filename: string, data: unknown): void {
  const blob = new Blob([JSON.stringify(data, null, 2) + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface ReadinessState {
  gemini: boolean;
  redis: boolean;
  verifyToken: boolean;
  phoneNumberId: boolean;
  accessToken: boolean;
  telegram: boolean;
}

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed"; platform: string }>;
}

const SOUND_PREF_KEY = "raddak_inbox_sound";

function playIncomingChime(): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;

    const note = (freq: number, startOffset: number, duration: number) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, now + startOffset);
      gain.gain.setValueAtTime(0.001, now + startOffset);
      gain.gain.exponentialRampToValueAtTime(0.08, now + startOffset + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + startOffset + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + startOffset);
      osc.stop(now + startOffset + duration + 0.02);
    };

    note(660, 0, 0.14);
    note(880, 0.13, 0.2);
    window.setTimeout(() => {
      void ctx.close().catch(() => undefined);
    }, 500);
  } catch {
    // Autoplay or AudioContext blocked — fail silently.
  }
}

interface InboxClientProps {
  initialAuthenticated: boolean;
  passwordConfigured: boolean;
  tenantSlug?: string;
  tenantDisplayName?: string;
}

const POLL_INTERVAL_MS = 4000;
const REACTION_CHOICES = ["❤️", "👍", "🙏", "🌹", "✅", "🎉"] as const;
const COMPOSER_EMOJIS = ["❤️", "🌿", "🙏", "✨", "👍", "✅", "🌹", "🎉", "🤝", "😊", "📞", "💐"] as const;

function senderLabel(sender?: InboxMessage["sender"]): string {
  switch (sender) {
    case "customer":
      return "العميل";
    case "human":
      return "فريق رَدّك";
    case "ai":
      return "مساعد رَدّك (AI)";
    default:
      return "رسالة سابقة";
  }
}

function isBsuidValue(value: string): boolean {
  return /^[A-Za-z]{2}\.[A-Za-z0-9]{4,64}$/.test(value.trim());
}

function formatPhoneDisplay(phone: string): string {
  const trimmed = phone.trim();
  if (isBsuidValue(trimmed)) {
    return trimmed;
  }
  const digits = trimmed.replace(/\D/g, "");
  if (digits.startsWith("966") && digits.length === 12) {
    return `+966 ${digits.slice(3, 5)} ${digits.slice(5, 8)} ${digits.slice(8)}`;
  }
  return digits ? `+${digits}` : phone;
}

function formatTimeRiyadh(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("ar-SA", {
      timeZone: "Asia/Riyadh",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleTimeString("ar-SA", { hour: "2-digit", minute: "2-digit" });
  }
}

function formatListTimestamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffMs = Date.now() - date.getTime();
  if (diffMs < 60_000) return "الآن";
  if (diffMs < 24 * 60 * 60_000) return formatTimeRiyadh(iso);
  try {
    return new Intl.DateTimeFormat("ar-SA", {
      timeZone: "Asia/Riyadh",
      month: "short",
      day: "numeric",
    }).format(date);
  } catch {
    return date.toLocaleDateString("ar-SA");
  }
}

function describePausedReason(reason: PausedReason): string {
  switch (reason) {
    case "escalated":
      return "تم التحويل بطلب العميل";
    case "human_replied":
      return "متوقف بعد رد بشري";
    case "coexistence_app":
      return "متوقف تلقائياً (رد من جوال العيادة)";
    case "manual":
      return "متوقف يدوياً";
    case "spam_guard":
      return "متوقف تلقائياً (روابط عشوائية)";
    case "daily_cap":
      return "متوقف تلقائياً (تجاوز الحد اليومي)";
    case "off_topic":
      return "متوقف تلقائياً (خارج السياق)";
    default:
      return "متوقف";
  }
}

function renderBoldSegments(segment: string, keyPrefix: string): React.ReactNode[] {
  const boldRegex = /\*([^*\n]+)\*/g;
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  while ((match = boldRegex.exec(segment)) !== null) {
    if (match.index > lastIdx) nodes.push(segment.slice(lastIdx, match.index));
    nodes.push(
      <strong key={`${keyPrefix}_b_${match.index}`} className="font-bold">
        {match[1]}
      </strong>
    );
    lastIdx = match.index + match[0].length;
  }
  if (lastIdx < segment.length) nodes.push(segment.slice(lastIdx));
  return nodes;
}

function renderMessageText(text: string): React.ReactNode {
  const urlRegex = /(https?:\/\/[^\s<>")]+)/g;
  const parts = text.split(urlRegex);
  return parts.map((part, idx) => {
    if (/^https?:\/\//i.test(part)) {
      const cleanUrl = part.replace(/[،.,؛:!؟*)]+$/, "");
      const trailing = part.slice(cleanUrl.length);
      return (
        <React.Fragment key={`u_${idx}`}>
          <a
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            dir="ltr"
            className="underline underline-offset-2 text-emerald-700 hover:text-emerald-900 break-all"
          >
            {cleanUrl}
          </a>
          {renderBoldSegments(trailing, `t_${idx}`)}
        </React.Fragment>
      );
    }
    return <React.Fragment key={`s_${idx}`}>{renderBoldSegments(part, `s_${idx}`)}</React.Fragment>;
  });
}

export default function InboxClient({
  initialAuthenticated,
  passwordConfigured,
  tenantSlug,
  tenantDisplayName,
}: InboxClientProps) {
  const isClinicPortal = Boolean(tenantSlug && tenantSlug !== "raddak-sales");
  const baseInboxPath = isClinicPortal ? `/inbox/${encodeURIComponent(tenantSlug!)}` : "/inbox";
  const slugQuery = isClinicPortal ? `?slug=${encodeURIComponent(tenantSlug!)}` : "";
  const portalTitle = isClinicPortal
    ? `صندوق استقبال ${tenantDisplayName || tenantSlug}`
    : "صندوق محادثات رَدّك";

  const [authenticated, setAuthenticated] = useState(initialAuthenticated);
  const [passwordInput, setPasswordInput] = useState("");
  const [authError, setAuthError] = useState<string | null>(null);
  const [authLoading, setAuthLoading] = useState(false);

  const [storageMode, setStorageMode] = useState<InboxStorageMode>("memory");
  const [defaultStoreSlug, setDefaultStoreSlug] = useState("raddak-sales");
  const [readiness, setReadiness] = useState<ReadinessState | null>(null);
  const [setupBannerOpen, setSetupBannerOpen] = useState(true);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [deferredInstallPrompt, setDeferredInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isStandalone, setIsStandalone] = useState(false);
  const [isIosDevice, setIsIosDevice] = useState(false);
  const [installGuideOpen, setInstallGuideOpen] = useState(false);
  const [osNotifyPerm, setOsNotifyPerm] = useState<NotificationPermission | "unsupported">("unsupported");
  const [onboardRecords, setOnboardRecords] = useState<StoredOnboardingRecord[]>([]);
  const [onboardModalOpen, setOnboardModalOpen] = useState(false);
  const [onboardLoading, setOnboardLoading] = useState(false);
  const [copiedOnboardRef, setCopiedOnboardRef] = useState<string | null>(null);
  const bannerInitializedRef = useRef(false);
  const pendingDeepLinkPhoneRef = useRef<string | null>(null);
  const swRegRef = useRef<ServiceWorkerRegistration | null>(null);
  const initialPollDoneRef = useRef(false);
  const prevUnreadTotalRef = useRef(0);
  const prevLatestConvMsRef = useRef(0);
  const soundEnabledRef = useRef(true);
  soundEnabledRef.current = soundEnabled;

  const [conversations, setConversations] = useState<InboxConversation[]>([]);
  const [selectedPhone, setSelectedPhone] = useState<string | null>(null);
  const [activeConversation, setActiveConversation] = useState<InboxConversation | null>(null);
  const [messages, setMessages] = useState<InboxMessage[]>([]);
  const [listLoading, setListLoading] = useState(false);
  const [threadLoading, setThreadLoading] = useState(false);
  const [toggleBusy, setToggleBusy] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [replyingTo, setReplyingTo] = useState<{
    waMessageId: string;
    text: string;
    sender: InboxMessage["sender"];
  } | null>(null);
  const [reactionPickerMsgId, setReactionPickerMsgId] = useState<string | null>(null);
  const [reactingMsgId, setReactingMsgId] = useState<string | null>(null);
  const [emojiBarOpen, setEmojiBarOpen] = useState(false);
  const [replyText, setReplyText] = useState("");
  const [keepAiActive, setKeepAiActive] = useState(false);
  const [sendingReply, setSendingReply] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);

  const messagesContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLTextAreaElement | null>(null);
  const selectedPhoneRef = useRef<string | null>(null);
  const hasPushedThreadHistoryRef = useRef(false);
  selectedPhoneRef.current = selectedPhone;

  const openConversation = useCallback((phone: string) => {
    const cleanPhone = phone.trim();
    if (!cleanPhone) return;
    if (typeof window !== "undefined") {
      try {
        const currentUrlPhone =
          new URLSearchParams(window.location.search).get("phone")?.trim() || null;
        const nextUrl = `${baseInboxPath}?phone=${encodeURIComponent(cleanPhone)}`;
        if (currentUrlPhone) {
          if (currentUrlPhone !== cleanPhone) {
            window.history.replaceState(
              { ...(window.history.state ?? {}), raddakView: "thread", phone: cleanPhone },
              "",
              nextUrl
            );
          }
        } else {
          window.history.pushState(
            { ...(window.history.state ?? {}), raddakView: "thread", phone: cleanPhone },
            "",
            nextUrl
          );
          hasPushedThreadHistoryRef.current = true;
        }
      } catch {
        // ignore History API errors
      }
    }
    setSelectedPhone(cleanPhone);
    if (typeof window !== "undefined") {
      try {
        window.scrollTo(0, 0);
      } catch {
        // ignore scroll errors
      }
    }
  }, [baseInboxPath]);

  const closeConversationToList = useCallback(() => {
    setSelectedPhone(null);
    if (typeof window !== "undefined") {
      try {
        window.scrollTo(0, 0);
        const currentUrlPhone =
          new URLSearchParams(window.location.search).get("phone")?.trim() || null;
        if (currentUrlPhone) {
          if (hasPushedThreadHistoryRef.current) {
            hasPushedThreadHistoryRef.current = false;
            window.history.back();
          } else {
            window.history.replaceState(
              { ...(window.history.state ?? {}), raddakView: "list", phone: null },
              "",
              baseInboxPath
            );
          }
        }
      } catch {
        // ignore History API errors
      }
    }
  }, [baseInboxPath]);

  const fetchConversations = useCallback(async (opts?: { silent?: boolean }) => {
    if (!opts?.silent) setListLoading(true);
    try {
      const res = await fetch(`/api/inbox/conversations${slugQuery}`, { cache: "no-store" });
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        if (!opts?.silent) setActionError(data?.error || "تعذر تحميل قائمة المحادثات.");
        return;
      }
      setStorageMode(data.storageMode === "redis" ? "redis" : "memory");
      if (typeof data.defaultStoreSlug === "string") setDefaultStoreSlug(data.defaultStoreSlug);
      if (data.readiness) {
        setReadiness(data.readiness as ReadinessState);
        if (!bannerInitializedRef.current) {
          bannerInitializedRef.current = true;
          const r = data.readiness as ReadinessState;
          const allReady =
            r.gemini && r.redis && r.verifyToken && r.phoneNumberId && r.accessToken && r.telegram;
          setSetupBannerOpen(!allReady);
        }
      }
      const nextConvs: InboxConversation[] = Array.isArray(data.conversations)
        ? (data.conversations as InboxConversation[])
        : [];
      const nextUnreadTotal = nextConvs.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
      const nextLatestMs = nextConvs.reduce((max, c) => {
        const ms = Date.parse(c.lastMessageAt);
        return Number.isNaN(ms) ? max : Math.max(max, ms);
      }, 0);

      if (initialPollDoneRef.current) {
        const hasNewInbound =
          nextUnreadTotal > prevUnreadTotalRef.current ||
          (nextLatestMs > prevLatestConvMsRef.current && nextUnreadTotal > 0);
        if (hasNewInbound) {
          if (soundEnabledRef.current) {
            playIncomingChime();
          }
          if (
            document.visibilityState !== "visible" &&
            typeof window !== "undefined" &&
            "Notification" in window &&
            Notification.permission === "granted"
          ) {
            const newest = nextConvs[0];
            if (newest) {
              const title = "رسالة جديدة — صندوق رَدّك";
              const body = `${newest.customerName || formatPhoneDisplay(newest.phone)}: ${newest.lastMessageText}`;
              const data = {
                phone: newest.phone,
                url: `/inbox?phone=${encodeURIComponent(newest.phone)}`,
              };
              const notifOptions: NotificationOptions = {
                body,
                icon: "/icons/inbox-192.png",
                badge: "/icons/inbox-192.png",
                tag: `raddak-msg-${newest.phone}`,
                data,
              };
              if (swRegRef.current && typeof swRegRef.current.showNotification === "function") {
                void swRegRef.current.showNotification(title, notifOptions).catch(() => undefined);
              } else {
                try {
                  new Notification(title, notifOptions);
                } catch {
                  // ignore browser notification failures
                }
              }
            }
          }
        }
      } else {
        initialPollDoneRef.current = true;
      }
      prevUnreadTotalRef.current = nextUnreadTotal;
      prevLatestConvMsRef.current = nextLatestMs;

      setConversations(nextConvs);
      setLastSyncedAt(new Date().toISOString());

      if (pendingDeepLinkPhoneRef.current) {
        const rawTarget = pendingDeepLinkPhoneRef.current.trim();
        pendingDeepLinkPhoneRef.current = null;
        if (rawTarget) {
          const targetLower = rawTarget.toLowerCase();
          const targetDigits = rawTarget.replace(/\D/g, "");
          const matched = nextConvs.find((c) => {
            if (c.phone === rawTarget || c.phone.toLowerCase() === targetLower) return true;
            if (!isBsuidValue(c.phone) && targetDigits.length >= 7) {
              return c.phone.replace(/\D/g, "") === targetDigits;
            }
            return false;
          });
          openConversation(matched ? matched.phone : rawTarget);
        }
      }
    } catch {
      if (!opts?.silent) setActionError("حدث خطأ في الاتصال أثناء تحديث المحادثات.");
    } finally {
      if (!opts?.silent) setListLoading(false);
    }
  }, [openConversation, slugQuery]);

  const fetchThread = useCallback(async (phone: string, opts?: { silent?: boolean }) => {
    if (!opts?.silent) setThreadLoading(true);
    try {
      const res = await fetch(`/api/inbox/conversations/${encodeURIComponent(phone)}${slugQuery}`, {
        cache: "no-store",
      });
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        if (!opts?.silent) setActionError(data?.error || "تعذر تحميل تفاصيل المحادثة.");
        return;
      }
      if (selectedPhoneRef.current !== phone) return;
      setActiveConversation(data.conversation as InboxConversation);
      setMessages(Array.isArray(data.messages) ? (data.messages as InboxMessage[]) : []);
      setConversations((prev) =>
        prev.map((c) => (c.phone === phone ? { ...c, ...(data.conversation as InboxConversation) } : c))
      );
    } catch {
      if (!opts?.silent) setActionError("حدث خطأ في الاتصال أثناء تحميل الرسائل.");
    } finally {
      if (!opts?.silent) setThreadLoading(false);
    }
  }, [slugQuery]);

  const fetchOnboardingRecords = useCallback(async (opts?: { silent?: boolean }) => {
    if (isClinicPortal) return;
    if (!opts?.silent) setOnboardLoading(true);
    try {
      const res = await fetch("/api/inbox/onboarding", { cache: "no-store" });
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (res.ok && data?.ok && Array.isArray(data.records)) {
        setOnboardRecords(data.records as StoredOnboardingRecord[]);
      }
    } catch {
      // keep existing records on transient poll error
    } finally {
      if (!opts?.silent) setOnboardLoading(false);
    }
  }, []);

  useEffect(() => {
    try {
      window.scrollTo(0, 0);
    } catch {
      // ignore scroll errors
    }
    try {
      const saved = window.localStorage.getItem(SOUND_PREF_KEY);
      if (saved === "0") setSoundEnabled(false);
    } catch {
      // ignore storage errors
    }
    try {
      const params = new URLSearchParams(window.location.search);
      if (!isClinicPortal && params.get("tab") === "onboard") {
        setOnboardModalOpen(true);
      }
      const phoneParam = params.get("phone")?.trim();
      if (phoneParam) {
        pendingDeepLinkPhoneRef.current = phoneParam;
        // Rewrite the base entry to the list route so opening the deep-linked thread pushes above the list.
        window.history.replaceState(
          { ...(window.history.state ?? {}), raddakView: "list", phone: null },
          "",
          baseInboxPath
        );
      }
    } catch {
      // ignore URL errors
    }

    const onPopState = () => {
      const urlPhone = new URLSearchParams(window.location.search).get("phone")?.trim() || null;
      hasPushedThreadHistoryRef.current = Boolean(urlPhone);
      setSelectedPhone(urlPhone);
    };
    window.addEventListener("popstate", onPopState);

    // Detect standalone PWA install state and iOS Safari
    const standalone =
      window.matchMedia?.("(display-mode: standalone)").matches ||
      Boolean((window.navigator as { standalone?: boolean }).standalone);
    setIsStandalone(standalone);
    setIsIosDevice(/iPhone|iPad|iPod/i.test(window.navigator.userAgent));

    if ("Notification" in window) {
      setOsNotifyPerm(Notification.permission);
    }

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredInstallPrompt(e as BeforeInstallPromptEvent);
    };
    const onAppInstalled = () => {
      setDeferredInstallPrompt(null);
      setIsStandalone(true);
      setInstallGuideOpen(false);
      setActionSuccess("تم تثبيت تطبيق صندوق رَدّك على جهازك بنجاح 🎉");
    };
    window.addEventListener("beforeinstallprompt", onBeforeInstall);
    window.addEventListener("appinstalled", onAppInstalled);

    // Register /inbox-scoped service worker and listen for notification deep-links
    const onSwMessage = (event: MessageEvent) => {
      const msgData = event.data as { type?: string; phone?: string | null } | null;
      if (msgData?.type === "RADDAK_OPEN_PHONE" && msgData.phone) {
        openConversation(msgData.phone);
      }
    };
    if ("serviceWorker" in window.navigator) {
      window.navigator.serviceWorker
        .register("/inbox-sw.js", { scope: "/inbox" })
        .then((reg) => {
          swRegRef.current = reg;
        })
        .catch(() => undefined);
      window.navigator.serviceWorker.addEventListener("message", onSwMessage);
    }

    return () => {
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("beforeinstallprompt", onBeforeInstall);
      window.removeEventListener("appinstalled", onAppInstalled);
      if ("serviceWorker" in window.navigator) {
        window.navigator.serviceWorker.removeEventListener("message", onSwMessage);
      }
    };
  }, [openConversation]);

  useEffect(() => {
    if (!authenticated) return;
    void fetchConversations();
    void fetchOnboardingRecords({ silent: true });

    const poll = () => {
      if (document.visibilityState !== "visible") return;
      void fetchConversations({ silent: true });
      if (selectedPhoneRef.current) {
        void fetchThread(selectedPhoneRef.current, { silent: true });
      }
    };

    const intervalId = window.setInterval(poll, POLL_INTERVAL_MS);
    const onVisibility = () => {
      if (document.visibilityState === "visible") poll();
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      window.clearInterval(intervalId);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [authenticated, fetchConversations, fetchThread, fetchOnboardingRecords]);

  async function handleDeleteOnboardingRecord(referenceId: string) {
    try {
      const res = await fetch(
        `/api/inbox/onboarding?ref=${encodeURIComponent(referenceId)}`,
        { method: "DELETE" }
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      if (res.ok) {
        setOnboardRecords((prev) => prev.filter((r) => r.referenceId !== referenceId));
      }
    } catch {
      setActionError("تعذر حذف طلب التفعيل.");
    }
  }

  async function handleCopyAgentPrompt(record: StoredOnboardingRecord) {
    try {
      await navigator.clipboard.writeText(record.agentPrompt);
      setCopiedOnboardRef(record.referenceId);
      window.setTimeout(() => setCopiedOnboardRef(null), 2000);
    } catch {
      setCopiedOnboardRef(null);
    }
  }

  useEffect(() => {
    setConfirmDeleteOpen(false);
    setReplyingTo(null);
    setReactionPickerMsgId(null);
    setEmojiBarOpen(false);
    if (selectedPhone && authenticated) {
      setActionError(null);
      setActionSuccess(null);
      void fetchThread(selectedPhone);
    }
  }, [selectedPhone, authenticated, fetchThread]);

  useEffect(() => {
    const container = messagesContainerRef.current;
    if (!container) return;
    container.scrollTo({
      top: container.scrollHeight,
      behavior: messages.length <= 1 ? "auto" : "smooth",
    });
  }, [messages.length, selectedPhone]);

  useEffect(() => {
    const unread = conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);
    document.title = unread > 0 ? `(${unread}) ${portalTitle}` : portalTitle;
    const nav = window.navigator as Navigator & {
      setAppBadge?: (count?: number) => Promise<void>;
      clearAppBadge?: () => Promise<void>;
    };
    if (unread > 0 && typeof nav.setAppBadge === "function") {
      void nav.setAppBadge(unread).catch(() => undefined);
    } else if (unread === 0 && typeof nav.clearAppBadge === "function") {
      void nav.clearAppBadge().catch(() => undefined);
    }
  }, [conversations]);

  async function handleInstallClick() {
    if (deferredInstallPrompt) {
      try {
        await deferredInstallPrompt.prompt();
        const choice = await deferredInstallPrompt.userChoice;
        if (choice.outcome === "accepted") {
          setDeferredInstallPrompt(null);
        }
      } catch {
        setInstallGuideOpen(true);
      }
      return;
    }
    setInstallGuideOpen(true);
  }

  async function handleEnableOsNotifications() {
    if (typeof window === "undefined" || !("Notification" in window)) return;
    try {
      const perm = await Notification.requestPermission();
      setOsNotifyPerm(perm);
      if (perm === "granted") {
        setActionSuccess("تم تفعيل إشعارات الجهاز بنجاح ✅");
      }
    } catch {
      setActionError("تعذر طلب صلاحية إشعارات الجهاز.");
    }
  }

  function handleToggleSound() {
    setSoundEnabled((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SOUND_PREF_KEY, next ? "1" : "0");
      } catch {
        // ignore storage errors
      }
      if (next) playIncomingChime();
      return next;
    });
  }

  async function handleTestTelegram() {
    if (testingTelegram) return;
    setTestingTelegram(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch("/api/inbox/notifications/test", { method: "POST" });
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setActionError(data?.error || "تعذر إرسال الإشعار التجريبي إلى تيليجرام.");
        return;
      }
      setActionSuccess("تم إرسال إشعار تجريبي إلى تيليجرام بنجاح ✅");
    } catch {
      setActionError("حدث خطأ في الاتصال أثناء تجربة إشعار تيليجرام.");
    } finally {
      setTestingTelegram(false);
    }
  }

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault();
    setAuthError(null);
    setAuthLoading(true);
    try {
      const res = await fetch("/api/inbox/auth", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          password: passwordInput,
          ...(isClinicPortal ? { slug: tenantSlug } : {}),
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setAuthError(data?.error || "تعذر تسجيل الدخول.");
        return;
      }
      setPasswordInput("");
      setAuthenticated(true);
    } catch {
      setAuthError("حدث خطأ في الشبكة. حاول مرة أخرى.");
    } finally {
      setAuthLoading(false);
    }
  }

  async function handleLogout() {
    await fetch(`/api/inbox/auth${slugQuery}`, { method: "DELETE" }).catch(() => undefined);
    setAuthenticated(false);
    closeConversationToList();
    setActiveConversation(null);
    setMessages([]);
    setConversations([]);
  }

  async function handleToggleAi() {
    if (!activeConversation || toggleBusy) return;
    const nextPaused = !activeConversation.aiPaused;
    setToggleBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch(
        `/api/inbox/conversations/${encodeURIComponent(activeConversation.phone)}${slugQuery}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            aiPaused: nextPaused,
            pausedReason: nextPaused ? "manual" : null,
          }),
        }
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setActionError(data?.error || "تعذر تحديث حالة الرد الذكي.");
        return;
      }
      const updated = data.conversation as InboxConversation;
      setActiveConversation(updated);
      setConversations((prev) => prev.map((c) => (c.phone === updated.phone ? updated : c)));
      setActionSuccess(
        updated.aiPaused
          ? "تم إيقاف الرد الذكي لهذه المحادثة — لن يرد البوت حتى تستأنفه."
          : "تم استئناف الرد الذكي لهذه المحادثة بنجاح."
      );
    } catch {
      setActionError("تعذر الاتصال بالخادم لتحديث الحالة.");
    } finally {
      setToggleBusy(false);
    }
  }

  async function handleDeleteConversation() {
    const targetPhone = activeConversation?.phone || selectedPhone;
    if (!targetPhone || deleteBusy) return;
    setDeleteBusy(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch(
        `/api/inbox/conversations/${encodeURIComponent(targetPhone)}${slugQuery}`,
        { method: "DELETE" }
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setActionError(data?.error || "تعذر حذف المحادثة.");
        return;
      }
      setConversations((prev) => prev.filter((c) => c.phone !== targetPhone));
      closeConversationToList();
      setActiveConversation(null);
      setMessages([]);
      setConfirmDeleteOpen(false);
    } catch {
      setActionError("تعذر الاتصال بالخادم لحذف المحادثة.");
    } finally {
      setDeleteBusy(false);
    }
  }

  async function handleReactToMessage(msg: InboxMessage, emoji: string) {
    const targetPhone = activeConversation?.phone || selectedPhone;
    if (!targetPhone || !msg.waMessageId || reactingMsgId) return;
    const nextEmoji = msg.reaction === emoji ? "" : emoji;
    setReactingMsgId(msg.id);
    setReactionPickerMsgId(null);
    setActionError(null);
    try {
      const res = await fetch(
        `/api/inbox/conversations/${encodeURIComponent(targetPhone)}/react${slugQuery}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ waMessageId: msg.waMessageId, emoji: nextEmoji }),
        }
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setActionError(data?.error || "تعذر إرسال التفاعل عبر واتساب.");
        return;
      }
      setMessages((prev) =>
        prev.map((m) =>
          m.id === msg.id
            ? { ...m, reaction: nextEmoji || undefined }
            : m
        )
      );
    } catch {
      setActionError("حدث خطأ في الشبكة أثناء إرسال التفاعل.");
    } finally {
      setReactingMsgId(null);
    }
  }

  function handleInsertEmoji(emoji: string) {
    const el = replyInputRef.current;
    if (!el) {
      setReplyText((prev) => `${prev}${emoji}`);
      return;
    }
    const start = el.selectionStart ?? replyText.length;
    const end = el.selectionEnd ?? replyText.length;
    const next = `${replyText.slice(0, start)}${emoji}${replyText.slice(end)}`;
    setReplyText(next);
    requestAnimationFrame(() => {
      el.focus();
      const pos = start + emoji.length;
      el.setSelectionRange(pos, pos);
    });
  }

  function handleStartReplyTo(msg: InboxMessage) {
    if (!msg.waMessageId) return;
    setReplyingTo({
      waMessageId: msg.waMessageId,
      text: msg.text.slice(0, 240),
      sender: msg.sender,
    });
    setReactionPickerMsgId(null);
    requestAnimationFrame(() => replyInputRef.current?.focus());
  }

  async function handleSendReply(e: React.FormEvent) {
    e.preventDefault();
    const targetPhone = activeConversation?.phone || selectedPhone;
    const cleanText = replyText.trim();
    if (!targetPhone || !cleanText || sendingReply) return;

    setSendingReply(true);
    setActionError(null);
    setActionSuccess(null);
    try {
      const res = await fetch(
        `/api/inbox/conversations/${encodeURIComponent(targetPhone)}/reply${slugQuery}`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: cleanText,
            keepAiActive,
            ...(replyingTo
              ? {
                  replyToWaMessageId: replyingTo.waMessageId,
                  replyToText: replyingTo.text,
                  replyToSender: replyingTo.sender,
                }
              : {}),
          }),
        }
      );
      if (res.status === 401) {
        setAuthenticated(false);
        return;
      }
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.ok) {
        setActionError(data?.error || "تعذر إرسال الرد عبر واتساب.");
        return;
      }
      setReplyText("");
      setReplyingTo(null);
      const updatedConv = data.conversation as InboxConversation;
      const savedMsg = data.message as InboxMessage;
      setActiveConversation(updatedConv);
      setMessages((prev) => [...prev, savedMsg]);
      setConversations((prev) => {
        const others = prev.filter((c) => c.phone !== updatedConv.phone);
        return [updatedConv, ...others];
      });
      setActionSuccess(
        keepAiActive
          ? "تم إرسال ردك مع إبقاء الرد الذكي مفعّلاً."
          : "تم إرسال ردك البشري وإيقاف الرد الذكي تلقائياً."
      );
    } catch {
      setActionError("حدث خطأ في الشبكة أثناء إرسال الرد.");
    } finally {
      setSendingReply(false);
    }
  }

  // -------------------------------------------------------------------------
  // Login Screen
  // -------------------------------------------------------------------------
  if (!authenticated) {
    return (
      <main className="h-full w-full overflow-y-auto overflow-x-hidden bg-[#04251C] px-4 py-10 flex items-center justify-center">
        <div className="w-full max-w-sm rounded-2xl border border-[#C9A44C]/40 bg-[#063B2C]/80 p-6 sm:p-8 shadow-2xl text-white">
          <div className="flex flex-col items-center text-center">
            <BrandMark size={48} />
            <h1 className="mt-4 text-xl font-bold text-white">{portalTitle}</h1>
            <p className="mt-1.5 text-sm text-white/75 leading-relaxed">
              {isClinicPortal
                ? "بوابة استقبال العيادة — مدعوم من رَدّك"
                : "متابعة محادثات واتساب والتدخل البشري الفوري"}
            </p>
          </div>

          {!passwordConfigured && (
            <div className="mt-5 rounded-xl border border-[#C9A44C]/60 bg-[#C9A44C]/15 px-3.5 py-2.5 text-xs text-[#E5CC8C] leading-relaxed">
              لم يتم ضبط كلمة مرور هذا الصندوق في متغيرات البيئة بعد.
            </div>
          )}

          <form onSubmit={handleLogin} className="mt-6 space-y-4">
            <div>
              <label htmlFor="inbox-password" className="block text-xs font-medium text-[#E5CC8C] mb-1.5">
                كلمة مرور الدخول
              </label>
              <input
                id="inbox-password"
                type="password"
                autoComplete="current-password"
                value={passwordInput}
                onChange={(e) => setPasswordInput(e.target.value)}
                placeholder="أدخل كلمة المرور..."
                disabled={authLoading}
                className="w-full rounded-xl border border-white/20 bg-[#04251C] px-4 py-3 text-base text-white placeholder:text-white/40 focus:border-[#C9A44C] focus:outline-none focus:ring-2 focus:ring-[#C9A44C]/30"
              />
            </div>

            {authError && (
              <div className="rounded-xl border border-red-400/50 bg-red-950/60 px-3.5 py-2.5 text-xs text-red-100 leading-relaxed">
                {authError}
              </div>
            )}

            <button
              type="submit"
              disabled={authLoading || !passwordInput.trim()}
              className="w-full rounded-xl bg-[#C9A44C] hover:bg-[#d6b35e] disabled:bg-white/20 disabled:text-white/50 text-[#04251C] font-bold py-3 text-sm transition cursor-pointer"
            >
              {authLoading ? "جاري التحقق..." : "دخول إلى الصندوق"}
            </button>
          </form>

          {!isStandalone && (
            <button
              type="button"
              onClick={handleInstallClick}
              className="mt-4 w-full rounded-xl border border-[#C9A44C]/50 bg-[#04251C]/70 hover:bg-[#04251C] px-3 py-2.5 text-xs font-semibold text-[#E5CC8C] transition cursor-pointer"
            >
              📲 تثبيت صندوق رَدّك كتطبيق على الموبايل أو الكمبيوتر
            </button>
          )}

          <p className="mt-5 text-center text-[11px] text-white/50">
            رَدّك — <span dir="ltr">raddak.app</span>
          </p>
        </div>

        {installGuideOpen && (
          <div
            role="dialog"
            aria-modal="true"
            aria-label="تثبيت تطبيق صندوق رَدّك"
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
            onClick={() => setInstallGuideOpen(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl border border-[#C9A44C]/50 bg-[#063B2C] p-5 text-white shadow-2xl space-y-4"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-base font-bold text-[#E5CC8C]">📲 تثبيت تطبيق صندوق رَدّك</h2>
                <button
                  type="button"
                  onClick={() => setInstallGuideOpen(false)}
                  aria-label="إغلاق"
                  className="text-sm text-white/70 hover:text-white cursor-pointer"
                >
                  ✕
                </button>
              </div>
              {isIosDevice ? (
                <ol className="space-y-2 text-xs text-white/90 leading-relaxed list-decimal list-inside">
                  <li>افتح هذه الصفحة في متصفح <strong>Safari</strong> على الآيفون أو الآيباد.</li>
                  <li>اضغط زر المشاركة <strong>Share (⬆️)</strong> أسفل الشاشة.</li>
                  <li>اختر <strong>&quot;إضافة إلى الشاشة الرئيسية&quot;</strong> ثم <strong>إضافة</strong>.</li>
                </ol>
              ) : (
                <ol className="space-y-2 text-xs text-white/90 leading-relaxed list-decimal list-inside">
                  <li>في متصفح <strong>Chrome</strong> أو <strong>Edge</strong> اضغط أيقونة <strong>تثبيت التطبيق (⊕)</strong> في شريط العنوان.</li>
                  <li>أو افتح قائمة المتصفح (<strong>⋮</strong>) واختر <strong>&quot;تثبيت التطبيق&quot; / &quot;Install app&quot;</strong>.</li>
                </ol>
              )}
              <button
                type="button"
                onClick={() => setInstallGuideOpen(false)}
                className="w-full rounded-xl bg-[#C9A44C] hover:bg-[#d6b35e] py-2.5 text-xs font-bold text-[#04251C] cursor-pointer"
              >
                تمام، فهمت
              </button>
            </div>
          </div>
        )}
      </main>
    );
  }

  // -------------------------------------------------------------------------
  // Readiness Items
  // -------------------------------------------------------------------------
  const readinessItems = readiness
    ? [
        { key: "gemini", label: "الذكاء الاصطناعي (Gemini)", ready: readiness.gemini, pendingNote: "ناقص" },
        {
          key: "redis",
          label: "التخزين الدائم (Upstash Redis)",
          ready: readiness.redis,
          pendingNote: "يعمل بالذاكرة المؤقتة",
        },
        {
          key: "verifyToken",
          label: "رمز تحقق الويبهوك (WHATSAPP_VERIFY_TOKEN)",
          ready: readiness.verifyToken,
          pendingNote: "ناقص",
        },
        {
          key: "phoneNumberId",
          label: "معرّف رقم واتساب (WHATSAPP_PHONE_NUMBER_ID)",
          ready: readiness.phoneNumberId,
          pendingNote: "بانتظار ربط ميتا",
        },
        {
          key: "accessToken",
          label: "رمز وصول ميتا (WHATSAPP_ACCESS_TOKEN)",
          ready: readiness.accessToken,
          pendingNote: "بانتظار ربط ميتا",
        },
        {
          key: "telegram",
          label: "إشعارات تيليجرام الفورية (Telegram Bot)",
          ready: readiness.telegram,
          pendingNote: "غير مربوط بعد",
        },
      ]
    : [];

  const readyCount = readinessItems.filter((i) => i.ready).length;
  const totalUnread = conversations.reduce((sum, c) => sum + (c.unreadCount || 0), 0);

  return (
    <div className="flex flex-col h-full w-full max-w-full overflow-hidden bg-[#F6F8F7]">
      {/* Top Emerald Header */}
      <header className="shrink-0 bg-[#04251C] text-white border-b border-[#C9A44C]/40 px-3 sm:px-5 pt-[max(0.625rem,env(safe-area-inset-top))] pb-2.5">
        <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-2 min-w-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="shrink-0">
              <BrandMark size={32} />
            </div>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-sm sm:text-base font-bold truncate">{portalTitle}</h1>
                {totalUnread > 0 && (
                  <span className="shrink-0 rounded-full bg-[#C9A44C] text-[#04251C] px-2 py-0.5 text-[10px] font-bold whitespace-nowrap">
                    {totalUnread} غير مقروءة
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 text-[10px] sm:text-[11px] text-white/75 flex-wrap mt-0.5">
                <span
                  data-testid="storage-mode"
                  className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium whitespace-nowrap ${
                    storageMode === "redis"
                      ? "bg-emerald-500/20 text-emerald-200 border border-emerald-400/40"
                      : "bg-amber-500/20 text-[#E5CC8C] border border-[#C9A44C]/50"
                  }`}
                >
                  <span
                    className={`w-1.5 h-1.5 rounded-full ${
                      storageMode === "redis" ? "bg-emerald-400" : "bg-[#C9A44C]"
                    }`}
                  />
                  {storageMode === "redis" ? "Redis متصل (redis)" : "ذاكرة مؤقتة (memory)"}
                </span>
                <span className="hidden sm:inline text-white/50">•</span>
                <span className="hidden sm:inline" dir="ltr">
                  {defaultStoreSlug}
                </span>
                {lastSyncedAt && (
                  <span className="hidden md:inline text-white/50">
                    • آخر تحديث {formatTimeRiyadh(lastSyncedAt)}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 flex-wrap md:shrink-0 md:justify-end">
            {!isStandalone && (
              <button
                type="button"
                onClick={handleInstallClick}
                title="تثبيت صندوق رَدّك كتطبيق"
                className="rounded-lg border border-[#C9A44C]/60 bg-[#C9A44C]/15 hover:bg-[#C9A44C]/25 px-2 py-1.5 text-[11px] font-semibold text-[#E5CC8C] transition cursor-pointer whitespace-nowrap"
              >
                📲 تثبيت التطبيق
              </button>
            )}
            <button
              type="button"
              onClick={handleToggleSound}
              title={soundEnabled ? "إيقاف صوت التنبيه" : "تفعيل صوت التنبيه"}
              className={`rounded-lg border px-2 py-1.5 text-[11px] font-medium transition cursor-pointer whitespace-nowrap ${
                soundEnabled
                  ? "border-emerald-400/40 bg-emerald-500/15 text-emerald-100 hover:bg-emerald-500/25"
                  : "border-white/15 bg-white/10 text-white/65 hover:bg-white/20"
              }`}
            >
              {soundEnabled ? "🔔 الصوت" : "🔕 صامت"}
            </button>
            {!isClinicPortal && (
              <>
                <button
                  type="button"
                  onClick={() => {
                    setOnboardModalOpen(true);
                    void fetchOnboardingRecords();
                  }}
                  className="rounded-lg border border-[#C9A44C]/60 bg-[#063B2C] hover:bg-[#084d3a] px-2.5 py-1.5 text-[11px] font-semibold text-[#E5CC8C] transition cursor-pointer whitespace-nowrap inline-flex items-center gap-1"
                >
                  <span>📋 طلبات التفعيل</span>
                  {onboardRecords.length > 0 && (
                    <span className="rounded-full bg-[#C9A44C] text-[#04251C] px-1.5 text-[10px] font-bold">
                      {onboardRecords.length}
                    </span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => setSetupBannerOpen((v) => !v)}
                  className="rounded-lg border border-[#C9A44C]/50 bg-[#063B2C] hover:bg-[#084d3a] px-2.5 py-1.5 text-[11px] font-medium text-[#E5CC8C] transition cursor-pointer whitespace-nowrap"
                >
                  حالة الربط ({readyCount}/{readinessItems.length || 6})
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => {
                void fetchConversations();
                if (selectedPhone) void fetchThread(selectedPhone);
              }}
              aria-label="تحديث"
              className="rounded-lg border border-white/15 bg-white/10 hover:bg-white/20 px-2 py-1.5 text-[11px] transition cursor-pointer"
            >
              ↻
            </button>
            <button
              type="button"
              onClick={handleLogout}
              className="rounded-lg border border-white/15 bg-white/10 hover:bg-red-900/60 px-2.5 py-1.5 text-[11px] transition cursor-pointer whitespace-nowrap"
            >
              خروج
            </button>
          </div>
        </div>
      </header>

      {/* Collapsible Setup Status Banner */}
      {setupBannerOpen && readiness && (
        <section className="shrink-0 border-b border-[#C9A44C]/35 bg-[#063B2C] text-white px-3 sm:px-5 py-3">
          <div className="flex items-center justify-between gap-2 flex-wrap mb-2">
            <p className="text-xs font-semibold text-[#E5CC8C]">
              حالة جاهزية الربط والتشغيل (بدون عرض أي مفاتيح سرية)
            </p>
            <div className="flex items-center gap-2 flex-wrap">
              {osNotifyPerm === "default" && (
                <button
                  type="button"
                  onClick={handleEnableOsNotifications}
                  className="rounded-lg border border-emerald-400/50 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 py-1 text-[11px] font-semibold text-emerald-100 transition cursor-pointer whitespace-nowrap"
                >
                  🔔 تفعيل إشعارات الجهاز
                </button>
              )}
              <button
                type="button"
                onClick={handleTestTelegram}
                disabled={testingTelegram || !readiness.telegram}
                className="rounded-lg border border-[#C9A44C]/60 bg-[#C9A44C]/20 hover:bg-[#C9A44C]/30 disabled:opacity-50 disabled:cursor-not-allowed px-2.5 py-1 text-[11px] font-semibold text-[#E5CC8C] transition cursor-pointer whitespace-nowrap"
              >
                {testingTelegram ? "جاري الإرسال..." : "🔔 تجربة إشعار تيليجرام"}
              </button>
              <button
                type="button"
                onClick={() => setSetupBannerOpen(false)}
                className="text-[11px] text-white/70 hover:text-white cursor-pointer"
              >
                إخفاء ✕
              </button>
            </div>
          </div>
          {actionError && !selectedPhone && (
            <div className="mb-2 rounded-lg border border-red-400/50 bg-red-950/60 px-2.5 py-1.5 text-[11px] text-red-100">
              {actionError}
            </div>
          )}
          {actionSuccess && !selectedPhone && (
            <div className="mb-2 rounded-lg border border-emerald-400/50 bg-emerald-950/60 px-2.5 py-1.5 text-[11px] text-emerald-100">
              {actionSuccess}
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
            {readinessItems.map((item) => (
              <div
                key={item.key}
                className={`rounded-lg border px-2.5 py-2 text-[11px] flex items-center justify-between gap-2 min-w-0 ${
                  item.ready
                    ? "border-emerald-400/35 bg-emerald-500/10 text-emerald-100"
                    : "border-[#C9A44C]/55 bg-[#C9A44C]/15 text-[#E5CC8C]"
                }`}
              >
                <span className="truncate">{item.label}</span>
                <span className="shrink-0 font-semibold whitespace-nowrap">
                  {item.ready ? "✅ جاهز" : `⏳ ${item.pendingNote}`}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Main Master-Detail Workspace */}
      <div className="flex-1 min-h-0 w-full grid grid-cols-1 grid-rows-[minmax(0,1fr)] md:grid-cols-[340px_1fr] lg:grid-cols-[380px_1fr] overflow-hidden">
        {/* Conversation List Pane */}
        <aside
          className={`${
            selectedPhone ? "hidden md:flex" : "flex"
          } h-full flex-col min-h-0 min-w-0 border-l border-[#E3EAE7] bg-white overflow-hidden`}
        >
          <div className="shrink-0 px-3.5 py-2.5 border-b border-[#E3EAE7] bg-[#F6F8F7] flex items-center justify-between">
            <span className="text-xs font-bold text-[#04251C]">
              المحادثات ({conversations.length})
            </span>
            <span className="text-[10px] text-[#4D615A]">تحديث تلقائي كل 4 ثوانٍ</span>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain divide-y divide-[#E3EAE7]">
            {listLoading && conversations.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#4D615A]">جاري تحميل المحادثات...</div>
            ) : conversations.length === 0 ? (
              <div className="p-6 text-center space-y-2">
                <p className="text-sm font-semibold text-[#04251C]">لا توجد محادثات واتساب بعد</p>
                <p className="text-xs text-[#4D615A] leading-relaxed">
                  فور وصول أول رسالة على رقم واتساب المرتبط ستظهر هنا مباشرة مع إمكانية الإيقاف والرد البشري.
                </p>
              </div>
            ) : (
              conversations.map((conv) => {
                const isSelected = conv.phone === selectedPhone;
                return (
                  <button
                    key={conv.phone}
                    type="button"
                    onClick={() => openConversation(conv.phone)}
                    className={`w-full text-right px-3.5 py-3 transition cursor-pointer flex flex-col gap-1.5 min-w-0 ${
                      isSelected
                        ? "bg-[#063B2C]/8 border-r-4 border-r-[#C9A44C]"
                        : "hover:bg-[#F6F8F7]"
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2 min-w-0">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-[#04251C] truncate">
                          {conv.customerName || formatPhoneDisplay(conv.phone)}
                        </p>
                        {conv.customerName && (
                          <p className="text-[11px] text-[#4D615A] font-mono truncate" dir="ltr" style={{ textAlign: "right" }}>
                            {formatPhoneDisplay(conv.phone)}
                          </p>
                        )}
                      </div>
                      <span className="shrink-0 text-[10px] text-[#4D615A] whitespace-nowrap">
                        {formatListTimestamp(conv.lastMessageAt)}
                      </span>
                    </div>

                    <div className="flex items-center gap-1 min-w-0">
                      {(conv.lastMessageSender === "ai" || conv.lastMessageSender === "human") && (
                        <DeliveryStatusIndicator
                          status={conv.lastMessageDeliveryStatus}
                          compact
                        />
                      )}
                      <p className="text-xs text-[#4D615A] truncate flex-1">
                        {conv.lastMessageText || "—"}
                      </p>
                    </div>

                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          conv.aiPaused
                            ? "bg-[#C9A44C]/20 text-[#7A5D12] border border-[#C9A44C]/50"
                            : "bg-emerald-50 text-[#063B2C] border border-emerald-200"
                        }`}
                      >
                        {conv.aiPaused ? "⏸️ متوقف / تدخل بشري" : "🤖 الرد الذكي يعمل"}
                      </span>
                      {isRegisteredOrderText(conv.lastMessageText) && <OrderBadge />}

                      {conv.unreadCount > 0 && (
                        <span className="shrink-0 min-w-[20px] h-5 rounded-full bg-[#063B2C] text-white text-[10px] font-bold flex items-center justify-center px-1.5">
                          {conv.unreadCount}
                        </span>
                      )}
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </aside>

        {/* Active Conversation Thread Pane */}
        <section
          className={`${
            selectedPhone ? "flex" : "hidden md:flex"
          } h-full flex-col min-h-0 min-w-0 bg-[#EFEAE2] overflow-hidden`}
        >
          {!selectedPhone ? (
            <div className="flex-1 flex flex-col items-center justify-center p-6 text-center bg-[#F6F8F7]">
              <div className="w-12 h-12 rounded-2xl bg-[#04251C] text-[#E5CC8C] flex items-center justify-center text-2xl shadow-sm">
                💬
              </div>
              <h2 className="mt-3 text-base font-bold text-[#04251C]">اختر محادثة لعرض التفاصيل</h2>
              <p className="mt-1 text-xs text-[#4D615A] max-w-xs leading-relaxed">
                يمكنك متابعة ردود مساعد رَدّك الذكي، وإيقافه بضغطة زر للرد مباشرة على العميل.
              </p>
            </div>
          ) : (
            <>
              {/* Thread Header with Prominent AI Pause/Resume Toggle */}
              <div className="shrink-0 bg-white border-b border-[#E3EAE7] px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 min-w-0">
                <div className="flex items-center gap-2 min-w-0">
                  <button
                    type="button"
                    onClick={closeConversationToList}
                    aria-label="العودة للمحادثات"
                    className="md:hidden shrink-0 rounded-lg border border-[#E3EAE7] bg-[#F6F8F7] px-2.5 py-1.5 text-xs font-semibold text-[#04251C] cursor-pointer"
                  >
                    → المحادثات
                  </button>
                  <div className="min-w-0">
                    <h2 className="text-sm font-bold text-[#04251C] truncate">
                      {activeConversation?.customerName || formatPhoneDisplay(selectedPhone)}
                    </h2>
                    <div className="flex items-center gap-2 flex-wrap text-[11px] text-[#4D615A]">
                      {isBsuidValue(selectedPhone) ? (
                        <span dir="ltr" className="font-mono">
                          {formatPhoneDisplay(selectedPhone)}
                        </span>
                      ) : (
                        <a
                          href={`tel:+${selectedPhone}`}
                          dir="ltr"
                          className="font-mono hover:underline"
                        >
                          {formatPhoneDisplay(selectedPhone)}
                        </a>
                      )}
                      {activeConversation?.aiPaused && (
                        <span className="text-[#7A5D12] font-semibold">
                          • {describePausedReason(activeConversation.pausedReason)}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {activeConversation && (
                  <div className="flex items-center gap-1.5 flex-wrap shrink-0">
                    <button
                      type="button"
                      onClick={handleToggleAi}
                      disabled={toggleBusy}
                      className={`shrink-0 rounded-xl px-3 py-2 text-xs font-bold transition cursor-pointer border whitespace-nowrap ${
                        activeConversation.aiPaused
                          ? "bg-[#063B2C] hover:bg-[#04251C] text-white border-[#04251C]"
                          : "bg-[#C9A44C]/20 hover:bg-[#C9A44C]/35 text-[#04251C] border-[#C9A44C]"
                      } disabled:opacity-50`}
                    >
                      {toggleBusy
                        ? "جاري التحديث..."
                        : activeConversation.aiPaused
                          ? "▶️ استئناف الرد الذكي"
                          : "⏸️ إيقاف الرد الذكي"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen((v) => !v)}
                      disabled={deleteBusy}
                      aria-label="حذف المحادثة"
                      className="shrink-0 rounded-xl px-2.5 py-2 text-xs font-bold transition cursor-pointer border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 whitespace-nowrap disabled:opacity-50"
                    >
                      🗑️ حذف
                    </button>
                  </div>
                )}
              </div>

              {/* Inline Delete Confirmation Strip */}
              {confirmDeleteOpen && activeConversation && (
                <div className="shrink-0 bg-red-50 border-b border-red-200 px-3 sm:px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-red-900">
                  <span className="font-semibold">
                    حذف هذه المحادثة وكل رسائلها نهائياً من قاعدة البيانات؟
                  </span>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={handleDeleteConversation}
                      disabled={deleteBusy}
                      className="rounded-lg bg-red-600 hover:bg-red-700 text-white px-3 py-1.5 font-bold transition cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      {deleteBusy ? "جاري الحذف..." : "تأكيد الحذف"}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteOpen(false)}
                      disabled={deleteBusy}
                      className="rounded-lg border border-red-200 bg-white hover:bg-red-100 text-red-800 px-3 py-1.5 font-medium transition cursor-pointer whitespace-nowrap disabled:opacity-50"
                    >
                      إلغاء
                    </button>
                  </div>
                </div>
              )}

              {/* Status Feedback Alerts */}
              {(actionError || actionSuccess) && (
                <div className="shrink-0 px-3 pt-2 space-y-1.5">
                  {actionError && (
                    <div className="rounded-xl border border-red-300 bg-red-50 text-red-900 px-3 py-2 text-xs leading-relaxed">
                      {actionError}
                    </div>
                  )}
                  {actionSuccess && (
                    <div className="rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-950 px-3 py-2 text-xs leading-relaxed">
                      {actionSuccess}
                    </div>
                  )}
                </div>
              )}

              {/* Messages Stream */}
              <div
                ref={messagesContainerRef}
                className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-3 sm:px-5 py-4 space-y-3 wa-chat-wallpaper"
              >
                {threadLoading && messages.length === 0 ? (
                  <div className="text-center text-xs text-[#4D615A] py-8">جاري تحميل الرسائل...</div>
                ) : messages.length === 0 ? (
                  <div className="text-center text-xs text-[#4D615A] py-8">
                    لا توجد رسائل مسجلة في هذه المحادثة.
                  </div>
                ) : (
                  messages.map((msg) => {
                    if (msg.sender === "system") {
                      return (
                        <p key={msg.id} className="text-center text-[11px] text-[#4D615A]">
                          {msg.text}
                        </p>
                      );
                    }
                    const isCustomer = msg.sender === "customer";
                    const isHuman = msg.sender === "human";
                    return (
                      <div
                        key={msg.id}
                        className={`flex flex-col ${isCustomer ? "items-start" : "items-end"}`}
                      >
                        <div
                          className={`max-w-[88%] sm:max-w-[78%] rounded-2xl px-3.5 py-2.5 shadow-xs text-sm leading-relaxed break-words border ${
                            isCustomer
                              ? "bg-white text-[#04251C] border-black/5 rounded-tr-xs"
                              : isHuman
                                ? "bg-[#FFF8E6] text-[#04251C] border-[#C9A44C]/60 rounded-tl-xs"
                                : "bg-[#E6F4EE] text-[#04251C] border-[#063B2C]/15 rounded-tl-xs"
                          }`}
                        >
                          <div className="mb-1 flex items-center gap-1.5 flex-wrap">
                            <span
                              className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                isCustomer
                                  ? "bg-slate-100 text-slate-700"
                                  : isHuman
                                    ? "bg-[#C9A44C]/25 text-[#664C09]"
                                    : "bg-[#063B2C] text-white"
                              }`}
                            >
                              {isCustomer
                                ? "👤 العميل"
                                : isHuman
                                  ? "👨‍💼 رد بشري (فريق رَدّك)"
                                  : "🤖 مساعد رَدّك (AI)"}
                            </span>
                            {!isCustomer && isRegisteredOrderText(msg.text) && <OrderBadge />}
                            {msg.handedOff && (
                              <span className="rounded-full bg-amber-100 border border-amber-300 text-amber-900 px-2 py-0.5 text-[10px] font-semibold">
                                تحويل للفريق
                              </span>
                            )}
                          </div>

                          {msg.replyTo && (
                            <div className="mb-2 rounded-lg border-r-4 border-r-[#C9A44C] bg-black/5 px-2.5 py-1.5 text-[11px] leading-snug">
                              <div className="font-bold text-[#063B2C]">{senderLabel(msg.replyTo.sender)}</div>
                              <div className="text-[#4D615A] line-clamp-2 break-words">
                                {msg.replyTo.text || "رسالة سابقة"}
                              </div>
                            </div>
                          )}

                          <div className="whitespace-pre-wrap break-words">
                            {renderMessageText(msg.text)}
                          </div>

                          {(msg.reaction || msg.customerReaction) && (
                            <div className="mt-1.5 flex items-center gap-1 flex-wrap">
                              {msg.reaction && (
                                <span
                                  title="تفاعلك على الرسالة"
                                  className="inline-flex items-center rounded-full border border-[#C9A44C]/60 bg-white px-2 py-0.5 text-xs shadow-2xs"
                                >
                                  {msg.reaction}
                                </span>
                              )}
                              {msg.customerReaction && (
                                <span
                                  title="تفاعل العميل"
                                  className="inline-flex items-center rounded-full border border-emerald-200 bg-white px-2 py-0.5 text-xs shadow-2xs"
                                >
                                  {msg.customerReaction}
                                </span>
                              )}
                            </div>
                          )}

                          {reactionPickerMsgId === msg.id && msg.waMessageId && (
                            <div className="mt-2 inline-flex items-center gap-1 flex-wrap rounded-full border border-[#E3EAE7] bg-white px-2 py-1 shadow-sm">
                              {REACTION_CHOICES.map((emoji) => (
                                <button
                                  key={emoji}
                                  type="button"
                                  disabled={reactingMsgId === msg.id}
                                  onClick={() => void handleReactToMessage(msg, emoji)}
                                  className={`w-7 h-7 rounded-full flex items-center justify-center text-base transition cursor-pointer hover:bg-[#F6F8F7] ${
                                    msg.reaction === emoji ? "bg-[#C9A44C]/25 ring-1 ring-[#C9A44C]" : ""
                                  }`}
                                >
                                  {emoji}
                                </button>
                              ))}
                            </div>
                          )}

                          <div className="mt-1.5 flex items-center justify-between gap-2 flex-wrap text-[10px] text-[#4D615A]">
                            {msg.waMessageId ? (
                              <div className="flex items-center gap-1 flex-wrap">
                                <button
                                  type="button"
                                  disabled={reactingMsgId === msg.id}
                                  onClick={() => void handleReactToMessage(msg, "❤️")}
                                  aria-label="إرسال قلب"
                                  className={`rounded-full px-1.5 py-0.5 border text-[11px] transition cursor-pointer ${
                                    msg.reaction === "❤️"
                                      ? "border-red-300 bg-red-50 text-red-700"
                                      : "border-black/10 bg-white/70 hover:bg-white text-[#4D615A]"
                                  }`}
                                >
                                  ❤️
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setReactionPickerMsgId((prev) =>
                                      prev === msg.id ? null : msg.id
                                    )
                                  }
                                  aria-label="المزيد من التفاعلات"
                                  className="rounded-full px-1.5 py-0.5 border border-black/10 bg-white/70 hover:bg-white text-[11px] transition cursor-pointer"
                                >
                                  😊
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleStartReplyTo(msg)}
                                  aria-label="الرد على هذه الرسالة"
                                  className="rounded-full px-2 py-0.5 border border-black/10 bg-white/70 hover:bg-white text-[10px] font-semibold text-[#063B2C] transition cursor-pointer"
                                >
                                  ↩️ رد
                                </button>
                              </div>
                            ) : (
                              <span />
                            )}
                            <span className="inline-flex items-center gap-1">
                              <span>{formatTimeRiyadh(msg.timestamp)}</span>
                              {!isCustomer && (
                                <DeliveryStatusIndicator
                                  status={msg.deliveryStatus}
                                  errorCode={msg.deliveryErrorCode}
                                  errorMessage={msg.deliveryErrorMessage}
                                />
                              )}
                            </span>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
                <div ref={messagesEndRef} />
              </div>

              {/* Human Reply Composer */}
              <form
                onSubmit={handleSendReply}
                className="shrink-0 bg-white border-t border-[#E3EAE7] p-2.5 sm:p-3 pb-[max(0.625rem,env(safe-area-inset-bottom))] space-y-2"
              >
                {replyingTo && (
                  <div className="flex items-start justify-between gap-2 rounded-xl border border-[#C9A44C]/50 bg-[#FFFBF0] px-3 py-2 text-xs">
                    <div className="min-w-0 flex-1 border-r-4 border-r-[#C9A44C] pr-2">
                      <div className="font-bold text-[#063B2C]">
                        رد على: {senderLabel(replyingTo.sender)}
                      </div>
                      <div className="text-[#4D615A] truncate">{replyingTo.text}</div>
                    </div>
                    <button
                      type="button"
                      onClick={() => setReplyingTo(null)}
                      aria-label="إلغاء الاقتباس"
                      className="shrink-0 rounded-lg px-1.5 py-0.5 text-xs text-[#4D615A] hover:bg-black/5 cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                )}

                {emojiBarOpen && (
                  <div className="flex items-center gap-1 flex-wrap rounded-xl border border-[#E3EAE7] bg-[#F6F8F7] p-1.5">
                    {COMPOSER_EMOJIS.map((emoji) => (
                      <button
                        key={emoji}
                        type="button"
                        onClick={() => handleInsertEmoji(emoji)}
                        className="w-8 h-8 rounded-lg flex items-center justify-center text-base hover:bg-white transition cursor-pointer"
                      >
                        {emoji}
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2 flex-wrap">
                    <label className="inline-flex items-center gap-1.5 text-[11px] text-[#4D615A] cursor-pointer select-none">
                      <input
                        type="checkbox"
                        checked={keepAiActive}
                        onChange={(e) => setKeepAiActive(e.target.checked)}
                        className="rounded border-slate-300 accent-[#063B2C]"
                      />
                      <span>إبقاء الرد الذكي مفعّلاً بعد الإرسال</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setEmojiBarOpen((v) => !v)}
                      className={`rounded-full border px-2 py-0.5 text-[11px] transition cursor-pointer ${
                        emojiBarOpen
                          ? "border-[#C9A44C] bg-[#FFF8E6] text-[#04251C] font-semibold"
                          : "border-[#E3EAE7] bg-[#F6F8F7] hover:bg-white text-[#4D615A]"
                      }`}
                    >
                      😊 إيموجي
                    </button>
                  </div>
                  {readiness && (!readiness.phoneNumberId || !readiness.accessToken) && (
                    <span className="text-[10px] font-semibold text-[#7A5D12]">
                      بانتظار ربط مفاتيح ميتا للإرسال الفعلي
                    </span>
                  )}
                </div>

                <div className="flex items-end gap-2 min-w-0">
                  <textarea
                    ref={replyInputRef}
                    rows={2}
                    value={replyText}
                    onChange={(e) => setReplyText(e.target.value)}
                    placeholder={
                      replyingTo
                        ? "اكتب ردك على الرسالة المحددة..."
                        : "اكتب ردك البشري لإرساله مباشرة عبر واتساب..."
                    }
                    disabled={sendingReply}
                    className="flex-1 min-w-0 resize-none rounded-xl border border-[#E3EAE7] bg-[#F6F8F7] px-3 py-2 text-base sm:text-sm text-[#04251C] placeholder:text-[#4D615A]/70 focus:border-[#063B2C] focus:bg-white focus:outline-none focus:ring-2 focus:ring-[#063B2C]/20"
                  />
                  <button
                    type="submit"
                    disabled={sendingReply || !replyText.trim()}
                    className="shrink-0 rounded-xl bg-[#063B2C] hover:bg-[#04251C] disabled:bg-slate-300 text-white px-4 py-3 text-xs sm:text-sm font-bold transition cursor-pointer whitespace-nowrap"
                  >
                    {sendingReply ? "جاري الإرسال..." : "إرسال"}
                  </button>
                </div>
              </form>
            </>
          )}
        </section>
      </div>

      {installGuideOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="تثبيت تطبيق صندوق رَدّك"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          onClick={() => setInstallGuideOpen(false)}
        >
          <div
            className="w-full max-w-sm rounded-2xl border border-[#C9A44C]/50 bg-[#063B2C] p-5 text-white shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <h2 className="text-base font-bold text-[#E5CC8C]">📲 تثبيت تطبيق صندوق رَدّك</h2>
              <button
                type="button"
                onClick={() => setInstallGuideOpen(false)}
                aria-label="إغلاق"
                className="text-sm text-white/70 hover:text-white cursor-pointer"
              >
                ✕
              </button>
            </div>
            <p className="text-xs text-white/80 leading-relaxed">
              ثبّت الصندوق على شاشتك الرئيسية ليفتح كالتطبيق الكامل وبضغطة زر من إشعارات تيليجرام:
            </p>
            {isIosDevice ? (
              <ol className="space-y-2 text-xs text-white/90 leading-relaxed list-decimal list-inside">
                <li>افتح هذه الصفحة في متصفح <strong>Safari</strong> على الآيفون أو الآيباد.</li>
                <li>اضغط زر المشاركة <strong>Share (⬆️)</strong> أسفل الشاشة.</li>
                <li>اختر <strong>&quot;إضافة إلى الشاشة الرئيسية&quot; (Add to Home Screen)</strong> ثم <strong>إضافة</strong>.</li>
              </ol>
            ) : (
              <ol className="space-y-2 text-xs text-white/90 leading-relaxed list-decimal list-inside">
                <li>في متصفح <strong>Chrome</strong> أو <strong>Edge</strong> اضغط أيقونة <strong>تثبيت التطبيق (⊕)</strong> في شريط العنوان أعلى المتصفح.</li>
                <li>أو افتح قائمة المتصفح (<strong>⋮</strong>) واختر <strong>&quot;تثبيت التطبيق&quot; / &quot;Install app&quot;</strong>.</li>
              </ol>
            )}
            <button
              type="button"
              onClick={() => setInstallGuideOpen(false)}
              className="w-full rounded-xl bg-[#C9A44C] hover:bg-[#d6b35e] py-2.5 text-xs font-bold text-[#04251C] cursor-pointer"
            >
              تمام، فهمت
            </button>
          </div>
        </div>
      )}

      {onboardModalOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="طلبات تفعيل الأنشطة"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-3 sm:p-5"
          onClick={() => setOnboardModalOpen(false)}
        >
          <div
            className="w-full max-w-2xl max-h-[88dvh] flex flex-col rounded-2xl border border-[#C9A44C]/50 bg-[#F6F8F7] text-[#04251C] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 bg-[#04251C] text-white px-4 sm:px-5 py-3.5 border-b border-[#C9A44C]/40 flex items-center justify-between gap-2">
              <div>
                <h2 className="text-sm sm:text-base font-bold text-[#E5CC8C]">
                  📋 طلبات تفعيل الأنشطة ({onboardRecords.length})
                </h2>
                <p className="text-[11px] text-white/70">
                  واردة من استمارة الموقع (/onboard) أو محادثات واتساب الذكية
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void fetchOnboardingRecords()}
                  aria-label="تحديث الطلبات"
                  className="rounded-lg border border-white/15 bg-white/10 hover:bg-white/20 px-2 py-1 text-xs cursor-pointer"
                >
                  ↻
                </button>
                <button
                  type="button"
                  onClick={() => setOnboardModalOpen(false)}
                  aria-label="إغلاق"
                  className="rounded-lg border border-white/15 bg-white/10 hover:bg-white/20 px-2.5 py-1 text-xs cursor-pointer"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="flex-1 min-h-0 overflow-y-auto p-3 sm:p-5 space-y-3">
              {onboardLoading && onboardRecords.length === 0 ? (
                <div className="py-10 text-center text-xs text-[#4D615A]">جاري تحميل الطلبات...</div>
              ) : onboardRecords.length === 0 ? (
                <div className="py-10 text-center space-y-2">
                  <p className="text-sm font-bold text-[#04251C]">لا توجد طلبات تفعيل بعد</p>
                  <p className="text-xs text-[#4D615A] leading-relaxed">
                    فور اعتماد أي عيادة لبياناتها عبر /onboard أو عبر محادثة واتساب الذكية سيظهر الطلب هنا مع ملف intake.json جاهزاً للتحميل.
                  </p>
                </div>
              ) : (
                onboardRecords.map((record) => (
                  <article
                    key={record.referenceId}
                    className="rounded-xl border border-[#E3EAE7] bg-white p-4 shadow-2xs space-y-3"
                  >
                    <div className="flex items-start justify-between gap-2 flex-wrap">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-bold text-[#04251C]">{record.clinicName}</h3>
                          <span
                            dir="ltr"
                            className="rounded-full border border-[#C9A44C]/60 bg-[#FFFBF0] px-2 py-0.5 text-[10px] font-mono font-bold text-[#664C09]"
                          >
                            #{record.referenceId}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                              record.source === "whatsapp_ai"
                                ? "bg-emerald-50 text-[#063B2C] border border-emerald-200"
                                : "bg-slate-100 text-slate-700 border border-slate-200"
                            }`}
                          >
                            {record.source === "whatsapp_ai" ? "🤖 واتساب AI" : "🌐 الموقع (/onboard)"}
                          </span>
                        </div>
                        <p className="mt-1 text-xs text-[#4D615A]">
                          {record.city} • {record.servicesCount > 0 ? `${record.servicesCount} خدمة` : "قائمة أسعار مرفقة"} •{" "}
                          <span dir="ltr" className="font-mono">{record.slug}</span>
                        </p>
                      </div>
                      <span className="text-[10px] text-[#4D615A] whitespace-nowrap">
                        {formatListTimestamp(record.createdAt)}
                      </span>
                    </div>

                    <div className="grid gap-1.5 sm:grid-cols-2 text-xs text-[#4D615A] bg-[#F6F8F7] rounded-lg p-2.5">
                      <div>
                        <span className="font-semibold text-[#04251C]">المعتمد:</span> {record.approverName} ({record.approverRole})
                      </div>
                      <div>
                        <span className="font-semibold text-[#04251C]">الجوال:</span>{" "}
                        <span dir="ltr" className="font-mono">{record.receptionPhone || record.whatsappPhone || "—"}</span>
                      </div>
                      <div className="sm:col-span-2">
                        <span className="font-semibold text-[#04251C]">الدوام:</span> {record.workingHours}
                      </div>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <button
                        type="button"
                        onClick={() => downloadJsonFile(`${record.slug}-intake.json`, record.intakeFile)}
                        className="rounded-lg bg-[#063B2C] hover:bg-[#04251C] text-white px-3 py-1.5 text-xs font-bold transition cursor-pointer"
                      >
                        ⬇️ تحميل intake.json
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleCopyAgentPrompt(record)}
                        className="rounded-lg border border-[#063B2C]/25 bg-[#F6F8F7] hover:bg-[#E6F4EE] text-[#063B2C] px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
                      >
                        {copiedOnboardRef === record.referenceId ? "تم النسخ ✓" : "📋 نسخ برومبت التجهيز"}
                      </button>
                      {record.whatsappPhone && (
                        <button
                          type="button"
                          onClick={() => {
                            setOnboardModalOpen(false);
                            openConversation(record.whatsappPhone!);
                          }}
                          className="rounded-lg border border-[#C9A44C]/60 bg-[#FFFBF0] hover:bg-[#FFF3D1] text-[#04251C] px-3 py-1.5 text-xs font-semibold transition cursor-pointer"
                        >
                          💬 فتح الشات
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => void handleDeleteOnboardingRecord(record.referenceId)}
                        aria-label="حذف الطلب"
                        className="ms-auto rounded-lg border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-2.5 py-1.5 text-xs font-semibold transition cursor-pointer"
                      >
                        🗑️
                      </button>
                    </div>
                  </article>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
