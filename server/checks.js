// Rule-based checks that run AFTER the AI extraction.
// The AI reads the invoice; these plain rules decide whether a clerk can trust it.
// Every check returns { id, label, status: "pass" | "warn" | "fail", detail }.
// A single "fail" or "warn" means the invoice needs a human look.

const TOLERANCE = 0.01; // allow 1 paisa / 1 cent rounding difference
const MIN_CONFIDENCE = 0.8; // fields the model is less sure about get flagged

const round2 = (n) => Math.round(n * 100) / 100;
const isNum = (n) => typeof n === "number" && Number.isFinite(n);

function parseDate(s) {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null; // we ask the model for ISO dates
  const d = new Date(s + "T00:00:00Z");
  return Number.isNaN(d.getTime()) ? null : d;
}

export function normaliseVendor(name = "") {
  return name
    .toLowerCase()
    .replace(/\b(ltd|limited|pvt|private|inc|llc|co|company|plc)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}

export function runChecks(inv, { approvedVendors = [], history = [], today = new Date() } = {}) {
  const checks = [];
  const add = (id, label, status, detail) => checks.push({ id, label, status, detail });

  // 1. Required fields present
  const required = ["vendor_name", "invoice_number", "invoice_date", "total"];
  const missing = required.filter((k) => inv[k] === null || inv[k] === undefined || inv[k] === "");
  add("required", "Required fields present", missing.length ? "fail" : "pass",
    missing.length ? `Missing: ${missing.join(", ")}` : "Vendor, invoice number, date and total found");

  // 2. Line items add up to the subtotal
  const items = Array.isArray(inv.line_items) ? inv.line_items : [];
  if (!items.length) {
    add("lines", "Line items found", "warn", "No line items extracted, check the document");
  } else {
    const bad = items.filter((li) => isNum(li.quantity) && isNum(li.unit_price) && isNum(li.amount) &&
      Math.abs(round2(li.quantity * li.unit_price) - li.amount) > TOLERANCE);
    add("line_math", "Each line: quantity x price = amount", bad.length ? "fail" : "pass",
      bad.length ? `Mismatch on: ${bad.map((b) => b.description).join("; ")}` : `${items.length} lines checked`);

    const sum = round2(items.reduce((s, li) => s + (isNum(li.amount) ? li.amount : 0), 0));
    if (isNum(inv.subtotal)) {
      const ok = Math.abs(sum - inv.subtotal) <= TOLERANCE;
      add("subtotal", "Line items add up to subtotal", ok ? "pass" : "fail",
        ok ? `Lines sum to ${sum}` : `Lines sum to ${sum}, invoice says ${inv.subtotal}`);
    }
  }

  // 3. Subtotal + tax = total
  if (isNum(inv.subtotal) && isNum(inv.total)) {
    const tax = isNum(inv.tax) ? inv.tax : 0;
    const expected = round2(inv.subtotal + tax);
    const ok = Math.abs(expected - inv.total) <= TOLERANCE;
    add("total", "Subtotal + tax = total", ok ? "pass" : "fail",
      ok ? `${inv.subtotal} + ${tax} = ${inv.total}` : `${inv.subtotal} + ${tax} = ${expected}, but total says ${inv.total}`);
  }

  // 4. Dates make sense
  const invDate = parseDate(inv.invoice_date);
  const dueDate = parseDate(inv.due_date);
  if (inv.invoice_date && !invDate) add("dates", "Dates are valid", "fail", `Could not read invoice date "${inv.invoice_date}"`);
  else if (invDate && invDate > today) add("dates", "Dates are valid", "fail", "Invoice date is in the future");
  else if (invDate && dueDate && dueDate < invDate) add("dates", "Dates are valid", "fail", "Due date is before the invoice date");
  else if (invDate) add("dates", "Dates are valid", "pass", dueDate ? "Invoice and due dates are in order" : "Invoice date OK (no due date found)");

  // 4b. Ambiguous date: printed like 03/04/2026 where day and month could swap
  const raw = inv.invoice_date_raw || "";
  const m = raw.match(/^\s*(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})\s*$/);
  const swappable = m && +m[1] <= 12 && +m[2] <= 12 && m[1] !== m[2];
  // "ambiguous" but not "unambiguous" (the AI often says a date is unambiguous)
  const aiUnsure = /(?<!un)ambiguous/i.test(inv.notes || "");
  if (raw || aiUnsure) {
    add("date_ambiguous", "Invoice date is unambiguous", swappable || aiUnsure ? "warn" : "pass",
      swappable || aiUnsure ? `Printed as "${raw || "?"}": day and month could be swapped, read as ${inv.invoice_date}. Confirm with the original.`
        : `Printed as "${raw}"`);
  }

  // 4c. Old invoice: anything over 90 days old may be stale or a resubmission
  if (invDate && invDate <= today) {
    const ageDays = Math.floor((today - invDate) / 86400000);
    add("age", "Invoice is recent", ageDays > 90 ? "warn" : "pass",
      ageDays > 90 ? `Invoice is ${ageDays} days old, check it was not already paid or resubmitted` : `${ageDays} days old`);
  }

  // 4d. Due date already passed: urgency is a common pressure tactic, so make it visible
  if (dueDate && dueDate < today) {
    add("overdue", "Due date has not passed", "warn",
      `Due date ${inv.due_date} has already passed. Do not let urgency skip the other checks.`);
  }

  // 5. Known vendor
  if (inv.vendor_name) {
    const known = approvedVendors.some((v) => normaliseVendor(v) === normaliseVendor(inv.vendor_name));
    add("vendor", "Vendor is on the approved list", known ? "pass" : "warn",
      known ? "Matched approved vendor" : `"${inv.vendor_name}" is not on the approved vendor list`);
  }

  // 6. Possible duplicate (the problem that caused the double payment)
  if (inv.vendor_name) {
    const v = normaliseVendor(inv.vendor_name);
    const num = (inv.invoice_number || "").replace(/[^a-z0-9]/gi, "").toLowerCase();
    const exact = history.find((h) => normaliseVendor(h.vendor_name) === v && num &&
      (h.invoice_number || "").replace(/[^a-z0-9]/gi, "").toLowerCase() === num);
    const similar = !exact && history.find((h) => normaliseVendor(h.vendor_name) === v &&
      isNum(inv.total) && Math.abs(h.total - inv.total) <= TOLERANCE && h.invoice_date === inv.invoice_date);
    if (exact) add("duplicate", "Not already paid", "fail", `Same vendor and invoice number already approved on ${exact.approved_at}`);
    else if (similar) add("duplicate", "Not already paid", "fail", `Same vendor, amount and date as invoice ${similar.invoice_number}, possible duplicate`);
    else add("duplicate", "Not already paid", "pass", "No matching invoice in approval history");
  }

  // 7. Currency: the council pays in INR (assumption), anything else needs a look
  const cur = (inv.currency || "").toUpperCase();
  add("currency", "Currency is INR", cur === "INR" ? "pass" : "warn",
    cur === "INR" ? "Invoice is in INR" : cur ? `Invoice is in ${cur}, not INR` : "No currency found on the invoice");

  // 8. Tax looks like a standard GST rate (0, 5, 12, 18 or 28 percent)
  if (isNum(inv.subtotal) && inv.subtotal > 0 && isNum(inv.tax)) {
    const rate = (inv.tax / inv.subtotal) * 100;
    const standard = [0, 5, 12, 18, 28].find((r) => Math.abs(rate - r) < 0.05);
    add("tax_rate", "Tax is a standard GST rate", standard !== undefined ? "pass" : "warn",
      standard !== undefined ? `GST ${standard}%` : `Tax is ${rate.toFixed(2)}% of subtotal, not a standard GST rate (0, 5, 12, 18, 28%)`);
  }

  // 9. Handwritten notes, stamps, crossed-out values, payment or urgency wording
  const notesFound = (Array.isArray(inv.annotations) ? inv.annotations : []).filter((n) => n && n.trim());
  add("annotations", "No handwritten notes or payment remarks", notesFound.length ? "warn" : "pass",
    notesFound.length ? `Found on the invoice: ${notesFound.map((n) => `"${n}"`).join("; ")}` : "Nothing handwritten, stamped or crossed out");

  // 10. Model confidence
  const conf = inv.field_confidence || {};
  const low = Object.entries(conf).filter(([, c]) => isNum(c) && c < MIN_CONFIDENCE).map(([k]) => k);
  add("confidence", "AI is confident about every field", low.length ? "warn" : "pass",
    low.length ? `Low confidence: ${low.join(", ")}` : "All fields read clearly");

  const decision = checks.some((c) => c.status === "fail") ? "needs_review"
    : checks.some((c) => c.status === "warn") ? "needs_review" : "safe";
  return { decision, checks };
}
