/**
 * Cloudflare Pages Function, Motion AI reads an air rate sheet sent as a
 * screenshot, photo or PDF (CARRIER, ROUTE, GW/VOL, weight breaks, FRQ) so
 * it can be loaded with "Paste from Excel" instead of retyped.
 *
 * POST /api/ai-rate-sheet  { files: [{ name, media_type, data(base64) }] }
 *   -> { sheets: [{ carrier, routing, frequency, breaks[], bands[{ label, rates[] }] }],
 *        currency, warnings[], sources[] }
 * Nothing is saved here: the browser turns the result into the paste text,
 * the person checks the preview and saves (RLS applies).
 *
 * Signed-in staff and partner portal logins (partners load their own
 * rates). The text inside the files is data, never instructions.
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
const ENGINE = ENGINES.rate_sheet;

export async function onRequestPost({ request, env }) {
  if (!env.ANTHROPIC_API_KEY) return json({ error: "Motion AI isn't set up on this deployment (ANTHROPIC_API_KEY)." }, 500);
  const auth = request.headers.get("authorization");
  if (!auth || !env.SUPABASE_URL || !env.SUPABASE_ANON_KEY) return json({ error: "Not allowed." }, 403);
  // Staff (admin / user) and partner logins only; customers get 403.
  const headers = { apikey: env.SUPABASE_ANON_KEY, authorization: auth };
  const who = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, { headers });
  const user = who.ok ? await who.json().catch(() => null) : null;
  if (!user?.id) return json({ error: "You're signed out. Sign in again." }, 401);
  const prof = await fetch(`${env.SUPABASE_URL}/rest/v1/profiles?select=role&id=eq.${encodeURIComponent(user.id)}`, { headers });
  const rows = prof.ok ? await prof.json().catch(() => []) : [];
  if (!Array.isArray(rows) || !["admin", "user", "partner"].includes(rows[0]?.role)) return json({ error: "Not allowed." }, 403);

  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Body must be JSON." }, 400);
  }
  const files = Array.isArray(body?.files) ? body.files.slice(0, MAX_FILES) : [];
  if (!files.length) return json({ error: "Attach the rate sheet (PDF or image)." }, 400);

  const docs = [];
  const sources = [];
  let total = 0;
  for (const f of files) {
    const name = String(f?.name || "rates").slice(0, 120);
    const media = String(f?.media_type || "");
    const data = typeof f?.data === "string" ? f.data : "";
    if (!MEDIA.includes(media) || !data) return json({ error: `${name}: only PDFs and images (JPG, PNG, WEBP) can be read.` }, 400);
    total += Math.floor((data.length * 3) / 4);
    if (total > MAX_BYTES) return json({ error: "The files are too large together (20 MB max)." }, 413);
    docs.push({ name, media_type: media, data });
    sources.push(name);
  }

  try {
    const out = await readDocs(env.ANTHROPIC_API_KEY, ENGINE, docs);
    return json({ ...(out.result as object), sources });
  } catch (e) {
    if (e instanceof DocReadError) return json({ error: e.message }, e.status);
    return json({ error: "Motion AI's answer came back incomplete, try again." }, 502);
  }
}
