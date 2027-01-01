import { z } from "zod";

/**
 * Installments configuration (Tabby / Tamara / etc.)
 * Supports either a concise policy string or a structured breakdown.
 */
export const InstallmentsSchema = z.union([
  z.string().min(1),
  z.object({
    enabled: z.boolean(),
    providers: z.array(z.string().min(1)),
    minAmount: z.number().nonnegative().optional(),
    installmentCount: z.number().int().positive().optional(),
    details: z.string().min(1),
  }),
]);

export type InstallmentsConfig = z.infer<typeof InstallmentsSchema>;

export const VerticalSchema = z.enum(["ecommerce", "clinic"]);
export type Vertical = z.infer<typeof VerticalSchema>;

/** Kind of business. Drives wording and the capture tool; absent on all tenants created before it existed. */
export const BUSINESS_TYPES = ["store", "restaurant", "salon", "clinic", "other"] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

/**
 * Strict schema for `src/stores/<slug>/config.json`
 *
 * Every multi-vertical field is optional so existing e-commerce configs stay valid untouched.
 */
export const StoreConfigSchema = z
  .object({
    slug: z
      .string()
      .min(1)
      .regex(/^[a-z0-9-]+$/i, "Store slug must contain only letters, numbers, and hyphens"),
    storeName: z.string().min(1),
    dialect: z.string().min(1),
    currency: z.string().min(1),
    niche: z.string().min(1).optional(),
    personaInstructions: z.string().min(1).optional(),
    reassuranceText: z.string().min(1).optional(),
    quickPromptOverrides: z.array(z.string().min(1)).min(1).optional(),
    /** Required for e-commerce tenants (enforced below); optional for clinics. */
    shippingPolicy: z.string().min(1).optional(),
    installments: InstallmentsSchema,
    returnPolicy: z.string().min(1).optional(),
    workingHours: z.string().min(1),
    humanHandoffPhone: z.string().min(1),
    greetingMessage: z.string().min(1),

    // ---- Optional multi-vertical fields ----
    /** Business vertical. Omitted => "ecommerce". */
    vertical: VerticalSchema.optional(),
    /**
     * store / restaurant => order capture, salon => booking capture, other => lead capture.
     * Omitted (or "clinic") => the tenant behaves exactly as its `vertical` always did.
     */
    businessType: z.enum(BUSINESS_TYPES).optional(),
    /** Demo tenant: shows disclaimers and guarantees zero persistence/logging of booking PII. */
    isDemo: z.boolean().optional(),
    /** Disclaimer pill rendered in the simulator header. */
    demoBadge: z.string().min(1).optional(),
    /** Small brand footer line rendered under the chat. */
    brandFooter: z.string().min(1).optional(),
    /** Short marketing tagline. */
    tagline: z.string().min(1).optional(),
    /** Branch names a booking can be placed at. */
    branches: z.array(z.string().min(1)).optional(),
    /** Custom quick-test chips; take precedence over derived e-commerce chips. */
    quickPrompts: z.array(z.string().min(1)).min(1).optional(),
    /** Clinic cancellation / reschedule policy. */
    cancellationPolicy: z.string().min(1).optional(),
    /** Weekdays the clinic is closed (0 = Sunday ... 6 = Saturday, Asia/Riyadh). */
    closedWeekdays: z.array(z.number().int().min(0).max(6)).optional(),
    /**
     * NON-SECRET Meta WhatsApp `phone_number_id` routed to this tenant.
     * Access tokens / app secrets are NEVER stored here — env vars only (see whatsappTenants.ts).
     */
    whatsappPhoneNumberId: z
      .string()
      .regex(/^\d{5,25}$/, "whatsappPhoneNumberId must be the numeric Meta phone_number_id")
      .optional(),
  })
  .superRefine((cfg, ctx) => {
    // Service businesses ("other") have nothing to ship.
    if ((cfg.vertical ?? "ecommerce") === "ecommerce" && cfg.businessType !== "other" && !cfg.shippingPolicy) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["shippingPolicy"],
        message: "shippingPolicy is required for e-commerce stores",
      });
    }
  });

export type StoreConfig = z.infer<typeof StoreConfigSchema>;

/**
 * Schema for individual items in `src/stores/<slug>/catalog.json`
 * (products for e-commerce, services/offers for clinics).
 */
export const ProductSchema = z.object({
  code: z.string().min(1),
  name: z.string().min(1),
  category: z.string().min(1),
  karat: z.string().min(1).optional(),
  weightGrams: z.number().positive().optional(),
  sizes: z.array(z.string().min(1)).optional(),
  price: z.number().nonnegative(),
  inStock: z.boolean(),
  /** Required for e-commerce products (enforced by `CatalogSchema`); clinics never use fake URLs. */
  url: z.string().url().optional(),
  description: z.string().min(1),
  // ---- Optional clinic service fields ----
  /** Human-readable session duration (e.g. "45 دقيقة"). */
  duration: z.string().min(1).optional(),
  /** Current offer / package note. */
  offerNote: z.string().min(1).optional(),
  /** Branches where the service is available. */
  branches: z.array(z.string().min(1)).optional(),
  /** Clinic pricing: "fixed" (default when omitted) or "from" ("يبدأ من <price>"). */
  priceType: z.enum(["fixed", "from"]).optional(),
  /** Last day the offerNote is valid (YYYY-MM-DD, evaluated in Asia/Riyadh). */
  offerEndsAt: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "offerEndsAt must be YYYY-MM-DD")
    .optional(),
});

/** Strict e-commerce catalog: non-empty, and every product carries a purchase URL. */
export const CatalogSchema = z.array(ProductSchema.extend({ url: z.string().url() })).min(1);

/** Clinic catalog: may be empty (`[]`) so freshly scaffolded clinics never inherit demo prices. */
export const ClinicCatalogSchema = z.array(ProductSchema);

export type Product = z.infer<typeof ProductSchema>;

export interface LoadedStore {
  config: StoreConfig;
  catalog: Product[];
}

export type PolicyTopic =
  | "shipping"
  | "installments"
  | "returns"
  | "working_hours"
  | "branches"
  | "cancellation"
  | "all";

export interface GetProductByCodeArgs {
  code: string;
}

export interface SearchProductsArgs {
  query?: string;
  maxPrice?: number;
  category?: string;
  inStockOnly?: boolean;
}

export interface ListFullCatalogArgs {
  category?: string;
  inStockOnly?: boolean;
}

export interface GetStorePolicyArgs {
  topic: PolicyTopic | string;
}

export interface EscalateToHumanArgs {
  reason: string;
  customerSummary: string;
}

export interface CaptureBookingRequestArgs {
  patientName: string;
  phone: string;
  serviceName: string;
  branch: string;
  preferredDay: string;
  preferredTimeSlot: string;
}

export interface BookingConfirmation {
  referenceId: string;
  status: "pending_reception_confirmation" | "pending_team_confirmation";
  /** Appointment bookings only. */
  resolvedDate?: string;
  /** Set for orders and leads; absent for appointment bookings. */
  kind?: OrderDetails["kind"];
}

export interface OrderLine {
  code: string;
  name: string;
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  /** Catalog price is a starting price ("يبدأ من"). */
  priceFrom?: boolean;
  size?: string;
  color?: string;
  notes?: string;
}

/** A registered order (store / restaurant) or lead (other businesses). Never logged. */
export interface OrderDetails {
  kind: "order" | "lead";
  customerName: string;
  phone: string;
  deliveryLocation: string;
  items: OrderLine[];
  total: number;
  currency: string;
  notes?: string;
}

export interface OnboardingLeadConfirmation {
  referenceId: string;
  slug: string;
  clinicName: string;
}

export interface ToolCallTrace {
  name: string;
  args: Record<string, unknown>;
  result: Record<string, unknown>;
}

export interface SalesAgentResult {
  reply: string;
  toolCalls: ToolCallTrace[];
  handedOff: boolean;
  /** Present when a booking, an order or a lead was registered on this turn. */
  booking?: BookingConfirmation;
  /** Present when `capture_clinic_onboarding_lead` succeeded on this turn (`raddak-sales`). */
  onboardingLead?: OnboardingLeadConfirmation;
  /** True when `close_off_topic_conversation` triggered on persistent off-topic turns. */
  closedOffTopic?: boolean;
  /** Concise Arabic reason passed to `close_off_topic_conversation`. */
  offTopicReason?: string;
  modelUsed: string;
  debugError?: string;
}
