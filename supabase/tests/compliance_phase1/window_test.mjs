// Isolated 0308 test (3-day signing window): baseline (stand-in for live) + 0255 + 0306 + 0307 + 0308.
// Nothing touches the live database.
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const repo = process.argv[2] ?? fileURLToPath(new URL("../../..", import.meta.url));
const db = await PGlite.create({ extensions: { pgcrypto } });
const results = [];
let failed = 0;

const sql = (f) => readFileSync(f, "utf8");
const q = async (text, params = []) => (await db.query(text, params)).rows;
const one = async (text, params = []) => (await q(text, params))[0];
async function as(uid) {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
  await db.exec("set role authenticated");
}
async function su() {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', '', false)");
}
function log(okv, name, detail = "") {
  results.push({ ok: okv, area: "window", name, detail });
  if (!okv) failed++;
  console.log(`${okv ? "PASS" : "FAIL"}  [window] ${name}${detail ? "  -> " + detail : ""}`);
}
async function ok(name, fn) {
  try {
    const r = await fn();
    if (r === false) log(false, name, "assertion false");
    else log(true, name, typeof r === "string" ? r : "");
  } catch (e) {
    log(false, name, "unexpected error: " + e.message);
  } finally {
    await su();
  }
}
async function denied(name, fn, expect) {
  try {
    await fn();
    log(false, name, "was allowed");
  } catch (e) {
    if (expect && !e.message.toLowerCase().includes(expect)) log(false, name, "wrong error: " + e.message);
    else log(true, name, "refused: " + e.message.slice(0, 100));
  } finally {
    await su();
  }
}

// ---------- setup ----------
await db.exec(sql(new URL("./baseline.sql", import.meta.url)));
await db.exec("alter table public.profiles add column if not exists preview_partner_kind text; alter table public.profiles add column if not exists created_at timestamptz not null default now()");
for (const m of ["0255_partner_compliance", "0306_compliance_phase1", "0307_compliance_portal_preview", "0308_compliance_signing_window"])
  await db.exec(sql(`${repo}/supabase/migrations/${m}.sql`));

const ADMIN = randomUUID(), PA = randomUUID(), PN = randomUUID(), PB = randomUUID();
const A1 = randomUUID(), A2 = randomUUID(), B1 = randomUUID();
const JOB = "22222222-2222-2222-2222-222222222222";
await db.exec(`
  insert into company_settings (id, legal_name, reg_no, registered_address, legal_email, email)
  values (1, 'ExPac Test (Pty) Ltd', '2010/000001/07', '1 Test Road', 'legal@example.test', 'info@example.test');
  insert into agents (id, company) values ('${A1}', 'Harbour Line Trading'), ('${A2}', 'New Agent Co');
  insert into transporters (id, company) values ('${B1}', 'Road Co');
  insert into auth.users (id, email) values ('${ADMIN}', 'admin@example.test'), ('${PA}', 'old@harbourline.test'),
    ('${PN}', 'new@newagent.test'), ('${PB}', 'road@road.test');
  insert into profiles (id, full_name, role, partner_kind, partner_id, email, created_at) values
    ('${ADMIN}', 'Admin', 'admin', null, null, 'admin@example.test', now() - interval '1 year'),
    ('${PA}', 'Old Agent', 'partner', 'agent', '${A1}', 'old@harbourline.test', now() - interval '1 year'),
    ('${PN}', 'New Agent', 'partner', 'agent', '${A2}', 'new@newagent.test', now() - interval '1 day'),
    ('${PB}', 'Road', 'partner', 'transporter', '${B1}', 'road@road.test', now() - interval '1 year');
  insert into quotes (id, agent_id) values ('11111111-1111-1111-1111-111111111111', '${A1}');
  insert into jobs (id, quote_id, reference) values ('${JOB}', '11111111-1111-1111-1111-111111111111', 'AIR000001');
`);
const NDA = (await one("select id from compliance_documents where kind = 'nda' and version = 1")).id;
// Publish the NDA (blocking) for agents only, as an admin would.
await as(ADMIN);
await q("update compliance_documents set required_for = '{agent}', blocks_portal = true where id = $1", [NDA]);
await q("update compliance_documents set published_at = now() where id = $1", [NDA]);
await su();
// Move the published date back (published rows are frozen, so bypass the guard in the test only).
const publishedDaysAgo = async (days) => {
  await db.exec("alter table public.compliance_documents disable trigger user");
  await q(`update compliance_documents set published_at = now() - make_interval(days => $1) where id = $2`, [days, NDA]);
  await db.exec("alter table public.compliance_documents enable trigger user");
};
const comp = async (uid) => { await as(uid); return (await one("select partner_compliance() r")).r; };
const jobs = async (uid) => { await as(uid); return (await q("select * from partner_job_ids()")).length; };
const days = (iso, from) => Math.round((new Date(iso) - from) / 864e5 * 10) / 10;

// ---------- checks ----------
await ok("just published: existing supplier keeps full access, sign-by is 3 days after publishing", async () => {
  const r = await comp(PA); const n = await jobs(PA); await su();
  const pub = new Date((await one("select published_at from compliance_documents where id = $1", [NDA])).published_at);
  const nda = r.documents.find((d) => d.kind === "nda");
  return r.ok === true && n === 1 && days(r.sign_by, pub) === 3 && nda.sign_by === r.sign_by
    ? `ok, 1 job, sign_by +3d` : false;
});
await ok("2 days after publishing: still open", async () => {
  await su(); await publishedDaysAgo(2);
  const r = await comp(PA); return r.ok === true && (await jobs(PA)) === 1 ? "open" : false;
});
await ok("4 days after publishing, unsigned: locked (no shipments), sign-by in the past", async () => {
  await su(); await publishedDaysAgo(4);
  const r = await comp(PA); const n = await jobs(PA); await su();
  return r.ok === false && n === 0 && new Date(r.sign_by) < new Date() ? "locked, 0 jobs" : false;
});
await ok("supplier whose login was created 1 day ago: 3 days from their login, still open", async () => {
  const r = await comp(PN); await su(); const since = new Date((await one("select created_at from profiles where id = $1", [PN])).created_at);
  return r.ok === true && days(r.sign_by, since) === 3 ? "open, sign_by = login + 3d" : false;
});
await ok("supplier type the NDA isn't required for: unaffected, no sign-by", async () => {
  const r = await comp(PB); return r.ok === true && r.sign_by === null ? "open, nothing due" : false;
});
await ok("broker gate follows the same rule (locked agent gets no broker id)", async () => {
  await as(PA); const r = await one("select broker_agent_id() b"); return r.b === null ? "null" : false;
});
await ok("admin preview of the locked supplier shows the lock; of the new supplier shows open", async () => {
  await su();
  await q("update profiles set preview_partner_kind = 'agent', preview_partner_id = $1, preview_until = now() + interval '1 hour' where id = $2", [A1, ADMIN]);
  const locked = await comp(ADMIN);
  await su();
  await q("update profiles set preview_partner_id = $1 where id = $2", [A2, ADMIN]);
  const open = await comp(ADMIN);
  return locked.preview && locked.ok === false && open.preview && open.ok === true ? "matches supplier view" : false;
});
for (const f of ["compliance_partner_since('agent', null)", "compliance_sign_by(now(), 'agent', null)", "compliance_locked('agent', null)"])
  await denied(`helper not callable by logins: ${f.split("(")[0]}`, async () => { await as(PA); await q(`select ${f}`); }, "permission denied");
await denied("anon cannot call partner_compliance", async () => { await db.exec("reset role"); await db.exec("set role anon"); await q("select partner_compliance()"); }, "permission denied");

const summary = { total: results.length, passed: results.length - failed, failed };
console.log(JSON.stringify(summary));
writeFileSync(new URL("./window_results.json", import.meta.url), JSON.stringify({ summary, results }, null, 1));
process.exit(failed ? 1 : 0);
