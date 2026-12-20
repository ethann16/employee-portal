// Supabase Edge Function: sends queued phone notifications (web push).
// Deploy with "Verify JWT" turned OFF. It only ever sends what the database
// queued, so calling it from outside can't create or change a message.
import webpush from "npm:web-push@3.6.7";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

function serverKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") || "{}");
    return keys.default || Object.values(keys)[0] as string;
  } catch { return ""; }
}

const sb = createClient(Deno.env.get("SUPABASE_URL")!, serverKey(), { auth: { persistSession: false } });
const SUBJECT = "https://ethann16.github.io/employee-portal/";

// The VAPID key pair is created once, on first use, and kept in push_config.
async function vapid() {
  const { data, error } = await sb.from("push_config").select("public_key, private_key").eq("id", 1).maybeSingle();
  if (error) throw error;
  if (data?.public_key && data?.private_key) return data;
  const keys = webpush.generateVAPIDKeys();
  const { error: upErr } = await sb.from("push_config")
    .upsert({ id: 1, public_key: keys.publicKey, private_key: keys.privateKey, updated_at: new Date().toISOString() });
  if (upErr) throw upErr;
  return { public_key: keys.publicKey, private_key: keys.privateKey };
}

async function sendQueued() {
  const keys = await vapid();
  webpush.setVapidDetails(SUBJECT, keys.public_key, keys.private_key);

  // Claim unsent rows so two runs never send the same one.
  const { data: pending, error: pErr } = await sb.from("notification_queue")
    .select("id").is("sent_at", null).order("id").limit(50);
  if (pErr) throw pErr;
  if (!pending?.length) return { messages: 0, delivered: 0 };
  const { data: rows, error } = await sb.from("notification_queue")
    .update({ sent_at: new Date().toISOString(), result: "sending" })
    .in("id", pending.map((p) => p.id)).is("sent_at", null).select("*");
  if (error) throw error;
  if (!rows?.length) return { messages: 0, delivered: 0 };

  const { data: admins } = await sb.from("profiles").select("id").eq("role", "admin").eq("status", "active");
  const adminIds = (admins || []).map((a) => a.id);
  const userIds = [...new Set([...adminIds, ...rows.map((r) => r.target_user).filter(Boolean)])];
  const { data: subs } = userIds.length
    ? await sb.from("push_subscriptions").select("*").in("user_id", userIds)
    : { data: [] };

  let delivered = 0;
  const dead = new Set<string>();
  for (const r of rows) {
    const audience = r.target_user ? [r.target_user] : adminIds.filter((id) => id !== r.exclude_user);
    const targets = (subs || []).filter((s) => audience.includes(s.user_id) && !dead.has(s.id));
    const payload = JSON.stringify({ title: r.title, body: r.body, url: r.url, tag: r.tag });
    let ok = 0, fail = 0;
    await Promise.all(targets.map(async (s) => {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: "high" });
        ok++;
      } catch (e) {
        fail++;
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) dead.add(s.id);   // phone unsubscribed or app removed
        console.error("push failed", code, (e as Error).message);
      }
    }));
    delivered += ok;
    await sb.from("notification_queue").update({ result: `${ok} sent, ${fail} failed, ${targets.length} devices` }).eq("id", r.id);
  }
  if (dead.size) await sb.from("push_subscriptions").delete().in("id", [...dead]);
  return { messages: rows.length, delivered };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  try {
    if (new URL(req.url).searchParams.has("key")) return json({ publicKey: (await vapid()).public_key });
    return json(await sendQueued());
  } catch (e) {
    console.error(e);
    return json({ error: (e as Error).message }, 500);
  }
});
