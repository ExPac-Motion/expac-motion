/**
 * Cloudflare Pages Function, Motion Inbox PR 7 (migration 0301): Motion AI
 * reads the attachments of emails it sorted on arrival, so an approval card
 * is waiting when someone opens the email.
 *
 *   quote request / booking (or an update on a linked shipment)
 *       -> shipping documents: lead + quote, or the shipment's packing
 *   invoice from a Supplier/Creditor  -> supplier invoice capture
 *   rate sheet from an agent          -> air rate sheet import
 *
 * Called every minute by pg_cron (private.call_inbox_extract, x-cron-key =
 * CRON_SECRET) only when something is waiting. Each one: the stored .eml is
 * parsed, its PDFs and photos (not inline logos) go to the document engine
 * (server/ai/docEngines.ts), and the result is saved on inbox_extractions.
 * Nothing else changes: the person approves each card in the Inbox, where
 * the normal screens and their RLS apply.
 *
 * The Motion AI on/off switch and the monthly spend cap apply; each read's
 * cost is logged in ai_audit_log. The documents are data, never instructions.
 *
 * Env: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET
 */
import PostalMime from "postal-mime";
import { DOC_MEDIA, DOC_MODEL, DocReadError, ENGINES, readDocs } from "../../server/ai/docEngines";

const BATCH = 3;
const MAX_FILES = 4;
const MAX_BYTES = 20 * 1024 * 1024;
// Smaller images are logos and signature graphics, not documents.
const MIN_IMAGE_BYTES = 30 * 1024;
const MAX_ATTEMPTS = 3;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

function db(env) {
  const base = env.SUPABASE_URL;
  const headers = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
  };
  async function req(path, init: RequestInit = {}) {
    const r = await fetch(base + path, {
      ...init,
      headers: { ...headers, ...(typeof init.body === "string" ? { "content-type": "application/json" } : {}), ...(init.headers || {}) },
    });
    if (!r.ok) throw new Error(`${path.split("?")[0]}: ${r.status} ${await r.text()}`);
    return r;
  }
  return {
    req,
    async json(path, init: RequestInit = {}) {
      const t = await (await req(path, init)).text();
      return t ? JSON.parse(t) : null;
    },
    rpc(name, args = {}) {
      return this.json(`/rest/v1/rpc/${name}`, { method: "POST", body: JSON.stringify(args) });
    },
    patch(table, id, body) {
      return req(`/rest/v1/${table}?id=eq.${id}`, { method: "PATCH", headers: { prefer: "return=minimal" }, body: JSON.stringify(body) });
    },
  };
}

function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

function mediaOf(a): string | null {
  const t = String(a.mimeType || "").toLowerCase();
  const name = String(a.filename || "").toLowerCase();
  if (DOC_MEDIA.includes(t)) return t;
  if (t === "image/jpg") return "image/jpeg";
  if (/\.pdf$/.test(name)) return "application/pdf";
  if (/\.jpe?g$/.test(name)) return "image/jpeg";
  if (/\.png$/.test(name)) return "image/png";
  if (/\.webp$/.test(name)) return "image/webp";
  return null;
}

/** The email's readable attachments, PDFs first, at most MAX_FILES / MAX_BYTES. */
async function attachmentsOf(raw: Uint8Array) {
  const mail = await PostalMime.parse(raw, { attachmentEncoding: "arraybuffer" });
  const picked: { name: string; media_type: string; data: string; size: number }[] = [];
  const list = (mail.attachments || [])
    .map((a) => {
      const media = mediaOf(a);
      const bytes = a.content instanceof ArrayBuffer ? new Uint8Array(a.content) : new TextEncoder().encode(String(a.content || ""));
      return { a, media, bytes };
    })
    .filter((x) => x.media)
    .filter((x) => x.media === "application/pdf" || (x.a.disposition !== "inline" && !x.a.related && x.bytes.length >= MIN_IMAGE_BYTES))
    .sort((x, y) => (x.media === "application/pdf" ? 0 : 1) - (y.media === "application/pdf" ? 0 : 1));
  let total = 0;
  for (const x of list) {
    if (picked.length >= MAX_FILES || total + x.bytes.length > MAX_BYTES) break;
    total += x.bytes.length;
    picked.push({
      name: String(x.a.filename || (x.media === "application/pdf" ? "document.pdf" : "image")).slice(0, 120),
      media_type: x.media as string,
      data: toBase64(x.bytes),
      size: x.bytes.length,
    });
  }
  return picked;
}

function costOf(prices, model, u): number {
  const p = prices?.[model] || prices?.[DOC_MODEL];
  if (!p || !u) return 0;
  const cacheRead = u.cache_read_input_tokens ?? 0;
  const cacheWrite = u.cache_creation_input_tokens ?? 0;
  return ((u.input_tokens ?? 0) * p.in + cacheRead * p.in * 0.1 + cacheWrite * p.in * 1.25 + (u.output_tokens ?? 0) * p.out) / 1e6;
}

/** True when a read found nothing to act on. */
function empty(kind: string, r): string | null {
  if (kind === "rate_sheet" && !(r?.sheets?.length > 0)) return "No air rates found in the attachments.";
  if (kind === "supplier_invoice" && !r?.invoice_no && r?.total == null) return "No invoice found in the attachments.";
  if (kind === "shipping_docs" && !r?.buyer?.company && !r?.seller?.company && !(r?.packing?.length > 0) && r?.gross_kg == null)
    return "No shipping details found in the attachments.";
  return null;
}

export async function onRequestPost({ request, env }) {
  const key = request.headers.get("x-cron-key");
  if (!key || !env.CRON_SECRET || key !== env.CRON_SECRET) return json({ error: "Not allowed." }, 403);
  if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Supabase isn't configured." }, 500);
  if (!env.ANTHROPIC_API_KEY) return json({ error: "ANTHROPIC_API_KEY is not set." }, 500);
  const api = db(env);

  const settings = ((await api.json("/rest/v1/ai_settings?id=eq.1&select=enabled,monthly_budget_usd,model_prices")) || [])[0];
  if (!settings?.enabled) return json({ ok: true, paused: true });
  const cap = Number(settings.monthly_budget_usd || 0);
  const spend = Number((await api.rpc("ai_month_spend").catch(() => 0)) || 0);

  const claimed = (await api.rpc("inbox_extract_claim", { p_limit: BATCH })) || [];
  if (cap > 0 && spend >= cap) {
    for (const c of claimed) await api.patch("inbox_extractions", c.id, { status: "skipped", error: "Monthly AI spend cap reached (Settings > Motion AI).", finished_at: new Date().toISOString() });
    return json({ ok: true, skipped: claimed.length });
  }

  let done = 0;
  let failed = 0;
  await Promise.all(
    claimed.map(async (c) => {
      const finish = (patch) => api.patch("inbox_extractions", c.id, { finished_at: new Date().toISOString(), ...patch });
      const t0 = Date.now();
      try {
        const engine = ENGINES[c.kind];
        if (!engine) throw new Error("Unknown kind " + c.kind);
        if (!c.raw_path) {
          await finish({ status: "skipped", error: "The email's source isn't stored (too large)." });
          return;
        }
        const path = String(c.raw_path).split("/").map(encodeURIComponent).join("/");
        const raw = new Uint8Array(await (await api.req(`/storage/v1/object/inbox/${path}`)).arrayBuffer());
        const files = await attachmentsOf(raw);
        if (!files.length) {
          await finish({ status: "skipped", error: "No PDF or photo attachments to read." });
          return;
        }
        const out = await readDocs(
          env.ANTHROPIC_API_KEY,
          engine,
          files.map(({ name, media_type, data }) => ({ name, media_type, data })),
        );
        const cost = costOf(settings.model_prices, out.model, out.usage);
        await api
          .req("/rest/v1/ai_audit_log", {
            method: "POST",
            headers: { prefer: "return=minimal" },
            body: JSON.stringify({
              actor_type: "system",
              trigger_key: "inbox_extract",
              bot_key: "inbox",
              event: "model_call",
              model: out.model,
              input_tokens: (out.usage?.input_tokens ?? 0) + (out.usage?.cache_read_input_tokens ?? 0) + (out.usage?.cache_creation_input_tokens ?? 0),
              output_tokens: out.usage?.output_tokens ?? 0,
              cost_usd: cost,
              input: { extraction_id: c.id, message_id: c.message_id, kind: c.kind },
              duration_ms: Date.now() - t0,
              ok: true,
            }),
          })
          .catch(() => undefined);
        const files_meta = files.map((f) => ({ name: f.name, type: f.media_type, size: f.size }));
        const nothing = empty(c.kind, out.result);
        await finish({
          status: nothing ? "skipped" : "done",
          error: nothing,
          result: { ...(out.result as object), sources: files.map((f) => f.name) },
          files: files_meta,
          cost_usd: cost,
        });
        done++;
      } catch (e) {
        failed++;
        const msg = (e instanceof DocReadError || e instanceof Error ? e.message : String(e)).slice(0, 400);
        const retry = (c.attempts ?? 1) < MAX_ATTEMPTS && !(e instanceof DocReadError && e.status === 422);
        await api
          .patch("inbox_extractions", c.id, retry ? { status: "queued", error: msg } : { status: "failed", error: msg, finished_at: new Date().toISOString() })
          .catch(() => undefined);
      }
    }),
  );
  return json({ ok: true, claimed: claimed.length, done, failed });
}
