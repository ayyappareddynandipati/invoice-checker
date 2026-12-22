import { useEffect, useState } from "react";

const FIELDS = [
  ["vendor_name", "Vendor"],
  ["invoice_number", "Invoice number"],
  ["invoice_date", "Invoice date"],
  ["due_date", "Due date"],
  ["currency", "Currency"],
  ["subtotal", "Subtotal"],
  ["tax", "Tax"],
  ["total", "Total"],
];
const NUMERIC = ["subtotal", "tax", "total"];
const ICON = { pass: "✓", warn: "!", fail: "✕" };

export default function App() {
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState(null);
  const [data, setData] = useState(null); // { invoice, decision, checks, demo }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [approved, setApproved] = useState(false);
  const [confirmReview, setConfirmReview] = useState(false);

  useEffect(() => {
    return () => {
      if (preview) URL.revokeObjectURL(preview);
    };
  }, [preview]);

  function pick(e) {
    const f = e.target.files?.[0];
    if (!f) return;
    setFile(f);
    setPreview(URL.createObjectURL(f));
    setData(null); setError(""); setApproved(false); setConfirmReview(false);
  }

  async function extract() {
    setLoading(true); setError("");
    try {
      const body = new FormData();
      body.append("invoice", file);
      const res = await fetch("/api/extract", { method: "POST", body });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error);
      setData(json);
    } catch (e) {
      setError(e.message || "Something went wrong");
    } finally {
      setLoading(false);
    }
  }

  // Clerk corrects a field, then all checks run again on the corrected data
  async function edit(key, value) {
    const v = NUMERIC.includes(key) ? (value === "" ? null : Number(value)) : value;
    const invoice = { ...data.invoice, [key]: v, field_confidence: { ...data.invoice.field_confidence, [key]: 1 } };
    const res = await fetch("/api/recheck", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoice }),
    });
    setData({ ...data, invoice, ...(await res.json()) });
    setConfirmReview(false);
  }

  async function approve() {
    const res = await fetch("/api/approve", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ invoice: data.invoice }),
    });
    if (res.ok) setApproved(true);
    else setError((await res.json()).error);
  }

  const inv = data?.invoice;
  const conf = inv?.field_confidence || {};
  const safe = data?.decision === "safe";

  return (
    <div className="page">
      <header>
        <h1>Invoice Checker</h1>
        <p>Upload a supplier invoice. The AI reads it, then rule checks show what is safe to approve and what needs a human look.</p>
      </header>

      <div className="upload">
        <input type="file" accept="application/pdf,image/png,image/jpeg,image/webp" onChange={pick} />
        <button disabled={!file || loading} onClick={extract}>{loading ? "Reading invoice…" : "Extract fields"}</button>
      </div>
      {error && <div className="error">{error}</div>}
      {data?.demo && <div className="demo">Demo mode: no GEMINI_API_KEY set, so this is a sample result, not your file.</div>}

      <div className="grid">
        <section className="preview">
          {preview && (file.type === "application/pdf"
            ? <iframe src={preview} title="Invoice preview" />
            : <img src={preview} alt="Invoice preview" />)}
        </section>

        {inv && (
          <section className="result" key={preview}>
            <div className={`banner ${safe ? "safe" : "review"}`}>
              {safe ? "✓ All checks passed. Safe to approve." : "! Needs a human look before approval."}
            </div>

            <h2>Checks</h2>
            <ul className="checks">
              {data.checks.map((c) => (
                <li key={c.id} className={c.status}>
                  <span className="icon">{ICON[c.status]}</span>
                  <div><strong>{c.label}</strong><small>{c.detail}</small></div>
                </li>
              ))}
            </ul>

            <h2>Extracted fields <small>(click to correct)</small></h2>
            <table className="fields">
              <tbody>
                {FIELDS.map(([key, label]) => {
                  const c = conf[key];
                  const low = typeof c === "number" && c < 0.8;
                  return (
                    <tr key={key} className={low ? "low" : ""}>
                      <th>{label}</th>
                      <td>
                        <input defaultValue={inv[key] ?? ""} type={NUMERIC.includes(key) ? "number" : "text"}
                          onBlur={(e) => String(inv[key] ?? "") !== e.target.value && edit(key, e.target.value)} />
                      </td>
                      <td className="conf">{typeof c === "number" ? `${Math.round(c * 100)}%` : ""}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>

            <h2>Line items</h2>
            <table className="lines">
              <thead><tr><th>Description</th><th>Qty</th><th>Unit price</th><th>Amount</th></tr></thead>
              <tbody>
                {(inv.line_items || []).map((li, i) => (
                  <tr key={i}><td>{li.description}</td><td>{li.quantity ?? "—"}</td><td>{li.unit_price ?? "—"}</td><td>{li.amount ?? "—"}</td></tr>
                ))}
              </tbody>
            </table>
            {inv.notes && <p className="notes"><strong>AI notes:</strong> {inv.notes}</p>}

            <div className="actions">
              <button className="secondary" onClick={() => {
                const blob = new Blob([JSON.stringify({ invoice: inv, decision: data.decision, checks: data.checks }, null, 2)], { type: "application/json" });
                const a = document.createElement("a");
                const url = URL.createObjectURL(blob);
                a.href = url;
                a.download = `${inv.invoice_number || "invoice"}.json`;
                a.click();
                setTimeout(() => URL.revokeObjectURL(url), 1000);
              }}>Download structured data (JSON)</button>
              {approved ? <div className="done">Approved and saved to history.</div> : (
                <>
                  {!safe && (
                    <label className="confirm">
                      <input type="checkbox" checked={confirmReview} onChange={(e) => setConfirmReview(e.target.checked)} />
                      I have checked the flagged items against the original invoice
                    </label>
                  )}
                  <button className="approve" disabled={!safe && !confirmReview} onClick={approve}>Approve for payment</button>
                </>
              )}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
