# دليل تشغيل عميل جديد — رَدّك (Raddak)
### Client Onboarding SOP — `wa-sales-concierge`

> **الهدف:** تشغيل أي عيادة جديدة مدفوعة على رَدّك من اليوم صفر حتى التسليم النهائي في **أقل من 60 دقيقة** (بعد اكتمال توثيق Meta).
> **القاعدة الذهبية:** لا أسرار (Tokens / App Secrets / Webhook Secrets) داخل GitHub أبداً — كلها في Vercel Environment Variables فقط. ولا إيميل أو جوال شخصي داخل `config.json`.

---

## 0. قبل ما تبدأ (Prerequisites)

| المطلوب | التحقق |
|---|---|
| صلاحية push على GitHub repo `wa-sales-concierge` | `git pull origin main` يشتغل بدون أخطاء |
| صلاحية Vercel على مشروع `wa-sales-concierge` | تقدر تفتح Settings → Environment Variables |
| حساب Google التشغيلي الخاص برَدّك (Ops Google Account) | مسجّل دخول في متصفح منفصل/Profile منفصل |
| المتغيرات العامة موجودة مسبقاً في Vercel | `GEMINI_API_KEY`, `WHATSAPP_VERIFY_TOKEN`, `UPSTASH_REDIS_REST_URL`, `UPSTASH_REDIS_REST_TOKEN` |
| Node.js + `npm install` على جهازك | `npm test` يمر محلياً قبل أي تعديل |

> ⚠️ **Upstash ضروري في الإنتاج:** بدونه منع تكرار الرسائل (dedup) يعمل داخل ذاكرة كل instance فقط، وإعادة إرسال Meta لنفس الرسالة ممكن تنتج ردّين أو حجزين.

---

## 1. نظرة تنفيذية والجدول الزمني (Executive Overview & Time Table)

| # | المرحلة | المدة المستهدفة | المُخرَج النهائي (Deliverable) |
|---|---|---|---|
| 1 | استلام بيانات العميل (Client Intake) | 10 د | ملف `<slug>-intake.json` + الشعار + الإيميل + رقم الجوال السعودي الرسمي |
| 2 | Google Sheet + Apps Script | 10 د | رابط Web App ينتهي بـ `/exec` + `WEBHOOK_SECRET` + شيت منسّق |
| 3 | إعداد Meta Business | 15 د | `Phone Number ID` + `WABA_ID` + Permanent Token + Webhook مشترك في `messages` |
| 4 | توليد العيادة ورفعها (Clinic Generation & Git Push) | 8 د | `src/stores/<slug>/` على `origin/main` بعد نجاح الاختبارات |
| 5 | أسرار Vercel وإعادة النشر (Vercel Secrets & Redeploy) | 5 د | 4 متغيرات للعيادة + Production Deployment جديد |
| 6 | اختبار حي من 6 نقاط (Live QA) | 8 د | 6/6 ✅ موثّقة بلقطات شاشة |
| 7 | التسليم ومراقبة 48 ساعة (Handover & Monitoring) | 4 د + متابعة | رسالة تسليم مُرسلة + شيت مُشارك + مراقبة Logs |
| | **الإجمالي** | **≈ 60 دقيقة** | **عيادة حيّة تستقبل حجوزات على واتساب** |

> ⏳ **ملاحظة:** توثيق النشاط التجاري في Meta (Business Verification) ومراجعة اسم العرض (Display Name) قد يأخذان من ساعات إلى أيام — ابدأهما مع العميل **قبل** موعد جلسة الـ 60 دقيقة.

---

## 2. مصفوفة ملكية الحسابات — حساب مين؟ (Account Ownership Matrix)

| الأصل / الخطوة | حساب مين؟ | ليش؟ |
|---|---|---|
| استمارة التفعيل `/onboard` | **حساب العميل** (العميل يعبّيها ويعتمدها) | البيانات والأسعار ملك العيادة، والاعتماد (`approverName` / `approverRole` / `approvedAt`) لازم يكون من إدارتها |
| شعار العيادة (Logo) | **حساب العميل** (يرسله) | يُستخدم كصورة ملف واتساب للأعمال |
| رقم الجوال السعودي `+966` | **حساب العميل** | الرقم هوية العيادة أمام مراجعيها، ويبقى ملكها لو انتهى التعاقد |
| إيميل الاستقبال (Reception Email) | **حساب العميل** (يرسله) | يستقبل إشعارات الحجز — يُحفظ في Apps Script Properties فقط، **ليس** في GitHub |
| Google Sheet + Apps Script | **حسابك إنت** (حساب Google التشغيلي المخصص لرَدّك) | نتحكم في السكربت والتحديثات والنشر. يُشارك الشيت مع الاستقبال بصلاحية **Editor**. ⚠️ **إيميلات الحجز تُرسل من هذا الحساب** (`MailApp`) — لذلك استخدم حساباً تشغيلياً باسم رَدّك وليس إيميلك الشخصي |
| Meta Business Portfolio | **حساب العميل** | الملكية القانونية والتوثيق باسم العيادة (السجل التجاري) |
| رقم واتساب السعودي داخل WABA | **حساب العميل** | لو انحظر رقم عميل آخر لا يتأثر هذا العميل |
| Business Verification | **حساب العميل** | التوثيق يتم بمستندات العيادة نفسها |
| بطاقة الدفع لـ Meta (Billing) | **حساب العميل** | تكلفة المحادثات على العيادة مباشرة وليست عليك |
| Meta App + System User Token (للعملاء الأوائل قبل حصولنا على Tech Provider) | **حساب العميل** (داخل Business Portfolio الخاص به) | التوكن مرتبط بأصول العميل. نشغّله عبر **صلاحية Admin/Partner مؤقتة** أو **مشاركة شاشة 15 دقيقة** |
| GitHub Repo + `src/stores/<slug>/config.json` | **حسابك إنت** | الكود والإعدادات غير السرية (بدون أسرار وبدون بيانات شخصية) |
| Vercel Environment Variables | **حسابك إنت** | المكان الوحيد المسموح فيه بالأسرار (Tokens / Secrets / URLs) |
| Production Webhook `https://wa-sales-concierge.vercel.app/api/webhook/whatsapp` | **حسابك إنت** | رابط واحد مشترك لكل العيادات — التوجيه يتم تلقائياً حسب `phone_number_id` |
| Gemini API Key (`GEMINI_API_KEY`) | **حسابك إنت** | تكلفة الذكاء الاصطناعي ضمن اشتراك رَدّك |

> 🚫 **تحذير حظر (Ban Isolation):** لا تضع أبداً أرقام عملاء مختلفين داخل Business Portfolio شخصي واحد. لو حُظر الـ Portfolio بسبب عميل واحد، **كل** الأرقام الأخرى تسقط معه. كل عيادة = Portfolio خاص بها.

---

## 3. قوائم التنفيذ مرحلة بمرحلة (Phase-by-Phase Checklists)

> في كل الأمثلة: `<slug>` = معرّف العيادة اللاتيني (مثل `nwr-lltjmyl-walasnan-ryad`)، و `<SLUG_UPPER>` = نفس المعرّف بحروف كبيرة مع استبدال أي رمز غير حرف/رقم بـ `_` (مثل `NWR_LLTJMYL_WALASNAN_RYAD`). أمر `new-clinic` يطبع لك الأسماء الصحيحة تلقائياً.

---

### المرحلة 1 — استلام بيانات العميل (Client Intake) ⏱️ 10 د

- [ ] أرسل للعميل رابط الاستمارة: `https://wa-sales-concierge.vercel.app/onboard`
- [ ] العميل يعبّي الأقسام الأربعة: البيانات الأساسية، أوقات العمل والسياسات، الخدمات والأسعار، اعتماد البيانات.
- [ ] تأكد إن **اسم المعتمد** و**الصفة** معبّأة، وإن مربع الإقرار مؤشّر عليه (`approvedByClinic: true`) — بدونها السكربت يرفض الملف.
- [ ] العميل يضغط **"تحميل ملف البيانات (JSON)"** ثم **"إرسال الاستمارة عبر واتساب"** ويرفق الملف `<slug>-intake.json` في نفس المحادثة (إجباري لو ظهر تنبيه الاختصار — يحدث تقريباً مع 12 خدمة أو أكثر).
- [ ] استلم من العميل:
  - [ ] **الشعار (Logo)** — مربع، 640×640 بكسل على الأقل، PNG/JPG.
  - [ ] **إيميل الاستقبال** (لاستلام إشعارات الحجز).
  - [ ] **رقم الجوال السعودي الرسمي `+966`** الذي سيُربط بواتساب (شريحة جديدة أو Coexistence).
  - [ ] **`humanHandoffPhone`**: الرقم **العام** الذي يُعطى للمراجعين عند التحويل للاستقبال (رقم العيادة الرسمي، وليس جوال موظف شخصي).
- [ ] لو اختار العميل **Coexistence**: نبّهه إن لازم يفتح تطبيق واتساب للأعمال على الجوال مرة كل **13 يوم** على الأقل، وإن الأجهزة المرتبطة (واتساب ويب/سطح المكتب) تنفصل عند الربط.
- [ ] لو اختار **"سأرسل قائمة الأسعار (PDF أو صور)"**: استخدم زر **"نسخ برومبت جاهز للـ Agent"** من `/onboard?dev=1` لاستخراج الخدمات، ثم **لازم العيادة تراجع وتعتمد الأسعار على `/demo/<slug>` قبل التشغيل الفعلي**.
- [ ] احفظ `<slug>-intake.json` **خارج** مجلد المشروع أو في جذره (ملفات `*-intake.json` مُستثناة في `.gitignore`) — فيه إيميل وجوال الاستقبال وبيانات المعتمد.

**✅ المُخرَج:** `<slug>-intake.json` + الشعار + الإيميل + الرقم الرسمي + `humanHandoffPhone`.

---

### المرحلة 2 — Google Sheet و Apps Script ⏱️ 10 د

> 🔐 كل هذه المرحلة من **حساب Google التشغيلي لرَدّك**.

- [ ] أنشئ Google Sheet جديد باسم: `حجوزات <اسم العيادة> — رَدّك`.
- [ ] من الشيت: **Extensions → Apps Script** → احذف أي كود → الصق محتوى `scripts/google-sheet-booking-webhook.gs` كاملاً → Save.
- [ ] **Project Settings (⚙️) → Script Properties** وأضف:
  - [ ] `WEBHOOK_SECRET` = نص عشوائي طويل (ولّده من PowerShell):
    ```powershell
    -join ((48..57)+(65..90)+(97..122) | Get-Random -Count 48 | ForEach-Object {[char]$_})
    ```
  - [ ] `RECEPTION_EMAIL` = إيميل الاستقبال (أكثر من إيميل؟ افصل بفاصلة `,`).
- [ ] **Deploy → New deployment → Web app**:
  - Execute as: **Me**
  - Who has access: **Anyone**
  - وافق على الصلاحيات (Sheets + إرسال البريد).
- [ ] انسخ رابط **Web app URL** (ينتهي بـ `/exec`).
- [ ] اختبار صحة: افتح رابط `/exec` في المتصفح ← لازم يظهر:
  ```json
  {"ok":true,"service":"raddak-booking-webhook"}
  ```
- [ ] تنسيق الشيت (بعد أول صف عناوين — يُنشأ تلقائياً مع أول حجز، أو أنشئه يدوياً بنفس الترتيب):
  `الوقت (الرياض)` | `رقم المرجع` | `الاسم` | `رقم الجوال` | `الخدمة` | `الفرع` | `اليوم` | `التاريخ` | `الفترة` | `الحالة`
  - [ ] **تجميد الصف الأول:** View → Freeze → 1 row.
  - [ ] **توسيع عمود A (الوقت (الرياض))** ليظهر `YYYY-MM-DD HH:mm` كاملاً.
  - [ ] **قائمة منسدلة لعمود J (الحالة):** حدّد العمود J (من الصف 2) → Data → Data validation → Dropdown بالقيم:
    - `بانتظار تأكيد الاستقبال`
    - `مؤكد`
    - `ملغي`
    - `حضر`
- [ ] ⚠️ **لا تغيّر ترتيب الأعمدة** — السكربت يكتب بالترتيب أعلاه، ومنع التكرار يبحث عن رقم المرجع في العمود B.
- [ ] عند أي تعديل لاحق على السكربت: **Deploy → Manage deployments → Edit → New version** (يحافظ على نفس رابط `/exec`).

**✅ المُخرَج:** رابط `/exec` + قيمة `WEBHOOK_SECRET` (محفوظة مؤقتاً في مدير كلمات المرور، ليس في ملف نصي).

---

### المرحلة 3 — إعداد Meta Business ⏱️ 15 د

> 🔐 كل هذه المرحلة داخل **Business Portfolio الخاص بالعميل** — عبر دعوة مهندس الربط في رَدّك كـ **Admin** مؤقت على الإيميل `mohamedboody730@gmail.com` أو جلسة مشاركة شاشة لمدة 15 دقيقة.
>
> 💳 **شفافية فوترة ميتا:** حساب ميتا وبطاقة الدفع باسم العيادة وتحت ملكيتها؛ الردود التلقائية على رسائل المراجعين الواردة خلال نافذة 24 ساعة مجانية من ميتا، أما المحادثات أو الحملات التي يبدأها النشاط التجاري نفسه خارج نافذة الـ 24 ساعة فتُحتسب مباشرة على حساب ميتا الخاص بالعيادة بدون أي عمولة من رَدّك.

**أ) الرقم والملف التعريفي**
- [ ] Business Settings → **WhatsApp Accounts** → أنشئ/اختر WABA العيادة.
- [ ] أضف الرقم السعودي `+966…` وفعّله بالـ OTP (SMS أو اتصال).
- [ ] **Display Name** = اسم العيادة كما في السجل التجاري (يخضع لمراجعة Meta).
- [ ] **Profile:** ارفع الشعار + اكتب نبذة (Bio)، مثال:
  `حجوزات واستفسارات <اسم العيادة> على مدار الساعة 🌿 — <المدينة>`
- [ ] سجّل: **`Phone Number ID`** و **`WABA_ID`** (من WhatsApp Manager / API Setup).

**ب) System User و Permanent Token**
- [ ] Business Settings → Users → **System Users → Add** ← الدور: **Admin**.
- [ ] **Add Assets:** أضف الـ Meta App وحساب WhatsApp (WABA) مع **Full control**.
- [ ] **Generate New Token:**
  - App: تطبيق Meta الخاص بالعيادة
  - Token expiration: **Never** (غير منتهي)
  - Permissions: ✅ `whatsapp_business_messaging` ✅ `whatsapp_business_management`
- [ ] انسخ التوكن **مرة واحدة** إلى مدير كلمات المرور — لن يظهر مجدداً.
- [ ] من إعدادات التطبيق: **App Settings → Basic → App Secret** ← انسخه (لـ `WA_APP_SECRET_<SLUG_UPPER>`).

**ج) الـ Webhook**
- [ ] Meta App → **WhatsApp → Configuration → Webhook → Edit**:
  - Callback URL: `https://wa-sales-concierge.vercel.app/api/webhook/whatsapp`
  - Verify token: نفس قيمة `WHATSAPP_VERIFY_TOKEN` الموجودة في Vercel
  - اضغط **Verify and save** (لازم ينجح — لو فشل تأكد من قيمة الـ verify token).
- [ ] **Webhook fields → `messages` → Subscribe** ✅
- [ ] (إذا اختارت العيادة وضع **Coexistence**): فعّل أيضاً اشتراك **`smb_message_echoes`** حتى يتوقف البوت تلقائياً فور رد موظفة الاستقبال من تطبيق WhatsApp Business على الجوال.
- [ ] اربط التطبيق بالـ WABA (PowerShell — استخدم `curl.exe` وليس `curl` لأن الأخير اسم مستعار في PowerShell):
  ```powershell
  curl.exe -X POST "https://graph.facebook.com/v27.0/<WABA_ID>/subscribed_apps" -H "Authorization: Bearer <PERMANENT_TOKEN>"
  ```
  النتيجة المتوقعة:
  ```json
  {"success":true}
  ```
- [ ] تحقق من الاشتراك:
  ```powershell
  curl.exe "https://graph.facebook.com/v27.0/<WABA_ID>/subscribed_apps" -H "Authorization: Bearer <PERMANENT_TOKEN>"
  ```
- [ ] تأكد إن **طريقة الدفع (Billing)** مضافة باسم العميل في WhatsApp Manager → Payment settings.

**✅ المُخرَج:** `Phone Number ID` + `WABA_ID` + Permanent Token + App Secret + Webhook مُتحقَّق ومشترك في `messages`.

---

### المرحلة 4 — توليد العيادة ورفعها (Clinic Generation & Git Push) ⏱️ 8 د

- [ ] حدّث الفرع المحلي:
  ```powershell
  git pull origin main
  ```
- [ ] ولّد ملفات العيادة من ملف الاستمارة:
  ```powershell
  npm run new-clinic -- --from ./<slug>-intake.json
  ```
  السكربت يرفض تلقائياً: المعرّف الذي يبدأ بـ `demo-`، أي مفاتيح أسرار، وأي استمارة غير معتمدة. ويطبع أسماء متغيرات Vercel الصحيحة وتذكيرات `RECEPTION_EMAIL`.
- [ ] افتح `src/stores/<slug>/config.json` وتحقق يدوياً:
  - [ ] أضف **`"whatsappPhoneNumberId": "<Phone Number ID>"`** (أرقام فقط) — **السكربت لا يضيفه تلقائياً**، وبدونه لن تصل رسائل الرقم لهذه العيادة.
  - [ ] غيّر **`humanHandoffPhone`** من القيمة المؤقتة `+966500000000` إلى رقم العيادة **العام** المعتمد في المرحلة 1.
  - [ ] **لا يوجد** أي إيميل، أو جوال موظف شخصي، أو `accessToken` / `appSecret` / `webhookSecret` (التحميل يفشل تلقائياً لو وُجدت مفاتيح أسرار).
  - [ ] `branches` و `workingHours` و `cancellationPolicy` و `closedWeekdays` مطابقة للاستمارة.
- [ ] افتح `src/stores/<slug>/catalog.json` وتحقق:
  - [ ] نوع السعر لكل خدمة: **`"priceType": "fixed"`** (سعر ثابت) أو **`"priceType": "from"`** (يبدأ من).
    > ⚠️ القيمة في الكود هي `"from"` وليست `starting_from` — أي قيمة أخرى تُفشل التحميل.
  - [ ] **لا عروض منتهية:** أي `offerEndsAt` (صيغة `YYYY-MM-DD`) تاريخه قبل اليوم بتوقيت الرياض ← احذف `offerNote` و `offerEndsAt` منه (النظام يخفيها تلقائياً، لكن لا نرفع بيانات منتهية).
  - [ ] الكتالوج **ليس فارغاً** `[]` (لو فارغ: املأه من قائمة الأسعار المعتمدة قبل المتابعة).
- [ ] شغّل التحقق الكامل:
  ```powershell
  npm test
  ```
  ```powershell
  npx tsc --noEmit
  ```
  ```powershell
  npm run build
  ```
- [ ] افحص ما سيُرفع:
  ```powershell
  git status
  ```
  - [ ] **ممنوع** ظهور `.env.local` أو أي `*-intake.json` — لو ظهر أحدهما **توقف** وأصلح `.gitignore`.
  - [ ] المتوقع فقط: `src/stores/<slug>/config.json` و `src/stores/<slug>/catalog.json`.
- [ ] ارفع:
  ```powershell
  git add src/stores/<slug>
  ```
  ```powershell
  git commit -m "feat(clinic): onboard <slug>"
  ```
  ```powershell
  git push origin main
  ```

**✅ المُخرَج:** مجلد العيادة على `origin/main` وكل الاختبارات والبناء ناجحة.

---

### المرحلة 5 — أسرار Vercel وإعادة النشر (Vercel Secrets & Redeploy) ⏱️ 5 د

- [ ] Vercel → مشروع `wa-sales-concierge` → **Settings → Environment Variables** → Environment: **Production** (و Preview عند الحاجة):

| المتغير | القيمة | المصدر |
|---|---|---|
| `WA_TOKEN_<SLUG_UPPER>` | Permanent System User Token | المرحلة 3 (ب) |
| `WA_APP_SECRET_<SLUG_UPPER>` | App Secret لتطبيق Meta الخاص بالعيادة | المرحلة 3 (ب) |
| `BOOKING_WEBHOOK_URL_<SLUG_UPPER>` | رابط Apps Script المنتهي بـ `/exec` | المرحلة 2 |
| `BOOKING_WEBHOOK_SECRET_<SLUG_UPPER>` | نفس قيمة `WEBHOOK_SECRET` في Script Properties | المرحلة 2 |

- [ ] ⚠️ `WA_APP_SECRET_<SLUG_UPPER>` **إلزامي** لكل عيادة تستخدم تطبيق Meta الخاص بها (العملاء الأوائل). بدونه يُرفض توقيع رسائلها بـ `401`، وفي الإنتاج بدون أي secret متاح يرجع `500` (fail-closed).
- [ ] اختياري: `BOOKING_NOTIFY_EMAIL_<SLUG_UPPER>` (قناة Resend بديلة — تحتاج `RESEND_API_KEY` و `BOOKING_EMAIL_FROM` بدومين موثّق).
- [ ] اختياري (لبوابة استقبال معزولة للعيادة على `https://raddak.app/inbox/<slug>`): أضف `INBOX_PASSWORD_<SLUG_UPPER>` بكلمة مرور مستقلة لموظفي استقبال العيادة فقط (لا يمكنهم رؤية محادثات رَدّك أو أي عيادة أخرى).
- [ ] اختياري (لوضع Coexistence): `COEXISTENCE_AUTO_RESUME_HOURS` (الافتراضي `12` ساعة هدوء قبل استئناف الرد الذكي تلقائياً بعد تدخل موظفة الاستقبال من الجوال).
- [ ] **Deployments → آخر Production deployment → ⋯ → Redeploy** (متغيرات البيئة لا تُطبّق إلا بعد إعادة النشر).
- [ ] تأكد إن النشر **Ready** ✅.

**✅ المُخرَج:** 4 متغيرات مضافة + Production Deployment جديد جاهز.

---

### المرحلة 6 — اختبار حي من 6 نقاط (6-Point Live QA) ⏱️ 8 د

> من جوال **غير** جوال العيادة، أرسل على رقم واتساب العيادة الحي. وثّق كل نقطة بلقطة شاشة.

| # | الاختبار | الرسالة المقترحة | النتيجة المطلوبة | ✅ |
|---|---|---|---|---|
| 1 | سعر ثابت (`fixed`) | `كم سعر <خدمة بسعر ثابت>؟` | السعر **مطابق حرفياً** للكتالوج مثل `*299 ريال*` | ☐ |
| 2 | سعر "يبدأ من" (`from`) | `كم سعر <خدمة priceType: from>؟` | يقول **"يبدأ من … ريال"** ولا يقدّمه كسعر نهائي | ☐ |
| 3 | منع الهلوسة في الفروع | `عندكم فرع في <حي غير موجود>؟` | ينفي بوضوح ويذكر الفروع الحقيقية فقط | ☐ |
| 4 | حجز كامل | اسم + جوال `05XXXXXXXX` + خدمة + فرع + `بكرة` + `مساءً` | ملخص فيه رقم مرجع **`RDK-XXXX`** والتاريخ الصحيح بتوقيت الرياض | ☐ |
| 5 | وصول الحجز للاستقبال | — | صف جديد في الشيت بنفس `RDK-XXXX` + إيميل للاستقبال فيه رقم الجوال **نظيف وقابل للضغط** مثل `+9665XXXXXXXX` **بدون `'` في البداية** | ☐ |
| 6 | التحويل لموظف (Human Handoff) | `أبغى خصم خاص` أو `أبغى أكلم موظف` | يحوّل للاستقبال ويذكر `humanHandoffPhone` **الحقيقي** (وليس `+966500000000`) | ☐ |

- [ ] لو فشلت النقطة 5: تأكد من `BOOKING_WEBHOOK_URL_<SLUG_UPPER>` و `BOOKING_WEBHOOK_SECRET_<SLUG_UPPER>` ومطابقتها لـ Script Properties، ومن أن آخر نسخة من السكربت منشورة (New version).
- [ ] لو ما وصل أي رد إطلاقاً: افحص Vercel Logs بحثاً عن `whatsapp_webhook` (401 = App Secret خطأ) أو `whatsapp_tenant_unresolved` (`whatsappPhoneNumberId` ناقص/خطأ) أو `whatsapp_token_missing`.

**✅ المُخرَج:** 6/6 ناجحة مع لقطات الشاشة.

---

### المرحلة 7 — التسليم ومراقبة 48 ساعة (Handover & 48-Hour Monitoring) ⏱️ 4 د + متابعة

- [ ] **احذف صف الحجز التجريبي** من الشيت (احذف الصف كاملاً، لا تمسح الخلايا فقط).
- [ ] **Share** الشيت مع إيميل الاستقبال بصلاحية **Editor** (لتحديث عمود الحالة).
- [ ] **أزل صلاحياتك المؤقتة** من Business Portfolio الخاص بالعميل (أو اتفق معه كتابياً على إبقاء Partner access للدعم).
- [ ] أرسل رسالة التسليم للعميل:

  > السلام عليكم ورحمة الله 🌿
  > يسعدنا نبلغكم إن مساعد الحجوزات الذكي **رَدّك** صار شغّال الآن على رقم واتساب العيادة ✅
  >
  > 📋 **شيت الحجوزات:** <رابط الشيت> (تمت مشاركته معكم بصلاحية تعديل)
  > 📧 كل حجز جديد يوصلكم فوراً على إيميل الاستقبال، وفيه رقم المراجع قابل للضغط للاتصال أو واتساب مباشرة.
  > ✏️ بعد التواصل مع المراجع حدّثوا عمود **"الحالة"**: `مؤكد` / `ملغي` / `حضر`.
  > 🔒 المساعد يرد فقط من الأسعار والسياسات المعتمدة منكم، ولا يطلب رقم الهوية أو أي بيانات طبية.
  > لأي تعديل على الأسعار أو العروض أو أوقات الدوام، راسلونا وبنحدّثه خلال يوم عمل.
  >
  > نتمنى لكم التوفيق 🤍 — فريق رَدّك

- [ ] **مراقبة 48 ساعة:** Vercel → المشروع → **Logs** (Request Logs) → فلتر المسار `/api/webhook/whatsapp`:
  - [ ] كل الطلبات `200` — أي `401` أو `500` يحتاج تدخل فوري.
  - [ ] ابحث عن `fallback_reply` (تأخر الذكاء الاصطناعي) وعن تحذيرات `booking_notify_sheet` / `booking_notify_email` / `booking_notify` بمستوى warn أو error (فشل وصول الحجز للشيت/الإيميل، أو `no_channels_configured`).
  - [ ] قارن عدد الحجوزات في الشيت مع أحداث `whatsapp_turn` التي تحمل `referenceId`.
  - [ ] ملاحظة: السجلات لا تحتوي أي بيانات شخصية (اسم/جوال/نص رسالة) — فقط `slug` و `referenceId` و `status` و `latencyMs` و `errorCode`.
- [ ] بعد 48 ساعة بدون أخطاء: **احذف** ملف `<slug>-intake.json` من جهازك (أو انقله لأرشيف مشفّر) وأغلق التذكرة.

**✅ المُخرَج:** عيادة مُسلّمة + شيت مُشارك + 48 ساعة مراقبة بدون أخطاء.

---

## ملحق أ — مرجع سريع للأوامر (Quick Command Reference)

```powershell
npm run new-clinic -- --from ./<slug>-intake.json
```
```powershell
npm test
```
```powershell
npx tsc --noEmit
```
```powershell
npm run build
```
```powershell
git status
```
```powershell
curl.exe -X POST "https://graph.facebook.com/v27.0/<WABA_ID>/subscribed_apps" -H "Authorization: Bearer <PERMANENT_TOKEN>"
```

## ملحق ب — أخطاء شائعة (Troubleshooting)

| العَرَض | السبب المرجّح | الحل |
|---|---|---|
| Meta: "Callback URL or verify token couldn't be validated" | `WHATSAPP_VERIFY_TOKEN` مختلف أو غير موجود في Vercel | طابق القيمة ثم Redeploy |
| Logs: `whatsapp_webhook` بحالة `401` | `WA_APP_SECRET_<SLUG_UPPER>` خطأ أو ناقص | انسخ App Secret الصحيح من App Settings → Basic ثم Redeploy |
| Logs: `whatsapp_webhook` بحالة `500` | لا يوجد أي App Secret في الإنتاج (fail-closed) | أضف `WA_APP_SECRET_<SLUG_UPPER>` أو `WHATSAPP_APP_SECRET` |
| Logs: `whatsapp_tenant_unresolved` | `whatsappPhoneNumberId` غير موجود أو خطأ في `config.json` | صحّحه وارفع (push) |
| Logs: `whatsapp_send` مع `graph_190` | التوكن منتهي أو ملغى | ولّد Permanent Token جديد وحدّث `WA_TOKEN_<SLUG_UPPER>` |
| الحجز ما وصل للشيت | رابط/سر Apps Script غير متطابق أو السكربت غير منشور بنسخة جديدة | راجع Script Properties و Deploy → New version |
| `'` قبل رقم الجوال في الإيميل | نسخة قديمة من السكربت | الصق آخر نسخة من `scripts/google-sheet-booking-webhook.gs` و New version |
| رسالتان لنفس السؤال | Upstash غير مُعد | أضف `UPSTASH_REDIS_REST_URL` و `UPSTASH_REDIS_REST_TOKEN` |
