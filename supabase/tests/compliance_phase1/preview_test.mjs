// Isolated 0307 test (admin portal preview): baseline (stand-in for live) + 0255 + 0306, then
// the security and behaviour checks. Nothing touches the live database.
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";

const repo = process.argv[2] ?? fileURLToPath(new URL("../../..", import.meta.url));
const db = await PGlite.create({ extensions: { pgcrypto } });
const results = [];
let failed = 0;

const sql = (f) => readFileSync(f, "utf8");
const q = async (text, params = []) => (await db.query(text, params)).rows;
const one = async (text, params = []) => (await q(text, params))[0];

async function as(uid, role = "authenticated") {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid ?? ""]);
  if (role) await db.exec(`set role ${role}`);
}
async function su() {
  await db.exec("reset role");
  await db.query("select set_config('request.jwt.claim.sub', '', false)");
}
function log(ok, area, name, detail = "") {
  results.push({ ok, area, name, detail });
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  [${area}] ${name}${detail ? "  -> " + detail : ""}`);
}
async function ok(area, name, fn) {
  try {
    const r = await fn();
    if (r === false) log(false, area, name, "assertion false");
    else log(true, area, name, typeof r === "string" ? r : "");
  } catch (e) {
    log(false, area, name, "unexpected error: " + e.message);
  } finally {
    await su();
  }
}
async function denied(area, name, fn, expect) {
  try {
    await fn();
    log(false, area, name, "was allowed");
  } catch (e) {
    const m = e.message;
    if (expect && !m.toLowerCase().includes(expect.toLowerCase())) log(false, area, name, "wrong error: " + m);
    else log(true, area, name, "refused: " + m.slice(0, 110));
  } finally {
    await su();
  }
}

// ---------- setup ----------
await db.exec(sql(new URL("./baseline.sql", import.meta.url)));
await db.exec("alter table public.profiles add column if not exists preview_partner_kind text");
await db.exec(sql(`${repo}/supabase/migrations/0255_partner_compliance.sql`));
const before = await q("select kind, version, title, md5(body) h from compliance_documents order by kind");

await db.exec(sql(`${repo}/supabase/migrations/0306_compliance_phase1.sql`));
await db.exec(sql(`${repo}/supabase/migrations/0307_compliance_portal_preview.sql`));

const ADMIN = randomUUID(), STAFF = randomUUID(), PA1 = randomUUID(), PA1b = randomUUID(), PB = randomUUID(), PC = randomUUID();
const A1 = randomUUID(), B1 = randomUUID(), C1 = randomUUID();
await db.exec(`
  insert into company_settings (id, legal_name, reg_no, vat_no, tel, email, postal_address, registered_address, legal_email)
  values (1, 'ExPac Test (Pty) Ltd', '2010/000001/07', '4000000001', '+27 11 000 0000', 'info@example.test', 'PO Box 1, Johannesburg', '1 Test Road, Johannesburg', 'legal@example.test');
  insert into agents (id, company) values ('${A1}', 'Harbour Line Trading');
  insert into transporters (id, company) values ('${B1}', 'Road Co');
  insert into agents (id, company) values ('${C1}', 'Second Agent');
  insert into auth.users (id, email) values ('${ADMIN}', 'admin@example.test'), ('${STAFF}', 'staff@example.test'),
    ('${PA1}', 'signer@harbourline.test'), ('${PA1b}', 'clerk@harbourline.test'), ('${PB}', 'road@road.test'), ('${PC}', 'second@agent.test');
  insert into profiles (id, full_name, role, partner_kind, partner_id, email) values
    ('${ADMIN}', 'Admin', 'admin', null, null, 'admin@example.test'),
    ('${STAFF}', 'Staff', 'user', null, null, 'staff@example.test'),
    ('${PA1}', 'Harbour Line Signer', 'partner', 'agent', '${A1}', 'signer@harbourline.test'),
    ('${PA1b}', 'Harbour Line Clerk', 'partner', 'agent', '${A1}', 'clerk@harbourline.test'),
    ('${PB}', 'Road User', 'partner', 'transporter', '${B1}', 'road@road.test'),
    ('${PC}', 'Second User', 'partner', 'agent', '${C1}', 'second@agent.test');
  insert into quotes (id, agent_id) values ('11111111-1111-1111-1111-111111111111', '${A1}');
  insert into jobs (id, quote_id, reference) values ('22222222-2222-2222-2222-222222222222', '11111111-1111-1111-1111-111111111111', 'AIR000001');
`);
await db.query("select set_config('request.headers', $1, false)", [
  JSON.stringify({ "cf-connecting-ip": "198.51.100.7", "x-forwarded-for": "203.0.113.9, 198.51.100.7", "user-agent": "phase1-test" }),
]);
const docId = async (kind, version = 1) => (await one("select id from compliance_documents where kind = $1 and version = $2", [kind, version])).id;
const NDA1 = await docId("nda");
const CREDIT1 = await docId("credit_application");


// ---------- 0307: admin portal preview ----------
const preview = async (kind, id, until = "now() + interval '1 hour'") =>
  q(`update profiles set preview_partner_kind = $1, preview_partner_id = $2, preview_until = ${until} where id = $3`, [kind, id, ADMIN]);
const entities = async () => (await one("select count(*)::int n from supplier_legal_entities")).n;

await denied("preview", "admin not previewing gets no supplier page", async () => { await as(ADMIN); await q("select partner_compliance()"); }, "Only a supplier portal login");
await ok("preview", "admin previewing sees drafts, read-only", async () => {
  await su(); await preview("agent", A1);
  await as(ADMIN);
  const r = (await one("select partner_compliance() r")).r;
  const allDraft = r.documents.length > 0 && r.documents.every((d) => d.draft === true && d.accepted === false);
  return r.preview === true && r.can_sign === false && allDraft ? `${r.documents.length} drafts: ${r.documents.map((d) => d.reference).join(", ")}` : false;
});
await ok("preview", "preview writes nothing (no legal entity row created)", async () => {
  await su(); const n0 = await entities(); await preview("agent", A1);
  await as(ADMIN); await q("select partner_compliance()"); await q("select partner_agreement_review($1)", [NDA1]);
  await su(); return (await entities()) === n0 ? "0 rows written" : false;
});
await ok("preview", "draft renders as the supplier will see it, no review token", async () => {
  await su(); await preview("agent", A1);
  await as(ADMIN);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  return r.preview && r.draft && r.review_token === null && r.can_sign === false && typeof r.body === "string" && r.body.length > 0 && r.missing.includes("Verified company details")
    ? "rendered, token null, can_sign false" : false;
});
await denied("preview", "nothing can be signed in preview", async () => {
  await su(); await preview("agent", A1);
  await as(ADMIN);
  await q("select partner_accept_agreement($1,'x','Admin','Director','Admin',true,true,true,true)", [NDA1]);
});
await denied("preview", "company details cannot be submitted in preview", async () => {
  await su(); await preview("agent", A1);
  await as(ADMIN);
  await q(`select partner_submit_legal_entity('{"legal_name":"X Ltd","registration_number":"1","country":"China","registered_address":"1 Road","vat_not_applicable":true}'::jsonb)`);
}, "Only a supplier portal login");
await denied("preview", "expired preview gets no supplier page", async () => {
  await su(); await preview("agent", A1, "now() - interval '1 minute'");
  await as(ADMIN); await q("select partner_compliance()");
}, "Only a supplier portal login");
await denied("preview", "staff (non-admin) with preview columns set gets nothing", async () => {
  await su(); await q("update profiles set preview_partner_kind = 'agent', preview_partner_id = $1, preview_until = now() + interval '1 hour' where id = $2", [A1, STAFF]);
  await as(STAFF); await q("select partner_compliance()");
}, "Only a supplier portal login");
await ok("preview", "a supplier login never sees drafts", async () => {
  await as(PA1);
  const r = (await one("select partner_compliance() r")).r;
  return r.preview === false && r.documents.length === 0 ? "0 documents" : false;
});
await denied("preview", "a supplier cannot open a draft for review", async () => { await as(PA1); await q("select partner_agreement_review($1)", [NDA1]); }, "not open");
await ok("preview", "supplier login still creates its legal entity (unchanged)", async () => {
  await su(); const n0 = await entities();
  await as(PB); await q("select partner_compliance()");
  await su(); return (await entities()) === n0 + 1 ? "created" : false;
});
const ndaBody = `## 1. Parties
This Agreement is between {{ expac.legal_name }} (registration {{ expac.registration_number }}) and {{ supplier.legal_name }}, registration {{supplier.registration_number}}, {{ supplier.country }}, of {{ supplier.registered_address }}, VAT {{ supplier.vat_number }}.

## Execution
Signed by {{ representative.name }}, {{ representative.designation }} ({{ representative.email }}) on {{ acceptance.timestamp }}, reference {{ acceptance.reference }}. Agreement {{ agreement.reference }} version {{ agreement.version }}, published {{ agreement.publication_date }}, effective {{ agreement.effective_date }}.`;
await ok("preview", "after publishing, preview shows the published NDA once, not its draft", async () => {
  await as(ADMIN);
  await q("update compliance_documents set body = $1, required_for = '{agent,transporter,clearing_agent,destination_agent}' where id = $2", [ndaBody, NDA1]);
  await q("update compliance_documents set published_at = now() where id = $1", [NDA1]);
  await su(); await preview("agent", A1);
  await as(ADMIN);
  const r = (await one("select partner_compliance() r")).r;
  const nda = r.documents.filter((d) => d.kind === "nda");
  return nda.length === 1 && nda[0].draft === false && r.ok === false ? "published NDA listed once, gate closed" : false;
});
await ok("preview", "supplier sees the published NDA, can open its review with a token", async () => {
  await as(PA1);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  return r.preview === false && typeof r.review_token === "string" && r.review_token.length === 64 ? "token issued" : false;
});

const summary = { total: results.length, passed: results.length - failed, failed };
console.log(JSON.stringify(summary));
writeFileSync(new URL("./preview_results.json", import.meta.url), JSON.stringify({ summary, results }, null, 1));
process.exit(failed ? 1 : 0);
