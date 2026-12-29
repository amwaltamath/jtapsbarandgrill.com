import React, { useState } from "react";
import { supabase } from "../../lib/supabase";

type PreviewResponse = {
  totalInputRows: number;
  matched: number;
  notFound: number;
  alreadySuppressed: number;
  willAffect: number;
  sampleMatchedEmails: string[];
  notFoundCsv: string;
  rowWarnings?: string[];
};

type ConfirmResponse = {
  mode: "suppress" | "delete";
  suppressed?: number;
  deleted?: number;
  skippedAlreadySuppressed: number;
  notFound: number;
  errors: string[];
  notFoundCsv: string;
  rowWarnings?: string[];
};

function downloadCsv(filename: string, csv: string) {
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
}

export default function SubscriberRemoveUpload() {
  const [removeFileName, setRemoveFileName] = useState("");
  const [csvText, setCsvText] = useState("");
  const [preview, setPreview] = useState<PreviewResponse | null>(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [mode, setMode] = useState<"suppress" | "delete">("suppress");
  const [deleteAck, setDeleteAck] = useState(false);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [lastResult, setLastResult] = useState<ConfirmResponse | null>(null);

  const handleRemoveFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    setError("");
    setSuccess("");
    setPreview(null);
    setLastResult(null);
    setDeleteAck(false);
    const file = e.target.files?.[0];
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".csv")) {
      setError("Please upload a CSV file.");
      return;
    }
    setRemoveFileName(file.name);
    const reader = new FileReader();
    reader.onload = (ev) => {
      const text = typeof ev.target?.result === "string" ? ev.target.result : "";
      setCsvText(text);
    };
    reader.readAsText(file);
  };

  const runPreview = async () => {
    if (!csvText.trim()) {
      setError("Choose a CSV file first.");
      return;
    }
    setLoadingPreview(true);
    setError("");
    setSuccess("");
    setPreview(null);
    setLastResult(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error("Not authenticated");

      const response = await fetch("/api/admin/newsletter-subscribers-remove-preview", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ csvText }),
      });
      const result = (await response.json()) as PreviewResponse & { error?: string; details?: string[] };
      if (!response.ok) {
        const detail = result.details?.length ? `\n${result.details.join("\n")}` : "";
        throw new Error((result.error || "Preview failed") + detail);
      }
      setPreview(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Preview failed");
    } finally {
      setLoadingPreview(false);
    }
  };

  const runConfirm = async () => {
    if (!csvText.trim() || !preview) return;
    if (mode === "delete" && !deleteAck) {
      setError("Check the box to confirm permanent deletion.");
      return;
    }

    setConfirming(true);
    setError("");
    setSuccess("");
    setLastResult(null);

    try {
      const {
        data: { session },
      } = await supabase.auth.getSession();
      if (!session) throw new Error("Not authenticated");

      const response = await fetch("/api/admin/newsletter-subscribers-remove-confirm", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({
          csvText,
          mode,
          confirmPermanentDelete: mode === "delete" ? true : undefined,
        }),
      });
      const result = (await response.json()) as ConfirmResponse & { error?: string };
      if (!response.ok && response.status !== 207) {
        throw new Error(result.error || "Remove failed");
      }
      setLastResult(result);
      const action =
        mode === "suppress"
          ? `${result.suppressed ?? 0} subscriber(s) suppressed`
          : `${result.deleted ?? 0} subscriber(s) deleted`;
      setSuccess(
        `${action}. ${result.skippedAlreadySuppressed} already suppressed (skipped for soft remove). ` +
          `${result.notFound} not found in database.` +
          (result.errors.length ? ` ${result.errors.length} batch error(s).` : ""),
      );
      setPreview(null);
      setCsvText("");
      setRemoveFileName("");
      setDeleteAck(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Remove failed");
    } finally {
      setConfirming(false);
    }
  };

  const resetRemoveFlow = () => {
    setPreview(null);
    setCsvText("");
    setRemoveFileName("");
    setDeleteAck(false);
    setMode("suppress");
    setError("");
  };

  return (
    <div className="form-card" style={{ marginBottom: "24px" }}>
      <h3>Remove flagged subscribers (CSV)</h3>
      {error && (
        <div className="error-message" style={{ whiteSpace: "pre-wrap", marginBottom: "12px" }}>
          {error}
        </div>
      )}
      {success && (
        <div className="success-message" style={{ marginBottom: "12px" }}>
          {success}
        </div>
      )}
      <p style={{ color: "#aaa", fontSize: "14px", marginBottom: "16px", lineHeight: 1.45 }}>
        Upload a review CSV (for example exported bot/spam flags with <code>id</code> and/or{" "}
        <code>email</code> columns). You will see a preview before anything changes. By default,
        matching subscribers are <strong>suppressed</strong> (opt-out + block re-signup), not
        deleted. Full admin access required.
      </p>

      <div style={{ display: "flex", gap: "12px", flexWrap: "wrap", alignItems: "center" }}>
        <label
          className="btn btn-secondary"
          style={{ cursor: "pointer", display: "inline-flex", alignItems: "center", gap: "8px" }}
        >
          📂 Choose removal CSV
          <input
            type="file"
            accept=".csv"
            onChange={handleRemoveFile}
            style={{ display: "none" }}
            disabled={loadingPreview || confirming}
          />
        </label>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={runPreview}
          disabled={!csvText || loadingPreview || confirming}
        >
          {loadingPreview ? "Analyzing…" : "Preview matches"}
        </button>
      </div>

      {removeFileName && !preview && (
        <p style={{ color: "#ccc", marginTop: "8px" }}>
          {removeFileName} loaded — click Preview matches to continue.
        </p>
      )}

      {preview && (
        <div style={{ marginTop: "20px" }}>
          <h4 style={{ marginBottom: "12px" }}>Preview</h4>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(140px, 1fr))",
              gap: "12px",
              marginBottom: "16px",
            }}
          >
            <div className="stat-card">
              <div className="stat-value">{preview.totalInputRows}</div>
              <div className="stat-label">CSV rows</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{preview.matched}</div>
              <div className="stat-label">Matched in DB</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{preview.notFound}</div>
              <div className="stat-label">Not found</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{preview.alreadySuppressed}</div>
              <div className="stat-label">Already suppressed</div>
            </div>
            <div className="stat-card">
              <div className="stat-value">{preview.willAffect}</div>
              <div className="stat-label">Will suppress</div>
            </div>
          </div>

          {preview.sampleMatchedEmails.length > 0 && (
            <p style={{ color: "#ccc", fontSize: "13px", marginBottom: "12px" }}>
              Sample emails to suppress:{" "}
              {preview.sampleMatchedEmails.join(", ")}
              {preview.willAffect > preview.sampleMatchedEmails.length ? " …" : ""}
            </p>
          )}

          {preview.rowWarnings && preview.rowWarnings.length > 0 && (
            <div className="error-message" style={{ whiteSpace: "pre-wrap", marginBottom: "12px" }}>
              Row warnings ({preview.rowWarnings.length}):
              {"\n"}
              {preview.rowWarnings.slice(0, 8).join("\n")}
              {preview.rowWarnings.length > 8 ? "\n…" : ""}
            </div>
          )}

          {preview.notFound > 0 && (
            <button
              type="button"
              className="btn btn-secondary"
              style={{ marginBottom: "16px" }}
              onClick={() =>
                downloadCsv("jtaps-remove-not-found-preview.csv", preview.notFoundCsv)
              }
            >
              Download not-found rows
            </button>
          )}

          <div style={{ marginBottom: "16px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", color: "#ccc" }}>
              <input
                type="radio"
                name="removeMode"
                checked={mode === "suppress"}
                onChange={() => setMode("suppress")}
              />
              Suppress (recommended) — turn off email/SMS and block marketing re-signup
            </label>
            <label
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                color: "#fbbf24",
                marginTop: "8px",
              }}
            >
              <input
                type="radio"
                name="removeMode"
                checked={mode === "delete"}
                onChange={() => setMode("delete")}
              />
              Delete permanently — removes subscriber rows (cannot be undone)
            </label>
          </div>

          {mode === "delete" && (
            <label
              style={{
                display: "flex",
                alignItems: "flex-start",
                gap: "8px",
                color: "#fca5a5",
                fontSize: "14px",
                marginBottom: "16px",
              }}
            >
              <input
                type="checkbox"
                checked={deleteAck}
                onChange={(e) => setDeleteAck(e.target.checked)}
              />
              I understand this permanently deletes {preview.matched} matched subscriber record(s)
              from the database.
            </label>
          )}

          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary"
              style={
                mode === "delete"
                  ? { background: "#b91c1c", borderColor: "#b91c1c" }
                  : undefined
              }
              onClick={runConfirm}
              disabled={confirming || (mode === "delete" && !deleteAck)}
            >
              {confirming
                ? "Working…"
                : mode === "delete"
                  ? "Confirm permanent delete"
                  : `Confirm suppress (${preview.willAffect})`}
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={resetRemoveFlow}
              disabled={confirming}
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {lastResult && lastResult.notFound > 0 && (
        <button
          type="button"
          className="btn btn-secondary"
          style={{ marginTop: "12px" }}
          onClick={() =>
            downloadCsv("jtaps-remove-not-found-result.csv", lastResult.notFoundCsv)
          }
        >
          Download not-found rows (last run)
        </button>
      )}
    </div>
  );
}