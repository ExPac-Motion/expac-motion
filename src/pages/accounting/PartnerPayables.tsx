// Shipment › Invoicing: the creditors side of the job. Each partner on the
// job (agent, transporter, clearing agent, destination agent) with what
// ExPac expects to pay them (their buy lines on the quote), the invoices
// they submitted on the partner portal (0251) and what is still outstanding.
import { useState } from "react";
import { Link } from "react-router-dom";
import { SupplierMailModal } from "./AccountingGrids";
import UploadSupplierInvoice from "./UploadSupplierInvoice";
import { useQuery } from "@tanstack/react-query";
import { supabase } from "../../lib/supabase";
import { lineBuyTotal, lineTotal } from "../../lib/calc";
import { codeSource, PARTNER_LABEL } from "../../lib/tariff";
import { INVOICE_STATUS_LABEL, type PartnerInvoiceStatus } from "../../lib/partnerInvoices";
import { money } from "../../lib/arDocuments";
import { useUpdateJob } from "../../lib/hooks";
import { useToast } from "../../components/Toast";
import type { Job, PartnerKind, Quote } from "../../lib/types";

interface JobPartnerInvoice {
  id: string;
  partner_kind: PartnerKind;
  partner_id: string;
  invoice_no: string;
  invoice_date: string;
  currency: string;
  total: number;
  status: PartnerInvoiceStatus;
  paid_amount: number | null;
}

const KIND_TABLE: Record<PartnerKind, string> = {
  agent: "agents",
  transporter: "transporters",
  clearing_agent: "clearing_agents",
  destination_agent: "destination_agents",
};
const KIND_PATH: Record<PartnerKind, string> = {
  agent: "/agents",
  transporter: "/transporters",
  clearing_agent: "/clearing-agents",
  destination_agent: "/destination-agents",
};

const fmtCurs = (m: Record<string, number>) =>
  Object.entries(m)
    .filter(([, v]) => Math.abs(v) > 0.004)
    .map(([c, v]) => money(c, v))
    .join(" + ") || "-";

export default function PartnerPayables({ job, quote }: { job: Job; quote: Quote | null }) {
  const partners = (
    [
      ["agent", quote?.agent_id],
      ["transporter", quote?.transporter_id],
      ["clearing_agent", quote?.clearing_agent_id],
      ["destination_agent", quote?.destination_agent_id],
    ] as [PartnerKind, string | null | undefined][]
  ).filter(([, id]) => !!id) as [PartnerKind, string][];

  const [asking, setAsking] = useState<{ k: PartnerKind; id: string; name: string } | null>(null);
  const [uploading, setUploading] = useState<{ k?: PartnerKind; id?: string } | null>(null);
  // Suppliers whose charges are in another supplier's invoice (e.g. a full
  // service DDP agent), so no invoice is expected from them (0302).
  const updateJob = useUpdateJob();
  const { error: toastError } = useToast();
  const [noInv, setNoInv] = useState<string[]>(job.supplier_no_invoice ?? []);
  const toggleNoInv = (key: string) => {
    const before = noInv;
    const next = before.includes(key) ? before.filter((x) => x !== key) : [...before, key];
    setNoInv(next);
    updateJob.mutate(
      { id: job.id, patch: { supplier_no_invoice: next } },
      {
        onError: (e) => {
          setNoInv(before);
          toastError(e instanceof Error && /supplier_no_invoice/.test(e.message) ? "Run migration 0302 first." : "Could not save");
        },
      },
    );
  };
  const emailsQ = useQuery({
    queryKey: ["job_supplier_emails", partners.map((p) => p.join(":")).join(",")],
    enabled: partners.length > 0,
    queryFn: async () => {
      const out: Record<string, string> = {};
      await Promise.all(
        partners.map(async ([k, id]) => {
          const { data } = await supabase.from(KIND_TABLE[k]).select("email").eq("id", id).maybeSingle();
          out[`${k}:${id}`] = (data as { email?: string } | null)?.email ?? "";
        }),
      );
      return out;
    },
  });
  const namesQ = useQuery({
    queryKey: ["job_partner_names", partners.map((p) => p.join(":")).join(",")],
    enabled: partners.length > 0,
    queryFn: async () => {
      const out: Record<string, string> = {};
      await Promise.all(
        partners.map(async ([k, id]) => {
          const { data } = await supabase.from(KIND_TABLE[k]).select("company").eq("id", id).maybeSingle();
          out[`${k}:${id}`] = (data as { company?: string } | null)?.company ?? PARTNER_LABEL[k];
        }),
      );
      return out;
    },
  });

  const invQ = useQuery({
    queryKey: ["job_partner_invoices", job.id],
    retry: false,
    queryFn: async () => {
      const { data, error } = await supabase
        .from("partner_invoices")
        .select("id, partner_kind, partner_id, invoice_no, invoice_date, currency, total, status, paid_amount")
        .eq("job_id", job.id)
        .order("invoice_date");
      if (error) throw new Error(error.message);
      return (data ?? []) as JobPartnerInvoice[];
    },
  });

  // Expected per partner: the buy lines that partner prices, in their currency.
  const expected = (kind: PartnerKind) => {
    const m: Record<string, number> = {};
    for (const l of quote?.quote_lines ?? []) {
      if (codeSource(l.code, l.category) !== kind || lineTotal(l) === 0) continue;
      const v = lineBuyTotal(l);
      if (!v) continue;
      m[l.cur] = (m[l.cur] ?? 0) + v;
    }
    return m;
  };

  const invoices = invQ.data ?? [];
  // Partners who invoiced but aren't on the quote (e.g. clearing agent from the customs file).
  const extra = invoices
    .filter((i) => !partners.some(([k, id]) => k === i.partner_kind && id === i.partner_id))
    .map((i) => [i.partner_kind, i.partner_id] as [PartnerKind, string])
    .filter((p, idx, all) => all.findIndex((x) => x[0] === p[0] && x[1] === p[1]) === idx);
  const rows = [...partners, ...extra];

  return (
    <div className="inv-payables">
      <div className="si-head">
        <h4 style={{ margin: 0 }}>Supplier invoices (creditors)</h4>
        <button type="button" className="btn small outline" onClick={() => setUploading({})}>
          Upload supplier invoice
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="hint">No suppliers on this shipment's quote.</p>
      ) : (
        <table className="charge-table inv-list">
          <thead>
            <tr>
              <th>Supplier</th>
              <th>Expected (buy)</th>
              <th>Invoices</th>
              <th>Invoiced</th>
              <th>Paid</th>
              <th>Outstanding</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(([k, id]) => {
              const mine = invoices.filter((i) => i.partner_kind === k && i.partner_id === id);
              const inv: Record<string, number> = {};
              const paid: Record<string, number> = {};
              const open: Record<string, number> = {};
              for (const i of mine) {
                inv[i.currency] = (inv[i.currency] ?? 0) + Number(i.total);
                const p = i.status === "paid" ? Number(i.paid_amount ?? i.total) : 0;
                paid[i.currency] = (paid[i.currency] ?? 0) + p;
                open[i.currency] = (open[i.currency] ?? 0) + (Number(i.total) - p);
              }
              const name = namesQ.data?.[`${k}:${id}`] ?? PARTNER_LABEL[k];
              const owed = Object.values(open).some((v) => v > 0.004);
              const key = `${k}:${id}`;
              const notNeeded = mine.length === 0 && noInv.includes(key);
              return (
                <tr key={`${k}:${id}`}>
                  <td>
                    <Link to={`${KIND_PATH[k]}/${id}?tab=invoices`}>{name}</Link>
                    <div className="hint">{PARTNER_LABEL[k]}</div>
                  </td>
                  <td>{fmtCurs(expected(k))}</td>
                  <td>
                    {notNeeded ? (
                      <>
                        <span className="inv-status" title="Included in another supplier's invoice, e.g. the full service (DDP) agent">
                          No invoice required
                        </span>{" "}
                        <button
                          type="button"
                          className="btn small ghost"
                          disabled={updateJob.isPending}
                          title="Expect an invoice from this supplier again"
                          onClick={() => toggleNoInv(key)}
                        >
                          Undo
                        </button>
                      </>
                    ) : mine.length === 0 ? (
                      <>
                        <span className="inv-status is-draft">Awaiting invoice</span>{" "}
                        <button
                          type="button"
                          className="btn small outline"
                          title="Email the supplier asking for their invoice"
                          onClick={() => setAsking({ k, id, name })}
                        >
                          Ask for invoice
                        </button>{" "}
                        <button
                          type="button"
                          className="btn small"
                          title="Upload the invoice the supplier emailed; Motion AI reads it"
                          onClick={() => setUploading({ k, id })}
                        >
                          Upload invoice
                        </button>{" "}
                        <button
                          type="button"
                          className="btn small outline"
                          disabled={updateJob.isPending}
                          title="Included in another supplier's invoice, e.g. the full service (DDP) agent"
                          onClick={() => toggleNoInv(key)}
                        >
                          No invoice required
                        </button>
                      </>
                    ) : (
                      <>
                        {mine.map((i) => (
                          <div key={i.id}>
                            {i.invoice_no} <span className={`pi-status is-${i.status}`}>{INVOICE_STATUS_LABEL[i.status]}</span>
                          </div>
                        ))}
                        <button
                          type="button"
                          className="btn small outline"
                          style={{ marginTop: 4 }}
                          title="This supplier sent another invoice for this shipment"
                          onClick={() => setUploading({ k, id })}
                        >
                          + Add invoice
                        </button>
                      </>
                    )}
                  </td>
                  <td>{fmtCurs(inv)}</td>
                  <td>{fmtCurs(paid)}</td>
                  <td>{owed ? <b>{fmtCurs(open)}</b> : mine.length ? "Settled" : notNeeded ? "Not invoiced" : "-"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {invQ.error && <p className="hint">Supplier invoices need migration 0251.</p>}
      {uploading && (
        <UploadSupplierInvoice kind={uploading.k} partnerId={uploading.id} jobId={job.id} onClose={() => setUploading(null)} />
      )}
      {asking && (
        <SupplierMailModal
          to={emailsQ.data?.[`${asking.k}:${asking.id}`] ?? ""}
          supplier={asking.name}
          jobId={job.id}
          jobRef={job.reference}
          onClose={() => setAsking(null)}
        />
      )}
    </div>
  );
}
