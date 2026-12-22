/**
 * Cloudflare Pages Function, the Motion emails to the team (0331), built by
 * src/lib/notifyMail and sent from notifications@send.expac.co.za.
 *
 *   ?kind=daily    weekdays 07:00 SA: one "Your Motion day" mail per person
 *                  who wants it (notify_daily_people), staff or BDR version.
 *   ?kind=instant  High / Urgent notifications that are due an email
 *                  (notify_email_claim marks them emailed). Only called when
 *                  something is waiting.
 *
 * pg_cron calls it (private.call_job, x-cron-key).
 * Env: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, CRON_SECRET, RESEND_API_KEY
 *
 * Not part of the Vite / tsc build; Cloudflare builds functions/ on its own.
 */
import { buildDailyMail, buildInstantMail, loadDailyMail } from "../../src/lib/notifyMail";

const SITE = "https://expac-motion.co.za";

function json(data, status) {
  return new Response(JSON.stringify(data), { status: status || 200, headers: { "content-type": "application/json" } });
}

function rest(env) {
  const base = env.SUPABASE_URL + "/rest/v1/";
  const headers = {
    apikey: env.SUPABASE_SERVICE_ROLE_KEY,
    authorization: "Bearer " + env.SUPABASE_SERVICE_ROLE_KEY,
    "content-type": "application/json",
  };
  const read = async (name, r) => {
    if (!r.ok) throw new Error(name + " " + r.status + " " + (await r.text()).slice(0, 200));
    return r.json();
  };
  return {
    get: async (path) => read(path.split("?")[0], await fetch(base + path, { headers })),
    rpc: async (name) => read(name, await fetch(base + "rpc/" + name, { method: "POST", headers, body: "{}" })),
  };
}

async function send(env, to, mail, key) {
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: "Bearer " + env.RESEND_API_KEY,
      "content-type": "application/json",
      // The same mail asked for twice goes out once.
      "Idempotency-Key": key,
    },
    body: JSON.stringify({
      from: "ExPac Motion <notifications@send.expac.co.za>",
      reply_to: "support@expac.co.za",
      to: [to],
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    }),
  });
  if (!r.ok) throw new Error("Resend " + r.status + " " + (await r.text()).slice(0, 200));
}

export async function onRequestPost({ request, env }) {
  const key = request.headers.get("x-cron-key");
  if (!key || !env.CRON_SECRET || key !== env.CRON_SECRET) return json({ error: "Not allowed." }, 403);
  if (!env.RESEND_API_KEY || !env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) return json({ error: "Mail is not configured." }, 500);

  const db = rest(env);
  const kind = new URL(request.url).searchParams.get("kind");
  const failed = [];
  let sent = 0;
  try {
    if (kind === "daily") {
      const today = new Date(Date.now() + 2 * 3600000).toISOString().slice(0, 10); // SA, UTC+2
      for (const p of await db.rpc("notify_daily_people")) {
        try {
          const data = await loadDailyMail(db.get, p, today);
          if (!data) continue;
          await send(env, p.email, buildDailyMail(data, SITE), "motion-day-" + p.user_id + "-" + today);
          sent += 1;
        } catch (e) {
          failed.push({ user: p.user_id, error: e instanceof Error ? e.message : String(e) });
        }
      }
    } else if (kind === "instant") {
      const people = new Map();
      for (const r of await db.rpc("notify_email_claim")) {
        if (!people.has(r.user_id)) people.set(r.user_id, []);
        people.get(r.user_id).push(r);
      }
      for (const [id, rows] of people) {
        if (!rows[0].email) continue;
        try {
          await send(env, rows[0].email, buildInstantMail(rows[0].first_name, rows, SITE), "motion-now-" + rows[0].id);
          sent += 1;
        } catch (e) {
          failed.push({ user: id, error: e instanceof Error ? e.message : String(e) });
        }
      }
    } else {
      return json({ error: "Unknown kind." }, 400);
    }
  } catch (e) {
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
  // A failure shows in System health (it reads the status of each call).
  return json({ sent, failed }, failed.length ? 502 : 200);
}
