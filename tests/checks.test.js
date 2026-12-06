import { test } from "node:test";
import assert from "node:assert/strict";
import { runChecks, normaliseVendor } from "../server/checks.js";

const good = {
  vendor_name: "Greenleaf Office Supplies Ltd",
  invoice_number: "GL-2026-0412",
  invoice_date: "2026-11-20",
  due_date: "2026-12-20",
  line_items: [
    { description: "Paper", quantity: 10, unit_price: 1250, amount: 12500 },
    { description: "Toner", quantity: 4, unit_price: 3400, amount: 13600 },
  ],
  subtotal: 26100, tax: 4698, total: 30798, currency: "INR",
  field_confidence: { vendor_name: 0.98, invoice_number: 0.97, invoice_date: 0.95, total: 0.97 },
};
const ctx = { approvedVendors: ["Greenleaf Office Supplies Ltd"], history: [], today: new Date("2026-12-05") };
const status = (r, id) => r.checks.find((c) => c.id === id)?.status;

test("clean invoice is safe to approve", () => {
  const r = runChecks(good, ctx);
  assert.equal(r.decision, "safe");
});

test("total that does not match subtotal + tax fails", () => {
  const r = runChecks({ ...good, total: 31798 }, ctx);
  assert.equal(status(r, "total"), "fail");
  assert.equal(r.decision, "needs_review");
});

test("line items that do not add up to subtotal fail", () => {
  const r = runChecks({ ...good, subtotal: 25000, total: 29698 }, ctx);
  assert.equal(status(r, "subtotal"), "fail");
});

test("quantity x price mismatch on a line fails", () => {
  const lines = [{ description: "Paper", quantity: 10, unit_price: 1250, amount: 13500 }, good.line_items[1]];
  const r = runChecks({ ...good, line_items: lines }, ctx);
  assert.equal(status(r, "line_math"), "fail");
});

test("same vendor + invoice number already approved is a duplicate", () => {
  const history = [{ vendor_name: "GREENLEAF OFFICE SUPPLIES LIMITED", invoice_number: "GL 2026 0412", invoice_date: "2026-11-20", total: 30798, approved_at: "2026-11-25" }];
  const r = runChecks(good, { ...ctx, history });
  assert.equal(status(r, "duplicate"), "fail");
});

test("same vendor, amount and date with a different number is flagged as possible duplicate", () => {
  const history = [{ vendor_name: "Greenleaf Office Supplies Ltd", invoice_number: "GL-2026-0399", invoice_date: "2026-11-20", total: 30798, approved_at: "2026-11-25" }];
  const r = runChecks(good, { ...ctx, history });
  assert.equal(status(r, "duplicate"), "fail");
});

test("unknown vendor needs review", () => {
  const r = runChecks({ ...good, vendor_name: "Quickfix Traders" }, ctx);
  assert.equal(status(r, "vendor"), "warn");
  assert.equal(r.decision, "needs_review");
});

test("missing invoice number fails", () => {
  const r = runChecks({ ...good, invoice_number: null }, ctx);
  assert.equal(status(r, "required"), "fail");
});

test("future invoice date and due-before-invoice fail", () => {
  assert.equal(status(runChecks({ ...good, invoice_date: "2027-01-01", due_date: null }, ctx), "dates"), "fail");
  assert.equal(status(runChecks({ ...good, due_date: "2026-11-01" }, ctx), "dates"), "fail");
});

test("low AI confidence is flagged", () => {
  const r = runChecks({ ...good, field_confidence: { ...good.field_confidence, total: 0.55 } }, ctx);
  assert.equal(status(r, "confidence"), "warn");
});

test("vendor names match despite Ltd/Limited and punctuation", () => {
  assert.equal(normaliseVendor("Greenleaf Office Supplies Ltd."), normaliseVendor("GREENLEAF OFFICE SUPPLIES LIMITED"));
});

test("non-INR or missing currency needs review", () => {
  assert.equal(status(runChecks({ ...good, currency: "USD" }, ctx), "currency"), "warn");
  assert.equal(status(runChecks({ ...good, currency: null }, ctx), "currency"), "warn");
});

test("tax that is not a standard GST rate is flagged", () => {
  const r = runChecks({ ...good, tax: 4000, total: 30100 }, ctx);
  assert.equal(status(r, "tax_rate"), "warn");
  assert.equal(status(runChecks(good, ctx), "tax_rate"), "pass");
});

test("date printed with swappable day and month is flagged", () => {
  const r = runChecks({ ...good, invoice_date_raw: "03/04/2026", invoice_date: "2026-04-03", due_date: null }, ctx);
  assert.equal(status(r, "date_ambiguous"), "warn");
  assert.equal(status(runChecks({ ...good, invoice_date_raw: "20/11/2026" }, ctx), "date_ambiguous"), "pass");
});

test("AI note saying the date is ambiguous is flagged", () => {
  const r = runChecks({ ...good, notes: "Invoice date is ambiguous (DD/MM vs MM/DD)" }, ctx);
  assert.equal(status(r, "date_ambiguous"), "warn");
});

test("invoice older than 90 days is flagged", () => {
  const r = runChecks({ ...good, invoice_date: "2026-04-03", due_date: null }, ctx);
  assert.equal(status(r, "age"), "warn");
  assert.equal(status(runChecks(good, ctx), "age"), "pass");
});

test("due date already passed is flagged", () => {
  const r = runChecks({ ...good, due_date: "2026-12-01" }, ctx);
  assert.equal(status(r, "overdue"), "warn");
});

test("handwritten note or payment remark needs review even when the maths is right", () => {
  const r = runChecks({ ...good, annotations: ["Paid partly by cheque? - check with Ravi"] }, ctx);
  assert.equal(status(r, "annotations"), "warn");
  assert.equal(r.decision, "needs_review");
  assert.equal(status(runChecks({ ...good, annotations: [] }, ctx), "annotations"), "pass");
});

test("AI note saying a date is UNambiguous does not raise a warning", () => {
  const r = runChecks({ ...good, invoice_date_raw: "25/11/2026",
    notes: "Invoice date formatted from DD/MM/YYYY since month 25 is invalid, making DD/MM unambiguous." }, ctx);
  assert.equal(status(r, "date_ambiguous"), "pass");
});
