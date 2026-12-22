import "dotenv/config";
import express from "express";
import multer from "multer";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { extractInvoice } from "./extract.js";
import { runChecks } from "./checks.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA = path.join(__dirname, "data");
const HISTORY_FILE = path.join(DATA, "history.json");
const VENDORS_FILE = path.join(DATA, "approved-vendors.json");

const readJson = (f, fallback) => { try { return JSON.parse(fs.readFileSync(f, "utf8")); } catch { return fallback; } };
const writeJson = (f, v) => fs.writeFileSync(f, JSON.stringify(v, null, 2));

const ALLOWED = ["application/pdf", "image/png", "image/jpeg", "image/webp"];
const upload = multer({
  storage: multer.memoryStorage(), // files are never written to disk
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, ALLOWED.includes(file.mimetype)),
});

const app = express();
app.use(express.json());

app.post("/api/extract", (req, res, next) => {
  upload.single("invoice")(req, res, (err) => {
    if (err instanceof multer.MulterError) {
      const message = err.code === "LIMIT_FILE_SIZE"
        ? "File exceeds the 10 MB upload limit"
        : err.message;
      return res.status(400).json({ error: message });
    }
    if (err) {
      return res.status(400).json({ error: err.message || "Invalid upload" });
    }
    next();
  });
}, async (req, res) => {
  if (!req.file) return res.status(400).json({ error: "Upload a PDF, PNG, JPG or WEBP file under 10 MB" });
  try {
    const { demo, ...invoice } = await extractInvoice(req.file.buffer, req.file.mimetype);
    const result = runChecks(invoice, {
      approvedVendors: readJson(VENDORS_FILE, []),
      history: readJson(HISTORY_FILE, []),
    });
    res.json({ invoice, ...result, demo: Boolean(demo) });
  } catch (err) {
    console.error(err);
    res.status(502).json({ error: "Could not read this invoice. Try again or enter it manually." });
  }
});

// Clerk approves (after optional edits): store it so future duplicates are caught.
app.post("/api/approve", (req, res) => {
  const inv = req.body?.invoice;
  if (!inv?.vendor_name || !inv?.invoice_number) return res.status(400).json({ error: "Vendor and invoice number are required" });
  const history = readJson(HISTORY_FILE, []);
  history.push({
    vendor_name: inv.vendor_name, invoice_number: inv.invoice_number,
    invoice_date: inv.invoice_date, total: inv.total,
    approved_at: new Date().toISOString().slice(0, 10),
  });
  writeJson(HISTORY_FILE, history);
  res.json({ ok: true, count: history.length });
});

// Re-run checks after the clerk corrects a field by hand.
app.post("/api/recheck", (req, res) => {
  res.json(runChecks(req.body.invoice || {}, {
    approvedVendors: readJson(VENDORS_FILE, []),
    history: readJson(HISTORY_FILE, []),
  }));
});

app.get("/api/history", (_req, res) => res.json(readJson(HISTORY_FILE, [])));

// Serve the built React app in production
const dist = path.join(__dirname, "..", "dist");
app.use(express.static(dist));
app.get("*", (_req, res) => res.sendFile(path.join(dist, "index.html")));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Invoice checker on http://localhost:${PORT}${process.env.GEMINI_API_KEY ? "" : " (demo mode: no GEMINI_API_KEY)"}`));
