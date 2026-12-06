# Verification log

**Setup:** app running locally with Gemini `gemini-2.5-flash`, 6 December 2026. Approval history reset to empty before each full run. Invoices uploaded in order; only #1 was approved, so #3 could be tested as a duplicate.

**How I checked every result:** I opened each original file next to the app and compared every extracted field (vendor, number, dates, each line, subtotal, tax, total) by eye, and recalculated every line, the subtotal and the GST by hand.

I ran the full set twice: **Run 1** with the first version of the checks, and **Run 2** after adding four checks to fix gaps Run 1 exposed.

## Results

| # | File | What makes it messy | Run 1 (before fixes) | Run 2 (after fixes) | Fields read correctly? |
|---|---|---|---|---|---|
| 1 | 1-clean-greenleaf.pdf | Clean baseline | ✓ Safe | ✓ Safe, all 13 checks passed (no false alarms from new checks) | Yes, all |
| 2 | 2-total-mismatch-citylight.pdf | Printed total ₹59,344; correct total is 50,200 + 9,036 = ₹59,236 (₹108 overcharge) | Needs review: total check ✕ | Needs review: total ✕, plus date 02/11/2026 ambiguous !, due date 2 Dec passed ! | Yes, all |
| 3 | 3-duplicate-greenleaf-resubmitted.pdf | Same invoice as #1, resent with "LIMITED", spaces in the number, and "REMINDER: payment overdue" | Needs review: duplicate ✕ only; reminder text ignored | Needs review: duplicate ✕ **and** reminder text quoted ! | Yes, all |
| 4 | 4-unknown-vendor-quickfix.pdf | Vendor not on approved list; 7-day terms, due 5 Dec (already passed) | Needs review: unknown vendor ! only | Needs review: unknown vendor ! **and** due date passed ! | Yes, all |
| 5 | 5-ambiguous-date-metro.pdf | Date 03/04/2026 (3 Apr or 4 Mar?), no due date, 5% GST, 8 months old | Needs review, **but only because the due date was missing** | Needs review: ambiguous date !, 247 days old !, missing due date ! | Yes; read as 3 April and explained in notes |
| 6 | 6-missing-number-bad-line-sunrise.pdf | No invoice number; line 1 is 4,000 × 3.50 = 14,000 but printed 15,000 | Needs review: required field ✕, line maths ✕ | Same (no new warnings, as expected) | Yes; number correctly returned as missing |
| 7 | 7-messy-scan-apex.jpg | Rotated, blurred, speckled JPG scan, pen line across the totals, handwritten "Paid partly by cheque? – check with Ravi" | ❌ **Safe to approve** (wrong) | Needs review: handwritten note quoted ! | Yes, every number, despite the damage |

## What the tool got wrong, and what I did about it

1. **#7 was marked "Safe to approve" although it may be partly paid.** The AI read every number correctly and even mentioned the handwritten note, but only in free-text notes, which no check looked at. This is the most serious miss, because it is exactly how a double payment happens.
   **Fix:** the AI now returns handwritten notes, stamps, crossed-out values and payment or urgency wording in a separate `annotations` list, and a new check warns on any of them. Re-tested: #7 now needs review with the note quoted.

2. **#3's "payment overdue" reminder was ignored.** Only the duplicate rule stopped it. **Fix:** same annotations check. Re-tested: the reminder is now quoted as a second reason.

3. **#5's ambiguous date passed the confidence check.** The AI noticed 03/04/2026 was ambiguous but still rated it 90%, above my 80% cutoff. The invoice only went amber because the due date was missing; with a due date it would have shown "safe". **Fix:** a check that warns when the date as printed could have day and month swapped (both ≤ 12), or when the AI calls it ambiguous. Re-tested: flagged.

4. **#5 was 8 months old and #4 was already overdue, and neither was flagged.** **Fix:** warn when an invoice is over 90 days old, and when its due date has passed. Re-tested: both flagged; #1 and #6 raise no false alarms.

## Remaining misses and limits (not fixed)

- **Pen line across the totals on #7 was not reported** as a crossed-out value. It did not change any numbers here, but a real crossed-out total would matter.
- **The AI's confidence scores are not reliable.** It reported 100% on almost every field of clean PDFs and still 90–95% on a badly damaged scan. That is why the decision rests on rule checks, not confidence.
- **The ambiguous-date check is noisy for Indian invoices.** It also warned on #2 (02/11/2026), which is technically right (2 Nov or 11 Feb) but will fire on roughly any date where the day is 12 or under. If the council confirms all suppliers use DD/MM, this check could be relaxed, or each vendor's date format could be remembered after the first confirmation.
## A crash I found after the fixes

Re-running #7 several times, it sometimes failed with "Could not read this invoice". The server log showed two causes:
1. **Gemini error 503** (free tier busy). Fixed with automatic retries (up to 3 attempts).
2. **`SyntaxError: Expected ',' or '}' ... at position 65660`**: on the speckled scan the model sometimes got stuck in a loop, wrote over 65,000 characters and was cut off, leaving broken JSON. My guess is it was listing scan noise as annotations after I added that field.
   **Fix:** capped the answer size (`maxOutputTokens`), limited annotations to 10, told the model to ignore specks and smudges, and treated broken JSON as a temporary error so it retries. If every attempt fails, the clerk still gets a clear message and can enter the invoice by hand, so nothing is ever approved from a bad read.

## A false alarm I found and fixed

After the crash fix, #7 showed "Invoice date is unambiguous !" for **25/11/2026**, which cannot be swapped (there is no month 25). The AI's note said the date was "**un**ambiguous", and my check searched for the text "ambigu", which also matches inside "unambiguous". **Fix:** match "ambiguous" only when it is not preceded by "un", and added a unit test with that exact note. Re-tested: no warning.

Lesson: adding a field to the AI's output changed its behaviour on a messy scan, so every prompt or schema change needs re-testing on the messy invoices, not just the clean ones.

## Takeaways

- Gemini read **every field correctly on all 7 invoices**, including the damaged scan. Reading was not the weak point.
- The weak points were **deciding what is safe** and **noticing context** (a handwritten note, a reminder, an old date). Plain rule checks fixed each gap and can be unit tested (19 tests pass).
- A clerk should trust the tool for **what it flags**, not treat green as a guarantee: every approval still needs a human click, and the original stays on screen beside the data.
