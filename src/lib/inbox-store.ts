import { logSafe, safeErrorCode } from "./safeLog";

export const MAX_MESSAGES_PER_CONVERSATION = 200;
export const WA_DEDUP_TTL_SECONDS = 86_400; // 24 hours
export const WA_WAMID_INDEX_TTL_SECONDS = 30 * 24 * 60 * 60; // 30 days
const REDIS_TIMEOUT_MS = 3_000;
const CONVS_INDEX_KEY = "raddak:convs:index";

export type InboxStorageMode = "redis" | "memory";
export type MessageDeliveryStatus = "sent" | "delivered" | "read" | "failed";

export interface WamidLookupRecord {
  phone: string;
  messageId: string;
  storeSlug?: string;
}

export function formatDeliveryErrorHint(errorCode?: string, errorMessage?: string): string {
  const code = errorCode?.trim();
  const msg = errorMessage?.trim();
  if (code === "131047") return "انتهت نافذة الـ 24 ساعة";
  if (code === "131026") return "تعذر التسليم للرقم (131026)";
  if (code && msg) return `${msg} (${code})`;
  if (code) return `رمز الخطأ ${code}`;
  if (msg) return msg;
  return "تعذر تسليم الرسالة";
}
export type PausedReason =
  | "manual"
  | "escalated"
  | "human_replied"
  | "coexistence_app"
  | "spam_guard"
  | "daily_cap"
  | "off_topic"
  | null;
/** "system" notes are visible in /inbox only: never sent to the customer or the model. */
export type InboxMessageSender = "customer" | "ai" | "human" | "system";

export interface InboxConversation {
  phone: string;
  customerName: string;
  storeSlug: string;
  aiPaused: boolean;
  pausedReason: PausedReason;
  lastMessageText: string;
  lastMessageAt: string; // ISO-8601
  unreadCount: number;
  phoneNumberId?: string;
  lastMessageSender?: InboxMessageSender;
  lastMessageWaId?: string;
  lastMessageDeliveryStatus?: MessageDeliveryStatus;
}

export interface InboxReplyContext {
  waMessageId: string;
  text: string;
  sender?: InboxMessageSender;
}

export interface InboxMessage {
  id: string;
  phone: string;
  sender: InboxMessageSender;
  text: string;
  timestamp: string; // ISO-8601
  waMessageId?: string;
  mediaType?: string;
  handedOff?: boolean;
  modelUsed?: string;
  replyTo?: InboxReplyContext;
  reaction?: string;
  customerReaction?: string;
  deliveryStatus?: MessageDeliveryStatus;
  deliveryStatusUpdatedAt?: string; // ISO-8601
  deliveryErrorCode?: string;
  deliveryErrorMessage?: string;
}

export interface InboxStoreOptions {
  fetchImpl?: typeof fetch;
  /** Optional tenant slug for strict per-clinic data isolation (`raddak-sales` keeps root keys). */
  storeSlug?: string;
}

// ---------------------------------------------------------------------------
// In-memory fallback stores (used for local dev, unit tests, or Redis outage)
// ---------------------------------------------------------------------------
const memoryConversations = new Map<string, InboxConversation>();
const memoryMessages = new Map<string, InboxMessage[]>();
const memoryDedup = new Map<string, number>(); // waMessageId -> expiresAtMs
const memoryCounters = new Map<string, { count: number; expiresAt: number }>();
const memoryWamidIndex = new Map<string, { record: WamidLookupRecord; expiresAt: number }>();

export function resetInboxMemoryStore(): void {
  memoryConversations.clear();
  memoryMessages.clear();
  memoryDedup.clear();
  memoryCounters.clear();
  memoryWamidIndex.clear();
}

// ---------------------------------------------------------------------------
// Redis configuration (Upstash REST API + Vercel KV aliases)
// ---------------------------------------------------------------------------
function getRedisConfig(): { url: string; token: string } | null {
  const url = (
    process.env.UPSTASH_REDIS_REST_URL?.trim() ||
    process.env.KV_REST_API_URL?.trim() ||
    ""
  ).replace(/\/+$/, "");
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() ||
    process.env.KV_REST_API_TOKEN?.trim() ||
    "";
  return url && token ? { url, token } : null;
}

export function getInboxStorageMode(): InboxStorageMode {
  return getRedisConfig() ? "redis" : "memory";
}

function normalizeScopeSlug(storeSlug?: string): string {
  const clean = storeSlug?.trim().toLowerCase() ?? "";
  return !clean || clean === "raddak-sales" ? "" : clean;
}

function memKey(normPhone: string, scope: string): string {
  return scope ? `${scope}::${normPhone}` : normPhone;
}

function convsIndexKey(scope: string): string {
  return scope ? `raddak:t:${scope}:convs:index` : CONVS_INDEX_KEY;
}

function convKey(normPhone: string, scope = ""): string {
  return scope ? `raddak:t:${scope}:conv:${normPhone}` : `raddak:conv:${normPhone}`;
}

function msgsKey(normPhone: string, scope = ""): string {
  return scope ? `raddak:t:${scope}:msgs:${normPhone}` : `raddak:msgs:${normPhone}`;
}

function dedupKey(waMessageId: string): string {
  return `raddak:dedup:${waMessageId}`;
}

function wamidKey(waMessageId: string): string {
  return `wa:wamid:${waMessageId.trim()}`;
}

async function redisCommand(
  command: Array<string | number>,
  options?: InboxStoreOptions
): Promise<{ ok: true; result: unknown } | { ok: false }> {
  const cfg = getRedisConfig();
  if (!cfg) return { ok: false };

  const fetchFn = options?.fetchImpl ?? fetch;
  try {
    const res = await fetchFn(cfg.url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(command),
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    if (!res.ok) {
      logSafe("warn", "inbox_redis", { status: res.status, reason: "http_error" });
      return { ok: false };
    }
    const data = (await res.json()) as { result?: unknown; error?: unknown };
    if (data.error) {
      logSafe("warn", "inbox_redis", { errorCode: "redis_command_error" });
      return { ok: false };
    }
    return { ok: true, result: data.result ?? null };
  } catch (error) {
    logSafe("warn", "inbox_redis", {
      status: "unreachable",
      errorCode: safeErrorCode(error),
    });
    return { ok: false };
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
const ARABIC_INDIC_ZERO = 0x0660;
const EXT_ARABIC_INDIC_ZERO = 0x06f0;

/** True when `raw` is a Meta Business-Scoped User ID (BSUID), e.g. `EG.2822989438149571`. */
export function isWhatsAppBsuid(raw: string): boolean {
  return /^[A-Za-z]{2}\.[A-Za-z0-9]{4,64}$/.test(raw.trim());
}

/**
 * Normalizes a WhatsApp phone number to canonical digits (e.g. `9665XXXXXXXX`),
 * or preserves a Meta 2026 Business-Scoped User ID (BSUID) such as `US.13491208655302741918`.
 * Returns `""` if the result is neither a valid BSUID nor a 7–18 digit phone identifier.
 */
export function normalizeWhatsAppPhone(raw: string): string {
  if (!raw) return "";
  const trimmed = raw.trim();
  const bsuidMatch = /^([A-Za-z]{2})\.([A-Za-z0-9]{4,64})$/.exec(trimmed);
  if (bsuidMatch) {
    return `${bsuidMatch[1].toUpperCase()}.${bsuidMatch[2]}`;
  }
  let ascii = "";
  for (const ch of trimmed) {
    const code = ch.charCodeAt(0);
    if (code >= ARABIC_INDIC_ZERO && code <= ARABIC_INDIC_ZERO + 9) {
      ascii += String(code - ARABIC_INDIC_ZERO);
    } else if (code >= EXT_ARABIC_INDIC_ZERO && code <= EXT_ARABIC_INDIC_ZERO + 9) {
      ascii += String(code - EXT_ARABIC_INDIC_ZERO);
    } else {
      ascii += ch;
    }
  }
  let digits = ascii.replace(/\D/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (/^05\d{8}$/.test(digits)) digits = `966${digits.slice(1)}`;
  return /^\d{7,18}$/.test(digits) ? digits : "";
}

function createMessageId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `msg_${crypto.randomUUID()}`;
  }
  return `msg_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

function safeParseJson<T>(raw: unknown): T | null {
  if (typeof raw !== "string" || !raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function cloneConversation(conv: InboxConversation): InboxConversation {
  return { ...conv };
}

function pruneMemoryDedup(nowMs: number): void {
  for (const [id, expiresAt] of memoryDedup.entries()) {
    if (expiresAt <= nowMs) memoryDedup.delete(id);
  }
}

// ---------------------------------------------------------------------------
// 24-hour WhatsApp message deduplication
// ---------------------------------------------------------------------------
export async function claimWaMessageId(
  waMessageId: string,
  ttlSeconds = WA_DEDUP_TTL_SECONDS,
  options?: InboxStoreOptions
): Promise<boolean> {
  const cleanId = waMessageId.trim();
  if (!cleanId) return true;
  const ttl = Math.max(1, Math.floor(ttlSeconds));

  if (getRedisConfig()) {
    const remote = await redisCommand(["SET", dedupKey(cleanId), "1", "EX", ttl, "NX"], options);
    if (remote.ok) {
      return remote.result === "OK";
    }
  }

  const nowMs = Date.now();
  pruneMemoryDedup(nowMs);
  const existingExpiry = memoryDedup.get(cleanId);
  if (existingExpiry !== undefined && existingExpiry > nowMs) {
    return false;
  }
  memoryDedup.set(cleanId, nowMs + ttl * 1000);
  return true;
}

// ---------------------------------------------------------------------------
// Short-lived per-number counters (abuse guard)
// ---------------------------------------------------------------------------
function counterKey(name: string, phone: string, storeSlug?: string): string {
  const id = normalizeWhatsAppPhone(phone) || phone.trim();
  return `raddak:guard:${name}:${normalizeScopeSlug(storeSlug) || "raddak-sales"}:${id}`;
}

/** Adds one to a counter that expires `ttlSeconds` after its first increment, and returns the new value. */
export async function incrementInboxCounter(
  name: string,
  phone: string,
  ttlSeconds: number,
  options?: InboxStoreOptions
): Promise<number> {
  const key = counterKey(name, phone, options?.storeSlug);
  if (getRedisConfig()) {
    // SET NX first, so the key always carries its expiry before it is incremented.
    await redisCommand(["SET", key, 0, "EX", ttlSeconds, "NX"], options);
    const remote = await redisCommand(["INCR", key], options);
    if (remote.ok && typeof remote.result === "number") return remote.result;
  }

  const now = Date.now();
  if (memoryCounters.size > 5000) {
    for (const [k, c] of memoryCounters) if (c.expiresAt <= now) memoryCounters.delete(k);
  }
  const current = memoryCounters.get(key);
  const next =
    current && current.expiresAt > now
      ? { ...current, count: current.count + 1 }
      : { count: 1, expiresAt: now + ttlSeconds * 1000 };
  memoryCounters.set(key, next);
  return next.count;
}

export async function resetInboxCounter(name: string, phone: string, options?: InboxStoreOptions): Promise<void> {
  const key = counterKey(name, phone, options?.storeSlug);
  memoryCounters.delete(key);
  if (getRedisConfig()) await redisCommand(["DEL", key], options);
}

// ---------------------------------------------------------------------------
// Conversation & Message reads
// ---------------------------------------------------------------------------
export async function getInboxConversation(
  phone: string,
  options?: InboxStoreOptions
): Promise<InboxConversation | null> {
  const norm = normalizeWhatsAppPhone(phone);
  if (!norm) return null;
  const scope = normalizeScopeSlug(options?.storeSlug);

  if (getRedisConfig()) {
    const remote = await redisCommand(["GET", convKey(norm, scope)], options);
    if (remote.ok) {
      const parsed = safeParseJson<InboxConversation>(remote.result);
      return parsed ? cloneConversation(parsed) : null;
    }
  }

  const mem = memoryConversations.get(memKey(norm, scope));
  return mem ? cloneConversation(mem) : null;
}

export async function getInboxMessages(
  phone: string,
  options?: InboxStoreOptions
): Promise<InboxMessage[]> {
  const norm = normalizeWhatsAppPhone(phone);
  if (!norm) return [];
  const scope = normalizeScopeSlug(options?.storeSlug);

  if (getRedisConfig()) {
    const remote = await redisCommand(
      ["LRANGE", msgsKey(norm, scope), -MAX_MESSAGES_PER_CONVERSATION, -1],
      options
    );
    if (remote.ok && Array.isArray(remote.result)) {
      const items: InboxMessage[] = [];
      for (const raw of remote.result) {
        const parsed = safeParseJson<InboxMessage>(raw);
        if (parsed) items.push(parsed);
      }
      return items;
    }
  }

  const mem = memoryMessages.get(memKey(norm, scope)) ?? [];
  return mem.slice(-MAX_MESSAGES_PER_CONVERSATION).map((m) => ({ ...m }));
}

export async function getInboxConversationDetail(
  phone: string,
  options?: InboxStoreOptions
): Promise<{ conversation: InboxConversation | null; messages: InboxMessage[] }> {
  const [conversation, messages] = await Promise.all([
    getInboxConversation(phone, options),
    getInboxMessages(phone, options),
  ]);
  return { conversation, messages };
}

export async function listInboxConversations(
  limit = 100,
  options?: InboxStoreOptions
): Promise<InboxConversation[]> {
  const cap = Math.max(1, Math.min(500, Math.floor(limit)));
  const scope = normalizeScopeSlug(options?.storeSlug);

  if (getRedisConfig()) {
    const indexRes = await redisCommand(["ZREVRANGE", convsIndexKey(scope), 0, cap - 1], options);
    if (indexRes.ok && Array.isArray(indexRes.result)) {
      const phones = indexRes.result.filter((p): p is string => typeof p === "string" && p.length > 0);
      if (phones.length === 0) return [];
      const mgetRes = await redisCommand(
        ["MGET", ...phones.map((p) => convKey(p, scope))],
        options
      );
      if (mgetRes.ok && Array.isArray(mgetRes.result)) {
        const conversations: InboxConversation[] = [];
        for (const raw of mgetRes.result) {
          const parsed = safeParseJson<InboxConversation>(raw);
          if (parsed) conversations.push(parsed);
        }
        return conversations.sort(
          (a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt)
        );
      }
    }
  }

  return [...memoryConversations.entries()]
    .filter(([key]) =>
      scope ? key.startsWith(`${scope}::`) : !key.includes("::")
    )
    .map(([, conv]) => conv)
    .sort((a, b) => Date.parse(b.lastMessageAt) - Date.parse(a.lastMessageAt))
    .slice(0, cap)
    .map(cloneConversation);
}

// ---------------------------------------------------------------------------
// Internal persistence helpers
// ---------------------------------------------------------------------------
async function saveConversation(
  conversation: InboxConversation,
  epochMs: number,
  options?: InboxStoreOptions
): Promise<void> {
  const norm = conversation.phone;
  const scope = normalizeScopeSlug(options?.storeSlug);
  memoryConversations.set(memKey(norm, scope), cloneConversation(conversation));

  if (getRedisConfig()) {
    await redisCommand(["SET", convKey(norm, scope), JSON.stringify(conversation)], options);
    await redisCommand(["ZADD", convsIndexKey(scope), epochMs, norm], options);
  }
}

async function appendMessage(
  normPhone: string,
  message: InboxMessage,
  options?: InboxStoreOptions
): Promise<void> {
  const scope = normalizeScopeSlug(options?.storeSlug);
  const mk = memKey(normPhone, scope);
  const existing = memoryMessages.get(mk) ?? [];
  existing.push({ ...message });
  if (existing.length > MAX_MESSAGES_PER_CONVERSATION) {
    memoryMessages.set(mk, existing.slice(-MAX_MESSAGES_PER_CONVERSATION));
  } else {
    memoryMessages.set(mk, existing);
  }

  if (getRedisConfig()) {
    await redisCommand(["RPUSH", msgsKey(normPhone, scope), JSON.stringify(message)], options);
    await redisCommand(
      ["LTRIM", msgsKey(normPhone, scope), -MAX_MESSAGES_PER_CONVERSATION, -1],
      options
    );
  }
}

// ---------------------------------------------------------------------------
// Mutations
// ---------------------------------------------------------------------------
export async function recordInboundMessage(
  params: {
    phone: string;
    customerName?: string;
    storeSlug: string;
    text: string;
    waMessageId?: string;
    mediaType?: string;
    phoneNumberId?: string;
    replyTo?: InboxReplyContext;
    now?: Date;
  },
  options?: InboxStoreOptions
): Promise<{ conversation: InboxConversation; message: InboxMessage }> {
  const normPhone = normalizeWhatsAppPhone(params.phone);
  if (!normPhone) {
    throw new Error("Invalid WhatsApp phone number");
  }

  const nowDate = params.now ?? new Date();
  const timestamp = nowDate.toISOString();
  const scopedOpts: InboxStoreOptions = { ...options, storeSlug: options?.storeSlug ?? params.storeSlug };
  const existing = await getInboxConversation(normPhone, scopedOpts);
  const incomingName = params.customerName?.trim();

  const conversation: InboxConversation = {
    phone: normPhone,
    customerName: incomingName || existing?.customerName || "",
    storeSlug: params.storeSlug,
    aiPaused: existing?.aiPaused ?? false,
    pausedReason: existing?.pausedReason ?? null,
    lastMessageText: params.text,
    lastMessageAt: timestamp,
    unreadCount: (existing?.unreadCount ?? 0) + 1,
    lastMessageSender: "customer",
    ...(params.phoneNumberId || existing?.phoneNumberId
      ? { phoneNumberId: params.phoneNumberId || existing?.phoneNumberId }
      : {}),
  };

  const message: InboxMessage = {
    id: createMessageId(),
    phone: normPhone,
    sender: "customer",
    text: params.text,
    timestamp,
    ...(params.waMessageId ? { waMessageId: params.waMessageId } : {}),
    ...(params.mediaType ? { mediaType: params.mediaType } : {}),
    ...(params.replyTo ? { replyTo: params.replyTo } : {}),
  };

  await appendMessage(normPhone, message, scopedOpts);
  await saveConversation(conversation, nowDate.getTime(), scopedOpts);
  return { conversation: cloneConversation(conversation), message };
}

export async function recordOutboundMessage(
  params: {
    phone: string;
    storeSlug: string;
    sender: "ai" | "human";
    text: string;
    waMessageId?: string;
    handedOff?: boolean;
    modelUsed?: string;
    pauseAi?: boolean;
    pausedReason?: PausedReason;
    resetUnread?: boolean;
    phoneNumberId?: string;
    replyTo?: InboxReplyContext;
    now?: Date;
  },
  options?: InboxStoreOptions
): Promise<{ conversation: InboxConversation; message: InboxMessage }> {
  const normPhone = normalizeWhatsAppPhone(params.phone);
  if (!normPhone) {
    throw new Error("Invalid WhatsApp phone number");
  }

  const nowDate = params.now ?? new Date();
  const timestamp = nowDate.toISOString();
  const scopedOpts: InboxStoreOptions = { ...options, storeSlug: options?.storeSlug ?? params.storeSlug };
  const existing = await getInboxConversation(normPhone, scopedOpts);

  const shouldPause = params.pauseAi === true || params.handedOff === true;
  const aiPaused = shouldPause ? true : (existing?.aiPaused ?? false);
  const pausedReason: PausedReason = shouldPause
    ? (params.pausedReason ?? (params.handedOff ? "escalated" : "human_replied"))
    : (existing?.pausedReason ?? null);

  const cleanWaId = params.waMessageId?.trim() || undefined;

  const conversation: InboxConversation = {
    phone: normPhone,
    customerName: existing?.customerName ?? "",
    storeSlug: params.storeSlug || existing?.storeSlug || "raddak-sales",
    aiPaused,
    pausedReason,
    lastMessageText: params.text,
    lastMessageAt: timestamp,
    unreadCount: params.resetUnread ? 0 : (existing?.unreadCount ?? 0),
    lastMessageSender: params.sender,
    ...(cleanWaId ? { lastMessageWaId: cleanWaId, lastMessageDeliveryStatus: "sent" as const } : {}),
    ...(params.phoneNumberId || existing?.phoneNumberId
      ? { phoneNumberId: params.phoneNumberId || existing?.phoneNumberId }
      : {}),
  };

  const message: InboxMessage = {
    id: createMessageId(),
    phone: normPhone,
    sender: params.sender,
    text: params.text,
    timestamp,
    ...(cleanWaId
      ? {
          waMessageId: cleanWaId,
          deliveryStatus: "sent" as const,
          deliveryStatusUpdatedAt: timestamp,
        }
      : {}),
    ...(params.handedOff !== undefined ? { handedOff: params.handedOff } : {}),
    ...(params.modelUsed ? { modelUsed: params.modelUsed } : {}),
    ...(params.replyTo ? { replyTo: params.replyTo } : {}),
  };

  await appendMessage(normPhone, message, scopedOpts);
  await saveConversation(conversation, nowDate.getTime(), scopedOpts);

  if (cleanWaId) {
    const lookupRecord: WamidLookupRecord = {
      phone: normPhone,
      messageId: message.id,
      storeSlug: conversation.storeSlug,
    };
    memoryWamidIndex.set(cleanWaId, {
      record: lookupRecord,
      expiresAt: nowDate.getTime() + WA_WAMID_INDEX_TTL_SECONDS * 1000,
    });
    if (getRedisConfig()) {
      await redisCommand(
        ["SET", wamidKey(cleanWaId), JSON.stringify(lookupRecord), "EX", WA_WAMID_INDEX_TTL_SECONDS],
        scopedOpts
      );
    }
  }

  return { conversation: cloneConversation(conversation), message };
}

/** Adds a note to the conversation thread for the team. The list preview keeps the customer's last message. */
export async function recordSystemNote(phone: string, text: string, options?: InboxStoreOptions): Promise<void> {
  const normPhone = normalizeWhatsAppPhone(phone);
  if (!normPhone) return;
  await appendMessage(
    normPhone,
    { id: createMessageId(), phone: normPhone, sender: "system", text, timestamp: new Date().toISOString() },
    options
  );
}

export async function updateInboxConversationState(
  phone: string,
  patch: {
    aiPaused?: boolean;
    pausedReason?: PausedReason;
    customerName?: string;
    markRead?: boolean;
  },
  options?: InboxStoreOptions
): Promise<InboxConversation | null> {
  const normPhone = normalizeWhatsAppPhone(phone);
  if (!normPhone) return null;

  const existing = await getInboxConversation(normPhone, options);
  if (!existing) return null;

  const updated: InboxConversation = { ...existing };

  if (typeof patch.aiPaused === "boolean") {
    updated.aiPaused = patch.aiPaused;
    updated.pausedReason = patch.aiPaused ? (patch.pausedReason ?? "manual") : null;
  } else if (patch.pausedReason !== undefined) {
    updated.pausedReason = updated.aiPaused ? patch.pausedReason : null;
  }

  if (patch.markRead) {
    updated.unreadCount = 0;
  }

  if (typeof patch.customerName === "string") {
    updated.customerName = patch.customerName.trim();
  }

  const scoreMs = Date.parse(updated.lastMessageAt) || Date.now();
  await saveConversation(updated, scoreMs, options);
  return cloneConversation(updated);
}

/**
 * Permanently deletes a conversation, its stored messages, and its index entry
 * from both Upstash Redis (when configured) and the in-memory fallback store.
 */
export async function deleteInboxConversation(
  phone: string,
  options?: InboxStoreOptions
): Promise<boolean> {
  const normPhone = normalizeWhatsAppPhone(phone);
  if (!normPhone) return false;
  const scope = normalizeScopeSlug(options?.storeSlug);

  const existing = await getInboxConversation(normPhone, options);
  memoryConversations.delete(memKey(normPhone, scope));
  memoryMessages.delete(memKey(normPhone, scope));

  if (getRedisConfig()) {
    await redisCommand(["DEL", convKey(normPhone, scope), msgsKey(normPhone, scope)], options);
    await redisCommand(["ZREM", convsIndexKey(scope), normPhone], options);
  }

  return Boolean(existing);
}

/**
 * Sets or clears an emoji reaction on an existing message identified by its WhatsApp `waMessageId`.
 * Pass `emoji: ""` to remove the reaction. Updates both memory and Upstash Redis (`LSET`).
 */
export async function setInboxMessageReaction(
  params: {
    phone: string;
    waMessageId: string;
    emoji: string;
    by: "human" | "customer";
  },
  options?: InboxStoreOptions
): Promise<InboxMessage | null> {
  const normPhone = normalizeWhatsAppPhone(params.phone);
  const targetWaId = params.waMessageId.trim();
  if (!normPhone || !targetWaId) return null;
  const scope = normalizeScopeSlug(options?.storeSlug);

  const messages = await getInboxMessages(normPhone, options);
  let targetIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].waMessageId === targetWaId) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex === -1) return null;

  const cleanEmoji = params.emoji.trim();
  const updated: InboxMessage = { ...messages[targetIndex] };
  if (params.by === "human") {
    if (cleanEmoji) updated.reaction = cleanEmoji;
    else delete updated.reaction;
  } else {
    if (cleanEmoji) updated.customerReaction = cleanEmoji;
    else delete updated.customerReaction;
  }

  messages[targetIndex] = updated;
  memoryMessages.set(
    memKey(normPhone, scope),
    messages.map((m) => ({ ...m }))
  );

  if (getRedisConfig()) {
    const redisIndex = targetIndex - messages.length;
    await redisCommand(
      ["LSET", msgsKey(normPhone, scope), redisIndex, JSON.stringify(updated)],
      options
    );
  }

  return { ...updated };
}

// ---------------------------------------------------------------------------
// Outbound WhatsApp delivery & read receipts (`wamid` O(1) reverse lookup)
// ---------------------------------------------------------------------------
const DELIVERY_STATUS_RANK: Record<Exclude<MessageDeliveryStatus, "failed">, number> = {
  sent: 1,
  delivered: 2,
  read: 3,
};

export async function lookupWamidRecord(
  waMessageId: string,
  options?: InboxStoreOptions
): Promise<WamidLookupRecord | null> {
  const cleanWaId = waMessageId.trim();
  if (!cleanWaId) return null;

  if (getRedisConfig()) {
    const remote = await redisCommand(["GET", wamidKey(cleanWaId)], options);
    if (remote.ok) {
      const parsed = safeParseJson<WamidLookupRecord>(remote.result);
      if (parsed?.phone && parsed?.messageId) return parsed;
      return null;
    }
  }

  const mem = memoryWamidIndex.get(cleanWaId);
  if (!mem) return null;
  if (mem.expiresAt <= Date.now()) {
    memoryWamidIndex.delete(cleanWaId);
    return null;
  }
  return { ...mem.record };
}

export async function updateOutboundMessageStatus(
  params: {
    waMessageId: string;
    status: MessageDeliveryStatus;
    timestamp?: string; // ISO-8601
    errorCode?: string;
    errorMessage?: string;
    allowedSlug?: (slug: string) => boolean;
  },
  options?: InboxStoreOptions
): Promise<{
  updated: boolean;
  reason?:
    | "unknown_wamid"
    | "tenant_not_authorized"
    | "message_not_found"
    | "out_of_order_ignored"
    | "duplicate_status";
  message?: InboxMessage;
}> {
  const cleanWaId = params.waMessageId.trim();
  if (!cleanWaId) return { updated: false, reason: "unknown_wamid" };

  const record = await lookupWamidRecord(cleanWaId, options);
  if (!record) return { updated: false, reason: "unknown_wamid" };

  const tenantSlug = record.storeSlug || "raddak-sales";
  if (params.allowedSlug && !params.allowedSlug(tenantSlug)) {
    return { updated: false, reason: "tenant_not_authorized" };
  }

  const scopedOpts: InboxStoreOptions = { ...options, storeSlug: tenantSlug };
  const normPhone = normalizeWhatsAppPhone(record.phone);
  if (!normPhone) return { updated: false, reason: "message_not_found" };
  const scope = normalizeScopeSlug(tenantSlug);

  const messages = await getInboxMessages(normPhone, scopedOpts);
  let targetIndex = -1;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i].id === record.messageId || messages[i].waMessageId === cleanWaId) {
      targetIndex = i;
      break;
    }
  }
  if (targetIndex === -1) return { updated: false, reason: "message_not_found" };

  const currentMsg = messages[targetIndex];
  const currentStatus = currentMsg.deliveryStatus;

  // Monotonic protection: late `delivered`/`sent` never downgrade `read` or `failed`.
  if (params.status !== "failed") {
    if (currentStatus === "failed") {
      return { updated: false, reason: "out_of_order_ignored", message: { ...currentMsg } };
    }
    if (currentStatus) {
      const currentRank = DELIVERY_STATUS_RANK[currentStatus];
      const nextRank = DELIVERY_STATUS_RANK[params.status];
      if (nextRank < currentRank) {
        return { updated: false, reason: "out_of_order_ignored", message: { ...currentMsg } };
      }
      if (nextRank === currentRank) {
        return { updated: false, reason: "duplicate_status", message: { ...currentMsg } };
      }
    }
  }

  const updatedMsg: InboxMessage = {
    ...currentMsg,
    deliveryStatus: params.status,
    deliveryStatusUpdatedAt: params.timestamp || new Date().toISOString(),
    ...(params.status === "failed"
      ? {
          ...(params.errorCode ? { deliveryErrorCode: params.errorCode } : {}),
          ...(params.errorMessage ? { deliveryErrorMessage: params.errorMessage } : {}),
        }
      : {}),
  };

  messages[targetIndex] = updatedMsg;
  memoryMessages.set(
    memKey(normPhone, scope),
    messages.map((m) => ({ ...m }))
  );

  if (getRedisConfig()) {
    const redisIndex = targetIndex - messages.length;
    await redisCommand(
      ["LSET", msgsKey(normPhone, scope), redisIndex, JSON.stringify(updatedMsg)],
      scopedOpts
    );
  }

  const conv = await getInboxConversation(normPhone, scopedOpts);
  if (
    conv &&
    (conv.lastMessageWaId === cleanWaId || targetIndex === messages.length - 1) &&
    conv.lastMessageSender !== "customer"
  ) {
    const updatedConv: InboxConversation = {
      ...conv,
      lastMessageDeliveryStatus: params.status,
    };
    memoryConversations.set(memKey(normPhone, scope), cloneConversation(updatedConv));
    if (getRedisConfig()) {
      await redisCommand(
        ["SET", convKey(normPhone, scope), JSON.stringify(updatedConv)],
        scopedOpts
      );
    }
  }

  return { updated: true, message: { ...updatedMsg } };
}
