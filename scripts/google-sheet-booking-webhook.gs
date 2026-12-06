/**
 * رَدّك (Raddak) — Clinic booking webhook → Google Sheet + instant reception email.
 * Google Apps Script. Free; no servers, no npm packages.
 *
 * ── SETUP (5 minutes, once per clinic) ────────────────────────────────────────────────
 * 1. Create a Google Sheet for the clinic (e.g. "حجوزات عيادة ...").
 * 2. In the Sheet: Extensions → Apps Script. Delete any sample code and paste THIS whole file.
 * 3. Project Settings (⚙️) → Script Properties → add:
 *      WEBHOOK_SECRET   = a long random string (same value as BOOKING_WEBHOOK_SECRET_<SLUG> in Vercel)
 *      RECEPTION_EMAIL  = reception@clinic.example   (comma-separate multiple addresses)
 * 4. Deploy → New deployment → Type: "Web app"
 *      Execute as:      Me
 *      Who has access:  Anyone
 *    Authorize the requested permissions (Sheets + send email as you).
 * 5. Copy the Web app URL (ends with /exec) into Vercel env:
 *      BOOKING_WEBHOOK_URL_<SLUG>    = https://script.google.com/macros/s/XXXX/exec
 *      BOOKING_WEBHOOK_SECRET_<SLUG> = <same WEBHOOK_SECRET>
 *    (<SLUG> = clinic slug uppercased, non-alphanumerics → "_", e.g. raddak-riyadh → RADDAK_RIYADH)
 * 6. After editing this script later: Deploy → Manage deployments → Edit → New version.
 *
 * Notes:
 * - Apps Script web apps always return HTTP 200; the JSON body { ok: true|false } carries the result.
 * - Rows are de-duplicated by referenceId, so a retried delivery never creates a second row/email.
 * - The patient's data is only written to YOUR sheet and emailed to YOUR reception address.
 * ──────────────────────────────────────────────────────────────────────────────────────
 */

var HEADERS = [
  "الوقت (الرياض)",
  "رقم المرجع",
  "الاسم",
  "رقم الجوال",
  "الخدمة",
  "الفرع",
  "اليوم",
  "التاريخ",
  "الفترة",
  "الحالة",
];

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/** Clean display value: trims, collapses whitespace runs to one space, caps length. Used for the email. */
function str_(value, maxLen) {
  var s = value === undefined || value === null ? "" : String(value);
  s = s.replace(/\s+/g, " ").trim();
  return s.slice(0, maxLen || 200);
}

/** Phone: all whitespace removed so it stays tappable (e.g. "+966 55 123 4567" -> "+966551234567"). */
function phone_(value) {
  return str_(value, 40).replace(/\s+/g, "").slice(0, 20);
}

/**
 * Sheet-cell value ONLY: prevents spreadsheet formula injection (cells starting with = + - @).
 * The leading ' is a Sheets text marker (not shown in the cell) — never use it in the email.
 */
function cell_(s) {
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    if (!e || !e.postData || !e.postData.contents) {
      return jsonResponse_({ ok: false, error: "empty_body" });
    }

    var payload;
    try {
      payload = JSON.parse(e.postData.contents);
    } catch (parseErr) {
      return jsonResponse_({ ok: false, error: "invalid_json" });
    }

    var props = PropertiesService.getScriptProperties();
    var expectedSecret = props.getProperty("WEBHOOK_SECRET");
    if (!expectedSecret || payload.secret !== expectedSecret) {
      return jsonResponse_({ ok: false, error: "unauthorized" });
    }

    var referenceId = str_(payload.referenceId, 40);
    if (!referenceId) {
      return jsonResponse_({ ok: false, error: "missing_reference" });
    }

    lock.waitLock(10000);
    var sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(HEADERS);
      sheet.setFrozenRows(1);
      sheet.setRightToLeft(true);
    }

    // Idempotency: skip if this referenceId already exists in column B.
    var existing = sheet
      .getRange(1, 2, Math.max(sheet.getLastRow(), 1), 1)
      .createTextFinder(referenceId)
      .matchEntireCell(true)
      .findNext();
    if (existing) {
      return jsonResponse_({ ok: true, duplicate: true, referenceId: referenceId });
    }

    // Clean values (same column order as HEADERS) — used as-is in the email.
    var values = [
      str_(payload.createdAtRiyadh, 30),
      referenceId,
      str_(payload.patientName, 80),
      phone_(payload.phone),
      str_(payload.serviceName, 120),
      str_(payload.branch, 80),
      str_(payload.preferredDay, 60),
      str_(payload.resolvedDate, 20),
      str_(payload.preferredTimeSlot, 20),
      "بانتظار تأكيد الاستقبال",
    ];
    // Formula-injection protection applies ONLY to what is written into the sheet.
    sheet.appendRow(values.map(cell_));

    var receptionEmail = props.getProperty("RECEPTION_EMAIL");
    if (receptionEmail) {
      var clinicName = str_(payload.clinicName, 120);
      var lines = [];
      for (var i = 0; i < HEADERS.length; i++) {
        lines.push(HEADERS[i] + ": " + values[i]);
      }
      MailApp.sendEmail({
        to: receptionEmail,
        subject: "طلب حجز جديد " + referenceId + " — " + clinicName,
        body:
          "طلب حجز جديد عبر مساعد رَدّك على واتساب\n\n" +
          lines.join("\n") +
          "\n\nيرجى التواصل مع المراجع لتأكيد الموعد النهائي.",
      });
    }

    return jsonResponse_({ ok: true, referenceId: referenceId });
  } catch (err) {
    return jsonResponse_({ ok: false, error: "internal_error" });
  } finally {
    try {
      lock.releaseLock();
    } catch (ignore) {}
  }
}

/** Health check: open the /exec URL in a browser. */
function doGet() {
  return jsonResponse_({ ok: true, service: "raddak-booking-webhook" });
}
