// Motion Inbox PR 7 (0301): what Motion AI read from a conversation's
// attachments, as approval cards. Each card opens the normal screen with
// the reading filled in; nothing saves until the person approves there.
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import DocQuoteReview from "../../components/DocQuoteReview";
import { useToast } from "../../components/Toast";
import UploadSupplierInvoice from "../accounting/UploadSupplierInvoice";
import { AirImportModal } from "../partners/AirRates";
import { toPasteText, type AiRateSheet } from "../../lib/aiRateSheet";
import type { DocQuoteExtraction } from "../../lib/docQuote";
import type { SupplierInvoiceRead } from "../../lib/supplierInvoiceUpload";
import { supabase } from "../../lib/supabase";
import {
  useAgents,
  useCan,
  useInboxExtractions,
  useLinkInbox,
  useMarkInboxExtraction,
  usePartnerRateSheets,
  useSavePartnerRateSheet,
} from "../../lib/hooks";
import type { InboxExtraction, InboxMessage, PartnerKind } from "../../lib/types";
import { parseRaw, threadKeyOf } from "./shared";

const PARTNER_KINDS: PartnerKind[] = ["agent", "transporter", "clearing_agent", "destination_agent"];
const KIND_TITLE: Record<InboxExtraction["kind"], string> = {
  shipping_docs: "Shipping documents",
  supplier_invoice: "Supplier/Creditor invoice",
  rate_sheet: "Air rate sheet",
};
const n = (v: unknown) => (typeof v === "number" && isFinite(v) ? v.toLocaleString("en-GB", { maximumFractionDigits: 2 }) : null);
const join = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(", ");

/** The email's attachment as a File (for screens that save the PDF too). */
async function attachmentFile(x: InboxExtraction): Promise<File> {
  const path = x.message?.raw_path;
  if (!path) throw new Error("The email's source isn't stored, so its attachment can't be opened here.");
  const parsed = await parseRaw(path);
  const want = x.files[0]?.name;
  const a = parsed.attachments.find((p) => p.name === want) ?? parsed.attachments.find((p) => !p.inline);
  if (!a) throw new Error("The attachment wasn't found in the email.");
  const blob = await (await fetch(a.url)).blob();
  return new File([blob], a.name, { type: a.type || blob.type });
}

export function ExtractCards({ msg }: { msg: InboxMessage }) {
  const q = useInboxExtractions(msg.mailbox_id, msg.mailbox_id ? threadKeyOf(msg) : null);
  const rows = (q.data ?? []).filter((x) => x.status !== "skipped" && x.status !== "dismissed");
  if (!rows.length) return null;
  return (
    <section className="inbox-side-ai inbox-xcards">
      <h4>✦ From the attachments</h4>
      {rows.map((x) => (
        <ExtractCard key={x.id} x={x} />
      ))}
    </section>
  );
}

function ExtractCard({ x }: { x: InboxExtraction }) {
  const navigate = useNavigate();
  const can = useCan();
  const { toast, error } = useToast();
  const mark = useMarkInboxExtraction();
  const link = useLinkInbox();
  const [open, setOpen] = useState<null | "quote" | "invoice" | "rates">(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const r = (x.result ?? {}) as Record<string, unknown>;
  const files = x.files.map((f) => f.name).join(", ");
  const used = (note: string) => mark.mutate({ id: x.id, status: "used", note });

  if (x.status === "queued" || x.status === "working") {
    return <div className="inbox-xcard muted">Reading {KIND_TITLE[x.kind].toLowerCase()}…</div>;
  }
  if (x.status === "failed") {
    return (
      <div className="inbox-xcard muted" title={x.error ?? undefined}>
        Couldn't read the attachments{x.error ? `: ${x.error}` : ""}
      </div>
    );
  }
  if (x.status === "used") {
    return (
      <div className="inbox-xcard muted">
        ✓ {KIND_TITLE[x.kind]}: {x.used_note || "done"}
      </div>
    );
  }

  const warnings = Array.isArray(r.warnings) ? (r.warnings as string[]) : [];
  let lines: string[] = [];
  let actions: React.ReactNode = null;

  if (x.kind === "shipping_docs") {
    const d = r as unknown as DocQuoteExtraction;
    const types = (d.document_types ?? []).join(", ");
    lines = [
      types,
      [d.seller?.company && `From ${d.seller.company}`, d.buyer?.company && `to ${d.buyer.company}`].filter(Boolean).join(" "),
      join([d.origin, d.destination].filter(Boolean).join(" to "), d.incoterm),
      join(
        d.packages != null && `${n(d.packages)} pkgs`,
        d.gross_kg != null && `${n(d.gross_kg)} kg`,
        d.cbm != null && `${n(d.cbm)} cbm`,
        d.packing?.length ? `${d.packing.length} packing line${d.packing.length === 1 ? "" : "s"}` : null,
      ),
    ].filter(Boolean);
    const onShipment = !!(x.message?.quote_id || x.message?.job_id);
    actions = (
      <>
        {can("quotes") && can("leads") && (
          <button type="button" className="btn small" onClick={() => setOpen("quote")}>
            Create lead + quote
          </button>
        )}
        {can("quotes") && onShipment && (d.packing?.length ?? 0) > 0 && (
          <button
            type="button"
            className="btn outline small"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                let qid = x.message?.quote_id ?? null;
                if (!qid && x.message?.job_id) {
                  const j = await supabase.from("jobs").select("quote_id").eq("id", x.message.job_id).maybeSingle();
                  qid = (j.data as { quote_id?: string | null } | null)?.quote_id ?? null;
                }
                if (!qid) throw new Error("The linked shipment has no quotation to hold the packing.");
                navigate(`/quotes/${qid}?inboxPacking=${x.id}`);
              } catch (e) {
                error(e instanceof Error ? e.message : "Could not open the quotation");
              } finally {
                setBusy(false);
              }
            }}
          >
            Update shipment packing
          </button>
        )}
      </>
    );
  } else if (x.kind === "supplier_invoice") {
    const v = r as unknown as SupplierInvoiceRead;
    lines = [
      join(v.supplier_name, v.invoice_no && `invoice ${v.invoice_no}`),
      join(v.currency && v.total != null && `${v.currency} ${n(v.total)}`, v.invoice_date && `dated ${v.invoice_date.split("-").reverse().join("/")}`),
      (v.references ?? []).length ? `Refs: ${(v.references ?? []).slice(0, 4).join(", ")}` : "",
    ].filter(Boolean);
    actions = can("accounting") && (
      <button
        type="button"
        className="btn small"
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            setFile(await attachmentFile(x));
            setOpen("invoice");
          } catch (e) {
            error(e instanceof Error ? e.message : "Could not open the attachment");
          } finally {
            setBusy(false);
          }
        }}
      >
        {busy ? "Opening…" : "Capture invoice"}
      </button>
    );
  } else {
    const s = r as unknown as AiRateSheet;
    const routes = (s.sheets ?? []).map((sh) => `${sh.carrier} ${sh.routing}`);
    lines = [
      `${routes.length} airline route${routes.length === 1 ? "" : "s"}${s.currency ? ` in ${s.currency}` : ""}`,
      routes.slice(0, 4).join(", ") + (routes.length > 4 ? "…" : ""),
    ];
    actions = can("rates") && x.message?.supplier_id && (
      <button type="button" className="btn small" onClick={() => setOpen("rates")}>
        Load into rate sheets
      </button>
    );
  }

  return (
    <div className="inbox-xcard">
      <div className="inbox-xcard-head">
        <b>{KIND_TITLE[x.kind]}</b>
        <span className="inbox-xcard-files" title={files}>
          📎 {files}
        </span>
      </div>
      {lines.map((l, i) => (
        <div key={i} className="inbox-xcard-line">
          {l}
        </div>
      ))}
      {warnings.length > 0 && (
        <div className="inbox-xcard-warn" title={warnings.join("\n")}>
          ⚠ {warnings.length} thing{warnings.length === 1 ? "" : "s"} to check: {warnings[0]}
        </div>
      )}
      <div className="inbox-xcard-actions">
        {actions}
        <button
          type="button"
          className="btn ghost small"
          onClick={() => mark.mutate({ id: x.id, status: "dismissed" }, { onSuccess: () => toast("Card dismissed") })}
        >
          Dismiss
        </button>
      </div>

      {open === "quote" && (
        <DocQuoteReview
          extraction={r as unknown as DocQuoteExtraction}
          onClose={() => setOpen(null)}
          onCreated={(res) => {
            setOpen(null);
            used(`Quotation ${res.reference} for ${res.customer}`);
            link.mutate({ messageId: x.message_id, kind: "quote", id: res.quote_id });
            toast(`Quotation ${res.reference} created and linked to this conversation`);
          }}
        />
      )}
      {open === "invoice" && file && (
        <UploadSupplierInvoice
          kind={PARTNER_KINDS.includes(x.message?.supplier_kind as PartnerKind) ? (x.message?.supplier_kind as PartnerKind) : undefined}
          partnerId={PARTNER_KINDS.includes(x.message?.supplier_kind as PartnerKind) ? x.message?.supplier_id ?? undefined : undefined}
          jobId={x.message?.job_id ?? undefined}
          initialFile={file}
          initialRead={r as unknown as SupplierInvoiceRead}
          onSaved={(note) => used(note)}
          onClose={() => setOpen(null)}
        />
      )}
      {open === "rates" && x.message?.supplier_id && (
        <RateImport
          agentId={x.message.supplier_id}
          sheet={r as unknown as AiRateSheet}
          from={files}
          onClose={() => setOpen(null)}
          onDone={(count) => used(`${count} rate sheet${count === 1 ? "" : "s"} saved`)}
        />
      )}
    </div>
  );
}

/** The agent's air rate import, filled with what Motion AI read. */
function RateImport({
  agentId,
  sheet,
  from,
  onClose,
  onDone,
}: {
  agentId: string;
  sheet: AiRateSheet;
  from: string;
  onClose: () => void;
  onDone: (count: number) => void;
}) {
  const { toast, error } = useToast();
  const existing = usePartnerRateSheets("agent", agentId).data ?? [];
  const agent = (useAgents().data ?? []).find((a) => a.id === agentId);
  const save = useSavePartnerRateSheet();
  const mode = (agent?.modes ?? []).find((m) => m.startsWith("Air")) ?? "Air Freight (AIR)";
  return (
    <AirImportModal
      kind="agent"
      partnerId={agentId}
      mode={mode}
      existing={existing}
      initial={{ text: toPasteText(sheet), currency: sheet.currency?.trim().toUpperCase() || null, warnings: sheet.warnings ?? [], from }}
      onClose={onClose}
      onSave={async (items) => {
        try {
          for (const it of items) await save.mutateAsync(it);
          toast(`${items.length} rate sheet${items.length === 1 ? "" : "s"} saved for ${agent?.company ?? "the agent"}`);
          onDone(items.length);
          onClose();
        } catch (e) {
          error(e instanceof Error ? e.message : "Could not save");
        }
      }}
    />
  );
}
