# The Invoice That Almost Got Paid: Ayyappa Reddy Nandipati

## The problem, in my words
A city council's accounts team retypes hundreds of supplier invoices (PDFs and scans) every week, and mistakes slip through. Last month one invoice was paid twice. They need a tool that reads an invoice, pulls out the fields a clerk needs, and **clearly shows what is safe to approve and what needs a human look**.

The key idea: **the AI reads, the rules decide.** An AI model is good at reading messy documents but can be wrong with confidence. So the AI only extracts the fields, and plain, testable rules check the result (maths, dates, known vendor, duplicates, confidence). The clerk always makes the final call.

## Questions I asked (and the answers), and questions I'd still ask
I asked the hiring team these three questions on 5 Dec, before building. No reply had come by the time I submitted (7 Dec), so I went ahead with the assumptions below and built the tool so each one is easy to change.
1. Can council invoices be sent to an external AI service like Gemini, or must data stay on their systems? **No answer yet.** Assumed yes for the prototype; only `server/extract.js` would change to use a private or council-hosted model.
2. Does the council have a list of approved vendors or purchase orders to check against? **No answer yet.** Assumed an approved vendor list exists; the sample in `server/data/approved-vendors.json` can be swapped for the real one without code changes.
3. What does "safe to approve" mean to them? Should a total mismatch, new vendor or possible duplicate always need human review? **No answer yet.** Assumed yes: any failed or warning check means a human look, and nothing is ever approved automatically.

Questions I'd still ask the council:
- Which payment or finance system does the data go into, and in what format (CSV, API)?
- Do invoices reference purchase orders? Should we do a 2-way or 3-way match (PO, goods received, invoice)?
- Which currencies and tax types (GST, VAT) appear? Are invoices ever in languages other than English?
- What volume per day, and how fast must each invoice be processed?
- How long must uploaded invoices and extracted data be kept, and who may see them?
- Who can approve, and is there an approval limit above which a second person must sign off?
- How were duplicates caught before (or missed) last month: same number, or re-sent with a new number?

## Assumptions I made
- Data may be sent to Google Gemini for this prototype. For real council data I would use a paid or Vertex AI tier that does not train on inputs, or a model hosted in the council's own cloud.
- The council has an approved vendor list. I used a sample list in `server/data/approved-vendors.json`.
- **Nothing is ever auto-paid.** "Safe to approve" means every check passed; the clerk still clicks Approve. Anything flagged needs the clerk to confirm they checked it against the original.
- A possible duplicate is: same vendor and same invoice number (ignoring spaces, dashes and "Ltd/Limited"), **or** same vendor, same total and same date with a different number.
- Amounts are allowed a 0.01 rounding difference.
- Dates on Indian invoices are usually DD/MM/YYYY; the AI is told to lower its confidence and explain when a date is ambiguous.
- One invoice per file, up to 10 MB, PDF or image.
- Approval history is stored in a JSON file for the prototype (a real system would use a database).

## What I built and how to run it
**Stack:** React (Vite) frontend, Node.js + Express backend, Google Gemini (`gemini-2.5-flash`) for extraction with a strict JSON schema.

**Flow:**
1. Clerk uploads a PDF or image. The file is kept in memory only, never saved to disk.
2. Gemini returns structured JSON: vendor, invoice number, dates, currency, line items, subtotal, tax, total, a confidence score per field, and notes on anything unclear.
3. Rule checks run on that JSON (`server/checks.js`):
   | Check | Result if it fails |
   |---|---|
   | Required fields present (vendor, number, date, total) | ✕ Fail |
   | Each line: quantity × unit price = amount | ✕ Fail |
   | Line items add up to subtotal | ✕ Fail |
   | Subtotal + tax = total | ✕ Fail |
   | Dates valid, not in the future, due date after invoice date | ✕ Fail |
   | Invoice date unambiguous (e.g. 03/04/2026 could be 3 Apr or 4 Mar) | ! Warning |
   | Invoice is recent (not older than 90 days) | ! Warning |
   | Due date has not already passed | ! Warning |
   | No handwritten notes, stamps, crossed-out values or payment/urgency wording | ! Warning |
   | Already paid? (duplicate number, or same vendor + amount + date) | ✕ Fail |
   | Vendor on the approved list | ! Warning |
   | Currency is INR | ! Warning |
   | Tax is a standard GST rate (0, 5, 12, 18 or 28%) | ! Warning |
   | AI confidence ≥ 80% on every field | ! Warning |
4. The screen shows the original invoice next to the extracted fields, a green **Safe to approve** or amber **Needs a human look** banner, and every check with its reason. Low-confidence fields are highlighted.
5. The clerk can correct any field; all checks re-run instantly.
6. The clerk can download the structured data and check results as JSON.
7. Approving saves the invoice to history, so the same invoice is caught if it comes back.

**Run locally**
```bash
npm install
cp .env.example .env      # add your free Gemini key from https://aistudio.google.com/apikey
npm run build && npm start   # http://localhost:3000
npm test                     # 19 unit tests for the checks
```
Without a key the app runs in **demo mode** and returns a sample result, so the UI can still be tried.

**Deploy (Render, free):** push this repo to GitHub, then in Render choose New → Blueprint and pick the repo. `render.yaml` sets the build and start commands; paste your `GEMINI_API_KEY` when asked.

**Live link:** https://invoice-checker-l0ys.onrender.com/  
_Free plan: the first load can take about 50 seconds while the server wakes up._

## How I checked it works
- **Unit tests:** `npm test` runs 19 tests on the rule checks (clean invoice, total mismatch, line maths, subtotal, exact and near duplicates, unknown vendor, missing number, bad dates, low confidence, vendor name matching, currency, GST rate, ambiguous dates, old invoices, overdue invoices, handwritten notes and payment remarks).
- **Test invoices:** 7 invoices in `/samples`, including messy ones, each run twice (before and after fixes). Gemini read every field correctly on all 7, including the damaged scan. Testing exposed four gaps (a handwritten "partly paid" note and a payment reminder that were ignored, an ambiguous date, and old or overdue invoices), one crash on the noisy scan and one false alarm. Each was fixed and re-tested. Full results are in [VERIFICATION.md](VERIFICATION.md).

## How I used AI tools
- **What AI wrote:** I used Claude (claude.ai) to draft the starter code (Express server, Gemini extraction, rule checks, React screen, unit tests and the 7 sample invoices), the later fixes, and first drafts of this README and the verification log. I used Claude Code to check the project matched its description before I pushed.
- **What I did:** ran the app with my own Gemini key, uploaded all 7 invoices twice, compared every extracted field with the original by hand and recalculated the maths. I decided which gaps mattered and asked for each fix, then re-tested it.
- **What I caught that the first version missed:** #7 was marked "safe" despite a "Paid partly by cheque" note; #3's "payment overdue" reminder was ignored; #5's ambiguous date passed the confidence check; old and overdue invoices weren't flagged; a 65,000-character broken-JSON crash I found in my terminal log; a false alarm where the date check matched the word "unambiguous"; and my project being split across two folders (new code in one, new docs in the other) before the first push.
- **What the AI got wrong:** the first date check matched "unambiguous", and the expected total it gave me for #2 was wrong (₹1,000 overcharge instead of the real ₹108), which I spotted when I checked the maths myself.
- **How I checked the code:** I read `server/checks.js` and `server/extract.js` line by line until I could explain each check, and `npm test` runs 19 unit tests, including one for every bug found.

## What I'd do next with more time
- Store history in a real database (Postgres) with an audit log of who approved what and when.
- Match against purchase orders and goods-received records (3-way match).
- Highlight where on the page each field was read from, so the clerk can verify faster.
- Run extraction twice or with a second model and flag fields where they disagree.
- Bank detail change detection (a common fraud pattern) and approval limits.
- Batch upload and export to the council's payment system.

## Known limits
- Approval history lives in a JSON file (reset to `[]` before each deploy); on free hosting it also resets on redeploy.
- Confidence scores come from the model itself and are not calibrated.
- One invoice per file; multi-page, multi-invoice PDFs are not split.
- Indian GST and INR are assumed; other tax systems would need the tax and currency checks changed.
- No login or roles yet.

## Demo
https://www.loom.com/share/54ce3f036347443096674c1c51588b37

## API Reference

| Method | Endpoint | Description |
|---|---|---|
| `POST` | `/api/extract` | Upload a supplier invoice (`invoice` multipart field, PDF/PNG/JPG/WEBP <= 10 MB), extract fields, and run deterministic checks |
| `POST` | `/api/recheck` | Re-run deterministic checks on clerk-edited invoice JSON |
| `POST` | `/api/approve` | Save an approved invoice to `server/data/history.json` for duplicate detection |
| `GET` | `/api/history` | List approved invoice history |
