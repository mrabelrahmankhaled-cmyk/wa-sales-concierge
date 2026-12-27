/**
 * Static hero visual: an 11:42 PM (Riyadh) WhatsApp exchange between an online-store customer and رَدّك,
 * followed by the order row that reaches the store team. No client JS, no animation.
 */

type Msg = { from: "customer" | "raddak"; text: string; time: string };

const MESSAGES: Msg[] = [
  { from: "customer", text: "مساء الخير، بكم العباية الكريب؟ ومتوفر منها أسود مقاس 56؟", time: "11:42 م" },
  {
    from: "raddak",
    text: "مساء النور ويا هلا 🌿\nالعباية الكريب بـ 289 ريال، والأسود مقاس 56 متوفر.\nلأي مدينة التوصيل؟",
    time: "11:42 م",
  },
  { from: "customer", text: "جدة، كم التوصيل ومتى يوصل؟", time: "11:43 م" },
  {
    from: "raddak",
    text: "التوصيل لجدة 25 ريال خلال 2–3 أيام عمل.\nتحبون نسجّل الطلب؟ يكفيني الاسم ورقم الجوال.",
    time: "11:43 م",
  },
  { from: "customer", text: "نورة، 0551234567", time: "11:44 م" },
  {
    from: "raddak",
    text: "تم تسجيل طلبك يا نورة ✅\nرقم المرجع RDK-7Q2M\nالإجمالي 314 ريال، وبيتواصل معك فريق المتجر لتأكيد الطلب.",
    time: "11:44 م",
  },
];

const ORDER_ROW: Array<[string, string, boolean?]> = [
  ["الوقت (الرياض)", "11:44 م"],
  ["رقم المرجع", "RDK-7Q2M", true],
  ["الاسم", "نورة"],
  ["الجوال", "+966551234567", true],
  ["المنتج", "عباية كريب"],
  ["اللون والمقاس", "أسود — 56"],
  ["المدينة", "جدة"],
  ["الحالة", "بانتظار تأكيد المتجر"],
];

function Bubble({ msg }: { msg: Msg }) {
  const isCustomer = msg.from === "customer";
  return (
    // RTL: customer (incoming to the business) on the start/right, رَدّك replies on the end/left.
    <div className={`flex ${isCustomer ? "justify-start" : "justify-end"}`}>
      <div
        className={`max-w-[85%] rounded-xl px-3 py-2 text-[13px] leading-relaxed sm:text-sm ${
          isCustomer
            ? "rounded-tr-sm bg-white text-[#04251C] ring-1 ring-[#E3EAE7]"
            : "rounded-tl-sm bg-[#E7F1EC] text-[#04251C]"
        }`}
      >
        <p className="whitespace-pre-line">{msg.text}</p>
        <p className="mt-1 text-left text-[10px] text-[#4D615A]/80">{msg.time}</p>
      </div>
    </div>
  );
}

export default function HeroConversation() {
  return (
    <figure className="mx-auto w-full max-w-md">
      <div className="overflow-hidden rounded-2xl border border-[#E3EAE7] bg-white shadow-[0_24px_60px_-28px_rgba(4,37,28,0.35)]">
        {/* Chat header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#E3EAE7] bg-[#063B2C] px-4 py-3 text-white">
          <div className="flex items-center gap-3 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-white/10 text-sm font-semibold">
              م
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold">متجر عبايات إلكتروني</p>
              <p className="text-[11px] text-white/70">يرد عبر رَدّك</p>
            </div>
          </div>
          <span className="shrink-0 text-[11px] text-white/70">الرياض · 11:42 م</span>
        </div>

        {/* Conversation */}
        <div className="space-y-2.5 bg-[#F6F8F7] px-3.5 py-4">
          {MESSAGES.map((m, i) => (
            <Bubble key={i} msg={m} />
          ))}
        </div>

        {/* Order row arriving to the store team */}
        <div className="border-t border-[#E3EAE7] bg-white px-4 py-3.5">
          <div className="mb-2.5 flex items-center justify-between gap-2">
            <p className="text-[13px] font-semibold text-[#04251C]">طلب جديد — فريق المتجر</p>
            <span className="inline-flex items-center gap-1.5 text-[11px] text-[#4D615A]">
              <span className="h-1.5 w-1.5 rounded-full bg-[#C9A44C]" aria-hidden />
              جاهز للتأكيد
            </span>
          </div>
          <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-lg border border-[#E3EAE7] bg-[#E3EAE7] sm:grid-cols-[1.05fr_1fr_0.75fr_1.3fr]">
            {ORDER_ROW.map(([label, value, ltr]) => (
              <div key={label} className="bg-white px-2.5 py-2">
                <dt className="text-[10px] text-[#4D615A]">{label}</dt>
                <dd
                  className={`mt-0.5 text-[12px] leading-snug font-medium text-[#04251C] ${ltr ? "whitespace-nowrap text-right tabular-nums" : "break-words"}`}
                  dir={ltr ? "ltr" : undefined}
                >
                  {value}
                </dd>
              </div>
            ))}
          </dl>
        </div>
      </div>
      <figcaption className="mt-3 text-center text-xs text-[#4D615A]">
        مثال توضيحي — المنتجات والأسعار ورسوم التوصيل تُضبط حسب بيانات نشاطكم المعتمدة.
      </figcaption>
    </figure>
  );
}
