// Deployment mechanics: re-run safety, abort guard, rollback, rollback guard.
import { PGlite } from "@electric-sql/pglite";
import { pgcrypto } from "@electric-sql/pglite/contrib/pgcrypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repo = process.argv[2] ?? fileURLToPath(new URL("../../..", import.meta.url));
const read = (f) => readFileSync(f, "utf8");
const BASE = read(new URL("./baseline.sql", import.meta.url));
const M0255 = read(`${repo}/supabase/migrations/0255_partner_compliance.sql`);
const M0306 = read(`${repo}/supabase/migrations/0306_compliance_phase1.sql`);
const RB = read(`${repo}/supabase/rollback/0306_compliance_phase1_rollback.sql`);
let failed = 0;
const log = (ok, name, d = "") => { if (!ok) failed++; console.log(`${ok ? "PASS" : "FAIL"}  ${name}${d ? "  -> " + d : ""}`); };

async function fresh() {
  const db = await PGlite.create({ extensions: { pgcrypto } });
  await db.exec(BASE);
  await db.exec(M0255);
  await db.exec(`insert into auth.users values ('00000000-0000-0000-0000-00000000000a', 'a@x.test'), ('00000000-0000-0000-0000-00000000000b', 'p@x.test');
    insert into agents (id, company) values ('00000000-0000-0000-0000-0000000000a1', 'Agent');
    insert into profiles (id, role) values ('00000000-0000-0000-0000-00000000000a', 'admin');
    insert into profiles (id, role, partner_kind, partner_id) values ('00000000-0000-0000-0000-00000000000b', 'partner', 'agent', '00000000-0000-0000-0000-0000000000a1');
    insert into company_settings (id, legal_name) values (1, 'ExPac');`);
  return db;
}
const shape = async (db) => (await db.query(`
  select string_agg(table_name || '.' || column_name, ',' order by table_name, column_name) s
    from information_schema.columns where table_schema = 'public'
     and table_name in ('compliance_documents', 'partner_compliance_acceptances', 'company_settings')`)).rows[0].s;
const tables = async (db) => (await db.query(`select string_agg(tablename, ',' order by tablename) s from pg_tables where schemaname = 'public'`)).rows[0].s;
const as = async (db, uid) => { await db.exec("reset role"); await db.query("select set_config('request.jwt.claim.sub', $1, false)", [uid]); await db.exec("set role authenticated"); };

// 1. Re-running 0306 is safe.
{
  const db = await fresh();
  await db.exec(M0306);
  try { await db.exec(M0306); log(true, "0306 can be run twice without error"); }
  catch (e) { log(false, "0306 can be run twice without error", e.message); }
  const n = (await db.query("select count(*)::int n from compliance_categories")).rows[0].n;
  log(n === 11, "second run adds no duplicates", `${n} categories`);
}

// 2. Abort guard: an acceptance exists before 0306.
{
  const db = await fresh();
  await db.exec(`update compliance_documents set published_at = now() where kind = 'nda';`);
  const id = (await db.query("select id from compliance_documents where kind = 'nda'")).rows[0].id;
  await as(db, "00000000-0000-0000-0000-00000000000b");
  await db.query("select partner_accept_compliance($1, 'P', 'T', 'P')", [id]);
  await db.exec("reset role");
  const before = await tables(db);
  try { await db.exec(M0306); log(false, "0306 aborts when an acceptance exists", "it ran"); }
  catch (e) { log(e.message.includes("ABORT 0306"), "0306 aborts when an acceptance exists", e.message.slice(0, 90)); }
  await db.exec("rollback").catch(() => {});
  log((await tables(db)) === before, "aborted 0306 leaves nothing behind (one transaction)");
}

// 3. Rollback restores the pre-0306 structure and the old flow works again.
{
  const db = await fresh();
  const s0 = await shape(db), t0 = await tables(db);
  await db.exec(M0306);
  await db.exec(RB);
  log((await shape(db)) === s0, "rollback restores columns of the 3 changed tables");
  log((await tables(db)) === t0, "rollback removes every new table");
  const kinds = (await db.query("select string_agg(kind, ',' order by kind) s from compliance_documents")).rows[0].s;
  log(kinds === "agency_agreement,credit_application,nda,terms", "drafts still there after rollback", kinds);
  await db.exec(`update compliance_documents set published_at = now() where kind = 'nda';`);
  const id = (await db.query("select id from compliance_documents where kind = 'nda'")).rows[0].id;
  await as(db, "00000000-0000-0000-0000-00000000000b");
  try { await db.query("select partner_accept_compliance($1, 'P', 'T', 'P')", [id]); log(true, "old acceptance flow works after rollback"); }
  catch (e) { log(false, "old acceptance flow works after rollback", e.message); }
}

// 4. Rollback refuses once something is published.
{
  const db = await fresh();
  await db.exec(M0306);
  await as(db, "00000000-0000-0000-0000-00000000000a");
  await db.exec("update compliance_documents set published_at = now() where kind = 'terms'");
  await db.exec("reset role");
  try { await db.exec(RB); log(false, "rollback refuses after a publication", "it ran"); }
  catch (e) { log(e.message.includes("ABORT rollback"), "rollback refuses after a publication", e.message.slice(0, 80)); }
}

console.log(JSON.stringify({ failed }));
process.exit(failed ? 1 : 0);
