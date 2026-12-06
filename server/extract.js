// Sends the uploaded invoice (PDF or image) to Gemini and asks for strict JSON.
// Without GEMINI_API_KEY the app runs in demo mode and returns a sample result,
// so reviewers can try the UI without a key.
import { GoogleGenAI, Type } from "@google/genai";

const MODEL = process.env.GEMINI_MODEL || "gemini-2.5-flash";

const schema = {
  type: Type.OBJECT,
  properties: {
    vendor_name: { type: Type.STRING, nullable: true },
    vendor_address: { type: Type.STRING, nullable: true },
    invoice_number: { type: Type.STRING, nullable: true },
    invoice_date: { type: Type.STRING, nullable: true, description: "YYYY-MM-DD" },
    invoice_date_raw: { type: Type.STRING, nullable: true, description: "The invoice date exactly as printed, e.g. 03/04/2026" },
    due_date: { type: Type.STRING, nullable: true, description: "YYYY-MM-DD" },
    currency: { type: Type.STRING, nullable: true, description: "ISO code, e.g. INR, USD, GBP" },
    line_items: {
      type: Type.ARRAY,
      items: {
        type: Type.OBJECT,
        properties: {
          description: { type: Type.STRING },
          quantity: { type: Type.NUMBER, nullable: true },
          unit_price: { type: Type.NUMBER, nullable: true },
          amount: { type: Type.NUMBER, nullable: true },
        },
      },
    },
    subtotal: { type: Type.NUMBER, nullable: true },
    tax: { type: Type.NUMBER, nullable: true },
    total: { type: Type.NUMBER, nullable: true },
    field_confidence: {
      type: Type.OBJECT,
      description: "0 to 1 for each top-level field: how clearly it was printed on the document",
      properties: {
        vendor_name: { type: Type.NUMBER }, invoice_number: { type: Type.NUMBER },
        invoice_date: { type: Type.NUMBER }, due_date: { type: Type.NUMBER },
        line_items: { type: Type.NUMBER }, total: { type: Type.NUMBER },
      },
    },
    annotations: {
      type: Type.ARRAY,
      maxItems: 10,
      description: "Every handwritten note, stamp, crossed-out or overwritten value, and any wording about payment status or urgency (e.g. PAID, partly paid, reminder, overdue, duplicate, copy). Quote each one. Empty array if none.",
      items: { type: Type.STRING },
    },
    notes: { type: Type.STRING, nullable: true, description: "Anything unclear or ambiguous about how fields were read" },
  },
  required: ["vendor_name", "invoice_number", "invoice_date", "line_items", "total", "field_confidence", "annotations"],
};

const PROMPT = `You are reading a supplier invoice for a city council's accounts team.
Extract ONLY what is printed on the document. Never guess or calculate a value that is not shown:
if a field is missing or unreadable, return null and give it a low confidence.
Dates must be YYYY-MM-DD. If a date like 03/04/2026 is ambiguous (day/month order), pick the most
likely reading, lower its confidence, and explain in notes.
Amounts are plain numbers without currency symbols or commas.
List every handwritten note, stamp, crossed-out value and any payment or urgency wording in "annotations",
quoted exactly. These matter: a note like "partly paid" or "reminder" can mean a double payment.
Ignore scan noise, specks, smudges and blur: they are not annotations. List at most 10 annotations,
each under 200 characters, and never repeat one.`;

export async function extractInvoice(buffer, mimeType) {
  if (!process.env.GEMINI_API_KEY) return { ...DEMO_RESULT, demo: true };

  const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  const res = await withRetry(() => ai.models.generateContent({
    model: MODEL,
    contents: [{
      role: "user",
      parts: [{ text: PROMPT }, { inlineData: { mimeType, data: buffer.toString("base64") } }],
    }],
    config: { responseMimeType: "application/json", responseSchema: schema, temperature: 0, maxOutputTokens: 8192 },
  }).then((r) => {
    // On noisy scans the model can loop and get cut off, leaving broken JSON.
    // Treat that like a temporary error so withRetry tries again.
    try {
      return JSON.parse(r.text);
    } catch {
      const e = new Error(`Model returned unreadable JSON (finish reason: ${r.candidates?.[0]?.finishReason || "unknown"}, ${r.text?.length || 0} characters)`);
      e.code = "BAD_JSON";
      throw e;
    }
  }));
  return res;
}

// Gemini's free tier sometimes answers 429 (rate limit) or 503 (busy).
// Wait and try again up to 3 times before giving up.
async function withRetry(fn, tries = 3) {
  for (let i = 1; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const code = err?.status || err?.code;
      const retryable = [429, 500, 503, "BAD_JSON"].includes(code) || /overloaded|unavailable|rate/i.test(err?.message || "");
      if (!retryable || i >= tries) throw err;
      const wait = 2000 * i;
      console.warn(`Gemini error ${code || ""}, retrying in ${wait / 1000}s (attempt ${i + 1} of ${tries})`);
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

const DEMO_RESULT = {
  vendor_name: "Greenleaf Office Supplies Ltd",
  vendor_address: "12 Market Road, Hyderabad",
  invoice_number: "GL-2026-0412",
  invoice_date: "2026-11-20",
  due_date: "2026-12-20",
  currency: "INR",
  line_items: [
    { description: "A4 paper (box of 5 reams)", quantity: 10, unit_price: 1250, amount: 12500 },
    { description: "Toner cartridge HP 26A", quantity: 4, unit_price: 3400, amount: 13600 },
  ],
  subtotal: 26100,
  tax: 4698,
  total: 30798,
  field_confidence: { vendor_name: 0.98, invoice_number: 0.97, invoice_date: 0.95, due_date: 0.9, line_items: 0.93, total: 0.97 },
  annotations: [],
  notes: null,
};
