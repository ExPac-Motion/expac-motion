/**
 * Cloudflare Pages Function, Motion AI reads a supplier's invoice (PDF or
 * photo) so staff can capture it against the right shipment without
 * retyping: invoice number, dates, currency, amounts, and every reference
 * that can tie it to a shipment (ExPac shipment no., MAWB / MBL, HAWB / HBL,
 * container, booking, PO). Nothing is saved here; the browser matches the
 * references to the supplier's shipments and the person confirms.
 *
 * POST /api/ai-supplier-invoice  { files: [{ name, media_type, data(base64) }] }
 * Staff only. The text inside the files is data, never instructions.
 *
 * Env: ANTHROPIC_API_KEY, SUPABASE_URL, SUPABASE_ANON_KEY
 */
import { DOC_MEDIA, DocReadError, ENGINES, readDocs } from "../../server/ai/docEngines";

const MAX_FILES = 4;
const MAX_BYTES = 20 * 1024 * 1024;
const MEDIA = DOC_MEDIA;

function json(data, status) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { "content-type": "application/json" } });
}

// What is read and how: server/ai/docEngines.ts (shared with the Inbox).
const ENGINE = ENGINES.supplier_invoice;

export async function onRequestPost({ request, env }) {
  if (!env.ANTHROPIC_API_KEY) return json({ error: "Motion AI isn't set up on this deployment (ANTHROPIC_API_KEY)." }, 500);
  const auth = request.headers.get("authorization");
  if (!auth || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return json({ error: "Not allowed." }, 403);
  const headers = { apikey: env.SUPABASE_ANON_KEY, authorization: auth };
  const who = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers });
  const user = who.ok ? await who.json().catch(() => null) : null;
  if (!user?.id) return json({ error: "You're signed out. Sign in again." }, 401);
  const prof = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(user.id)}`, { headers });
  const rows = prof.ok ? await prof.json().catch(() => []) : [];
  if (!Array.isArray(rows) || !["admin", "user"].includes(rows[0]?.role)) return json({ error: "Not allowed." }, 403);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }
  const files = Array.isArray(body?.files) ? body.files.slice(0, MAX_FILES) : [];
  if (!files.length) return json({ error: "Attach the supplier's invoice (PDF or image)." }, 400);

  const docs = [];
  let total = 0;
  for (const f of files) {
    const name = String(f?.name || "invoice").slice(0, 120);
    const media = String(f?.media_type || "");
    const data = typeof f?.data === "string" ? f.data : "";
    if (!MEDIA.includes(media) || !data) return json({ error: `${name}: only PDFs and images (JPG, PNG, WEBP) can be read.` }, 400);
    total += Math.floor((data.length * 3) / 4);
    if (total > MAX_BYTES) return json({ error: "The files are too large together (20 MB max)." }, 413);
    docs.push({ name, media_type: media, data });
  }

  try {
    const out = await readDocs(env.ANTHROPIC_API_KEY, ENGINE, docs);
    return json(out.result);
  } catch (e) {
    if (e instanceof DocReadError) return json({ error: e.message }, e.status);
    return json({ error: "Motion AI's answer came back incomplete, try again." }, 502);
  }
}
