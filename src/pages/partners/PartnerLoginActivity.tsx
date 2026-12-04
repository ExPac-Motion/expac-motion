/** Supplier record › Logins: sign-in history and what each login did (0316). */
import { useMemo, useState } from "react";
import { usePartnerLoginActivity } from "../../lib/hooks";
import { formatDateTime } from "../../lib/format";
import type { PartnerKind } from "../../lib/types";

/** "Chrome on Windows" from a browser's user agent. */
function device(ua: string | null): string {
  if (!ua) return "";
  const browser = /Edg\//.test(ua)
    ? "Edge"
    : /OPR\//.test(ua)
      ? "Opera"
      : /Chrome\//.test(ua)
        ? "Chrome"
        : /Firefox\//.test(ua)
          ? "Firefox"
          : /Safari\//.test(ua)
            ? "Safari"
            : "";
  const os = /iPhone|iPad/.test(ua)
    ? "iPhone/iPad"
    : /Android/.test(ua)
      ? "Android"
      : /Windows/.test(ua)
        ? "Windows"
        : /Mac OS X/.test(ua)
          ? "Mac"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return [browser, os].filter(Boolean).join(" on ");
}

function sameDay(a: string, b: string) {
  return new Date(a).toDateString() === new Date(b).toDateString();
}

export default function PartnerLoginActivity({
  kind,
  partnerId,
}: {
  kind: PartnerKind;
  partnerId: string;
}) {
  const q = usePartnerLoginActivity(kind, partnerId);
  const [who, setWho] = useState("");
  const [signInsOnly, setSignInsOnly] = useState(false);
  const rows = useMemo(() => q.data ?? [], [q.data]);
  const people = useMemo(() => {
    const m = new Map<string, string>();
    for (const r of rows)
      if (!m.has(r.user_id))
        m.set(r.user_id, r.email || r.full_name || "Login");
    return [...m.entries()];
  }, [rows]);
  const shown = rows.filter(
    (r) =>
      (!who || r.user_id === who) && (!signInsOnly || r.action === "Signed in"),
  );

  return (
    <section className="rs-wrap" style={{ marginTop: 18 }}>
      <div className="rs-head">
        <h3>Sign-ins &amp; activity</h3>
        <div style={{ display: "flex", gap: 12, alignItems: "center" }}>
          {people.length > 1 && (
            <select
              value={who}
              onChange={(e) => setWho(e.target.value)}
              style={{ width: "auto" }}
            >
              <option value="">All logins</option>
              {people.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          )}
          <label
            style={{
              display: "flex",
              gap: 6,
              alignItems: "center",
              fontSize: 13,
            }}
          >
            <input
              type="checkbox"
              checked={signInsOnly}
              onChange={(e) => setSignInsOnly(e.target.checked)}
            />{" "}
            Sign-ins only
          </label>
        </div>
      </div>
      {q.isLoading ? (
        <p className="hint">Loading…</p>
      ) : q.isError ? (
        <p className="hint">
          Sign-in history needs migration 0316 in Supabase.
        </p>
      ) : shown.length === 0 ? (
        <p className="hint">No sign-ins or activity yet.</p>
      ) : (
        <table className="table table--compact">
          <thead>
            <tr>
              <th style={{ width: 150 }}>When</th>
              <th style={{ width: 220 }}>Login</th>
              <th style={{ width: 170 }}>Action</th>
              <th>Detail</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r, i) => (
              <tr key={`${r.at}-${r.user_id}-${i}`}>
                <td>{formatDateTime(r.at)}</td>
                <td>{r.email || r.full_name || "Login"}</td>
                <td>{r.action}</td>
                <td>
                  {r.action === "Signed in"
                    ? [
                        r.until && r.until !== r.at
                          ? `Active until ${sameDay(r.at, r.until) ? formatDateTime(r.until).slice(11) : formatDateTime(r.until)}`
                          : "",
                        device(r.detail),
                      ]
                        .filter(Boolean)
                        .join(", ")
                    : r.detail || ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="hint" style={{ marginBottom: 0 }}>
        A sign-in is each visit to the portal (signing in, or coming back after
        30 minutes away). Newest first, the last 300 entries. Your own "View
        portal as" visits are not counted.
      </p>
    </section>
  );
}
