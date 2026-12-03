// Isolated Phase 1 test: baseline (stand-in for live) + 0255 + 0306, then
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
await db.exec(sql(`${repo}/supabase/migrations/0255_partner_compliance.sql`));
const before = await q("select kind, version, title, md5(body) h from compliance_documents order by kind");

await db.exec(sql(`${repo}/supabase/migrations/0306_compliance_phase1.sql`));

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

// ---------- 1. migration preserved drafts ----------
await ok("migration", "4 drafts preserved, text unchanged", async () => {
  const after = await q("select kind, version, title, md5(body) h from compliance_documents order by kind");
  return JSON.stringify(after) === JSON.stringify(before) ? `${after.length} drafts identical` : false;
});
await ok("migration", "draft references generated", async () => {
  const r = await q("select string_agg(reference, ', ' order by reference) r from compliance_documents");
  return r[0].r === "EXP-CFA-V001, EXP-FAA-V001, EXP-NDA-V001, EXP-TC-V001" ? r[0].r : false;
});
await ok("migration", "nothing published", async () => (await one("select count(*)::int n from compliance_documents where published_at is not null")).n === 0);
await ok("migration", "11 categories", async () => (await one("select count(*)::int n from compliance_categories")).n === 11);

// ---------- 2. publishing ----------
const ndaBody = `## 1. Parties
This Agreement is between {{ expac.legal_name }} (registration {{ expac.registration_number }}) and {{ supplier.legal_name }}, registration {{supplier.registration_number}}, {{ supplier.country }}, of {{ supplier.registered_address }}, VAT {{ supplier.vat_number }}.

## Execution
Signed by {{ representative.name }}, {{ representative.designation }} ({{ representative.email }}) on {{ acceptance.timestamp }}, reference {{ acceptance.reference }}. Agreement {{ agreement.reference }} version {{ agreement.version }}, published {{ agreement.publication_date }}, effective {{ agreement.effective_date }}.`;

await denied("immutability", "anon cannot read agreement versions", async () => { await as(null, "anon"); await q("select * from compliance_documents"); });
await ok("publish", "staff can save a draft", async () => {
  await as(STAFF);
  await q("update compliance_documents set body = $1 where id = $2", [ndaBody + " {{ supplier.bank }}", NDA1]);
});
await denied("publish", "staff (non-admin) cannot publish", async () => {
  await as(STAFF);
  await q("update compliance_documents set published_at = now() where id = $1", [NDA1]);
}, "Only an administrator");
await denied("publish", "unknown placeholder blocks publishing", async () => {
  await as(ADMIN);
  await q("update compliance_documents set published_at = now() where id = $1", [NDA1]);
}, "supplier.bank");
await denied("publish", "unmatched braces block publishing", async () => {
  await as(ADMIN);
  await q("update compliance_documents set body = $1 where id = $2", [ndaBody + " {{ oops", NDA1]);
  await q("update compliance_documents set published_at = now() where id = $1", [NDA1]);
}, "unmatched");
await denied("publish", "cannot insert an agreement as already published", async () => {
  await as(ADMIN);
  await q("insert into compliance_documents (kind, version, title, body, published_at) values ('terms', 9, 'x', 'x', now())");
}, "draft");
await ok("publish", "admin publishes NDA v1; server sets time and publisher", async () => {
  await as(ADMIN);
  await q("update compliance_documents set body = $1 where id = $2", [ndaBody, NDA1]);
  await q("update compliance_documents set published_at = '2000-01-01' where id = $1", [NDA1]);
  const d = await one("select published_at, published_by, reference from compliance_documents where id = $1", [NDA1]);
  return d.published_by === ADMIN && new Date(d.published_at).getFullYear() > 2000 ? `${d.reference} published, client time ignored` : false;
});
await ok("audit", "publication recorded in lifecycle and audit trail", async () => {
  const e = await one("select count(*)::int n from compliance_document_events where document_id = $1 and event = 'published'", [NDA1]);
  const a = await one("select count(*)::int n from compliance_audit_events where document_id = $1 and event = 'agreement_published'", [NDA1]);
  return e.n === 1 && a.n === 1;
});

// ---------- 3. published version immutability ----------
for (const [who, uid] of [["staff", STAFF], ["admin", ADMIN]]) {
  await denied("immutability", `${who} cannot edit published text`, async () => { await as(uid); await q("update compliance_documents set body = 'x' where id = $1", [NDA1]); }, "published");
  await denied("immutability", `${who} cannot change published title`, async () => { await as(uid); await q("update compliance_documents set title = 'x' where id = $1", [NDA1]); }, "published");
  await denied("immutability", `${who} cannot change applicability`, async () => { await as(uid); await q("update compliance_documents set required_for = '{agent}' where id = $1", [NDA1]); }, "published");
  await denied("immutability", `${who} cannot change mandatory setting`, async () => { await as(uid); await q("update compliance_documents set blocks_portal = false where id = $1", [NDA1]); }, "published");
  await denied("immutability", `${who} cannot revert to draft`, async () => { await as(uid); await q("update compliance_documents set published_at = null where id = $1", [NDA1]); }, "published");
  await denied("immutability", `${who} cannot delete published version`, async () => { await as(uid); await q("delete from compliance_documents where id = $1", [NDA1]); }, "never be deleted");
}
await denied("immutability", "database owner path also blocked (trigger)", async () => { await su(); await q("update compliance_documents set body = 'x' where id = $1", [NDA1]); }, "published");
await denied("immutability", "lifecycle events cannot be edited", async () => { await su(); await q("update compliance_document_events set reason = 'x'"); }, "permanent");

// ---------- 4. supplier without signing authority ----------
await ok("signing", "supplier can review before signing permission", async () => {
  await as(PA1b);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  return r.can_sign === false && r.body.includes("[Assigned on signing]") && r.body.includes("ExPac Test") ? "review returned, can_sign false" : false;
});
await denied("signing", "non-signatory cannot sign", async () => {
  await as(PA1b);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  await q("select partner_accept_agreement($1,$2,'Harbour Line Clerk','Clerk','Harbour Line Clerk',true,true,true,true)", [NDA1, r.review_token]);
}, "not authorised");
await ok("signing", "non-signatory can ask for help (task raised)", async () => {
  await as(PA1b);
  await q("select partner_request_signing_help($1, 'Please enable our director')", [NDA1]);
  await su();
  return (await one("select count(*)::int n from ops_tasks where title like 'Signing help:%'")).n === 1;
});
await denied("signatories", "staff (non-admin) cannot grant signing", async () => { await as(STAFF); await q("select staff_set_signatory($1, true, 'x')", [PA1]); }, "administrator");
await denied("signatories", "supplier cannot grant itself signing", async () => { await as(PA1); await q("select staff_set_signatory($1, true, 'x')", [PA1]); }, "administrator");
await denied("signatories", "supplier cannot insert a signing grant directly", async () => {
  await as(PA1); await q("insert into supplier_signatories (profile_id, partner_kind, partner_id) values ($1,'agent',$2)", [PA1, A1]);
}, "permission denied");
await ok("signatories", "admin grants signing (audited)", async () => {
  await as(ADMIN);
  await q("select staff_set_signatory($1, true, 'Director, per board resolution')", [PA1]);
  await q("select staff_set_signatory($1, true, 'Director')", [PC]);
  await su();
  return (await one("select count(*)::int n from compliance_audit_events where event = 'signing_granted'")).n === 2;
});

// ---------- 5. legal entity verification gate ----------
await denied("legal entity", "signing blocked while details not submitted", async () => {
  await as(PA1);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  await q("select partner_accept_agreement($1,$2,'Harbour Line Signer','Director','Harbour Line Signer',true,true,true,true)", [NDA1, r.review_token]);
}, "verified");
const entity = { legal_name: "Harbour Line Logistics (Shanghai) Co., Ltd", registration_number: "91420100MA4K", country: "China", registered_address: "1 Port Road\nShanghai", vat_number: "", vat_not_applicable: true };
await denied("legal entity", "incomplete details refused", async () => { await as(PA1); await q("select partner_submit_legal_entity($1)", [{ legal_name: "x" }]); }, "registration number");
await ok("legal entity", "supplier submits details: Pending Verification", async () => {
  await as(PA1);
  await q("select partner_submit_legal_entity($1)", [entity]);
  await su();
  return (await one("select status from supplier_legal_entities where partner_id = $1", [A1])).status === "pending_verification";
});
await denied("legal entity", "second submission refused while pending", async () => { await as(PA1); await q("select partner_submit_legal_entity($1)", [entity]); }, "waiting");
await denied("legal entity", "signing blocked while Pending Verification", async () => {
  await as(PA1);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  await q("select partner_accept_agreement($1,$2,'Harbour Line Signer','Director','Harbour Line Signer',true,true,true,true)", [NDA1, r.review_token]);
}, "verified");
const sub1 = async () => (await one("select s.id from supplier_legal_entity_submissions s join supplier_legal_entities e on e.id = s.entity_id where e.partner_id = $1 order by submitted_at desc limit 1", [A1])).id;
await denied("legal entity", "staff (non-admin) cannot verify", async () => { const s = await sub1(); await as(STAFF); await q("select staff_review_legal_entity($1, true, null)", [s]); }, "administrator");
await denied("legal entity", "supplier cannot write verified values directly", async () => { await as(PA1); await q("update supplier_legal_entities set status = 'verified'"); }, "permission denied");
await ok("legal entity", "admin approves: Verified", async () => {
  const s = await sub1();
  await as(ADMIN);
  await q("select staff_review_legal_entity($1, true, 'Checked against registration certificate')", [s]);
  await su();
  return (await one("select status from supplier_legal_entities where partner_id = $1", [A1])).status === "verified";
});

// ---------- 6. accept & sign ----------
let token;
await ok("signing", "review shows verified details and the approved declaration", async () => {
  await as(PA1);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  token = r.review_token;
  return r.missing.length === 0 && r.body.includes("Harbour Line \\(Shanghai\\)") === false && r.body.includes("Harbour Line (Shanghai)") && r.declaration.text.startsWith("I hereby confirm")
    ? "no missing fields" : JSON.stringify(r.missing);
});
const acc = (args) => q(`select partner_accept_agreement($1,$2,$3,$4,$5,$6,$7,$8,$9) r`, args);
for (const [name, args, msg] of [
  ["read confirmation false", [NDA1, token, "Harbour Line Signer", "Director", "Harbour Line Signer", true, false, true, true], "Confirm that"],
  ["authority confirmation false", [NDA1, token, "Harbour Line Signer", "Director", "Harbour Line Signer", true, true, false, true], "Confirm that"],
  ["e-signature consent false", [NDA1, token, "Harbour Line Signer", "Director", "Harbour Line Signer", true, true, true, false], "Confirm that"],
  ["email not confirmed", [NDA1, token, "Harbour Line Signer", "Director", "Harbour Line Signer", false, true, true, true], "email"],
  ["designation missing", [NDA1, token, "Harbour Line Signer", " ", "Harbour Line Signer", true, true, true, true], "designation"],
  ["signature does not match name", [NDA1, token, "Harbour Line Signer", "Director", "Someone Else", true, true, true, true], "signature"],
  ["forged review token", [NDA1, "0".repeat(64), "Harbour Line Signer", "Director", "Harbour Line Signer", true, true, true, true], "review it again"],
]) {
  await denied("api bypass", `accept refused: ${name}`, async () => { await as(PA1); args[1] = args[1] ?? token; await acc(args); }, msg);
}
await denied("api bypass", "direct insert of an acceptance refused", async () => {
  await as(PA1);
  await q("insert into partner_compliance_acceptances (document_id, partner_kind, partner_id, signer_name, signature) values ($1,'agent',$2,'x','x')", [NDA1, A1]);
}, "permission denied");
await denied("api bypass", "legacy accept function withdrawn", async () => { await as(PA1); await q("select partner_accept_compliance($1,'Harbour Line Signer','Director','Harbour Line Signer')", [NDA1]); }, "refresh");
await denied("api bypass", "anon cannot call accept", async () => { await as(null, "anon"); await acc([NDA1, token, "a", "b", "a", true, true, true, true]); }, "permission denied");
await denied("api bypass", "draft agreement cannot be signed", async () => {
  await as(PA1);
  await acc([CREDIT1, token, "Harbour Line Signer", "Director", "Harbour Line Signer", true, true, true, true]);
}, "not open");

let accRow;
await ok("signing", "valid acceptance: reference, UTC time, resolved text, hash", async () => {
  await as(PA1);
  const r = (await acc([NDA1, token, "Harbour Line Signer", "Director", "Harbour Line Signer", true, true, true, true]))[0].r;
  await su();
  accRow = await one("select * from partner_compliance_acceptances where id = $1", [r.id]);
  const yr = new Date().getUTCFullYear();
  const good = accRow.reference === `ACC-${yr}-000001` && accRow.rendered_body.includes("Harbour Line Signer, Director (signer@harbourline.test)")
    && accRow.rendered_body.includes(accRow.reference) && accRow.rendered_body.includes(" UTC") && !accRow.rendered_body.includes("[Assigned")
    && accRow.rendered_body.includes("VAT Not applicable") && accRow.rendered_body.includes("1 Port Road, Shanghai")
    && accRow.ip === "198.51.100.7" && accRow.snapshot.declaration.text.startsWith("I hereby confirm");
  return good ? `${accRow.reference}, ip ${accRow.ip} (${accRow.ip_source})` : false;
});
await ok("integrity", "hash recalculated independently (Node SHA-256 of snapshot::text)", async () => {
  const t = (await one("select snapshot::text t from partner_compliance_acceptances where id = $1", [accRow.id])).t;
  const h = createHash("sha256").update(t, "utf8").digest("hex");
  return h === accRow.snapshot_hash ? h.slice(0, 16) + "..." : false;
});
await ok("integrity", "compliance_verify reports a match", async () => { await as(PA1); return (await one("select compliance_verify($1) r", [accRow.id])).r.match === true; });
await denied("concurrency", "second acceptance of the same version refused", async () => {
  await as(PA1);
  const r = (await one("select partner_agreement_review($1) r", [NDA1])).r;
  await acc([NDA1, r.review_token, "Harbour Line Signer", "Director", "Harbour Line Signer", true, true, true, true]);
}, "already accepted");
await ok("concurrency", "unique index guarantees one acceptance per version/supplier/identity", async () =>
  (await one("select count(*)::int n from pg_indexes where indexname = 'partner_compliance_acceptances_once_key'")).n === 1);

// ---------- 7. executed record immutability ----------
for (const [who, uid] of [["supplier", PA1], ["staff", STAFF], ["admin", ADMIN]]) {
  await denied("immutability", `${who} cannot update an executed record`, async () => { await as(uid); await q("update partner_compliance_acceptances set signer_name = 'x' where id = $1", [accRow.id]); });
  await denied("immutability", `${who} cannot delete an executed record`, async () => { await as(uid); await q("delete from partner_compliance_acceptances where id = $1", [accRow.id]); });
}
await denied("immutability", "owner path: update blocked by trigger", async () => { await su(); await q("update partner_compliance_acceptances set snapshot_hash = repeat('a', 64)"); }, "permanent");
await denied("immutability", "owner path: delete blocked by trigger", async () => { await su(); await q("delete from partner_compliance_acceptances"); }, "permanent");
await denied("immutability", "owner path: truncate blocked by trigger", async () => { await su(); await q("truncate partner_compliance_acceptances cascade"); }, "permanent");
await denied("immutability", "audit trail cannot be deleted", async () => { await su(); await q("delete from compliance_audit_events"); }, "permanent");

// ---------- 8. cross-supplier isolation ----------
await ok("isolation", "supplier reads 0 acceptance rows by direct API (RLS), while rows exist", async () => {
  const total = (await one("select count(*)::int n from partner_compliance_acceptances")).n;
  await as(PB); const seenB = (await q("select * from partner_compliance_acceptances")).length;
  await as(PA1); const seenA = (await q("select * from partner_compliance_acceptances")).length;
  return total > 0 && seenB === 0 && seenA === 0 ? `${total} rows exist, suppliers see 0 (own records only via functions)` : false;
});
await denied("isolation", "other supplier cannot verify foreign acceptance", async () => { await as(PB); await q("select compliance_verify($1)", [accRow.id]); }, "not found");
await ok("isolation", "other supplier's vault has no foreign history", async () => { await as(PC); const r = (await one("select partner_compliance() r")).r; return r.history.length === 0 && r.entity.status === "not_submitted"; });
await denied("isolation", "supplier cannot read staff view", async () => { await as(PB); await q("select staff_partner_compliance('agent', $1)", [A1]); }, "Staff only");
await ok("isolation", "supplier reads 0 legal entity rows by direct API (RLS)", async () => {
  const total = (await one("select count(*)::int n from supplier_legal_entities")).n;
  await as(PA1); const seen = (await q("select * from supplier_legal_entities")).length;
  return total > 0 && seen === 0 ? `${total} rows exist, supplier sees 0` : false;
});
await ok("isolation", "supplier reads 0 audit rows by direct API (RLS)", async () => {
  const total = (await one("select count(*)::int n from compliance_audit_events")).n;
  await as(PA1); const seen = (await q("select * from compliance_audit_events")).length;
  return total > 0 && seen === 0 ? `${total} rows exist, supplier sees 0` : false;
});
await ok("isolation", "a transporter is not asked to sign an agent-only version", async () => {
  await as(ADMIN);
  await q("insert into compliance_documents (kind, version, title, body, required_for) values ('non_circumvention', 1, 'Non-Circumvention Agreement', 'Agents only {{ supplier.legal_name }}', '{agent}')");
  await q("update compliance_documents set published_at = now() where kind = 'non_circumvention'");
  await as(PB);
  const r = (await one("select partner_compliance() r")).r;
  return !r.documents.some((d) => d.kind === "non_circumvention") ? "NCA hidden from transporter" : false;
});
await denied("isolation", "transporter cannot review an agent-only version", async () => { const id = await docId("non_circumvention"); await as(PB); await q("select partner_agreement_review($1)", [id]); }, "not open");

// ---------- 9. mandatory gate ----------
await ok("gate", "shipments visible to supplier that accepted the NDA", async () => { await as(PA1); return (await one("select count(*)::int n from partner_job_ids()")).n === 1; });

// ---------- 10. outdated agreement ----------
let tokC;
await ok("outdated", "second supplier opens NDA v1 for review", async () => {
  await as(ADMIN);
  await q("select staff_correct_legal_entity('agent', $1, $2, 'Entered from certificate')", [C1, { ...entity, legal_name: "Second Agent Ltd", registration_number: "REG-2" }]);
  await as(PC);
  tokC = (await one("select partner_agreement_review($1) r", [NDA1])).r.review_token;
  return !!tokC;
});
await ok("outdated", "admin publishes NDA v2 (v1 superseded)", async () => {
  await as(ADMIN);
  await q("insert into compliance_documents (kind, version, title, body, blocks_portal) values ('nda', 2, 'Non-Disclosure Agreement', $1, true)", [ndaBody + "\n\nVersion two."]);
  await q("update compliance_documents set published_at = now() where kind = 'nda' and version = 2");
  await su();
  return (await one("select compliance_doc_status($1) s", [NDA1])).s === "superseded";
});
await denied("outdated", "signing the superseded v1 is refused", async () => {
  await as(PC);
  await acc([NDA1, tokC, "Second User", "Director", "Second User", true, true, true, true]);
}, "not open");
const NDA2 = await docId("nda", 2);
await denied("outdated", "company details changed after review: refused", async () => {
  await as(PC);
  const t = (await one("select partner_agreement_review($1) r", [NDA2])).r.review_token;
  await as(ADMIN);
  await q("select staff_correct_legal_entity('agent', $1, $2, 'Address typo')", [C1, { ...entity, legal_name: "Second Agent Ltd", registration_number: "REG-2", registered_address: "2 Port Road" }]);
  await as(PC);
  await acc([NDA2, t, "Second User", "Director", "Second User", true, true, true, true]);
}, "review it again");
await ok("gate", "after v2, the supplier that only signed v1 loses shipment access", async () => { await as(PA1); return (await one("select count(*)::int n from partner_job_ids()")).n === 0; });
await denied("publish", "an older version cannot be published after a newer one", async () => {
  await as(ADMIN);
  await q("insert into compliance_documents (kind, version, title, body) values ('terms', 2, 'T', 'Terms two')");
  await q("update compliance_documents set published_at = now() where kind = 'terms' and version = 2");
  await q("update compliance_documents set published_at = now() where kind = 'terms' and version = 1");
}, "not newer");
await denied("publish", "duplicate version number refused", async () => {
  await as(ADMIN);
  await q("insert into compliance_documents (kind, version, title, body) values ('nda', 1, 'N', 'x')");
}, "duplicate");

// ---------- 11. history kept, snapshot independent ----------
await ok("history", "v1 acceptance kept after v2; snapshot unchanged by profile edits", async () => {
  await su();
  await q("update agents set company = 'Renamed Trading' where id = $1", [A1]);
  await q("update company_settings set legal_name = 'Changed Name' where id = 1");
  const a = await one("select snapshot, snapshot_hash, rendered_body from partner_compliance_acceptances where id = $1", [accRow.id]);
  const h = createHash("sha256").update((await one("select snapshot::text t from partner_compliance_acceptances where id = $1", [accRow.id])).t).digest("hex");
  await q("update company_settings set legal_name = 'ExPac Test (Pty) Ltd' where id = 1");
  return a.snapshot.supplier.trading_name === "Harbour Line Trading" && a.rendered_body.includes("ExPac Test") && h === a.snapshot_hash ? "trading name, ExPac name and hash unchanged" : false;
});

// ---------- 12. credit decisions and admin events ----------
await ok("records", "credit form: decisions appended, signed record untouched", async () => {
  await as(ADMIN);
  await q("update compliance_documents set body = 'Credit terms for {{ supplier.legal_name }}' where id = $1", [CREDIT1]);
  await q("update compliance_documents set published_at = now() where id = $1", [CREDIT1]);
  await as(PA1);
  const t = (await one("select partner_agreement_review($1) r", [CREDIT1])).r.review_token;
  const r = (await q("select partner_accept_agreement($1,$2,'Harbour Line Signer','Director','Harbour Line Signer',true,true,true,true,$3) r", [CREDIT1, t, { credit_amount: "50000", credit_currency: "USD" }]))[0].r;
  const h0 = (await (async () => { await su(); return one("select snapshot_hash from partner_compliance_acceptances where id = $1", [r.id]); })()).snapshot_hash;
  await as(STAFF);
  await q("select staff_credit_decision($1, true, 50000, 'usd', '30 days', null)", [r.id]);
  await q("select staff_credit_decision($1, false, null, null, null, 'Reassessed')", [r.id]);
  await su();
  const n = (await one("select count(*)::int n from compliance_credit_decisions where acceptance_id = $1", [r.id])).n;
  const h1 = (await one("select snapshot_hash from partner_compliance_acceptances where id = $1", [r.id])).snapshot_hash;
  return n === 2 && h0 === h1 ? "2 decisions, record unchanged" : false;
});
await denied("records", "credit decision cannot be edited", async () => { await su(); await q("update compliance_credit_decisions set note = 'x'"); }, "permanent");
await ok("records", "staff can add a note", async () => { await as(STAFF); await q("select staff_acceptance_event($1, 'note', 'Called supplier')", [accRow.id]); });
await denied("records", "staff (non-admin) cannot revoke an acceptance", async () => { await as(STAFF); await q("select staff_acceptance_event($1, 'revocation', 'x')", [accRow.id]); }, "administrator");
await denied("records", "revocation needs a reason", async () => { await as(ADMIN); await q("select staff_acceptance_event($1, 'revocation', ' ')", [accRow.id]); }, "reason");

// ---------- 13. signatory revocation ----------
await ok("signatories", "revoking signing keeps executed agreements valid", async () => {
  await as(ADMIN);
  await q("select staff_set_signatory($1, false, 'Left the company')", [PA1]);
  await as(PA1);
  const v = (await one("select partner_compliance() r")).r;
  await su();
  const stillThere = (await one("select count(*)::int n from partner_compliance_acceptances where id = $1", [accRow.id])).n === 1;
  return v.can_sign === false && stillThere ? "can_sign false, acceptance kept" : false;
});
await denied("signatories", "revoked grant cannot be reinstated by editing", async () => { await su(); await q("update supplier_signatories set revoked_at = null"); }, "revoked");
await ok("signatories", "grant and revocation both audited", async () =>
  (await one("select count(*)::int n from compliance_audit_events where event in ('signing_granted','signing_revoked') and profile_id = $1", [PA1])).n === 2);

// ---------- 14. legal identity change ----------
await ok("legal entity", "supplier proposes change: verified values kept until approved", async () => {
  await as(PA1);
  await q("select partner_submit_legal_entity($1)", [{ ...entity, legal_name: "Harbour Line New Name Ltd" }]);
  await su();
  const e = await one("select status, legal_name from supplier_legal_entities where partner_id = $1", [A1]);
  return e.status === "changes_pending" && e.legal_name === entity.legal_name ? "Changes Pending Review, old name kept" : false;
});
await ok("legal entity", "admin approves identity change with fresh acceptance: old acceptance no longer counts", async () => {
  const s = await sub1();
  await as(ADMIN);
  await q("select staff_review_legal_entity($1, true, 'New certificate', true)", [s]);
  await su();
  const e = await one("select identity_version from supplier_legal_entities where partner_id = $1", [A1]);
  const t = (await one("select count(*)::int n from ops_tasks where title like 'Compliance review:%'")).n;
  const valid = (await one("select compliance_has_accepted($1, 'agent', $2) v", [NDA1, A1])).v;
  return e.identity_version === 2 && t >= 1 && valid === false ? "identity v2, review task raised" : false;
});
await denied("legal entity", "history cannot be edited", async () => { await su(); await q("update supplier_legal_entity_history set reason = 'x'"); }, "permanent");

// ---------- 15. retire / archive ----------
await denied("lifecycle", "staff (non-admin) cannot archive", async () => { await as(STAFF); await q("select compliance_withdraw_document($1, 'archived', 'x')", [NDA2]); }, "administrator");
await ok("lifecycle", "admin archives NDA v2: no longer the current mandatory agreement", async () => {
  await as(ADMIN);
  await q("select compliance_withdraw_document($1, 'archived', 'Replaced by new NDA framework')", [NDA2]);
  await su();
  const cur = (await one("select count(*)::int n from compliance_current() where kind = 'nda'")).n;
  const v1 = (await one("select count(*)::int n from compliance_current() where id = $1", [NDA1])).n;
  return cur === 0 && v1 === 0 ? "no current NDA; superseded v1 not revived" : false;
});
await denied("lifecycle", "archived version cannot be archived twice", async () => { await as(ADMIN); await q("select compliance_withdraw_document($1, 'archived', 'again')", [NDA2]); }, "Already");

// ---------- 16. categories and references ----------
await denied("categories", "published category code cannot change", async () => { await as(ADMIN); await q("update compliance_categories set ref_code = 'XX' where key = 'nda'"); }, "published");
await denied("categories", "categories cannot be deleted", async () => { await su(); await q("delete from compliance_categories where key = 'sla'"); }, "cannot be deleted");
await ok("categories", "admin adds a category without a migration", async () => {
  await as(ADMIN);
  await q("insert into compliance_categories (key, label, ref_code) values ('anti_bribery', 'Anti-Bribery Policy', 'ABP')");
});
await denied("categories", "staff (non-admin) cannot add a category", async () => { await as(STAFF); await q("insert into compliance_categories (key, label, ref_code) values ('x_cat', 'X', 'XC')"); });
await ok("references", "prefix change: drafts follow, published references frozen", async () => {
  await as(ADMIN);
  await q("select compliance_set_prefixes('MOT', 'SIG')");
  await su();
  const d = await one("select reference from compliance_documents where kind = 'terms' and version = 1");
  const p = await one("select reference from compliance_documents where id = $1", [NDA1]);
  await as(ADMIN);
  await q("select compliance_set_prefixes('EXP', 'ACC')");
  return d.reference === "MOT-TC-V001" && p.reference === "EXP-NDA-V001" ? `${d.reference} / ${p.reference}` : false;
});
await ok("references", "acceptance references sequential and unique", async () => {
  await su();
  const r = await q("select reference from partner_compliance_acceptances order by reference");
  return new Set(r.map((x) => x.reference)).size === r.length ? r.map((x) => x.reference).join(", ") : false;
});

// ---------- 17. supplier deletion ----------
await ok("retention", "deleting a supplier flags its legal entity; executed records stay", async () => {
  await su();
  await q("delete from agents where id = $1", [C1]);
  const e = await one("select partner_deleted_at from supplier_legal_entities where partner_id = $1", [C1]);
  return e.partner_deleted_at !== null;
});

await su();
const summary = { total: results.length, passed: results.length - failed, failed };
console.log(JSON.stringify(summary));
writeFileSync(new URL("./results.json", import.meta.url), JSON.stringify({ summary, results }, null, 1));
process.exit(failed ? 1 : 0);
