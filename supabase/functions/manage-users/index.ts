// Supabase Edge Function: lets the administrator create username + password
// accounts (Bookkeeper, POs, ...) and reset their passwords.
// Deploy with "Verify JWT" turned OFF; it checks the caller itself.
import { createClient } from "npm:@supabase/supabase-js@2";

const LOGIN_DOMAIN = "users.imes.invalid";   // usernames sign in as <username>@this; ".invalid" never receives mail

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, authorization, apikey, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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

const sb = createClient(Deno.env.get("SUPABASE_URL")!, serverKey(), { auth: { persistSession: false, autoRefreshToken: false } });
const USERNAME = /^[a-z0-9][a-z0-9._-]{2,29}$/;

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);
  try {
    // Who is asking? Must be a signed-in, active administrator.
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
    const { data: who, error: whoErr } = await sb.auth.getUser(token);
    if (whoErr || !who?.user) return json({ error: "Please sign in again." }, 401);
    const { data: me } = await sb.from("profiles").select("role, status").eq("id", who.user.id).maybeSingle();
    if (me?.role !== "admin" || me?.status !== "active") return json({ error: "Only the administrator can do this." }, 403);

    const body = await req.json().catch(() => ({}));
    const password = String(body.password || "");
    if (password.length < 8 || password.length > 72) return json({ error: "The password needs at least 8 characters." }, 400);

    if (body.action === "create") {
      const username = String(body.username || "").trim().toLowerCase();
      const fullName = String(body.full_name || "").trim().slice(0, 100) || username;
      if (!USERNAME.test(username)) return json({ error: "Usernames are 3 to 30 letters or numbers (you can also use . _ -), with no spaces." }, 400);
      const { data: taken } = await sb.from("profiles").select("id").eq("username", username).maybeSingle();
      if (taken) return json({ error: `The username "${username}" is already used.` }, 409);
      const { data, error } = await sb.auth.admin.createUser({
        email: `${username}@${LOGIN_DOMAIN}`,
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName },
        app_metadata: { portal_username: username },
      });
      if (error) return json({ error: /already/i.test(error.message) ? `The username "${username}" is already used.` : error.message }, 400);
      if (body.role === "admin") await sb.from("profiles").update({ role: "admin" }).eq("id", data.user.id);
      return json({ ok: true, id: data.user.id, username });
    }

    if (body.action === "set_password") {
      const id = String(body.user_id || "");
      const { data: target } = await sb.from("profiles").select("username").eq("id", id).maybeSingle();
      if (!target?.username) return json({ error: "Only username accounts have a password here. Google accounts use their Google password." }, 400);
      const { error } = await sb.auth.admin.updateUserById(id, { password });
      if (error) return json({ error: error.message }, 400);
      return json({ ok: true });
    }

    return json({ error: "Unknown action" }, 400);
  } catch (e) {
    return json({ error: String((e as Error)?.message || e) }, 500);
  }
});
