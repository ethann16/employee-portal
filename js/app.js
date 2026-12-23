import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm";
import { SUPABASE_URL, SUPABASE_ANON_KEY, COMPANY_NAME, CATEGORIES, CURRENCY } from "./config.js";

// ---------------------------------------------------------------------
// Constants
// ---------------------------------------------------------------------
const BUCKET = "submissions";
const SHEETJS_URL = "https://cdn.sheetjs.com/xlsx-0.20.3/package/xlsx.mjs";
const ALLOWED_EXT = ["xlsx", "xls", "xlsm", "csv", "pdf", "docx", "doc", "txt", "png", "jpg", "jpeg"];
const SHEET_EXT = ["xlsx", "xls", "xlsm", "csv"];
const MAX_BYTES = 50 * 1024 * 1024;       // Supabase free plan: 50 MB per file
const FREE_STORAGE = 1024 * 1024 * 1024;  // Supabase free plan: 1 GB total
const PREVIEW_ROWS = 1000;
const PREVIEW_COLS = 60;
const STATUSES = {
  submitted: "Submitted",
  reviewed: "Reviewed",
  approved: "Approved",
  needs_changes: "Needs changes",
};

const appEl = document.getElementById("app");
// Username accounts sign in as <username>@LOGIN_DOMAIN. ".invalid" can never receive mail.
const LOGIN_DOMAIN = "users.imes.invalid";
// Google sign-in is hidden. Opening the site with ?google=1 shows it again (emergency way in for the owner).
const GOOGLE_FALLBACK = new URLSearchParams(location.search).has("google");
const USERNAME_RX = /^[a-z0-9][a-z0-9._-]{2,29}$/;
const MANAGE_USERS_URL = `${SUPABASE_URL}/functions/v1/manage-users`;
// What to show for a person: their username, or their Google email.
const accountOf = (p) => (p?.username ? `Username: ${p.username}` : p?.email || "");

// On phones, tables show as cards; each cell gets its column name as a label.
function labelTables() {
  document.querySelectorAll("table.data").forEach((t) => {
    const heads = [...t.querySelectorAll("thead th")].map((th) => th.childNodes[0]?.textContent?.trim() || "");
    t.querySelectorAll("tbody tr:not(.group)").forEach((tr) => {
      [...tr.children].forEach((td, i) => {
        if (!td.hasAttribute("data-label")) td.setAttribute("data-label", heads[i] || "");
        // Empty cells are hidden in box view, so a box shows only what's filled in.
        td.classList.toggle("blank", !td.textContent.trim() && !td.querySelector("input, select, button, img, svg"));
      });
    });
  });
}
let labelQueued = false;
new MutationObserver(() => { if (!labelQueued) { labelQueued = true; requestAnimationFrame(() => { labelQueued = false; labelTables(); }); } })
  .observe(document.body, { childList: true, subtree: true });
document.title = COMPANY_NAME;

const configured = !SUPABASE_URL.includes("YOUR-PROJECT") && !SUPABASE_ANON_KEY.startsWith("YOUR-");
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const state = {
  session: null,
  profile: null,
  docs: [],
  profiles: [],
  logbook: [],
  contacts: [],
  permits: [],
  view: null,
  tab: "home",
  empTab: "home",
  myMonth: "",
  monthNav: { year: new Date().getFullYear(), month: null, category: null, sub: "" },
  subfolders: [],
  customFolders: [],
  prefs: {},
  prefsDb: false,
  arrange: null,
  lbFilters: { month: "", type: "", status: "", person: "", q: "", view: "", project: "" },
  ctFilters: { kind: "", q: "" },
  lastMonth: "",
  lastCategory: "",
  filters: { q: "", employee: "", type: "", status: "", from: "", to: "", month: "", category: "" },
  group: false,
  sort: { key: "uploaded", dir: -1 },
  queue: [],
  channel: null,
  live: false,
  flash: new Set(),
  refreshTimer: null,
};

// ---------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const $ = (sel, root = document) => root.querySelector(sel);
const extOf = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
const uuid = () => (crypto.randomUUID ? crypto.randomUUID() : "10000000-1000-4000-8000-100000000000".replace(/[018]/g, (c) => (c ^ (crypto.getRandomValues(new Uint8Array(1))[0] & (15 >> (c / 4)))).toString(16)));
const baseName = (name) => name.replace(/\.[^.]+$/, "");
const initials = (name) => (name || "?").split(/\s+/).filter(Boolean).slice(0, 2).map((s) => s[0].toUpperCase()).join("") || "?";

function fmtSize(b) {
  if (!b && b !== 0) return "";
  if (b < 1024) return `${b} B`;
  if (b < 1024 ** 2) return `${(b / 1024).toFixed(1)} KB`;
  if (b < 1024 ** 3) return `${(b / 1024 ** 2).toFixed(1)} MB`;
  return `${(b / 1024 ** 3).toFixed(2)} GB`;
}
function fmtDate(iso, withTime = true) {
  if (!iso) return "";
  const d = new Date(iso);
  const opts = { month: "short", day: "numeric", year: "numeric" };
  if (withTime) Object.assign(opts, { hour: "numeric", minute: "2-digit" });
  return d.toLocaleString(undefined, opts);
}
function relTime(iso) {
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} d ago`;
  return fmtDate(iso);
}
const localDay = (iso) => {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function fileKind(ext) {
  if (SHEET_EXT.includes(ext)) return "sheet";
  if (ext === "pdf") return "pdf";
  if (ext === "doc" || ext === "docx") return "word";
  if (["png", "jpg", "jpeg"].includes(ext)) return "image";
  return "other";
}
const KIND_LABEL = { sheet: "Spreadsheet", pdf: "PDF", word: "Word", image: "Image", other: "Other" };
const fileIcon = (ext) => `<div class="file-icon ft-${fileKind(ext)}">${esc(ext || "?")}</div>`;
const badge = (key, label) => `<span class="badge b-${esc(key)}">${esc(label)}</span>`;

const ICONS = {
  layout: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M3 10h18"/><path d="M10 10v10"/>',
  chat: '<path d="M20 12a8 8 0 0 1-11.7 7.1L4 20l1-4.1A8 8 0 1 1 20 12z"/><path d="M8.5 12h.01M12 12h.01M15.5 12h.01"/>',
  send: '<path d="m4 12 16-8-6 16-2.5-6.5z"/><path d="m11.5 13.5 3-3"/>',
  home: '<path d="M4 11l8-7 8 7"/><path d="M6 9.5V20h12V9.5"/><path d="M10 20v-5h4v5"/>',
  sidebar: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  alert: '<path d="M12 3 2.5 20h19z"/><path d="M12 10v4"/><path d="M12 17v.01"/>',
  key: '<circle cx="8" cy="15" r="4"/><path d="m10.8 12.2 8.2-8.2"/><path d="m17 6 2 2"/><path d="m15 8 2 2"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a1 1 0 0 1 1-1h10"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.5v.01"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m15 6-6 6 6 6"/>',
  right: '<path d="m9 6 6 6-6 6"/>',
  grip: '<circle cx="9" cy="6" r="1"/><circle cx="15" cy="6" r="1"/><circle cx="9" cy="12" r="1"/><circle cx="15" cy="12" r="1"/><circle cx="9" cy="18" r="1"/><circle cx="15" cy="18" r="1"/>',
  sort: '<path d="M7 4v16"/><path d="m3 16 4 4 4-4"/><path d="M17 20V4"/><path d="m13 8 4-4 4 4"/>',
  flag: '<path d="M5 21V4"/><path d="M5 4h11l-2 4 2 4H5"/>',
  help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6"/><path d="M12 17v.01"/>',
  upload: '<path d="M12 16V4m0 0-4 4m4-4 4 4"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 4v12m0 0-4-4m4 4 4-4"/><path d="M4 18v1a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6m4-6v6"/><path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12"/><path d="M9 7V4h6v3"/>',
  restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>',
  bell: '<path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/>',
  mobile: '<rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 18h2"/>',
  logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  sheet: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16M10 3v18"/>',
  csv: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7L20 8"/><path d="M20 3v5h-5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  phone: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2"/>',
  book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/><path d="M9 8h6"/>',
  calendar: '<rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4"/>',
  files: '<path d="M8 3h7l4 4v11a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M15 3v4h4"/><path d="M4 7v13a1 1 0 0 0 1 1h10"/>',
  more: '<circle cx="5" cy="12" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="19" cy="12" r="1.6"/>',
  contacts: '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="10" r="3"/><path d="M7.5 17a4.5 4.5 0 0 1 9 0"/>',
  shield: '<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M9 12l2 2 4-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13 7l4 4"/>',
};
const icon = (name) => `<svg class="i" viewBox="0 0 24 24">${ICONS[name] || ""}</svg>`;
const GOOGLE_G = `<svg width="18" height="18" viewBox="0 0 48 48"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

function toast(msg, type = "") {
  const el = document.createElement("div");
  el.className = `toast ${type}`;
  el.textContent = msg;
  $("#toasts").appendChild(el);
  setTimeout(() => el.remove(), type === "error" ? 7000 : 4500);
}

function avatarHtml(p) {
  const url = p?.avatar_url;
  return `<div class="avatar">${url && /^https:\/\//.test(url) ? `<img src="${esc(url)}" alt="" referrerpolicy="no-referrer">` : esc(initials(p?.full_name || p?.email))}</div>`;
}

// ---------- Modal & confirm ----------
function openModal(html, size = "") {
  const back = document.createElement("div");
  back.className = "backdrop";
  back.innerHTML = `<div class="modal ${size}" role="dialog" aria-modal="true">${html}</div>`;
  document.body.appendChild(back);
  const close = () => {
    back.remove();
    document.removeEventListener("keydown", onKey);
  };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  document.addEventListener("keydown", onKey);
  back.addEventListener("mousedown", (e) => { if (e.target === back) close(); });
  back.querySelectorAll("[data-close]").forEach((b) => b.addEventListener("click", close));
  return { el: back.firstElementChild, close };
}

function confirmDialog({ title, body, confirmText = "Confirm", danger = false, requireCheck = "" }) {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal(`
      <div class="modal-head"><h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
      <div class="modal-body"><p style="margin:0;line-height:1.55">${body}</p>
        ${requireCheck ? `<label style="display:flex;gap:8px;align-items:center;margin-top:16px"><input type="checkbox" id="cf-check"> ${esc(requireCheck)}</label>` : ""}
      </div>
      <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn ${danger ? "danger" : "primary"}" id="cf-ok" ${requireCheck ? "disabled" : ""}>${esc(confirmText)}</button></div>`);
    const ok = $("#cf-ok", m.el);
    if (requireCheck) $("#cf-check", m.el).addEventListener("change", (e) => (ok.disabled = !e.target.checked));
    ok.addEventListener("click", () => { done = true; m.close(); resolve(true); });
    const obs = new MutationObserver(() => {
      if (!document.body.contains(m.el)) { obs.disconnect(); if (!done) resolve(false); }
    });
    obs.observe(document.body, { childList: true });
  });
}

// ---------------------------------------------------------------------
// Auth & routing
// ---------------------------------------------------------------------
async function boot() {
  if (!configured) return renderNotConfigured();
  const { data } = await sb.auth.getSession();
  state.session = data.session;
  sb.auth.onAuthStateChange((event, session) => {
    const wasSignedIn = !!state.session;
    state.session = session;
    if (event === "SIGNED_OUT" || (!session && wasSignedIn)) { teardown(); renderSignIn(); }
    else if (event === "SIGNED_IN" && !wasSignedIn) route();
  });
  route();
}

async function route() {
  if (!state.session) return renderSignIn();
  appEl.innerHTML = `<div class="center-screen"><div class="spinner"></div></div>`;
  let profile = null;
  for (let i = 0; i < 4 && !profile; i++) {
    const { data, error } = await sb.from("profiles").select("*").eq("id", state.session.user.id).maybeSingle();
    if (error) { console.error(error); break; }
    profile = data;
    if (!profile) await new Promise((r) => setTimeout(r, 700));
  }
  if (!profile) return renderStatusScreen("error");
  state.profile = profile;
  if (profile.status !== "active") { subscribeLive(); return renderStatusScreen(profile.status); }
  await loadData();
  subscribeLive();
  if (profile.role === "admin") renderAdmin(); else renderEmployee();
}

async function signIn() {
  const { error } = await sb.auth.signInWithOAuth({
    provider: "google",
    options: { redirectTo: window.location.origin + window.location.pathname, queryParams: { prompt: "select_account" } },
  });
  if (error) toast(error.message, "error");
}

async function signOut() {
  teardown();
  await sb.auth.signOut();
  renderSignIn();
}

function teardown() {
  if (state.channel) sb.removeChannel(state.channel);
  state.channel = null;
  state.live = false;
  state.profile = null;
  state.docs = [];
  state.logbook = [];
  state.contacts = [];
  state.permits = [];
  state.profiles = [];
  state.queue = [];
  state.view = null;
  clearTimeout(state.prefsTimer);
  state.prefs = {};
  state.prefsLoaded = false;
}

// ---------------------------------------------------------------------
// Data
// ---------------------------------------------------------------------
async function loadData() {
  const docsQ = sb
    .from("documents")
    .select("*, owner:profiles!documents_owner_id_fkey(id, full_name, email, avatar_url), versions:document_versions!document_versions_document_id_fkey(*)")
    .order("updated_at", { ascending: false });
  const isAdmin = state.profile?.role === "admin";
  const [docsRes, profRes, lbRes, ctRes, pmRes, sfRes, cfRes] = await Promise.all([
    docsQ,
    isAdmin ? sb.from("profiles").select("*").order("full_name") : Promise.resolve({ data: [state.profile] }),
    hasLogbook() ? sb.from("logbook_entries").select("*").order("entry_date", { ascending: false }).limit(5000) : Promise.resolve({ data: [] }),
    sb.from("contacts").select("*").order("name").limit(5000),
    sb.from("permits").select("*").order("expires_on", { nullsFirst: false }).limit(1000),
    sb.from("subfolders").select("*").order("path").limit(5000),
    sb.from("custom_folders").select("*").order("created_at").limit(500),
  ]);
  if (cfRes.error) console.error(cfRes.error); else state.customFolders = cfRes.data || [];
  if (pmRes.error) console.error(pmRes.error); else state.permits = pmRes.data || [];
  if (sfRes.error) console.error(sfRes.error); else state.subfolders = sfRes.data || [];
  if (ctRes.error) console.error(ctRes.error); else state.contacts = ctRes.data || [];
  if (lbRes.error) console.error(lbRes.error); else state.logbook = lbRes.data || [];
  if (docsRes.error) { console.error(docsRes.error); toast(`Could not load files: ${docsRes.error.message}`, "error"); return; }
  state.docs = (docsRes.data || []).map((d) => {
    const versions = (d.versions || []).sort((a, b) => b.version - a.version);
    return { ...d, versions, latest: versions[0] || null };
  });
  if (profRes.data) state.profiles = profRes.data;
  if (!state.prefsLoaded) { state.prefsLoaded = true; await loadPrefs(); applyLayout(); }
}

function scheduleRefresh() {
  clearTimeout(state.refreshTimer);
  state.refreshTimer = setTimeout(async () => {
    if (!state.profile || state.profile.status !== "active") return;
    await loadData();
    refreshView();
  }, 250);
}

function subscribeLive() {
  if (state.channel) return;
  state.channel = sb
    .channel("portal-live")
    .on("postgres_changes", { event: "*", schema: "public", table: "documents" }, () => scheduleRefresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "logbook_entries" }, () => scheduleRefresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "contacts" }, () => scheduleRefresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "permits" }, () => scheduleRefresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "subfolders" }, () => scheduleRefresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "custom_folders" }, () => scheduleRefresh())
    .on("postgres_changes", { event: "*", schema: "public", table: "document_versions" }, (p) => {
      const v = p.new;
      if (p.eventType === "INSERT" && v && v.owner_id !== state.profile?.id && state.profile?.role === "admin") {
        toast(`${v.uploaded_by_name || "An employee"} uploaded ${v.original_filename}${v.version > 1 ? ` (version ${v.version})` : ""}`, "info");
        state.flash.add(v.document_id);
      }
      scheduleRefresh();
    })
    .on("postgres_changes", { event: "*", schema: "public", table: "profiles" }, async (p) => {
      if (p.new && p.new.id === state.profile?.id) {
        const before = state.profile;
        if (before.status !== p.new.status || before.role !== p.new.role) { state.channel && sb.removeChannel(state.channel); state.channel = null; return route(); }
        state.profile = { ...before, ...p.new };
      } else if (p.eventType === "INSERT" && state.profile?.role === "admin" && p.new?.status === "pending") {
        toast(`${p.new.full_name || p.new.email} signed in and is waiting for approval`, "info");
      }
      scheduleRefresh();
    })
    .subscribe((status) => {
      state.live = status === "SUBSCRIBED";
      const el = $("#live");
      if (el) el.outerHTML = liveHtml();
    });
}

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible" && state.profile?.status === "active") scheduleRefresh();
});

// ---------- File actions ----------
async function signedUrl(ver, download = false) {
  const { data, error } = await sb.storage.from(BUCKET).createSignedUrl(ver.storage_path, 300, download ? { download: ver.original_filename } : undefined);
  if (error) throw error;
  return data.signedUrl;
}

async function downloadVersion(ver) {
  try {
    const url = await signedUrl(ver, true);
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (e) { toast(`Download failed: ${e.message}`, "error"); }
}

async function openVersion(ver) {
  const w = window.open("", "_blank");
  try {
    const url = await signedUrl(ver, false);
    if (w) { w.opener = null; w.location.href = url; } else window.location.href = url;
  } catch (e) { if (w) w.close(); toast(`Could not open file: ${e.message}`, "error"); }
}

async function previewVersion(doc, ver) {
  const ext = ver.file_ext;
  const m = openModal(`
    <div class="modal-head">${fileIcon(ext)}<h2 title="${esc(ver.original_filename)}">${esc(ver.original_filename)} <span class="vtag">v${ver.version}</span></h2>
      <button class="btn sm" id="pv-dl">${icon("download")} Download</button>
      <button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body preview-body" id="pv-body"><div class="center-msg"><div class="spinner"></div></div></div>`, "wide");
  $("#pv-dl", m.el).addEventListener("click", () => downloadVersion(ver));
  const body = $("#pv-body", m.el);
  try {
    if (SHEET_EXT.includes(ext)) {
      const [{ data: blob, error }, XLSX] = await Promise.all([sb.storage.from(BUCKET).download(ver.storage_path), import(SHEETJS_URL)]);
      if (error) throw error;
      const wb = XLSX.read(new Uint8Array(await blob.arrayBuffer()), { type: "array", cellDates: true });
      const renderSheet = (name) => {
        const rows = XLSX.utils.sheet_to_json(wb.Sheets[name], { header: 1, raw: false, defval: "", blankrows: true });
        const width = Math.min(PREVIEW_COLS, rows.reduce((mx, r) => Math.max(mx, r.length), 0));
        const shown = rows.slice(0, PREVIEW_ROWS);
        const colName = (i) => { let s = ""; i++; while (i > 0) { const r = (i - 1) % 26; s = String.fromCharCode(65 + r) + s; i = Math.floor((i - 1) / 26); } return s; };
        const head = `<tr><th></th>${Array.from({ length: width }, (_, i) => `<th>${colName(i)}</th>`).join("")}</tr>`;
        const bodyRows = shown.map((r, ri) => `<tr><th>${ri + 1}</th>${Array.from({ length: width }, (_, ci) => `<td title="${esc(r[ci])}">${esc(r[ci])}</td>`).join("")}</tr>`).join("");
        const note = rows.length > PREVIEW_ROWS || rows.some((r) => r.length > PREVIEW_COLS)
          ? `Showing the first ${Math.min(rows.length, PREVIEW_ROWS)} of ${rows.length} rows and up to ${PREVIEW_COLS} columns. Download the file to see everything.`
          : `${rows.length} rows`;
        return { note, table: width ? `<table class="sheet"><thead>${head}</thead><tbody>${bodyRows}</tbody></table>` : `<div class="center-msg">This sheet is empty.</div>` };
      };
      const draw = (active) => {
        const { note, table } = renderSheet(active);
        body.innerHTML = `<div class="preview-note">${esc(note)}</div><div class="sheet-scroll">${table}</div>
          ${wb.SheetNames.length > 1 || ext !== "csv" ? `<div class="sheet-tabs">${wb.SheetNames.map((n, i) => `<button class="sheet-tab ${n === active ? "active" : ""}" data-i="${i}">${esc(n)}</button>`).join("")}</div>` : ""}`;
        body.querySelectorAll(".sheet-tab").forEach((b) => b.addEventListener("click", () => draw(wb.SheetNames[+b.dataset.i])));
      };
      draw(wb.SheetNames[0]);
    } else if (ext === "pdf") {
      const url = await signedUrl(ver);
      body.innerHTML = `<iframe src="${esc(url)}" title="PDF preview"></iframe>`;
    } else if (["png", "jpg", "jpeg"].includes(ext)) {
      const url = await signedUrl(ver);
      body.innerHTML = `<div class="img-wrap"><img src="${esc(url)}" alt="${esc(ver.original_filename)}"></div>`;
    } else if (ext === "txt") {
      const { data: blob, error } = await sb.storage.from(BUCKET).download(ver.storage_path);
      if (error) throw error;
      const text = await blob.text();
      body.innerHTML = `<pre>${esc(text.slice(0, 500000))}</pre>`;
    } else {
      body.innerHTML = `<div class="center-msg"><div>${icon("file")}<p>Word files can't be previewed in the browser.<br>Download the file to open it in Word.</p>
        <button class="btn primary" id="pv-dl2">${icon("download")} Download ${esc(ver.original_filename)}</button></div></div>`;
      $("#pv-dl2", body).addEventListener("click", () => downloadVersion(ver));
    }
  } catch (e) {
    console.error(e);
    body.innerHTML = `<div class="center-msg"><p>Preview failed: ${esc(e.message || e)}<br>You can still download the file.</p></div>`;
  }
}

function showHistory(doc) {
  const isAdmin = state.profile.role === "admin";
  const m = openModal(`
    <div class="modal-head">${icon("history")}<h2>Version history: ${esc(doc.title)}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body" style="padding:0">
      ${isAdmin ? `<div class="preview-note">Submitted by ${esc(doc.owner?.full_name || "")} (${esc(accountOf(doc.owner))}). Every upload is kept; older versions are never overwritten.</div>` : `<div class="preview-note">Every upload is kept. Older versions are never overwritten.</div>`}
      <div class="table-wrap"><table class="data">
        <thead><tr><th>Version</th><th>File</th><th>Size</th><th>Uploaded</th><th>Note</th><th></th></tr></thead>
        <tbody>${doc.versions.map((v) => `
          <tr><td><span class="vtag">v${v.version}</span>${v.version === doc.latest_version ? ` <span class="small faint">latest</span>` : ""}</td>
            <td><div class="doc-cell">${fileIcon(v.file_ext)}<span class="file" style="font-size:13px;color:var(--text)">${esc(v.original_filename)}</span></div></td>
            <td class="nowrap">${fmtSize(v.size_bytes)}</td>
            <td class="nowrap">${fmtDate(v.uploaded_at)}</td>
            <td class="small muted">${esc(v.note || "")}</td>
            <td class="actions">
              <button class="icon-btn" data-h="preview" data-v="${v.id}" title="Preview">${icon("eye")}</button>
              <button class="icon-btn" data-h="download" data-v="${v.id}" title="Download">${icon("download")}</button>
            </td></tr>`).join("")}
        </tbody></table></div>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Close</button></div>`, "medium");
  m.el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-h]");
    if (!b) return;
    const v = doc.versions.find((x) => x.id === b.dataset.v);
    if (b.dataset.h === "preview") previewVersion(doc, v); else downloadVersion(v);
  });
}

// ---------------------------------------------------------------------
// Shared chrome
// ---------------------------------------------------------------------
const liveHtml = () => `<span class="live ${state.live ? "on" : ""}" id="live" title="${state.live ? "Connected: changes appear automatically" : "Connecting…"}"><span class="live-dot"></span><span class="txt">${state.live ? "Live" : "Connecting"}</span></span>`;

function topbar() {
  const p = state.profile;
  return `<header class="topbar">
    <div class="brand"><div class="brand-logo"><img src="icons/icon-192.png" alt=""></div>${esc(COMPANY_NAME)}</div>
    <div class="spacer"></div>
    ${liveHtml()}
    <button class="btn ghost sm" id="app-btn" title="Phone app and notifications">${icon(p.role === "admin" ? "bell" : "mobile")}<span class="hide-sm">${p.role === "admin" ? "Alerts" : "Get the app"}</span><span class="dot ${pushState.on ? "on" : ""}" id="push-dot"></span></button>
    <button class="user-chip" id="account-btn" title="My account">${avatarHtml(p)}<div class="user-meta"><div class="name">${esc(p.full_name || accountOf(p))}</div><div class="role">${p.role === "admin" ? "Administrator" : "Employee"}</div></div></button>
    <button class="btn ghost sm" id="signout" title="Sign out">${icon("logout")}<span class="hide-sm">Sign out</span></button>
  </header>`;
}
function bindTopbar() {
  $("#signout").addEventListener("click", signOut);
  $("#account-btn").addEventListener("click", openAccountDialog);
  $("#app-btn").addEventListener("click", openAppDialog);
  refreshPushState();
}

// ---------------------------------------------------------------------
// Phone app (installable web app) and push notifications
// ---------------------------------------------------------------------
const NOTIFY_URL = `${SUPABASE_URL}/functions/v1/send-notifications`;
const pushState = { on: false, supported: "serviceWorker" in navigator && "PushManager" in window && "Notification" in window };
let installPrompt = null;
const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const isAndroid = () => /android/i.test(navigator.userAgent);
window.addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").catch((e) => console.warn("Service worker not registered", e));
}

async function currentSubscription() {
  if (!pushState.supported) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

async function refreshPushState() {
  try { pushState.on = !!(await currentSubscription()) && Notification.permission === "granted"; } catch { pushState.on = false; }
  const dot = $("#push-dot"); if (dot) dot.classList.toggle("on", pushState.on);
  const st = $("#push-status"); if (st) renderPushControls();
}

function b64ToBytes(b64) {
  const pad = "=".repeat((4 - (b64.length % 4)) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function enablePush() {
  if (Notification.permission === "denied") throw new Error("Notifications are blocked for this site. Allow them in your phone or browser settings, then try again.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notifications were not allowed.");
  const res = await fetch(`${NOTIFY_URL}?key=1`);
  const { publicKey, error } = await res.json();
  if (!publicKey) throw new Error(error || "The notification service isn't set up yet.");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (sub) {
    const cur = sub.options?.applicationServerKey;
    const same = cur && btoa(String.fromCharCode(...new Uint8Array(cur))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "") === publicKey;
    if (!same) { await sub.unsubscribe(); sub = null; }
  }
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(publicKey) });
  const j = sub.toJSON();
  const { error: rpcErr } = await sb.rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_user_agent: navigator.userAgent });
  if (rpcErr) throw rpcErr;
}

async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
  await sub.unsubscribe();
}

function renderPushControls() {
  const box = $("#push-status");
  if (!box) return;
  let html;
  if (!pushState.supported) {
    html = isIOS() && !isStandalone()
      ? `<p class="small">On iPhone, notifications work only from the installed app. Add it to your Home Screen first (steps above), open it from the new icon, then tap the bell at the top again.</p>`
      : `<p class="small">This browser can't receive notifications. Use Chrome on Android, Safari on iPhone (installed app), or Chrome, Edge or Safari on a computer.</p>`;
  } else if (pushState.on) {
    html = `<p class="small"><span class="badge b-approved">On</span> This device gets the alerts ticked below.</p>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn" id="push-test">${icon("bell")} Send a test</button><button class="btn ghost" id="push-off">Turn off on this device</button></div>`;
  } else {
    html = `<p class="small">Turn this on to get the alerts ticked below on this device.</p>
      <button class="btn primary" id="push-on">${icon("bell")} Turn on notifications</button>`;
  }
  box.innerHTML = `${html}<div id="alert-choices" style="margin-top:14px"></div>`;
  renderMyAlertChoices($("#alert-choices", box));
  const run = (id, fn, done) => { const b = $(id); if (b) b.addEventListener("click", async () => {
    b.disabled = true;
    try { await fn(); if (done) toast(done, "success"); } catch (e) { toast(e.message || String(e), "error"); }
    b.disabled = false; await refreshPushState();
  }); };
  run("#push-on", enablePush, "Notifications are on for this device");
  run("#push-off", disablePush, "Notifications turned off for this device");
  run("#push-test", async () => { const { error } = await sb.rpc("send_test_notification"); if (error) throw error; }, "Test sent. It should arrive in a few seconds.");
}

// ---- Which alerts each login gets (SQL 010) ----
const ALERT_TYPES = [
  ["upload", "New uploads", "Who uploaded which file, and new versions"],
  ["rename", "Files renamed", "Old name and new name"],
  ["signup", "New people", "Someone is waiting for approval"],
  ["logbook", "New logbook entries", "Who added what (an import counts as one)"],
  ["status", "Logbook status changes", "Marked Awarded, Paid and so on"],
  ["overdue", "Overdue invoices", "Every morning at 8:00"],
  ["bids", "Bid dates coming up", "Pre-bid, deadline and opening, at 8:00"],
  ["permits", "Permits expiring", "30, 14, 7, 3 and 1 days before"],
];

async function loadAlertSettings() {
  const { data, error } = await sb.rpc("get_alert_settings");
  if (error) throw error;
  return data || [];
}

function alertChecksHtml(row, name) {
  return `<div class="alert-checks">${ALERT_TYPES.filter(([k]) => row.allowed.includes(k)).map(([k, label, sub]) => `
    <label class="check-row"><input type="checkbox" name="${name}" value="${k}" ${row.kinds.includes(k) ? "checked" : ""}><span><b>${esc(label)}</b><small>${esc(sub)}</small></span></label>`).join("")}</div>`;
}

async function saveAlertChoices(userId, box) {
  const kinds = [...box.querySelectorAll("input[type=checkbox]:checked")].map((i) => i.value);
  const { error } = await sb.rpc("set_alert_settings", { p_user: userId, p_kinds: kinds });
  if (error) { toast(error.message, "error"); return false; }
  return true;
}

async function renderMyAlertChoices(box) {
  if (!box) return;
  box.innerHTML = `<p class="small muted">Loading your alert choices…</p>`;
  let row;
  try { row = (await loadAlertSettings()).find((r) => r.user_id === state.profile.id); } catch { box.innerHTML = ""; return; }
  if (!row) { box.innerHTML = ""; return; }
  box.innerHTML = `<div class="small" style="font-weight:600;margin-bottom:6px">Alerts I get</div>${alertChecksHtml(row, "my-alert")}
    <p class="small muted" style="margin-top:6px">${state.profile.role === "admin" ? "Choose what each employee gets in <b>Employees &amp; logins</b> → <b>Alerts</b>." : "Tick what you'd like. Your administrator can also change these."}</p>`;
  box.addEventListener("change", async () => { if (await saveAlertChoices(state.profile.id, box)) toast("Alert choices saved", "success"); });
}

async function openAlertSettingsFor(p) {
  let row;
  try { row = (await loadAlertSettings()).find((r) => r.user_id === p.id); } catch (e) { return toast(e.message || String(e), "error"); }
  if (!row) return toast("Alerts can only be set for active logins.", "error");
  const name = esc(p.full_name || p.username || p.email);
  const m = openModal(`
    <div class="modal-head">${icon("bell")}<h2>Alerts for ${name}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body">
      <p class="small muted">Tick the phone alerts ${name} should get. ${p.role === "admin" ? "" : row.allowed.includes("logbook") ? "Upload alerts are for administrators only, because employees can't see each other's files." : "Logbook alerts appear here once this login has logbook access. Upload alerts are for administrators only."}</p>
      ${alertChecksHtml(row, "emp-alert")}
      <p class="small ${row.devices ? "" : "danger-text"}" style="margin-top:10px">${row.devices ? `${icon("check")} Alerts are turned on on ${row.devices} device${row.devices === 1 ? "" : "s"}.` : `Not turned on on any phone yet. ${name} needs to open the app, tap <b>Get the app</b> → <b>Turn on notifications</b>.`}</p>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="alerts-save">Save</button></div>`, "medium");
  $("#alerts-save", m.el).addEventListener("click", async (e) => {
    e.target.disabled = true;
    if (await saveAlertChoices(p.id, m.el)) { toast("Saved", "success"); m.close(); } else e.target.disabled = false;
  });
}

function openAppDialog() {
  const steps = isIOS()
    ? `<ol class="steps"><li>Open this page in <b>Safari</b>.</li><li>Tap the <b>Share</b> button (square with an arrow).</li><li>Choose <b>Add to Home Screen</b>, then <b>Add</b>.</li><li>Open <b>IMES Portal</b> from your Home Screen and sign in.</li></ol>`
    : isAndroid()
      ? `<ol class="steps"><li>Open this page in <b>Chrome</b>.</li><li>Tap <b>Install app</b> below, or the ⋮ menu → <b>Add to Home screen</b> / <b>Install app</b>.</li><li>Open <b>IMES Portal</b> from your home screen.</li></ol>`
      : `<ol class="steps"><li><b>iPhone:</b> open the link in Safari → Share → <b>Add to Home Screen</b>.</li><li><b>Android:</b> open it in Chrome → ⋮ menu → <b>Install app</b>.</li><li><b>Computer:</b> in Chrome or Edge, click the install icon at the right of the address bar.</li></ol>`;
  const m = openModal(`
    <div class="modal-head">${icon("mobile")}<h2>${isStandalone() ? "App and notifications" : "Get the app on your phone"}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body">
      ${isStandalone() ? `<p class="small muted">You're using the installed app. Updates arrive automatically.</p>` : `${steps}
      ${installPrompt ? `<button class="btn primary" id="install-btn">${icon("mobile")} Install app</button>` : ""}
      <p class="small muted">Link to share: <b>${esc(location.origin + location.pathname)}</b></p>`}
      <div id="push-status" style="margin-top:14px"></div>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Close</button></div>`, "medium");
  const ib = $("#install-btn", m.el);
  if (ib) ib.addEventListener("click", async () => { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; m.close(); });
  renderPushControls();
}

function refreshView() {
  if (state.view === "admin") updateAdmin();
  else if (state.view === "employee") updateEmployee();
}

// ---------------------------------------------------------------------
// Screens: not configured, sign in, pending/disabled
// ---------------------------------------------------------------------
function renderNotConfigured() {
  appEl.innerHTML = `<div class="center-screen"><div class="card auth-card">
    <div class="brand-logo"><img src="icons/icon-192.png" alt=""></div><h1>Almost there</h1>
    <div class="notice" style="margin-top:18px">This site isn't connected to Supabase yet. Open <code>js/config.js</code> and paste your Supabase <b>Project URL</b> and <b>anon / publishable key</b>, then reload. See <b>README.md</b>, step 4.</div>
  </div></div>`;
}

function renderSignIn() {
  botLog = [];
  document.body.classList.remove("has-bot");
  state.view = "signin";
  appEl.innerHTML = `<div class="center-screen"><div class="card auth-card">
    <div class="brand-logo"><img src="icons/icon-192.png" alt=""></div>
    <h1>${esc(COMPANY_NAME)}</h1>
    <p>Sign in to upload and manage your files.</p>
    <form id="pw-form" class="pw-form" autocomplete="on">
      <label class="field"><span>Username</span><input class="input" name="username" id="pw-user" autocomplete="username" autocapitalize="none" autocorrect="off" spellcheck="false" required></label>
      <label class="field"><span>Password</span><span class="pw-wrap"><input class="input" name="password" id="pw-pass" type="password" autocomplete="current-password" required><button type="button" class="pw-eye" id="pw-eye" aria-label="Show password">${icon("eye")}</button></span></label>
      <div class="danger-text small" id="pw-err" hidden></div>
      <button class="btn primary" id="pw-go" type="submit">Sign in</button>
    </form>
    ${GOOGLE_FALLBACK ? `<div class="or"><span>or</span></div><button class="btn google-btn" id="google">${GOOGLE_G} Continue with Google</button>` : ""}
    <div class="auth-foot">No account yet, or forgot your password? Ask your administrator.</div>
  </div></div>`;
  $("#google")?.addEventListener("click", signIn);
  $("#pw-eye").addEventListener("click", () => { const i = $("#pw-pass"); i.type = i.type === "password" ? "text" : "password"; });
  $("#pw-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const raw = $("#pw-user").value.trim().toLowerCase(), password = $("#pw-pass").value;
    const err = $("#pw-err"), go = $("#pw-go");
    err.hidden = true;
    if (!raw || !password) return;
    const email = raw.includes("@") ? raw : `${raw}@${LOGIN_DOMAIN}`;
    go.disabled = true; go.textContent = "Signing in…";
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) {
      go.disabled = false; go.textContent = "Sign in";
      err.textContent = /invalid login|invalid credentials/i.test(error.message) ? "Wrong username or password." : error.message;
      err.hidden = false;
      return;
    }
    route();
  });
}

function renderStatusScreen(status) {
  state.view = "status";
  const p = state.profile;
  const content = {
    pending: { ic: "clock", title: "Waiting for approval", text: `You're signed in as <b>${esc(p?.username || p?.email)}</b>. An administrator needs to approve your account before you can upload files. This page will update automatically once you're approved.` },
    disabled: { ic: "ban", title: "Access disabled", text: `The account <b>${esc(p?.username || p?.email)}</b> no longer has access to this portal. Contact your administrator if you think this is a mistake.` },
    error: { ic: "ban", title: "Something went wrong", text: `We couldn't load your account. Check that the database setup (supabase/schema.sql) has been run, then try again.` },
  }[status] || {};
  appEl.innerHTML = `<div class="center-screen"><div class="card auth-card">
    <div class="brand-logo" style="background:${status === "pending" ? "#d97706" : "#64748b"}">${icon(content.ic)}</div>
    <h1>${content.title}</h1><p>${content.text}</p>
    <div style="display:flex;gap:10px;justify-content:center">
      <button class="btn" id="recheck">${icon("refresh")} Check again</button>
      <button class="btn ghost" id="signout2">${icon("logout")} Sign out</button>
    </div></div></div>`;
  $("#recheck").addEventListener("click", route);
  $("#signout2").addEventListener("click", signOut);
}

// ---------------------------------------------------------------------
// Months, categories and money helpers
// ---------------------------------------------------------------------
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const LB_TYPES = ["Collection", "Procurement", "Bid", "Quotation", "Purchase Order", "Delivery", "Invoice", "Expense", "Other"];
const LB_STATUSES = ["Open", "Pending", "Awarded", "Lost", "Delivered", "Billed", "Paid", "Completed", "Cancelled"];
const CONTACT_KINDS = ["Agency", "School", "Supplier", "Customer", "Other"];
// Money customers owe you (receivable) and money you owe suppliers (payable).
const RECEIVABLE_TYPES = ["Purchase Order", "Delivery", "Invoice"];
const PAYABLE_TYPES = ["Procurement", "Expense"];
const CLOSED_STATUSES = ["Paid", "Completed", "Cancelled", "Lost"];
const balanceOf = (e) => (CLOSED_STATUSES.includes(e.status) || e.amount == null ? 0 : Math.max(0, (+e.amount || 0) - (+e.amount_paid || 0) - (+e.amount_withheld || 0)));
const BID_TYPES = ["Bid", "Quotation"];
const BID_DATES = [["prebid_at", "Pre-bid"], ["deadline_at", "Submission"], ["opening_at", "Opening"]];
const isOpenBid = (e) => BID_TYPES.includes(e.entry_type) && !["Cancelled", "Lost", "Awarded", "Completed"].includes(e.status);
const nextBidDate = (e) => BID_DATES.map(([k, l]) => ({ at: e[k], label: l })).filter((x) => x.at && new Date(x.at) >= new Date(Date.now() - 12 * 3600e3)).sort((a, b) => new Date(a.at) - new Date(b.at))[0] || null;
const fmtDateTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) : "");
const toLocalInput = (iso) => { if (!iso) return ""; const d = new Date(iso); return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16); };
const isReceivable = (e) => RECEIVABLE_TYPES.includes(e.entry_type) && balanceOf(e) > 0;
const isPayable = (e) => PAYABLE_TYPES.includes(e.entry_type) && balanceOf(e) > 0;
const daysUntil = (d) => (d ? Math.round((new Date(d + "T00:00:00") - new Date(localDay(new Date().toISOString()) + "T00:00:00")) / 86400000) : null);
const isOverdue = (e) => balanceOf(e) > 0 && e.due_date && daysUntil(e.due_date) < 0;
const slug = (t) => String(t).replace(/[^A-Za-z]/g, "");
const thisMonthKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const monthKeyOf = (dateStr) => (dateStr || "").slice(0, 7);
const monthLabel = (key) => { if (!key) return ""; const [y, m] = key.split("-"); return `${MONTH_NAMES[+m - 1]} ${y}`; };
const monthShort = (key) => { if (!key) return ""; const [y, m] = key.split("-"); return `${MONTH_NAMES[+m - 1].slice(0, 3)} ${y}`; };
const money = (n) => (n == null || n === "" ? "" : new Intl.NumberFormat(undefined, { style: "currency", currency: CURRENCY }).format(+n));
const myDocs = () => state.docs.filter((d) => d.owner_id === state.profile?.id && !d.deleted_at);
// Built-in folders, then folders the administrator added, then "Other" last.
const isCustomFolder = (c) => state.customFolders.some((f) => f.name === c);
const allCategories = () => [...new Set([...CATEGORIES.filter((c) => c !== "Other"), ...state.customFolders.map((f) => f.name), ...CATEGORIES.filter((c) => c === "Other"), ...state.docs.map((d) => d.category).filter(Boolean)])];
const catChip = (c) => `<span class="cat-chip cat-${Math.max(0, allCategories().indexOf(c)) % 12}">${esc(c || "Other")}</span>`;
const categoryOptions = (selected) => allCategories().map((c) => `<option value="${esc(c)}" ${c === selected ? "selected" : ""}>${esc(c)}</option>`).join("");
// Subfolders: paths inside a folder, levels separated by "/".
const cleanPath = (p) => String(p || "").split("/").map((x) => x.trim().replace(/\s+/g, " ")).filter(Boolean).join("/").slice(0, 300);
function subPaths(category) {
  const set = new Set();
  const add = (p) => { const parts = cleanPath(p).split("/").filter(Boolean); for (let i = 1; i <= parts.length; i++) set.add(parts.slice(0, i).join("/")); };
  state.subfolders.filter((f) => f.category === category).forEach((f) => add(f.path));
  state.docs.filter((d) => d.category === category && d.subfolder).forEach((d) => add(d.subfolder));
  return [...set].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
}
const subChildren = (category, parent) => subPaths(category).filter((p) => parent ? p.startsWith(parent + "/") && !p.slice(parent.length + 1).includes("/") : !p.includes("/"));
const inSub = (d, sub) => !sub || d.subfolder === sub || (d.subfolder || "").startsWith(sub + "/");
const subLabel = (p) => p.split("/").join(" › ");
const subOptions = (category, selected = "") => `<option value="">(no subfolder)</option>${subPaths(category).map((p) => `<option value="${esc(p)}" ${p === selected ? "selected" : ""}>${esc(subLabel(p))}</option>`).join("")}`;
// ---------------------------------------------------------------------
// Personal settings (folder order and sorting). Saved per login in the
// user_prefs table, so phone and computer match; also kept on the device.
// ---------------------------------------------------------------------
const prefsKey = () => `imes-prefs-${state.profile?.id || "anon"}`;
async function loadPrefs() {
  try { state.prefs = JSON.parse(localStorage.getItem(prefsKey())) || {}; } catch { state.prefs = {}; }
  const { data, error } = await sb.from("user_prefs").select("prefs").eq("user_id", state.profile.id).maybeSingle();
  state.prefsDb = !error;
  if (error) return console.warn("Personal settings are kept on this device only:", error.message);
  if (data?.prefs && typeof data.prefs === "object") { state.prefs = data.prefs; localStorage.setItem(prefsKey(), JSON.stringify(state.prefs)); }
  else if (Object.keys(state.prefs).length) savePrefs();
}
function savePrefs() {
  localStorage.setItem(prefsKey(), JSON.stringify(state.prefs));
  if (!state.prefsDb) return;
  clearTimeout(state.prefsTimer);
  state.prefsTimer = setTimeout(async () => {
    const { error } = await sb.from("user_prefs").upsert({ user_id: state.profile.id, prefs: state.prefs, updated_at: new Date().toISOString() });
    if (error) console.warn("Could not save personal settings:", error.message);
  }, 700);
}
// Layout choices: how lists and folders are arranged (table or boxes,
// folders as boxes or a list). Saved per login with the other personal
// settings, so each person keeps their own arrangement on every device.
const LAYOUT_DEFAULT = { lists: "table", folders: "grid" };
const LAYOUT_CHOICES = [
  { key: "lists", label: "Logbook, files and other lists", opts: [["table", "Table", "Rows and columns, like Excel"], ["boxes", "Boxes", "Each entry in its own box"]] },
  { key: "folders", label: "Months and folders", opts: [["grid", "Boxes", "Side by side"], ["list", "A list", "One under the other"]] },
];
const currentLayout = () => ({ ...LAYOUT_DEFAULT, ...(state.prefs?.layout || {}) });
function applyLayout(l = currentLayout()) {
  const c = document.documentElement.classList;
  c.toggle("lists-boxes", l.lists === "boxes");
  c.toggle("folders-list", l.folders === "list");
  for (const b of document.querySelectorAll("[data-view-switch]")) b.classList.toggle("on", b.dataset.viewSwitch === l.lists);
}
function setLayout(next) { state.prefs.layout = next; applyLayout(next); savePrefs(); }
// Quick Table / Boxes switch shown above the logbook and file lists.
const viewSwitchHtml = () => { const v = currentLayout().lists; return `<span class="view-switch" role="group" aria-label="Show as">
  <button type="button" data-view-switch="table" class="${v === "table" ? "on" : ""}" title="Show as a table with columns">${icon("sheet")} Table</button>
  <button type="button" data-view-switch="boxes" class="${v === "boxes" ? "on" : ""}" title="Show each entry in its own box">${icon("layout")} Boxes</button></span>`; };
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-view-switch]");
  if (b && state.prefs) setLayout({ ...currentLayout(), lists: b.dataset.viewSwitch });
});

function openLayoutDialog() {
  const l = currentLayout();
  const m = openModal(`
    <div class="modal-head">${icon("layout")}<h2>Layout</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body stack" id="lay-form">
      <p class="small muted" style="margin:0">Choose how things are arranged for you. Changes show right away and are saved to your login. Other people keep their own layout. (On a phone, lists always show as boxes.)</p>
      ${LAYOUT_CHOICES.map((g) => `<fieldset class="lay-group"><legend>${g.label}</legend><div class="lay-opts">
        ${g.opts.map(([v, t, sub]) => `<label class="lay-opt"><input type="radio" name="${g.key}" value="${v}" ${l[g.key] === v ? "checked" : ""}><span>${t}${sub ? `<small>${sub}</small>` : ""}</span></label>`).join("")}
      </div></fieldset>`).join("")}
    </div>
    <div class="modal-foot"><button class="btn" id="lay-reset">Back to the usual layout</button><button class="btn primary" data-close>Done</button></div>`, "medium");
  const save = setLayout;
  m.el.addEventListener("change", (e) => {
    const r = e.target.closest('input[type="radio"]');
    if (r) save({ ...currentLayout(), [r.name]: r.value });
  });
  $("#lay-reset", m.el).addEventListener("click", () => {
    save({ ...LAYOUT_DEFAULT });
    for (const r of m.el.querySelectorAll('input[type="radio"]')) r.checked = LAYOUT_DEFAULT[r.name] === r.value;
  });
}

// Count how often a folder is opened or uploaded to ("Most used").
function bumpFolderUse(path) {
  if (!path) return;
  const use = (state.prefs.folderUse ||= {});
  use[path] = (use[path] || 0) + 1;
  savePrefs();
}

const FOLDER_SORTS = { custom: "My order", az: "Name A to Z", za: "Name Z to A", files: "Most files", size: "Biggest size", used: "Most used", recent: "Recently updated" };
const folderSort = () => FOLDER_SORTS[state.prefs?.folderSort] ? state.prefs.folderSort : "custom";

// items: [{ name, path, files, size, recent }], ctx: "" for the top folders, or the parent's path.
function sortFolders(items, ctx) {
  const mode = folderSort();
  const base = items.map((it, i) => ({ ...it, i }));
  const tie = (a, b) => a.i - b.i;
  const byName = (a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
  const use = state.prefs.folderUse || {};
  if (mode === "az") return base.sort(byName);
  if (mode === "za") return base.sort((a, b) => byName(b, a));
  if (mode === "files") return base.sort((a, b) => b.files - a.files || tie(a, b));
  if (mode === "size") return base.sort((a, b) => b.size - a.size || tie(a, b));
  if (mode === "used") return base.sort((a, b) => (use[b.path] || 0) - (use[a.path] || 0) || tie(a, b));
  if (mode === "recent") return base.sort((a, b) => (b.recent || "").localeCompare(a.recent || "") || tie(a, b));
  const saved = state.prefs.folderOrder?.[ctx] || [];
  const pos = (it) => { const k = saved.indexOf(it.name); return k < 0 ? saved.length + it.i : k; };
  return base.sort((a, b) => pos(a) - pos(b) || tie(a, b));
}
function folderStats(docs) {
  return {
    files: docs.length,
    size: docs.reduce((t, d) => t + (d.latest?.size_bytes || 0), 0),
    recent: docs.map((d) => d.latest?.uploaded_at || d.updated_at).filter(Boolean).sort().pop() || "",
  };
}
function saveFolderOrder(ctx, names) {
  state.prefs.folderOrder ||= {};
  state.prefs.folderOrder[ctx] = names;
  state.prefs.folderSort = "custom";
  savePrefs();
}

// Sort menu and Arrange button above a folder grid.
function folderBarHtml(ctx, label) {
  if (state.arrange === ctx) {
    return `<div class="fold-bar arranging" role="status">
      <div class="fold-tip">${icon("grip")}<span><b>Arrange folders:</b> drag a folder to a new spot, or use the arrows. (On a computer you can also just drag folders without pressing Arrange.) Your order is saved for you on every device.</span></div>
      <div class="fold-actions"><button class="btn sm ghost" data-arrange-reset>Reset</button><button class="btn sm primary" data-arrange-done>${icon("check")} Done</button></div>
    </div>`;
  }
  return `<div class="fold-bar">
    <div class="section-label" style="margin:0">${label}</div>
    <div class="fold-actions">
      <label class="fold-sort">${icon("sort")}<span class="small muted">Sort</span>
        <select data-fold-sort aria-label="Sort folders">${Object.entries(FOLDER_SORTS).map(([k, v]) => `<option value="${k}" ${folderSort() === k ? "selected" : ""}>${v}</option>`).join("")}</select>
      </label>
      <button class="btn sm" data-arrange="${esc(ctx)}" title="Drag folders into your own order">${icon("grip")} Arrange</button>
      ${ctx === "" ? `<button class="btn sm primary" data-new-folder title="Add a folder to every month">${icon("plus")} New folder</button>` : ""}
    </div>
  </div>`;
}
// Extra line on a folder card that explains the current sort.
function sortHint(it) {
  const mode = folderSort();
  if (mode === "size") return ` · ${fmtSize(it.size)}`;
  if (mode === "used") { const n = state.prefs.folderUse?.[it.path] || 0; return n ? ` · used ${n}×` : ""; }
  return "";
}
// A card while arranging: not a link, has a grip and arrow buttons.
function arrangeCardHtml(it, extraClass) {
  return `<div class="cat-card arrange-card ${extraClass}" data-fold="${esc(it.name)}">
    <div class="cat-icon">${icon("grip")}</div>
    <div class="fold-name"><div class="cat-name">${esc(it.name)}</div></div>
    <div class="fold-move"><button class="icon-btn" data-move="-1" title="Move earlier" aria-label="Move ${esc(it.name)} earlier">${icon("left")}</button><button class="icon-btn" data-move="1" title="Move later" aria-label="Move ${esc(it.name)} later">${icon("right")}</button></div>
  </div>`;
}
// Physical drag: the folder lifts off the page (a floating copy follows the
// pointer), a soft gap marks where it will land,
// and the other folders glide out of the way. Letting go drops it into the gap.
function physicalDrag(grid, { selector, start, onDrop }) {
  let d = null, suppress = false, raf = 0;
  const animating = new WeakSet();
  const items = () => [...grid.querySelectorAll(selector)].filter((x) => x.parentNode === grid);

  // FLIP: remember where everyone was, move the gap, then slide everyone from old to new spot.
  const moveGap = (target, after) => {
    const sibs = items().filter((x) => x !== d.card);
    const before = new Map(sibs.map((x) => [x, x.getBoundingClientRect()]));
    if (after) target.after(d.card); else target.before(d.card);
    for (const x of sibs) {
      const o = before.get(x), n = x.getBoundingClientRect();
      const dx = o.left - n.left, dy = o.top - n.top;
      if (!dx && !dy) continue;
      animating.add(x);
      x.style.transition = "none";
      x.style.transform = `translate(${dx}px, ${dy}px)`;
      requestAnimationFrame(() => requestAnimationFrame(() => {
        x.style.transition = "transform 220ms cubic-bezier(.2,.8,.2,1)";
        x.style.transform = "";
        setTimeout(() => { animating.delete(x); x.style.transition = ""; }, 240);
      }));
    }
    d.moved = true;
  };

  const lift = (e) => {
    const r = d.card.getBoundingClientRect();
    d.dx = e.clientX - r.left; d.dy = e.clientY - r.top;
    const ghost = d.card.cloneNode(true);
    ghost.classList.add("drag-ghost");
    ghost.removeAttribute("data-cat"); ghost.removeAttribute("data-sub"); ghost.removeAttribute("data-fold");
    Object.assign(ghost.style, { width: `${r.width}px`, height: `${r.height}px`, left: "0px", top: "0px", transform: `translate(${r.left}px, ${r.top}px)` });
    document.body.appendChild(ghost);
    requestAnimationFrame(() => ghost.classList.add("lifted"));
    d.ghost = ghost; d.tilt = 0; d.px = e.clientX;
    d.card.classList.add("drag-gap");
    grid.classList.add("drag-live");
    document.body.classList.add("dragging-folder");
    getSelection()?.removeAllRanges();
  };

  const follow = () => {
    raf = 0;
    if (!d?.ghost) return;
    d.ghost.style.transform = `translate(${d.x - d.dx}px, ${d.y - d.dy}px) scale(1.02)`;
  };

  const findTarget = () => {
    const el = document.elementFromPoint(d.x, d.y)?.closest(selector);
    if (!el || el === d.card || el.parentNode !== grid || animating.has(el)) return;
    const kids = items();
    const after = kids.indexOf(d.card) < kids.indexOf(el);
    moveGap(el, after);
  };

  grid.addEventListener("pointerdown", (e) => {
    const card = e.target.closest(selector);
    if (!card || card.parentNode !== grid || !start(e, card)) return;
    d = { card, sx: e.clientX, sy: e.clientY, x: e.clientX, y: e.clientY, id: e.pointerId, active: false, moved: false, immediate: card.matches("[data-fold]") };
    if (d.immediate) { e.preventDefault(); try { card.setPointerCapture(e.pointerId); } catch {} }
  });
  grid.addEventListener("pointermove", (e) => {
    if (!d) return;
    d.x = e.clientX; d.y = e.clientY;
    if (!d.active) {
      if (Math.hypot(d.x - d.sx, d.y - d.sy) < (d.immediate ? 3 : 6)) return;
      d.active = true;
      try { d.card.setPointerCapture(d.id); } catch {}
      lift({ clientX: d.sx, clientY: d.sy });
    }
    e.preventDefault();
    if (!raf) raf = requestAnimationFrame(follow);
    findTarget();
    if (!d.scroll) d.scroll = setInterval(() => {
      if (!d) return;
      if (d.y < 80) scrollBy(0, -14); else if (d.y > innerHeight - 100) scrollBy(0, 14); else return;
      findTarget();
    }, 30);
  });
  const end = () => {
    if (!d) return;
    const cur = d; d = null;
    clearInterval(cur.scroll);
    if (!cur.active) return;
    suppress = true; setTimeout(() => { suppress = false; }, 300);
    // Settle: the floating copy glides into the gap, then the real folder reappears.
    const r = cur.card.getBoundingClientRect();
    const g = cur.ghost;
    g.classList.remove("lifted"); g.classList.add("dropping");
    g.style.transform = `translate(${r.left}px, ${r.top}px) scale(1)`;
    const finish = () => {
      g.remove();
      cur.card.classList.remove("drag-gap");
      cur.card.classList.add("just-dropped");
      setTimeout(() => cur.card.classList.remove("just-dropped"), 400);
      grid.classList.remove("drag-live");
      document.body.classList.remove("dragging-folder");
      if (cur.moved) onDrop();
    };
    g.addEventListener("transitionend", finish, { once: true });
    setTimeout(() => { if (g.isConnected) finish(); }, 320);
  };
  grid.addEventListener("pointerup", end);
  grid.addEventListener("pointercancel", end);
  grid.addEventListener("click", (e) => { if (suppress) { suppress = false; e.preventDefault(); e.stopPropagation(); } }, true);
  grid.addEventListener("dragstart", (e) => e.preventDefault());
}

// Direct drag on the normal folder grid: hold the left mouse button on a
// folder and move it. A plain click still opens the folder. (On phones a
// finger swipe scrolls the page, so phones use Arrange instead.)
function bindFolderDrag(grid, ctx) {
  if (!grid || grid.dataset.dragBound) return;
  grid.dataset.dragBound = "1";
  const SEL = ".cat-card[data-cat], .cat-card[data-sub]";
  physicalDrag(grid, {
    selector: SEL,
    start: (e) => e.pointerType !== "touch" && e.button === 0,
    onDrop: () => {
      saveFolderOrder(ctx, [...grid.querySelectorAll(SEL)].map((x) => x.querySelector(".cat-name").textContent));
      const sel = document.querySelector("[data-fold-sort]");
      if (sel) sel.value = "custom";

    },
  });
}

// Arrange mode: drag with mouse, finger or pen, or use the arrows.
function bindArrange(grid, ctx) {
  if (!grid || grid.dataset.bound) return;
  grid.dataset.bound = "1";
  const save = () => saveFolderOrder(ctx, [...grid.querySelectorAll("[data-fold]")].map((x) => x.dataset.fold));
  grid.addEventListener("click", (e) => {
    const b = e.target.closest("[data-move]");
    if (!b) return;
    const card = b.closest("[data-fold]");
    const sibs = [...grid.children];
    const before = new Map(sibs.map((x) => [x, x.getBoundingClientRect()]));
    if (+b.dataset.move < 0 && card.previousElementSibling) card.previousElementSibling.before(card);
    else if (+b.dataset.move > 0 && card.nextElementSibling) card.nextElementSibling.after(card);
    for (const x of sibs) {   // slide instead of jump
      const o = before.get(x), n = x.getBoundingClientRect();
      if (o.left === n.left && o.top === n.top) continue;
      x.animate([{ transform: `translate(${o.left - n.left}px, ${o.top - n.top}px)` }, { transform: "none" }], { duration: 220, easing: "cubic-bezier(.2,.8,.2,1)" });
    }
    save();
    b.focus();
  });
  physicalDrag(grid, {
    selector: "[data-fold]",
    start: (e) => !e.target.closest("button") && !(e.pointerType === "mouse" && e.button !== 0),
    onDrop: save,
  });
}
const fmtDay = (d) => (d ? new Date(d + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");

// Shared document table (used by the Months view, All files and the employee page).
function docTableHtml(rows, { admin = true, showMonth = true, showCategory = true, group = false } = {}) {
  let lastOwner = null;
  const cols = 5 + (admin ? 2 : 1) + (showMonth ? 1 : 0) + (showCategory ? 1 : 0);
  pruneSelection("docs", rows.map((d) => d.id));
  const body = rows.map((d) => {
    let groupRow = "";
    if (group && admin && d.owner_id !== lastOwner) {
      lastOwner = d.owner_id;
      const n = rows.filter((r) => r.owner_id === d.owner_id).length;
      groupRow = `<tr class="group"><td colspan="${cols}">${esc(d.owner?.full_name || d.owner?.email || "Unknown")} <span class="faint small" style="font-weight:500">· ${n} document${n === 1 ? "" : "s"}</span></td></tr>`;
    }
    const v = d.latest;
    return `${groupRow}<tr class="${state.flash.has(d.id) ? "flash" : ""} ${selection.docs.has(d.id) ? "selected" : ""}">
      ${selCell("docs", d.id)}
      ${admin ? `<td><div class="person">${avatarHtml(d.owner)}<div><div>${esc(d.owner?.full_name || "")}</div><div class="email">${esc(accountOf(d.owner))}</div></div></div></td>` : ""}
      <td><div class="doc-cell">${fileIcon(v?.file_ext)}<div><div class="title renamable" data-rename-doc="${d.id}" title="${esc(d.title)} (double-click to rename)">${esc(d.title)}</div><div class="file">${esc(v?.original_filename || "Upload incomplete")}${v ? ` · ${fmtSize(v.size_bytes)}` : ""}</div>${v?.note ? `<div class="small muted" style="margin-top:2px">“${esc(v.note)}”</div>` : ""}${!admin && d.admin_note ? `<div class="small" style="margin-top:2px;color:var(--amber)">Admin: ${esc(d.admin_note)}</div>` : ""}</div></div></td>
      ${showMonth ? `<td class="nowrap">${esc(monthShort(monthKeyOf(d.period_month)))}</td>` : ""}
      ${showCategory ? `<td>${catChip(d.category)}${d.subfolder ? `<div class="small muted sub-path">› ${esc(subLabel(d.subfolder))}</div>` : ""}</td>` : ""}
      <td><span class="vtag">v${d.latest_version}</span></td>
      <td class="nowrap">${v ? `${fmtDate(v.uploaded_at)}<div class="small faint">${relTime(v.uploaded_at)}</div>` : ""}</td>
      <td>${admin
        ? `<select class="status-select" data-status="${d.id}" aria-label="Status">${Object.entries(STATUSES).map(([k, l]) => `<option value="${k}" ${k === d.status ? "selected" : ""}>${l}</option>`).join("")}</select>`
        : badge(d.status, STATUSES[d.status])}</td>
      <td class="actions">
        <button class="icon-btn" data-act="preview" data-doc="${d.id}" title="Preview" ${v ? "" : "disabled"}>${icon("eye")}</button>
        ${admin ? `<button class="icon-btn" data-act="open" data-doc="${d.id}" title="Open in new tab" ${v ? "" : "disabled"}>${icon("external")}</button>` : ""}
        <button class="icon-btn" data-act="download" data-doc="${d.id}" title="Download" ${v ? "" : "disabled"}>${icon("download")}</button>
        <button class="icon-btn" data-act="history" data-doc="${d.id}" title="Version history (${d.versions.length})">${icon("history")}</button>
        <button class="icon-btn" data-act="rename" data-doc="${d.id}" title="Rename">${icon("edit")}</button>
        <button class="icon-btn" data-act="move" data-doc="${d.id}" title="Change month, folder or subfolder">${icon("folder")}</button>
        ${admin ? `<button class="icon-btn danger" data-act="trash" data-doc="${d.id}" title="Move to trash">${icon("trash")}</button>` : `<button class="btn sm" data-act="new-version" data-doc="${d.id}">${icon("upload")} New version</button>`}
      </td></tr>`;
  }).join("");
  const th = (key, label) => `<th class="sortable" data-sort="${key}">${label}${state.sort.key === key ? `<span class="arrow">${state.sort.dir > 0 ? "▲" : "▼"}</span>` : ""}</th>`;
  return `${bulkBarHtml("docs")}<table class="data selectable"><thead><tr>
    ${selHead("docs", rows.map((d) => d.id))}${admin ? th("employee", "Employee") : ""}${th("title", "Document")}${showMonth ? th("month", "Month") : ""}${showCategory ? th("category", "Folder") : ""}${th("version", "Version")}${th("uploaded", "Uploaded")}${th("status", "Status")}<th></th>
  </tr></thead><tbody>${body}</tbody></table>`;
}


// ---------------------------------------------------------------------
// Select several rows (tick boxes) and act on them together
// ---------------------------------------------------------------------
const selection = { lb: new Set(), docs: new Set(), trash: new Set() };
const selCell = (scope, id) => `<td class="sel-cell" data-label=""><input type="checkbox" class="row-check" data-sel="${scope}" value="${id}" ${selection[scope].has(id) ? "checked" : ""} aria-label="Select this row"></td>`;
const selHead = (scope, ids) => { const n = ids.filter((id) => selection[scope].has(id)).length; return `<th class="sel-cell"><input type="checkbox" class="row-check" data-sel-all="${scope}" ${n && n === ids.length ? "checked" : ""} aria-label="Select all" title="Select all"></th>`; };
function pruneSelection(scope, visibleIds) {
  const keep = new Set(visibleIds);
  for (const id of [...selection[scope]]) if (!keep.has(id)) selection[scope].delete(id);
}

function bulkBarHtml(scope) {
  const n = selection[scope].size;
  const admin = state.view === "admin";
  const inner = scope === "trash"
    ? `<button class="btn sm" data-bulk="trash-restore">${icon("restore")} Restore</button>
       <button class="btn sm danger" data-bulk="trash-purge">${icon("trash")} Delete forever</button>`
    : scope === "lb"
    ? `<label class="bulk-status">${icon("check")}<select data-bulk-status="lb" aria-label="Change status of the selected entries"><option value="">Change status…</option>${LB_STATUSES.map((t) => `<option>${t}</option>`).join("")}</select></label>
       <button class="btn sm" data-bulk="lb-download">${icon("download")} Download Excel</button>
       ${hasLogbook() ? `<button class="btn sm danger" data-bulk="lb-delete">${icon("trash")} Delete</button>` : ""}`
    : `${admin ? `<label class="bulk-status">${icon("check")}<select data-bulk-status="docs" aria-label="Change status of the selected files"><option value="">Change status…</option>${Object.entries(STATUSES).map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>` : ""}
       <button class="btn sm" data-bulk="docs-download">${icon("download")} Download</button>
       ${admin ? `<button class="btn sm danger" data-bulk="docs-trash">${icon("trash")} Move to trash</button>` : ""}`;
  return `<div class="bulk-bar" data-bulk-bar="${scope}" ${n ? "" : "hidden"}>
    <b class="bulk-count">${n} selected</b>${inner}
    <button class="btn sm ghost" data-bulk="${scope}-clear">Clear</button>
  </div>`;
}

function refreshSelectionUi(table, scope) {
  const wrap = table.closest(".table-wrap") || table.parentElement;
  const boxes = [...table.querySelectorAll(`[data-sel="${scope}"]`)];
  boxes.forEach((b) => { b.checked = selection[scope].has(b.value); b.closest("tr")?.classList.toggle("selected", b.checked); });
  const all = table.querySelector(`[data-sel-all="${scope}"]`);
  if (all) { const n = boxes.filter((b) => b.checked).length; all.checked = n > 0 && n === boxes.length; all.indeterminate = n > 0 && n < boxes.length; }
  const bar = wrap.querySelector(`[data-bulk-bar="${scope}"]`);
  if (bar) { bar.hidden = !selection[scope].size; bar.querySelector(".bulk-count").textContent = `${selection[scope].size} selected`; }
}

document.addEventListener("change", (e) => {
  const one = e.target.closest("[data-sel]"), all = e.target.closest("[data-sel-all]"), st = e.target.closest("[data-bulk-status]");
  if (one) {
    const scope = one.dataset.sel;
    if (one.checked) selection[scope].add(one.value); else selection[scope].delete(one.value);
    refreshSelectionUi(one.closest("table"), scope);
  } else if (all) {
    const scope = all.dataset.selAll, table = all.closest("table");
    table.querySelectorAll(`[data-sel="${scope}"]`).forEach((b) => { if (all.checked) selection[scope].add(b.value); else selection[scope].delete(b.value); });
    refreshSelectionUi(table, scope);
  } else if (st && st.value) {
    const value = st.value; st.value = "";
    bulkStatus(st.dataset.bulkStatus, value);
  }
});
// Shift-click a box to tick everything between it and the last one you ticked.
let lastSelBox = null;
document.addEventListener("click", (e) => {
  const box = e.target.closest("[data-sel]");
  if (box && e.shiftKey && lastSelBox && lastSelBox.dataset.sel === box.dataset.sel && lastSelBox.isConnected) {
    const boxes = [...box.closest("table").querySelectorAll(`[data-sel="${box.dataset.sel}"]`)];
    const [a, b] = [boxes.indexOf(lastSelBox), boxes.indexOf(box)].sort((x, y) => x - y);
    if (a >= 0) boxes.slice(a, b + 1).forEach((x) => (box.checked ? selection[x.dataset.sel].add(x.value) : selection[x.dataset.sel].delete(x.value)));
    setTimeout(() => refreshSelectionUi(box.closest("table"), box.dataset.sel));
  }
  if (box) lastSelBox = box;
  const btn = e.target.closest("[data-bulk]");
  if (btn) bulkAction(btn.dataset.bulk);
});

const selectedEntries = () => state.logbook.filter((x) => selection.lb.has(x.id));
const selectedDocs = () => state.docs.filter((d) => selection.docs.has(d.id));

async function bulkStatus(scope, value) {
  const ids = [...selection[scope]];
  if (!ids.length) return;
  const label = scope === "lb" ? value : STATUSES[value];
  if (!(await confirmDialog({ title: `Mark ${ids.length} as ${label}?`, body: `The status of the ${ids.length} selected ${scope === "lb" ? `entr${ids.length === 1 ? "y" : "ies"}` : `file${ids.length === 1 ? "" : "s"}`} becomes <b>${esc(label)}</b>.`, confirmText: "Change status" }))) return;
  const { error } = await sb.from(scope === "lb" ? "logbook_entries" : "documents").update({ status: value }).in("id", ids);
  if (error) return toast(error.message, "error");
  toast(`${ids.length} marked ${label}`, "success");
  await loadData(); refreshView();
}

async function bulkAction(act) {
  if (act.endsWith("-clear")) {
    const scope = act.split("-")[0];
    selection[scope].clear();
    document.querySelectorAll(`[data-sel="${scope}"]`).forEach((b) => refreshSelectionUi(b.closest("table"), scope));
    return;
  }
  if (act === "lb-download") {
    const list = selectedEntries();
    if (list.length) downloadLogbookXlsx(list, `logbook-${list.length}-selected`);
    return;
  }
  if (act === "lb-delete") {
    const list = selectedEntries();
    if (!list.length) return;
    const ok = await confirmDialog({ title: `Delete ${list.length} entr${list.length === 1 ? "y" : "ies"}?`, body: `${list.slice(0, 5).map((x) => `• ${esc(x.entry_type)} · ${esc(x.agency || x.school || x.supplier || x.description || "")} · ${esc(fmtDay(x.entry_date))}`).join("<br>")}${list.length > 5 ? `<br>…and ${list.length - 5} more` : ""}<br><br>This can't be undone. Tip: press <b>Download Excel</b> first if you want a copy.`, confirmText: `Delete ${list.length}`, danger: true });
    if (!ok) return;
    const { error } = await sb.from("logbook_entries").delete().in("id", list.map((x) => x.id));
    if (error) return toast(error.message, "error");
    selection.lb.clear();
    toast(`${list.length} entr${list.length === 1 ? "y" : "ies"} deleted`, "success");
    await loadData(); return refreshView();
  }
  if (act === "docs-download") return downloadDocsZip(selectedDocs());
  if (act === "trash-restore" || act === "trash-purge") {
    const list = state.docs.filter((d) => selection.trash.has(d.id));
    if (!list.length) return;
    const names = `${list.slice(0, 5).map((d) => `• ${esc(d.title)}`).join("<br>")}${list.length > 5 ? `<br>…and ${list.length - 5} more` : ""}`;
    if (act === "trash-restore") {
      const { error } = await sb.from("documents").update({ deleted_at: null }).in("id", list.map((d) => d.id));
      if (error) return toast(error.message, "error");
      toast(`${list.length} restored`, "success");
    } else {
      const nv = list.reduce((n, d) => n + d.versions.length, 0);
      const ok = await confirmDialog({ title: `Delete ${list.length} file${list.length === 1 ? "" : "s"} forever?`, body: `${names}<br><br>This permanently deletes them and all ${nv} stored file versions. This cannot be undone.`, confirmText: "Delete forever", danger: true, requireCheck: "I understand these files can't be recovered" });
      if (!ok) return;
      const paths = list.flatMap((d) => d.versions.map((v) => v.storage_path));
      for (let i = 0; i < paths.length; i += 100) {
        const { error: sErr } = await sb.storage.from(BUCKET).remove(paths.slice(i, i + 100));
        if (sErr) return toast(`Could not delete files: ${sErr.message}`, "error");
      }
      const { error } = await sb.from("documents").delete().in("id", list.map((d) => d.id));
      if (error) return toast(error.message, "error");
      toast(`${list.length} deleted permanently`, "success");
    }
    selection.trash.clear();
    await loadData(); return refreshView();
  }
  if (act === "docs-trash") {
    const list = selectedDocs();
    if (!list.length) return;
    const ok = await confirmDialog({ title: `Move ${list.length} file${list.length === 1 ? "" : "s"} to the trash?`, body: `${list.slice(0, 5).map((d) => `• ${esc(d.title)}`).join("<br>")}${list.length > 5 ? `<br>…and ${list.length - 5} more` : ""}<br><br>Employees will no longer see them. You can restore them from the Trash.`, confirmText: "Move to trash", danger: true });
    if (!ok) return;
    const { error } = await sb.from("documents").update({ deleted_at: new Date().toISOString() }).in("id", list.map((d) => d.id));
    if (error) return toast(error.message, "error");
    selection.docs.clear();
    toast(`${list.length} moved to trash`, "success");
    await loadData(); return refreshView();
  }
}

// One file downloads directly; several go into one zip.
async function downloadDocsZip(list) {
  list = list.filter((d) => d.latest);
  if (!list.length) return;
  if (list.length === 1) return downloadVersion(list[0].latest);
  const safe = (t) => String(t || "").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "untitled";
  const m = openModal(`<div class="modal-head">${icon("download")}<h2>Preparing ${list.length} files</h2></div><div class="modal-body"><p id="dz-msg">Loading…</p><div class="meter"><span id="dz-bar" style="width:2%"></span></div></div>`);
  const msg = $("#dz-msg", m.el), bar = $("#dz-bar", m.el);
  try {
    const { default: JSZip } = await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm");
    const zip = new JSZip(), used = new Set();
    let done = 0, failed = 0;
    for (const d of list) {
      const v = d.latest;
      const { data, error } = await sb.storage.from(BUCKET).download(v.storage_path);
      if (error || !data) failed++;
      else {
        let name = `${safe(d.title)}.${v.file_ext}`, i = 2;
        while (used.has(name.toLowerCase())) name = `${safe(d.title)} (${i++}).${v.file_ext}`;
        used.add(name.toLowerCase());
        zip.file(name, data);
      }
      done++;
      msg.textContent = `Adding files… ${done} of ${list.length}`;
      bar.style.width = `${Math.max(2, (done / list.length) * 90)}%`;
    }
    const blob = await zip.generateAsync({ type: "blob" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `${safe(COMPANY_NAME)} files ${localDay(new Date().toISOString())}.zip`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    m.close();
    toast(failed ? `Downloaded, but ${failed} file${failed === 1 ? "" : "s"} could not be added` : `${list.length} files downloaded as a zip`, failed ? "error" : "success");
  } catch (e) {
    m.close(); toast(`Download failed: ${e.message || e}`, "error");
  }
}

function sortDocs(rows) {
  const { key, dir } = state.sort;
  const val = (d) => ({
    employee: (d.owner?.full_name || "").toLowerCase(),
    title: d.title.toLowerCase(),
    month: d.period_month || "",
    category: (d.category || "").toLowerCase(),
    version: d.latest_version,
    uploaded: d.latest ? new Date(d.latest.uploaded_at).getTime() : 0,
    status: d.status,
  }[key]);
  return rows.sort((a, b) => {
    if (state.group) {
      const g = (a.owner?.full_name || "").localeCompare(b.owner?.full_name || "");
      if (g) return g;
    }
    const x = val(a), y = val(b);
    return (x > y ? 1 : x < y ? -1 : 0) * dir;
  });
}

function bindSortHeaders(wrap, rerender) {
  wrap.querySelectorAll("th[data-sort]").forEach((h) => h.addEventListener("click", () => {
    const k = h.dataset.sort;
    state.sort = state.sort.key === k ? { key: k, dir: -state.sort.dir } : { key: k, dir: ["uploaded", "version", "month"].includes(k) ? -1 : 1 };
    rerender();
  }));
}

// Handles the row buttons of any document table.
async function onDocAction(e) {
  const b = e.target.closest("[data-act]");
  if (!b) return false;
  const doc = state.docs.find((d) => d.id === b.dataset.doc);
  if (!doc) return false;
  const act = b.dataset.act;
  if (act === "preview" && doc.latest) previewVersion(doc, doc.latest);
  else if (act === "open" && doc.latest) openVersion(doc.latest);
  else if (act === "download" && doc.latest) downloadVersion(doc.latest);
  else if (act === "history") showHistory(doc);
  else if (act === "move") openMoveDialog(doc);
  else if (act === "rename") openRenameDialog(doc);
  else if (act === "new-version") { const p = $("#picker-version"); if (p) { p.dataset.doc = doc.id; p.click(); } }
  else if (act === "trash") {
    const ok = await confirmDialog({
      title: "Move to trash?",
      body: `“<b>${esc(doc.title)}</b>” from ${esc(doc.owner?.full_name || "")} and its ${doc.versions.length} version${doc.versions.length === 1 ? "" : "s"} will move to the Trash. The employee will no longer see it. You can restore it from the Trash tab.`,
      confirmText: "Move to trash",
      danger: true,
    });
    if (!ok) return true;
    const { error } = await sb.from("documents").update({ deleted_at: new Date().toISOString() }).eq("id", doc.id);
    if (error) { toast(error.message, "error"); return true; }
    toast("Moved to trash", "success");
    await loadData(); refreshView();
  }
  return true;
}

// Double-click a file's name to rename it right there. Enter saves, Esc cancels.
document.addEventListener("dblclick", (e) => {
  const el = e.target.closest("[data-rename-doc]");
  if (!el || el.querySelector("input")) return;
  const doc = state.docs.find((d) => d.id === el.dataset.renameDoc);
  if (!doc) return;
  getSelection()?.removeAllRanges();
  const old = doc.title;
  el.classList.add("editing");
  el.innerHTML = `<input class="input rename-inline" maxlength="200" aria-label="New name">`;
  const inp = el.querySelector("input");
  inp.value = old;
  inp.focus(); inp.select();
  let done = false;
  const finish = async (save) => {
    if (done) return; done = true;
    const title = inp.value.replace(/\s+/g, " ").trim().slice(0, 200);
    el.classList.remove("editing");
    if (!save || !title || title === old) { el.textContent = old; return; }
    el.textContent = title;
    const { error } = await sb.from("documents").update({ title }).eq("id", doc.id);
    if (error) { el.textContent = old; return toast(error.message, "error"); }
    doc.title = title;
    toast("Renamed", "success");
    await loadData(); refreshView();
  };
  inp.addEventListener("keydown", (k) => { if (k.key === "Enter") { k.preventDefault(); finish(true); } else if (k.key === "Escape") finish(false); });
  inp.addEventListener("blur", () => finish(true));
  inp.addEventListener("click", (k) => k.stopPropagation());
});

// Rename a file's display name (the original file name is kept in the history).
function openRenameDialog(doc) {
  const m = openModal(`
    <div class="modal-head">${icon("edit")}<h2>Rename</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <form class="modal-body" id="rn-form">
      <label class="field">Name<input class="input" id="rn-title" maxlength="200" required value="${esc(doc.title)}"></label>
      ${doc.latest?.original_filename ? `<p class="small muted" style="margin:8px 0 0;overflow-wrap:anywhere">Uploaded file: ${esc(doc.latest.original_filename)}</p>` : ""}
      <div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">
        <button type="button" class="btn sm ghost" data-rn="clean">${icon("refresh")} Tidy name</button>
      </div>
    </form>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="rn-ok">Save</button></div>`);
  const inp = $("#rn-title", m.el);
  setTimeout(() => { inp.focus(); inp.select(); }, 50);
  // "Tidy name": underscores to spaces, squeeze repeated spaces, drop a trailing file extension.
  m.el.querySelector("[data-rn=clean]").addEventListener("click", () => {
    inp.value = inp.value.replace(/\.(xlsx?|xlsm|csv|pdf|docx?|pptx?|jpe?g|png|zip)$/i, "").replace(/[_]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200);
    inp.focus();
  });
  const save = async () => {
    const title = inp.value.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!title) return toast("Type a name", "error");
    if (title === doc.title) return m.close();
    const { error } = await sb.from("documents").update({ title }).eq("id", doc.id);
    if (error) return toast(error.message, "error");
    m.close();
    toast("Renamed", "success");
    await loadData(); refreshView();
  };
  $("#rn-ok", m.el).addEventListener("click", save);
  $("#rn-form", m.el).addEventListener("submit", (e) => { e.preventDefault(); save(); });
}

function openMoveDialog(doc) {
  const m = openModal(`
    <div class="modal-head">${icon("folder")}<h2>Change month or folder</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body"><p class="muted" style="margin-top:0">“${esc(doc.title)}”</p>
      <div class="form-grid">
        <label class="field">Month<input type="month" class="input" id="mv-month" value="${esc(monthKeyOf(doc.period_month))}" required></label>
        <label class="field">Folder<select class="select" id="mv-cat">${categoryOptions(doc.category)}</select></label>
        <label class="field">Subfolder<select class="select" id="mv-sub">${subOptions(doc.category, doc.subfolder || "")}</select></label>
      </div></div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="mv-ok">Save</button></div>`);
  $("#mv-cat", m.el).addEventListener("change", (e) => { $("#mv-sub", m.el).innerHTML = subOptions(e.target.value, ""); });
  $("#mv-ok", m.el).addEventListener("click", async () => {
    const month = $("#mv-month", m.el).value;
    if (!month) return toast("Pick a month", "error");
    const { error } = await sb.from("documents").update({ period_month: `${month}-01`, category: $("#mv-cat", m.el).value, subfolder: $("#mv-sub", m.el).value }).eq("id", doc.id);
    if (error) return toast(error.message, "error");
    m.close();
    toast("Moved", "success");
    await loadData(); refreshView();
  });
}

// ---------------------------------------------------------------------
// Employee portal
// ---------------------------------------------------------------------
function renderEmployee() {
  state.view = "employee";
  appEl.innerHTML = shellHtml("emp-tabs", "emp-body");
  bindTopbar();
  bindShell();
  $("#emp-tabs").addEventListener("click", (e) => {
    if (e.target.closest("[data-more]")) return openMoreSheet();
    const b = e.target.closest("[data-tab]");
    if (b?.dataset.tab === "months") return openMonthsHome();
    if (b && b.dataset.tab !== state.empTab) goSection(b.dataset.tab);
  });
  const pickerV = $("#picker-version");
  pickerV.addEventListener("change", () => {
    const docId = pickerV.dataset.doc;
    const files = [...pickerV.files];
    pickerV.value = "";
    if (state.empTab !== "files") { state.empTab = "files"; renderEmployeeTab(); }
    addToQueue(files, docId);
  });
  renderEmployeeTab();
}

function renderEmployeeTabs() {
  const t = state.empTab;
  $("#emp-tabs").innerHTML = navItem("home", t === "home")
    + navGroup("Files")
    + navItem("files", t === "files", myDocs().length) + navItem("months", t === "months")
    + navGroup("Business")
    + (hasLogbook() ? navItem("logbook", t === "logbook", state.logbook.length) : "")
    + navItem("directory", t === "directory", state.contacts.length, false, "secondary") + navItem("permits", t === "permits", null, false, "secondary")
    + navGroup("Help")
    + navItem("guide", t === "guide", null, false, "secondary")
    + `<button class="tab more-tab ${["directory", "permits", "guide"].includes(t) ? "active" : ""}" data-more>${icon("more")}<span class="tab-label" data-short="More">More</span></button>`;
}

function renderEmployeeTab() {
  renderEmployeeTabs();
  setPageHead(state.empTab);
  const body = $("#emp-body");
  if (state.empTab === "home") return renderHomePanel(body);
  if (state.empTab === "logbook" && hasLogbook()) return renderLogbookPanel(body);
  if (state.empTab === "logbook") { state.empTab = "home"; return renderEmployeeTab(); }
  if (state.empTab === "directory") return renderDirectoryPanel(body);
  if (state.empTab === "permits") return renderPermitsPanel(body);
  if (state.empTab === "guide") return renderGuidePanel(body);
  if (state.empTab === "months") return renderMonthsPanel(body);
  renderMyFilesPanel(body);
}

function renderMyFilesPanel(body) {
  body.innerHTML = `<div class="stack">
    <section class="card">
      <div class="card-head"><h2>Upload files</h2><span class="small muted">Excel (.xlsx, .xls, .xlsm), CSV, PDF, Word, TXT, PNG, JPG · up to 50 MB each</span></div>
      <div class="card-body">
        <div class="dropzone" id="drop" tabindex="0" role="button" aria-label="Choose files to upload">
          <div class="big-icon">${icon("upload")}</div>
          <h3><span class="desk-only">Drag files here, or click to choose</span><span class="phone-only">Tap to choose files or photos</span></h3>
          <p>Then choose the month and folder for each file before sending.</p>
        </div>
        <input type="file" id="picker" multiple hidden accept="${ALLOWED_EXT.map((e) => "." + e).join(",")}">
        <div class="type-new"><span>No file yet? Type one here:</span>
          <button type="button" class="btn" id="new-sheet">${icon("sheet")} New sheet (Excel)</button>
          <button type="button" class="btn" id="new-note">${icon("file")} New note (text)</button></div>
        <div id="queue"></div>
      </div>
    </section>
    <section class="card">
      <div class="card-head"><h2>My submissions</h2>
        <div style="display:flex;gap:10px;align-items:center"><label class="field" style="flex-direction:row;display:flex;align-items:center;gap:8px">Month <input type="month" class="input" id="my-month" value="${esc(state.myMonth)}"></label>
        <button class="btn sm" id="my-all">All months</button><span class="small muted" id="my-count"></span></div></div>
      <div class="table-wrap" id="my-table"></div>
    </section></div>`;
  const drop = $("#drop"), picker = $("#picker");
  drop.addEventListener("click", () => picker.click());
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); picker.click(); } });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); addToQueue([...e.dataTransfer.files]); });
  picker.addEventListener("change", () => { addToQueue([...picker.files]); picker.value = ""; });
  $("#new-sheet").addEventListener("click", openNewSheet);
  $("#new-note").addEventListener("click", openNewNote);
  $("#my-month").addEventListener("change", (e) => { state.myMonth = e.target.value; updateEmployeeFiles(); });
  $("#my-all").addEventListener("click", () => { state.myMonth = ""; $("#my-month").value = ""; updateEmployeeFiles(); });
  $("#my-table").addEventListener("click", onDocAction);
  updateEmployeeFiles();
  renderQueue();
}

function updateEmployee() {
  if (!$("#emp-tabs")) return;
  renderEmployeeTabs();
  if (state.empTab === "home") return updateHome();
  if (state.empTab === "logbook") updateLogbook(); else if (state.empTab === "directory") updateDirectory(); else if (state.empTab === "permits") updatePermits(); else if (state.empTab === "months") updateMonths(); else if (state.empTab !== "guide") updateEmployeeFiles();
}

// ---------------------------------------------------------------------
// Type a new file in the portal: a sheet (rows and columns, saved as
// Excel) or a note (plain text). It joins the upload list like any file,
// so the person picks the month and folder and presses Send as usual.
// ---------------------------------------------------------------------
const colName = (i) => { let s = ""; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };
function openNewSheet() {
  let cols = 6, rows = 12;
  const m = openModal(`
    <div class="modal-head">${icon("sheet")}<h2>New sheet</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body stack">
      <label class="field"><span>File name</span><input class="input" id="ns-title" maxlength="150" placeholder="e.g. Delivery list December"></label>
      <div class="small muted">Type like in Excel. The first row is for column names. Use the arrow keys or Enter to move between boxes. Numbers like 1,250 are added up in the Total row.</div>
      <div class="ns-wrap"><table class="ns-grid" id="ns-grid"></table></div>
      <div class="ns-tools">
        <button type="button" class="btn sm" id="ns-row">${icon("plus")} Add a row</button>
        <button type="button" class="btn sm" id="ns-col">${icon("plus")} Add a column</button>
        <label class="check"><input type="checkbox" id="ns-total" checked> Show a Total row</label>
      </div>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ns-save">${icon("upload")} Add to my upload list</button></div>`, "wide-form");
  const grid = $("#ns-grid", m.el);
  const data = () => [...grid.querySelectorAll("tbody tr")].map((tr) => [...tr.querySelectorAll("input")].map((i) => i.value));
  const numOf = (v) => { const t = String(v).replace(/[,₱\s]/g, ""); return t !== "" && /^-?\d*\.?\d+$/.test(t) ? +t : null; };
  const draw = (keep = data()) => {
    grid.innerHTML = `<thead><tr><th></th>${Array.from({ length: cols }, (_, c) => `<th>${colName(c)}</th>`).join("")}</tr></thead>
      <tbody>${Array.from({ length: rows }, (_, r) => `<tr class="${r === 0 ? "ns-head" : ""}"><th>${r + 1}</th>${Array.from({ length: cols }, (_, c) => `<td><input class="ns-cell" value="${esc(keep[r]?.[c] ?? "")}" aria-label="${colName(c)}${r + 1}"></td>`).join("")}</tr>`).join("")}</tbody>
      <tfoot id="ns-foot"></tfoot>`;
    totals();
  };
  const totals = () => {
    const foot = $("#ns-foot", m.el);
    if (!$("#ns-total", m.el).checked) { foot.innerHTML = ""; return; }
    const d = data().slice(1);
    foot.innerHTML = `<tr><th>Total</th>${Array.from({ length: cols }, (_, c) => { const nums = d.map((r) => numOf(r[c])).filter((x) => x != null); return `<td>${nums.length ? esc(moneyInputValue(Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100)) : ""}</td>`; }).join("")}</tr>`;
  };
  draw([]);
  grid.addEventListener("input", totals);
  $("#ns-total", m.el).addEventListener("change", totals);
  $("#ns-row", m.el).addEventListener("click", () => { rows++; draw(); grid.querySelector("tbody tr:last-child input").focus(); });
  $("#ns-col", m.el).addEventListener("click", () => { cols++; draw(); grid.querySelector(`tbody tr:first-child td:nth-child(${cols + 1}) input`).focus(); });
  // Arrow keys and Enter, like Excel.
  grid.addEventListener("keydown", (ev) => {
    const el = ev.target;
    if (!el.classList.contains("ns-cell") || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const td = el.parentElement, tr = td.parentElement, c = [...tr.children].indexOf(td);
    let target = null;
    if (ev.key === "ArrowDown" || ev.key === "Enter") {
      if (!tr.nextElementSibling && ev.key === "Enter") { rows++; const keepC = c; draw(); target = grid.querySelector(`tbody tr:last-child`).children[keepC]?.querySelector("input"); }
      else target = tr.nextElementSibling?.children[c]?.querySelector("input");
    } else if (ev.key === "ArrowUp") target = tr.previousElementSibling?.children[c]?.querySelector("input");
    else if (ev.key === "ArrowRight" && el.selectionStart === el.value.length && el.selectionEnd === el.value.length) target = td.nextElementSibling?.querySelector("input");
    else if (ev.key === "ArrowLeft" && el.selectionStart === 0 && el.selectionEnd === 0) target = td.previousElementSibling?.querySelector("input");
    else return;
    ev.preventDefault();
    if (target) { target.focus(); target.select(); }
  });
  $("#ns-title", m.el).focus();
  $("#ns-save", m.el).addEventListener("click", async () => {
    const title = $("#ns-title", m.el).value.trim();
    if (!title) { toast("Give the sheet a file name first", "error"); return $("#ns-title", m.el).focus(); }
    let d = data();
    while (d.length && d[d.length - 1].every((v) => !v.trim())) d.pop();
    let width = 0; d.forEach((r) => r.forEach((v, i) => { if (v.trim()) width = Math.max(width, i + 1); }));
    if (!d.length || !width) return toast("The sheet is empty. Type something first.", "error");
    d = d.map((r) => r.slice(0, width));
    const aoa = d.map((r, ri) => r.map((v) => (ri > 0 && numOf(v) != null ? numOf(v) : v)));
    if ($("#ns-total", m.el).checked && d.length > 1) aoa.push(Array.from({ length: width }, (_, c) => { const nums = d.slice(1).map((r) => numOf(r[c])).filter((x) => x != null); return c === 0 && !nums.length ? "Total" : nums.length ? Math.round(nums.reduce((a, b) => a + b, 0) * 100) / 100 : ""; }));
    const XLSX = await import(SHEETJS_URL);
    const ws = XLSX.utils.aoa_to_sheet(aoa);
    for (const k of Object.keys(ws)) if (k[0] !== "!" && typeof ws[k].v === "number" && !Number.isInteger(ws[k].v)) ws[k].z = "#,##0.00"; else if (k[0] !== "!" && typeof ws[k].v === "number" && Math.abs(ws[k].v) >= 1000) ws[k].z = "#,##0";
    ws["!cols"] = Array.from({ length: width }, (_, c) => ({ wch: Math.min(50, Math.max(10, ...d.map((r) => String(r[c] || "").length + 2))) }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Sheet1");
    const buf = XLSX.write(wb, { type: "array", bookType: "xlsx" });
    const name = `${title.replace(/[\\/:*?"<>|]+/g, "-")}.xlsx`;
    m.close();
    addToQueue([new File([buf], name, { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" })]);
    $("#queue")?.scrollIntoView({ behavior: "smooth", block: "start" });
    toast("Added to your upload list. Choose the month and folder, then press Upload.", "success");
  });
}
function openNewNote() {
  const m = openModal(`
    <div class="modal-head">${icon("file")}<h2>New note</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body stack">
      <label class="field"><span>File name</span><input class="input" id="nn-title" maxlength="150" placeholder="e.g. Meeting notes Dec 23"></label>
      <label class="field"><span>Text</span><textarea class="input nn-text" id="nn-text" rows="14" placeholder="Type here…"></textarea></label>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="nn-save">${icon("upload")} Add to my upload list</button></div>`, "medium");
  $("#nn-title", m.el).focus();
  $("#nn-save", m.el).addEventListener("click", () => {
    const title = $("#nn-title", m.el).value.trim(), text = $("#nn-text", m.el).value;
    if (!title) { toast("Give the note a file name first", "error"); return $("#nn-title", m.el).focus(); }
    if (!text.trim()) return toast("The note is empty. Type something first.", "error");
    m.close();
    addToQueue([new File([text.replace(/\n/g, "\r\n")], `${title.replace(/[\\/:*?"<>|]+/g, "-")}.txt`, { type: "text/plain" })]);
    $("#queue")?.scrollIntoView({ behavior: "smooth", block: "start" });
    toast("Added to your upload list. Choose the month and folder, then press Upload.", "success");
  });
}

function addToQueue(files, targetDocId = "") {
  for (const f of files) {
    const ext = extOf(f.name);
    let error = "";
    if (!ALLOWED_EXT.includes(ext)) error = `.${ext || "?"} files aren't allowed.`;
    else if (f.size > MAX_BYTES) error = `File is ${fmtSize(f.size)}; the limit is 50 MB.`;
    else if (f.size === 0) error = "File is empty.";
    const month = state.lastMonth || thisMonthKey();
    // Suggest "new version" when a document with the same name already exists for that month.
    let target = targetDocId;
    if (!target) {
      const match = myDocs().find((d) => d.title.toLowerCase() === baseName(f.name).toLowerCase() && monthKeyOf(d.period_month) === month);
      if (match) target = match.id;
    }
    state.queue.push({ id: uuid(), file: f, ext, target: target || "new", title: baseName(f.name).slice(0, 200), month, category: state.lastCategory || CATEGORIES[0], subfolder: state.lastSub || "", note: "", status: error ? "error" : "ready", error });
  }
  renderQueue();
}

function renderQueue() {
  const q = $("#queue");
  if (!q) return;
  if (!state.queue.length) { q.innerHTML = ""; return; }
  const docOptions = [...myDocs()].sort((a, b) => (b.period_month || "").localeCompare(a.period_month || ""))
    .map((d) => `<option value="${d.id}">New version of “${esc(d.title)}” · ${esc(monthShort(monthKeyOf(d.period_month)))} · ${esc(d.category)} (now v${d.latest_version})</option>`).join("");
  const ready = state.queue.filter((x) => x.status === "ready").length;
  const busy = state.queue.some((x) => x.status === "uploading");
  q.innerHTML = `<div class="queue">${state.queue.map((it) => `
    <div class="q-item" data-q="${it.id}">
      ${fileIcon(it.ext)}
      <div class="q-main">
        <div class="q-row"><span class="q-name">${esc(it.file.name)}</span><span class="small muted">${fmtSize(it.file.size)}</span>
          <span style="flex:1"></span>
          ${it.status === "uploading" ? `<span class="q-status"><span class="spinner sm"></span> Uploading…</span>` : ""}
          ${it.status === "done" ? `<span class="q-status ok">${icon("check")} Uploaded</span>` : ""}
          ${it.status === "error" ? `<span class="q-status err">${esc(it.error)}</span>` : ""}
          ${it.status !== "uploading" ? `<button class="icon-btn" data-q-remove title="Remove">${icon("x")}</button>` : ""}
        </div>
        ${it.status === "ready" ? `
        <div class="q-row"><select class="select" data-q-field="target"><option value="new">Save as a new document</option>${docOptions}</select></div>
        <div class="q-row" data-new-only ${it.target !== "new" ? "hidden" : ""}>
          <input class="input" data-q-field="title" placeholder="Document name" value="${esc(it.title)}" maxlength="200" style="flex:2 1 220px">
          <label class="inline-field">Month <input type="month" class="input" data-q-field="month" value="${esc(it.month)}" required></label>
          <label class="inline-field">Folder <select class="select" data-q-field="category">${categoryOptions(it.category)}</select></label>
          ${subPaths(it.category).length ? `<label class="inline-field">Subfolder <select class="select" data-q-field="subfolder">${subOptions(it.category, it.subfolder)}</select></label>` : ""}
        </div>
        <div class="q-row"><input class="input" data-q-field="note" placeholder="Optional note for the administrator" value="${esc(it.note)}" maxlength="500"></div>` : ""}
      </div>
    </div>`).join("")}</div>
    <div class="queue-actions">
      <button class="btn" id="q-clear" ${busy ? "disabled" : ""}>Clear list</button>
      <button class="btn primary" id="q-go" ${!ready || busy ? "disabled" : ""}>${icon("upload")} Upload ${ready || ""} file${ready === 1 ? "" : "s"}</button>
    </div>`;
  q.querySelectorAll(".q-item").forEach((row) => {
    const it = state.queue.find((x) => x.id === row.dataset.q);
    const sel = row.querySelector('[data-q-field="target"]');
    if (sel) sel.value = myDocs().some((d) => d.id === it.target) ? it.target : "new";
    row.querySelectorAll("[data-q-field]").forEach((inp) => {
      const handler = () => {
        it[inp.dataset.qField] = inp.value;
        if (inp.dataset.qField === "target") row.querySelector("[data-new-only]").hidden = inp.value !== "new";
        if (inp.dataset.qField === "category" && inp.type !== "text") { it.subfolder = ""; renderQueue(); }
      };
      inp.addEventListener("input", handler);
      inp.addEventListener("change", handler);
    });
    row.querySelector("[data-q-remove]")?.addEventListener("click", () => { state.queue = state.queue.filter((x) => x !== it); renderQueue(); });
  });
  $("#q-clear")?.addEventListener("click", () => { state.queue = []; renderQueue(); });
  $("#q-go")?.addEventListener("click", uploadQueue);
}

async function uploadQueue() {
  const uid = state.profile.id;
  const items = state.queue.filter((x) => x.status === "ready");
  const missing = items.find((x) => x.target === "new" && !/^\d{4}-\d{2}$/.test(x.month || ""));
  if (missing) return toast(`Choose a month for ${missing.file.name}`, "error");
  for (const it of items) { it.status = "uploading"; }
  renderQueue();
  let ok = 0;
  for (const it of items) {
    try {
      let docId = it.target;
      if (docId === "new" || !myDocs().some((d) => d.id === docId)) {
        const title = (it.title || baseName(it.file.name)).trim().slice(0, 200) || it.file.name;
        const { data, error } = await sb.from("documents").insert({ owner_id: uid, title, period_month: `${it.month}-01`, category: it.category || "Other", subfolder: cleanPath(it.subfolder) }).select().single();
        if (error) throw error;
        docId = data.id;
        state.lastMonth = it.month;
        state.lastCategory = it.category;
        state.lastSub = it.subfolder || "";
        bumpFolderUse(it.category || "Other");
        if (cleanPath(it.subfolder)) bumpFolderUse(`${it.category || "Other"}/${cleanPath(it.subfolder)}`);
      }
      const path = `${uid}/${docId}/${uuid()}.${it.ext}`;
      const { error: upErr } = await sb.storage.from(BUCKET).upload(path, it.file, {
        upsert: false,
        contentType: it.file.type || "application/octet-stream",
        cacheControl: "3600",
      });
      if (upErr) throw upErr;
      const { error: vErr } = await sb.from("document_versions").insert({
        document_id: docId, owner_id: uid, storage_path: path, original_filename: it.file.name,
        file_ext: it.ext, mime_type: it.file.type || null, size_bytes: it.file.size, note: it.note.trim() || null,
      });
      if (vErr) throw vErr;
      it.status = "done";
      ok++;
    } catch (e) {
      console.error(e);
      it.status = "error";
      it.error = `Upload failed: ${e.message || e}`;
    }
    renderQueue();
  }
  if (ok) toast(`${ok} file${ok === 1 ? "" : "s"} uploaded`, "success");
  await loadData();
  refreshView();
  setTimeout(() => { state.queue = state.queue.filter((x) => x.status !== "done"); renderQueue(); }, 2500);
}

function updateEmployeeFiles() {
  const t = $("#my-table");
  if (!t) return;
  let docs = [...myDocs()];
  if (state.myMonth) docs = docs.filter((d) => monthKeyOf(d.period_month) === state.myMonth);
  docs = sortDocs(docs);
  $("#my-count").textContent = `${docs.length} document${docs.length === 1 ? "" : "s"}${state.myMonth ? ` in ${monthLabel(state.myMonth)}` : ""}`;
  if (!docs.length) {
    t.innerHTML = `<div class="empty">${icon("file")}<div>${myDocs().length ? "Nothing uploaded for this month yet." : "You haven't uploaded anything yet."}</div></div>`;
  } else {
    t.innerHTML = docTableHtml(docs, { admin: false });
    bindSortHeaders(t, updateEmployeeFiles);
  }
  if (!state.queue.some((x) => x.status === "uploading")) renderQueue();
}

// ---------------------------------------------------------------------
// Admin dashboard
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// App shell: left sidebar (computer and tablet), bottom bar (phone)
// ---------------------------------------------------------------------
const SECTIONS = {
  home: { icon: "home", label: "Home", short: "Home", title: "Home", desc: "Today at a glance: what needs attention, key numbers and shortcuts." },
  months: { icon: "calendar", label: "Months", short: "Months", title: "Months", desc: "Browse files by month, then by folder and subfolder." },
  all: { icon: "files", label: "All files", short: "Files", title: "All files", desc: "Search and filter every file your team has uploaded." },
  mine: { icon: "upload", label: "Upload & my files", short: "Upload", title: "Upload & my files", desc: "Send your own files and see everything you've uploaded." },
  files: { icon: "upload", label: "Upload & my files", short: "My files", title: "Upload & my files", desc: "Send your files and see everything you've uploaded." },
  logbook: { icon: "book", label: "Agency logbook", short: "Logbook", title: "Agency logbook", desc: "Record collections, purchases, bids, deliveries and invoices." },
  directory: { icon: "contacts", label: "Directory", short: "Directory", title: "Directory", desc: "Agencies, schools, suppliers and customers with their contact details." },
  permits: { icon: "shield", label: "Permits & certificates", short: "Permits", title: "Permits & certificates", desc: "Eligibility documents and when they expire." },
  employees: { icon: "users", label: "Employees & logins", short: "Employees", title: "Employees & logins", desc: "Create logins, reset passwords and choose who has access." },
  activity: { icon: "history", label: "Activity history", short: "Activity", title: "Activity history", desc: "Who did what and when: uploads, renames, logbook changes, sign-ins and more." },
  trash: { icon: "trash", label: "Trash", short: "Trash", title: "Trash", desc: "Deleted files. Restore them, or delete them forever." },
  guide: { icon: "help", label: "Guide", short: "Guide", title: "Guide", desc: "Step-by-step help for every part of the portal." },
};
const sidebarCollapsed = () => { const v = localStorage.getItem("imes-sidebar"); return v ? v === "collapsed" : innerWidth < 1100; };

function shellHtml(navId, bodyId) {
  return `<div class="app-shell ${sidebarCollapsed() ? "collapsed" : ""}" id="shell">
    <aside class="sidebar" aria-label="Main menu">
      <div class="sb-brand"><div class="brand-logo"><img src="icons/icon-192.png" alt=""></div><span class="sb-name">${esc(COMPANY_NAME)}</span></div>
      <nav class="tabs" id="${navId}"></nav>
      <div class="sb-foot">
        ${state.view === "admin" ? `<button class="sb-item" id="sb-backup" data-tip-sub="Every file and list, in one zip">${icon("download")}<span class="sb-label">Download a backup</span></button>` : ""}
        <button class="sb-item" id="sb-layout" data-tip-sub="Show lists as a table or as boxes">${icon("layout")}<span class="sb-label">Layout</span></button>
        <button class="sb-item" id="sb-app" data-tip-sub="Install the app and turn on notifications">${icon("bell")}<span class="sb-label">Phone app and alerts</span></button>
        <button class="sb-item" id="sb-collapse" data-tip="Expand menu" data-tip-sub="Show the names next to the icons">${icon("sidebar")}<span class="sb-label">Collapse menu</span></button>
      </div>
    </aside>
    <div class="main-col">
      ${topbar()}
      <main class="page">
        <div class="page-head" id="page-head"></div>
        <div id="${bodyId}"></div>
        <input type="file" id="picker-version" hidden accept="${ALLOWED_EXT.map((e) => "." + e).join(",")}">
      </main>
    </div>
  </div>`;
}

// Hover labels for the collapsed (icons only) sidebar. A floating label is
// used because the sidebar itself clips anything that sticks out of it.
function bindSidebarTips() {
  const side = $(".sidebar");
  if (!side) return;
  let tip = $("#sb-tip");
  if (!tip) { tip = document.createElement("div"); tip.id = "sb-tip"; tip.className = "sb-tip"; tip.setAttribute("role", "tooltip"); document.body.appendChild(tip); }
  const show = (el) => {
    if (!$("#shell")?.classList.contains("collapsed") || innerWidth <= 720) return;
    const label = el.dataset.tip || el.querySelector(".sb-label, .tab-label")?.textContent;
    if (!label) return;
    tip.innerHTML = `<b>${esc(label)}</b>${el.dataset.tipSub ? `<span>${esc(el.dataset.tipSub)}</span>` : ""}`;
    const r = el.getBoundingClientRect();
    tip.style.top = `${r.top + r.height / 2}px`;
    tip.style.left = `${r.right + 10}px`;
    tip.classList.add("show");
  };
  const hide = () => tip.classList.remove("show");
  side.addEventListener("mouseover", (e) => { const el = e.target.closest(".tab, .sb-item"); if (el) show(el); else hide(); });
  side.addEventListener("mouseleave", hide);
  side.addEventListener("focusin", (e) => { const el = e.target.closest(".tab, .sb-item"); if (el) show(el); });
  side.addEventListener("focusout", hide);
  side.addEventListener("click", hide);
  side.addEventListener("scroll", hide);
}

function bindShell() {
  bindSidebarTips();
  mountHelpBot();
  $("#sb-app").addEventListener("click", () => openAppDialog());
  $("#sb-layout").addEventListener("click", () => openLayoutDialog());
  $("#sb-backup")?.addEventListener("click", () => downloadBackup());
  $("#sb-collapse").addEventListener("click", () => {
    const sh = $("#shell");
    sh.classList.toggle("collapsed");
    localStorage.setItem("imes-sidebar", sh.classList.contains("collapsed") ? "collapsed" : "open");
  });
}

// One navigation button. Groups get a small heading on the sidebar.
function navItem(key, active, count = null, alert = false, extra = "") {
  const sec = SECTIONS[key];
  return `<button class="tab ${extra} ${active ? "active" : ""}" data-tab="${key}" data-tip="${esc(sec.label)}" data-tip-sub="${esc(sec.desc)}" aria-label="${esc(sec.label)}" ${active ? 'aria-current="page"' : ""}>${icon(sec.icon)}<span class="tab-label" data-short="${sec.short}">${sec.label}</span>${count == null ? "" : `<span class="count ${alert ? "alert" : ""}">${count}</span>`}</button>`;
}
const navGroup = (label) => `<div class="nav-group">${label}</div>`;

function setPageHead(key) {
  const sec = SECTIONS[key];
  const el = $("#page-head");
  if (!el || !sec) return;
  const first = (state.profile.full_name || "").split(" ")[0];
  const hour = new Date().getHours();
  const hello = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  el.innerHTML = key === "home"
    ? `<div><h1>${hello}${first ? `, ${esc(first)}` : ""}</h1><p>${new Date().toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric", year: "numeric" })} · ${esc(sec.desc)}</p></div>`
    : `<div><div class="eyebrow">${icon(sec.icon)} ${esc(COMPANY_NAME)}</div><h1>${esc(sec.title)}</h1><p>${esc(sec.desc)}</p></div>`;
  document.title = key === "home" ? COMPANY_NAME : `${sec.title} · ${COMPANY_NAME}`;
}

// The Agency logbook (with bids and money) is private: admin and accounts
// given "Logbook access" (e.g. the Bookkeeper). The database enforces this too.
const hasLogbook = () => state.profile?.role === "admin" || !!state.profile?.can_logbook;

// The Months button always goes back to the list of months (this year).
function openMonthsHome() {
  state.monthNav = { year: new Date().getFullYear(), month: null, category: null, sub: "" };
  state.arrange = null;
  goSection("months");
}

function goSection(key) {
  if (key === "logbook" && !hasLogbook()) key = "home";
  if (state.view === "admin") { state.tab = key === "files" ? "mine" : key; renderAdminTab(); }
  else { state.empTab = key; renderEmployeeTab(); }
  window.scrollTo(0, 0);
}

function renderAdmin() {
  state.view = "admin";
  const want = new URLSearchParams(location.search).get("tab");
  if (want) {
    if (want === "receivables" || want === "bids") { Object.assign(state.lbFilters, { month: "", type: "", status: "", view: want === "bids" ? "bids" : "receivable" }); state.tab = "logbook"; }
    else if (["home", "months", "all", "mine", "logbook", "directory", "permits", "employees", "activity", "trash", "guide"].includes(want)) state.tab = want;
    history.replaceState(null, "", location.pathname);
  }
  appEl.innerHTML = shellHtml("tabs", "tab-body");
  bindTopbar();
  bindShell();
  const pickerV = $("#picker-version");
  pickerV.addEventListener("change", () => {
    const docId = pickerV.dataset.doc;
    const files = [...pickerV.files];
    pickerV.value = "";
    if (state.tab !== "mine") { state.tab = "mine"; renderAdminTab(); }
    addToQueue(files, docId);
  });
  $("#tabs").addEventListener("click", (e) => {
    if (e.target.closest("[data-more]")) return openMoreSheet();
    const b = e.target.closest("[data-tab]");
    if (b?.dataset.tab === "months") return openMonthsHome();
    if (b && b.dataset.tab !== state.tab) goSection(b.dataset.tab);
  });
  renderAdminTab();
}

function updateAdmin() {
  renderTabs();
  if (state.tab === "home") return updateHome();
  if (state.tab === "months") updateMonths();
  else if (state.tab === "all") { renderEmployeeFilterOptions(); renderSubmissionsTable(); }
  else if (state.tab === "logbook") updateLogbook();
  else if (state.tab === "directory") updateDirectory();
  else if (state.tab === "permits") updatePermits();
  else if (state.tab === "mine") updateEmployeeFiles();
  else if (state.tab === "employees") renderEmployeesPanel();
  else if (state.tab === "activity") loadActivity();
  else if (state.tab === "trash") renderTrashPanel();
}

function renderStats() {
  const active = state.docs.filter((d) => !d.deleted_at);
  const mk = thisMonthKey();
  const thisMonth = active.filter((d) => monthKeyOf(d.period_month) === mk).length;
  const today = localDay(new Date().toISOString());
  const uploadsToday = state.docs.reduce((n, d) => n + d.versions.filter((v) => localDay(v.uploaded_at) === today).length, 0);
  const used = state.docs.reduce((n, d) => n + d.versions.reduce((m, v) => m + (v.size_bytes || 0), 0), 0);
  const pct = Math.min(100, (used / FREE_STORAGE) * 100);
  const pending = state.profiles.filter((p) => p.status === "pending").length;
  if (!$("#stats")) return;
  $("#stats").innerHTML = `
    <div class="card stat"><div class="label">Documents in ${MONTH_NAMES[new Date().getMonth()]}</div><div class="value">${thisMonth}</div><div class="sub">${active.length} documents in total</div></div>
    <div class="card stat"><div class="label">Uploads today</div><div class="value">${uploadsToday}</div><div class="sub">${new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</div></div>
    <div class="card stat clickable" data-goto-receivables title="Open unpaid invoices in the logbook"><div class="label">Unpaid by customers</div><div class="value">${money(state.logbook.filter(isReceivable).reduce((s, e) => s + balanceOf(e), 0))}</div><div class="sub">${(() => { const od = state.logbook.filter((e) => isReceivable(e) && isOverdue(e)).length; return od ? `<span class="danger-text">${od} overdue</span> · ` : ""; })()}${pending ? `${pending} ${pending === 1 ? "person" : "people"} waiting for approval` : "No one waiting for approval"}</div></div>
    <div class="card stat"><div class="label">Storage used (free plan)</div><div class="value">${fmtSize(used)}</div><div class="sub">${pct.toFixed(1)}% of 1 GB · <button class="link-btn" data-backup>Back up</button></div>
      <div class="meter ${pct > 90 ? "full" : pct > 70 ? "warn" : ""}"><span style="width:${Math.max(pct, 0.5)}%"></span></div></div>`;
}

function renderTabs() {
  const pending = state.profiles.filter((p) => p.status === "pending").length;
  const trash = state.docs.filter((d) => d.deleted_at).length;
  const active = state.docs.filter((d) => !d.deleted_at).length;
  const t = state.tab;
  const secondaryActive = ["directory", "permits", "employees", "activity", "trash", "guide"].includes(t);
  const alerts = pending + permitAlerts();
  $("#tabs").innerHTML = navItem("home", t === "home")
    + navGroup("Files")
    + navItem("months", t === "months") + navItem("all", t === "all", active) + navItem("mine", t === "mine", myDocs().length)
    + navGroup("Business")
    + navItem("logbook", t === "logbook", state.logbook.length)
    + navItem("directory", t === "directory", state.contacts.length, false, "secondary") + navItem("permits", t === "permits", permitAlerts() || null, permitAlerts() > 0, "secondary")
    + navGroup("Administration")
    + navItem("employees", t === "employees", pending || null, pending > 0, "secondary") + navItem("activity", t === "activity", null, false, "secondary") + navItem("trash", t === "trash", trash || null, false, "secondary")
    + navGroup("Help")
    + navItem("guide", t === "guide", null, false, "secondary")
    + `<button class="tab more-tab ${secondaryActive ? "active" : ""}" data-more>${icon("more")}<span class="tab-label" data-short="More">More</span>${alerts ? `<span class="count alert">${alerts}</span>` : ""}</button>`;
}

function openMoreSheet() {
  const admin = state.view === "admin";
  const pending = state.profiles.filter((p) => p.status === "pending").length;
  const cur = admin ? state.tab : state.empTab;
  const item = (key, sub) => `<button class="sheet-item ${cur === key ? "active" : ""}" data-go="${key}">${icon(SECTIONS[key].icon)}<div><div class="sheet-title">${SECTIONS[key].label}</div><div class="small muted">${sub}</div></div></button>`;
  const m = openModal(`
    <div class="modal-head"><h2>More</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body sheet-list">
      ${item("directory", `${state.contacts.length} agencies, schools and suppliers`)}
      ${item("permits", permitAlerts() ? `${permitAlerts()} expired or expiring within 30 days` : `${state.permits.length} tracked`)}
      ${admin ? item("employees", pending ? `${pending} waiting for approval` : `${state.profiles.length} people · create logins here`) : ""}
      ${admin ? item("activity", "Who did what and when") : ""}
      ${admin ? item("trash", `${state.docs.filter((d) => d.deleted_at).length} deleted documents`) : ""}
      ${item("guide", "How to use the portal, step by step")}
      ${admin ? `<button class="sheet-item" data-go="backup">${icon("download")}<div><div class="sheet-title">Download a backup</div><div class="small muted">${backupAge()}</div></div></button>` : ""}
      <button class="sheet-item" data-go="layout">${icon("layout")}<div><div class="sheet-title">Layout</div><div class="small muted">Show lists as a table or as boxes</div></div></button>
      <button class="sheet-item" data-go="app">${icon("bell")}<div><div class="sheet-title">Phone app and alerts</div><div class="small muted">Install the app${admin ? " and turn on notifications" : ""}</div></div></button>
    </div>`);
  m.el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-go]");
    if (!b) return;
    m.close();
    if (b.dataset.go === "app") return openAppDialog();
    if (b.dataset.go === "layout") return openLayoutDialog();
    if (b.dataset.go === "backup") return downloadBackup();
    goSection(b.dataset.go);
  });
}

function renderAdminTab() {
  renderTabs();
  setPageHead(state.tab);
  const body = $("#tab-body");
  if (state.tab === "home") return renderHomePanel(body);
  if (state.tab === "months") return renderMonthsPanel(body);
  if (state.tab === "logbook") return renderLogbookPanel(body);
  if (state.tab === "directory") return renderDirectoryPanel(body);
  if (state.tab === "permits") return renderPermitsPanel(body);
  if (state.tab === "guide") return renderGuidePanel(body);
  if (state.tab === "mine") return renderMyFilesPanel(body);
  if (state.tab === "all") {
    const f = state.filters;
    body.innerHTML = `<section class="card">
      <div class="filters">
        <label class="field grow">Search<input class="input search" id="f-q" placeholder="Document name, file name or employee" value="${esc(f.q)}"></label>
        <label class="field">Employee<select class="select" id="f-employee"></select></label>
        <label class="field">Month<input type="month" class="input" id="f-month" value="${esc(f.month)}"></label>
        <label class="field">Folder<select class="select" id="f-category"><option value="">All folders</option>${categoryOptions(f.category)}</select></label>
        <label class="field">File type<select class="select" id="f-type"><option value="">All types</option>${Object.entries(KIND_LABEL).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label class="field">Status<select class="select" id="f-status"><option value="">Any status</option>${Object.entries(STATUSES).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></label>
        <label class="field">Uploaded from<input type="date" class="input" id="f-from" value="${esc(f.from)}"></label>
        <label class="field">to<input type="date" class="input" id="f-to" value="${esc(f.to)}"></label>
        <div style="display:flex;gap:8px">
          <button class="btn" id="f-clear" title="Clear filters">Clear</button>
          <button class="btn ${state.group ? "primary" : ""}" id="f-group" title="Group rows by employee">${icon("users")} By employee</button>
          <button class="btn" id="f-export" title="Download this list as a CSV file">${icon("csv")} Export list</button>
          ${viewSwitchHtml()}
        </div>
      </div>
      <div class="table-wrap" id="sub-table"></div>
      <div class="preview-note" id="sub-foot" style="border-top:1px solid var(--border);border-bottom:none"></div>
    </section>`;
    $("#f-type").value = f.type;
    $("#f-status").value = f.status;
    $("#f-category").value = f.category;
    renderEmployeeFilterOptions();
    const bindF = (id, key, ev = "input") => $(id).addEventListener(ev, (e) => { f[key] = e.target.value; renderSubmissionsTable(); });
    bindF("#f-q", "q"); bindF("#f-employee", "employee", "change"); bindF("#f-type", "type", "change"); bindF("#f-month", "month", "change");
    bindF("#f-category", "category", "change"); bindF("#f-status", "status", "change"); bindF("#f-from", "from", "change"); bindF("#f-to", "to", "change");
    $("#f-clear").addEventListener("click", () => { state.filters = { q: "", employee: "", type: "", status: "", from: "", to: "", month: "", category: "" }; renderAdminTab(); });
    $("#f-group").addEventListener("click", (e) => { state.group = !state.group; e.currentTarget.classList.toggle("primary", state.group); renderSubmissionsTable(); });
    $("#f-export").addEventListener("click", () => exportDocsCsv(filteredDocs(), "all-files"));
    $("#sub-table").addEventListener("click", onDocAction);
    $("#sub-table").addEventListener("change", onStatusChange);
    renderSubmissionsTable();
  } else if (state.tab === "employees") {
    body.innerHTML = `<section class="card"><div class="card-head"><div><h2>Employees</h2><span class="small muted">Create a username and password for each person or role (for example Bookkeeper or POs). Only people with a login can get in.</span></div><button class="btn primary" id="emp-create">${icon("plus")} Create login</button></div><div class="table-wrap" id="emp-table"></div></section>`;
    $("#emp-table").addEventListener("click", onEmployeeAction);
    $("#emp-create").addEventListener("click", () => openLoginForm());
    renderEmployeesPanel();
  } else if (state.tab === "activity") {
    renderActivityPanel(body);
  } else {
    body.innerHTML = `<section class="card"><div class="card-head"><h2>Trash</h2><span class="small muted">Deleted documents stay here (with all versions) until you restore them or delete them forever.</span></div><div class="table-wrap" id="trash-table"></div></section>`;
    $("#trash-table").addEventListener("click", onTrashAction);
    renderTrashPanel();
  }
}

// ---------- Activity history (admin only, SQL 012) ----------
const ACT_AREAS = { files: "Files", logbook: "Agency logbook", people: "People & logins", folders: "Folders", directory: "Directory", permits: "Permits", "sign-in": "Sign-ins" };
const ACT_TONE = { files: "b-submitted", logbook: "b-approved", people: "b-reviewed", folders: "b-reviewed", directory: "b-reviewed", permits: "b-needs_changes", "sign-in": "" };
if (!state.actFilters) state.actFilters = { q: "", who: "", area: "", from: "", to: "" };

function renderActivityPanel(body) {
  const f = state.actFilters;
  body.innerHTML = `<section class="card">
    <div class="filters">
      <label class="field grow">Search<input class="input search" id="act-q" placeholder="File name, entry, person…" value="${esc(f.q)}"></label>
      <label class="field">Who<select class="select" id="act-who"></select></label>
      <label class="field">What<select class="select" id="act-area"><option value="">Everything</option>${Object.entries(ACT_AREAS).map(([k, v]) => `<option value="${k}" ${f.area === k ? "selected" : ""}>${v}</option>`).join("")}</select></label>
      <label class="field">From<input type="date" class="input" id="act-from" value="${esc(f.from)}"></label>
      <label class="field">to<input type="date" class="input" id="act-to" value="${esc(f.to)}"></label>
      <div style="display:flex;gap:8px">
        <button class="btn" id="act-clear">Clear</button>
        <button class="btn" id="act-xlsx">${icon("download")} Download Excel</button>
      </div>
    </div>
    <div class="table-wrap" id="act-table"><div class="empty">Loading…</div></div>
    <div class="preview-note" id="act-foot" style="border-top:1px solid var(--border);border-bottom:none"></div>
  </section>`;
  const bind = (id, key, ev) => $(id).addEventListener(ev, (e) => { f[key] = e.target.value; updateActivity(); });
  bind("#act-q", "q", "input"); bind("#act-who", "who", "change"); bind("#act-area", "area", "change"); bind("#act-from", "from", "change"); bind("#act-to", "to", "change");
  $("#act-clear").addEventListener("click", () => { state.actFilters = { q: "", who: "", area: "", from: "", to: "" }; renderActivityPanel(body); });
  $("#act-xlsx").addEventListener("click", downloadActivityXlsx);
  loadActivity();
}

async function loadActivity() {
  const { data, error } = await sb.from("activity_log").select("*").order("at", { ascending: false }).limit(5000);
  if (error) { const w = $("#act-table"); if (w) w.innerHTML = `<div class="empty">Could not load the history: ${esc(error.message)}</div>`; return; }
  state.activity = data || [];
  updateActivity();
}

function filteredActivity() {
  const f = state.actFilters, q = f.q.trim().toLowerCase();
  return (state.activity || []).filter((a) => (!f.who || a.actor_name === f.who) && (!f.area || a.area === f.area)
    && (!f.from || localDay(a.at) >= f.from) && (!f.to || localDay(a.at) <= f.to)
    && (!q || [a.actor_name, a.action, a.summary, a.details].some((s) => (s || "").toLowerCase().includes(q))));
}

function updateActivity() {
  const wrap = $("#act-table");
  if (!wrap || !state.activity) return;
  const who = $("#act-who");
  if (who) {
    const names = [...new Set(state.activity.map((a) => a.actor_name).filter(Boolean))].sort();
    who.innerHTML = `<option value="">Everyone</option>${names.map((n) => `<option ${n === state.actFilters.who ? "selected" : ""}>${esc(n)}</option>`).join("")}`;
  }
  const rows = filteredActivity();
  const shown = rows.slice(0, 500);
  wrap.innerHTML = rows.length ? `<table class="data activity"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Item</th><th>Details</th></tr></thead><tbody>
    ${shown.map((a) => `<tr>
      <td class="nowrap" data-label="When">${esc(fmtDay(localDay(a.at)))}<div class="small faint">${esc(new Date(a.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }))}</div></td>
      <td data-label="Who">${esc(a.actor_name || "System")}</td>
      <td data-label="What"><span class="badge ${ACT_TONE[a.area] || ""}">${esc(a.action)}</span><div class="small faint">${esc(ACT_AREAS[a.area] || a.area)}</div></td>
      <td data-label="Item" class="act-item">${esc(a.summary)}</td>
      <td data-label="Details" class="small muted act-item">${esc(a.details)}</td></tr>`).join("")}</tbody></table>`
    : `<div class="empty">${icon("history")}<div>Nothing matches these filters.</div></div>`;
  $("#act-foot").textContent = rows.length > shown.length ? `Showing the newest 500 of ${rows.length}. Narrow the dates or download Excel for all of them.` : `${rows.length} action${rows.length === 1 ? "" : "s"}. History is kept for 2 years.`;
}

async function downloadActivityXlsx() {
  const rows = filteredActivity().map((a) => [localDay(a.at), new Date(a.at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" }), a.actor_name, ACT_AREAS[a.area] || a.area, a.action, a.summary, a.details]);
  const header = ["Date", "Time", "Who", "Area", "What", "Item", "Details"];
  try {
    const XLSX = await import(SHEETJS_URL);
    const ws = XLSX.utils.aoa_to_sheet([header, ...rows]);
    ws["!cols"] = [{ wch: 12 }, { wch: 10 }, { wch: 22 }, { wch: 16 }, { wch: 22 }, { wch: 50 }, { wch: 50 }];
    ws["!autofilter"] = { ref: ws["!ref"] };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Activity");
    XLSX.writeFile(wb, `activity-history-${localDay(new Date().toISOString())}.xlsx`);
  } catch (err) {
    console.warn("Excel download failed, using CSV:", err);
    downloadCsv(header, rows, "activity-history");
  }
}

// ---------- Months view ----------
function renderMonthsPanel(body) {
  body.innerHTML = `<section class="card" id="months-card"><div class="card-head" id="m-head"></div><div id="m-body"></div></section>`;
  const card = $("#months-card");
  card.addEventListener("click", async (e) => {
    const x = e.target.closest("[data-ms-csv],[data-ys-csv],[data-ms-print]");
    if (x) {
      if (x.dataset.msCsv) return exportMonthSummary(x.dataset.msCsv);
      if (x.dataset.ysCsv) return exportYearSummary(x.dataset.ysCsv);
      return printMonthSummary();
    }
    const ar = e.target.closest("[data-arrange],[data-arrange-done],[data-arrange-reset]");
    if (ar) {
      if (ar.dataset.arrange !== undefined) {
        const ctx = ar.dataset.arrange;
        // Start from the order on screen, so nothing jumps when arranging begins.
        if (folderSort() !== "custom") saveFolderOrder(ctx, [...document.querySelectorAll("#fold-grid [data-cat], #fold-grid [data-sub]")].map((x) => x.querySelector(".cat-name").textContent));
        state.arrange = ctx;
      } else if (ar.dataset.arrangeReset !== undefined) {
        if (state.prefs.folderOrder) delete state.prefs.folderOrder[state.arrange];
        savePrefs();
        toast("Folders are back in their usual order.");
      } else { state.arrange = null; }
      return updateMonths();
    }
    const fBtn = e.target.closest("[data-new-folder],[data-rename-folder],[data-del-folder]");
    if (fBtn) {
      if (fBtn.dataset.newFolder !== undefined) return newFolder();
      if (fBtn.dataset.renameFolder !== undefined) return renameFolder(state.monthNav.category);
      return deleteFolder(state.monthNav.category);
    }
    const sfBtn = e.target.closest("[data-new-sub],[data-del-sub],[data-upload-here]");
    if (sfBtn) {
      if (sfBtn.dataset.newSub !== undefined) return newSubfolder();
      if (sfBtn.dataset.delSub !== undefined) return deleteSubfolder(sfBtn.dataset.delSub);
      return uploadHere();
    }
    const t = e.target.closest("[data-year-step],[data-month],[data-cat],[data-sub],[data-crumb],[data-goto-logbook],[data-m-export]");
    if (t) {
      const nav = state.monthNav;
      state.arrange = null;
      if (t.classList.contains("cat-card") && t.dataset.cat !== undefined) bumpFolderUse(t.dataset.cat);
      if (t.classList.contains("sub-card") && t.dataset.sub) bumpFolderUse(`${nav.category}/${t.dataset.sub}`);
      if (t.dataset.yearStep) { nav.year += +t.dataset.yearStep; nav.month = null; nav.category = null; nav.sub = ""; }
      else if (t.dataset.month) { nav.month = +t.dataset.month; nav.category = null; nav.sub = ""; }
      else if (t.dataset.cat !== undefined) { nav.category = t.dataset.cat; nav.sub = ""; }
      else if (t.dataset.sub !== undefined) nav.sub = t.dataset.sub;
      else if (t.dataset.crumb === "year") { nav.month = null; nav.category = null; nav.sub = ""; }
      else if (t.dataset.crumb === "month") { nav.category = null; nav.sub = ""; }
      else if (t.dataset.gotoLogbook) {
        Object.assign(state.lbFilters, { month: t.dataset.gotoLogbook, view: "" });
        if (state.view === "admin") { state.tab = "logbook"; return renderAdminTab(); }
        state.empTab = "logbook"; return renderEmployeeTab();
      }
      else if (t.dataset.mExport !== undefined) return exportDocsCsv(monthRows(), "month-files");
      return updateMonths();
    }
    onDocAction(e);
  });
  card.addEventListener("change", onStatusChange);
  card.addEventListener("change", (e) => {
    const sel = e.target.closest("[data-fold-sort]");
    if (!sel) return;
    state.prefs.folderSort = sel.value;
    savePrefs();
    updateMonths();
  });
  updateMonths();
}


function printMonthSummary() {
  const sec = document.querySelector(".month-summary");
  if (!sec) return;
  const w = window.open("", "_blank");
  if (!w) return toast("Allow pop-ups to print.", "error");
  const css = [...document.styleSheets].map((ss) => { try { return [...ss.cssRules].map((r) => r.cssText).join("\n"); } catch { return ""; } }).join("\n");
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(COMPANY_NAME)} month-end summary</title><style>${css} body{background:#fff;padding:24px} .ms-head .btn{display:none}</style></head><body><h2>${esc(COMPANY_NAME)}</h2>${sec.outerHTML}</body></html>`);
  w.document.close(); w.focus(); setTimeout(() => w.print(), 300);
}


// ---------- Home ----------
function renderHomePanel(body) {
  const admin = state.view === "admin";
  body.innerHTML = `<div class="stack home">
    ${admin ? `<div class="stats" id="stats"></div>` : ""}
    <div class="home-grid">
      <section class="card"><div class="card-head"><h2>${icon("alert")} Needs attention</h2></div><div class="attn" id="home-attn"></div></section>
      <section class="card"><div class="card-head"><h2>${icon("plus")} Quick actions</h2></div><div class="quick" id="home-quick"></div></section>
    </div>
    <section class="card"><div class="card-head"><h2>${icon("clock")} ${admin ? "Latest uploads" : "My latest uploads"}</h2><button class="btn sm" data-home-go="${admin ? "all" : "files"}">See all ${icon("chevron")}</button></div><div id="home-recent"></div></section>
  </div>`;
  $(".home", body).addEventListener("click", onHomeClick);
  updateHome();
}

function homeAttention() {
  const admin = state.view === "admin";
  const items = [];
  const add = (tone, ic, text, go, label) => items.push({ tone, ic, text, go, label });
  if (admin) {
    const pending = state.profiles.filter((p) => p.status === "pending").length;
    if (pending) add("warn", "users", `<b>${pending}</b> ${pending === 1 ? "person is" : "people are"} waiting for approval`, "employees", "Review");
    const toReview = state.docs.filter((d) => !d.deleted_at && d.status === "submitted").length;
    if (toReview) add("info", "files", `<b>${toReview}</b> file${toReview === 1 ? "" : "s"} not reviewed yet`, "review", "Open");
  } else {
    const fix = myDocs().filter((d) => d.status === "needs_changes").length;
    if (fix) add("warn", "edit", `<b>${fix}</b> of your files need${fix === 1 ? "s" : ""} changes`, "files", "Fix");
  }
  const overdue = state.logbook.filter((e) => isReceivable(e) && isOverdue(e));
  if (overdue.length) add("bad", "csv", `<b>${overdue.length}</b> overdue unpaid invoice${overdue.length === 1 ? "" : "s"} · ${money(overdue.reduce((t, e) => t + balanceOf(e), 0))}`, "receivable", "See");
  const soon = state.logbook.filter((e) => isOpenBid(e) && nextBidDate(e) && new Date(nextBidDate(e).at) - Date.now() < 7 * 86400e3);
  if (soon.length) add("info", "clock", `<b>${soon.length}</b> bid${soon.length === 1 ? " has a date" : "s have dates"} in the next 7 days`, "bids", "See");
  const pa = permitAlerts();
  if (pa) add("warn", "shield", `<b>${pa}</b> permit${pa === 1 ? " is" : "s are"} expired or expiring within 30 days`, "permits", "Check");
  if (admin) {
    const t = localStorage.getItem(BACKUP_KEY);
    if (!t || Date.now() - +t > 7 * 86400e3) add("info", "download", t ? "Last backup was over a week ago" : "No backup downloaded on this device yet", "backup", "Back up");
  }
  return items;
}

function updateHome() {
  const admin = state.view === "admin";
  if (admin) renderStats();
  const attn = $("#home-attn");
  if (!attn) return;
  const items = homeAttention();
  attn.innerHTML = items.length
    ? items.map((x) => `<div class="attn-row tone-${x.tone}"><span class="attn-ic">${icon(x.ic)}</span><span class="attn-text">${x.text}</span><button class="btn sm" data-home-go="${x.go}">${esc(x.label)}</button></div>`).join("")
    : `<div class="attn-empty">${icon("check")}<div><b>All caught up.</b><div class="small muted">Nothing needs your attention right now.</div></div></div>`;
  const q = (go, ic, title, sub, primary = false) => `<button class="quick-btn ${primary ? "primary" : ""}" data-home-go="${go}">${icon(ic)}<span><b>${title}</b><small>${sub}</small></span></button>`;
  $("#home-quick").innerHTML = [
    q("upload", "upload", "Upload files", "Send Excel, PDF or photos", true),
    hasLogbook() ? q("new-entry", "book", "New logbook entry", "Collection, purchase, bid…") : "",
    hasLogbook() ? q("import", "csv", "Import into logbook", "From Excel or a PhilGEPS notice") : "",
    admin ? q("new-login", "key", "Create a login", "For a new person or role") : q("months", "calendar", "Browse by month", "Your files by month and folder"),
    admin ? q("bids", "clock", "Open bids", "Upcoming PhilGEPS dates") : q("guide", "help", "How to use the portal", "Step-by-step guide"),
    admin ? q("backup", "download", "Download a backup", backupAge().replace(" on this device", "")) : "",
  ].join("");
  const recent = state.docs.filter((d) => !d.deleted_at && d.latest && (admin || d.owner_id === state.profile.id))
    .sort((a, b) => new Date(b.latest.uploaded_at) - new Date(a.latest.uploaded_at)).slice(0, 6);
  $("#home-recent").innerHTML = recent.length
    ? `<div class="recent">${recent.map((d) => `<div class="recent-row">
        ${fileIcon(d.latest.file_ext)}
        <div class="recent-main"><div class="title renamable" data-rename-doc="${d.id}" title="${esc(d.title)} (double-click to rename)">${esc(d.title)}</div><div class="small muted">${admin ? `${esc(d.owner?.full_name || "")} · ` : ""}${esc(d.category)}${d.subfolder ? ` › ${esc(subLabel(d.subfolder))}` : ""} · ${esc(fmtDate(d.latest.uploaded_at))}${Date.now() - new Date(d.latest.uploaded_at) < 7 * 86400e3 ? ` (${esc(relTime(d.latest.uploaded_at))})` : ""}</div></div>
        ${badge(d.status, STATUSES[d.status])}
        <div class="recent-act"><button class="icon-btn" data-act="preview" data-doc="${d.id}" title="Preview">${icon("eye")}</button><button class="icon-btn" data-act="download" data-doc="${d.id}" title="Download">${icon("download")}</button></div>
      </div>`).join("")}</div>`
    : `<div class="empty">${icon("upload")}<div>No uploads yet. Press <b>Upload files</b> to send the first one.</div></div>`;
}

function onHomeClick(e) {
  if (e.target.closest("[data-act]")) return onDocAction(e);
  if (e.target.closest("[data-backup]")) return downloadBackup();
  if (e.target.closest("[data-goto-receivables]")) { Object.assign(state.lbFilters, { month: "", type: "", status: "", view: "receivable" }); return goSection("logbook"); }
  const b = e.target.closest("[data-home-go]");
  if (!b) return;
  const go = b.dataset.homeGo;
  const logbook = (view) => { Object.assign(state.lbFilters, { month: "", type: "", status: "", view }); goSection("logbook"); };
  if (go === "upload") { goSection("files"); return $("#picker")?.click(); }
  if (go === "new-entry") { goSection("logbook"); return openLogbookForm(); }
  if (go === "import") { goSection("logbook"); return openImportDialog(); }
  if (go === "new-login") { goSection("employees"); return openLoginForm(); }
  if (go === "backup") return downloadBackup();
  if (go === "receivable" || go === "bids") return logbook(go);
  if (go === "review") { Object.assign(state.filters, { status: "submitted" }); return goSection("all"); }
  goSection(go);
}

// ---------- Month-end money summary (from the logbook) ----------
// Sales = money collected (Collection entries). Billed = Invoice entries.
// Expenses = Procurement + Expense entries. Cancelled and Lost entries don't count.
function monthMoney(key) {
  const rows = state.logbook.filter((e) => monthKeyOf(e.period_month) === key && !["Cancelled", "Lost"].includes(e.status));
  const sum = (list, f = "amount") => list.reduce((t, e) => t + (+e[f] || 0), 0);
  const sales = rows.filter((e) => e.entry_type === "Collection");
  const billed = rows.filter((e) => e.entry_type === "Invoice");
  const exp = rows.filter((e) => PAYABLE_TYPES.includes(e.entry_type));
  const by = (list, nameOf) => {
    const m = new Map();
    for (const e of list) { const n = (nameOf(e) || "").trim() || "(no name)"; m.set(n, (m.get(n) || 0) + (+e.amount || 0)); }
    return [...m].sort((a, b) => b[1] - a[1]);
  };
  return {
    rows, sales: sum(sales), salesN: sales.length, billed: sum(billed), billedN: billed.length,
    expenses: sum(exp), procurement: sum(exp.filter((e) => e.entry_type === "Procurement")), other: sum(exp.filter((e) => e.entry_type === "Expense")), expN: exp.length,
    withheld: sum(rows, "amount_withheld"),
    net: sum(sales) - sum(exp),
    byCustomer: by(sales, (e) => e.agency || e.school), bySupplier: by(exp, (e) => e.supplier || e.description),
  };
}

function monthSummaryHtml(key) {
  const mm = monthMoney(key);
  const list = (pairs, empty) => pairs.length ? `<ol class="ms-list">${pairs.slice(0, 5).map(([n, v]) => `<li><span>${esc(n)}</span><b>${money(v)}</b></li>`).join("")}${pairs.length > 5 ? `<li class="faint"><span>+ ${pairs.length - 5} more</span><b>${money(pairs.slice(5).reduce((t, x) => t + x[1], 0))}</b></li>` : ""}</ol>` : `<p class="small faint">${empty}</p>`;
  return `<section class="month-summary">
    <div class="ms-head"><h3>${icon("csv")} Month-end summary · ${esc(monthLabel(key))}</h3>
      <div style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" data-ms-csv="${key}">${icon("download")} Excel</button><button class="btn sm" data-ms-print>${icon("external")} Print</button></div></div>
    <div class="ms-cards">
      <div class="ms-card sales"><div class="label">Sales (collected)</div><div class="value">${money(mm.sales)}</div><div class="sub">${mm.salesN} collection${mm.salesN === 1 ? "" : "s"}${mm.withheld ? ` · ${money(mm.withheld)} tax withheld` : ""}</div></div>
      <div class="ms-card exp"><div class="label">Expenses</div><div class="value">${money(mm.expenses)}</div><div class="sub">Procurements ${money(mm.procurement)} · Other ${money(mm.other)}</div></div>
      <div class="ms-card net ${mm.net < 0 ? "neg" : ""}"><div class="label">${mm.net < 0 ? "Net loss" : "Net income"}</div><div class="value">${money(mm.net)}</div><div class="sub">Sales minus expenses</div></div>
      <div class="ms-card"><div class="label">Billed (invoices)</div><div class="value">${money(mm.billed)}</div><div class="sub">${mm.billedN} invoice${mm.billedN === 1 ? "" : "s"} dated this month</div></div>
    </div>
    <div class="ms-split">
      <div><div class="section-mini">Top customers</div>${list(mm.byCustomer, "No collections recorded this month.")}</div>
      <div><div class="section-mini">Top expenses</div>${list(mm.bySupplier, "No procurements or expenses recorded this month.")}</div>
    </div>
    <p class="small faint ms-note">Built from the logbook: sales are <b>Collection</b> entries, expenses are <b>Procurement</b> and <b>Expense</b> entries, by entry date. Cancelled and lost entries are left out. To add a cost like rent or fuel, add an Expense entry.</p>
  </section>`;
}

function yearSummaryHtml(year) {
  const keys = MONTH_NAMES.map((_, i) => `${year}-${String(i + 1).padStart(2, "0")}`);
  const ms = keys.map(monthMoney);
  if (!ms.some((m) => m.rows.length)) return "";
  const tot = (f) => ms.reduce((t, m) => t + m[f], 0);
  return `<section class="month-summary year">
    <div class="ms-head"><h3>${icon("csv")} Sales and expenses · ${year}</h3><button class="btn sm" data-ys-csv="${year}">${icon("download")} Excel</button></div>
    <div class="table-wrap"><table class="data ys"><thead><tr><th>Month</th><th class="num">Sales</th><th class="num">Expenses</th><th class="num">Net</th><th class="num">Billed</th><th class="num">Tax withheld</th></tr></thead><tbody>
      ${ms.map((m, i) => m.rows.length ? `<tr data-month="${i + 1}" class="clickable"><td>${MONTH_NAMES[i]}</td><td class="num">${money(m.sales)}</td><td class="num">${money(m.expenses)}</td><td class="num ${m.net < 0 ? "danger-text" : ""}">${money(m.net)}</td><td class="num">${money(m.billed)}</td><td class="num">${money(m.withheld)}</td></tr>` : "").join("")}
      <tr class="total"><td><b>Total</b></td><td class="num"><b>${money(tot("sales"))}</b></td><td class="num"><b>${money(tot("expenses"))}</b></td><td class="num ${tot("net") < 0 ? "danger-text" : ""}"><b>${money(tot("net"))}</b></td><td class="num"><b>${money(tot("billed"))}</b></td><td class="num"><b>${money(tot("withheld"))}</b></td></tr>
    </tbody></table></div></section>`;
}

function exportMonthSummary(key) {
  const mm = monthMoney(key);
  const rows = [
    ["Summary", "Sales (collected)", mm.sales], ["Summary", "Expenses - procurements", mm.procurement], ["Summary", "Expenses - other", mm.other],
    ["Summary", "Expenses - total", mm.expenses], ["Summary", mm.net < 0 ? "Net loss" : "Net income", mm.net], ["Summary", "Billed (invoices)", mm.billed], ["Summary", "Tax withheld by buyers", mm.withheld],
    ...mm.byCustomer.map(([n, v]) => ["Sales by customer", n, v]), ...mm.bySupplier.map(([n, v]) => ["Expenses by supplier", n, v]),
    ...mm.rows.filter((e) => ["Collection", "Invoice", ...PAYABLE_TYPES].includes(e.entry_type)).sort((a, b) => (a.entry_date || "").localeCompare(b.entry_date || ""))
      .map((e) => [`Entry ${e.entry_date}`, `${e.entry_type}: ${[e.agency || e.school || e.supplier, e.reference_no, e.description].filter(Boolean).join(" · ")}`, e.amount]),
  ];
  downloadCsv(["Section", "Item", `Amount (${CURRENCY})`], rows, `month-end-${key}`);
}

function exportYearSummary(year) {
  const rows = MONTH_NAMES.map((name, i) => { const m = monthMoney(`${year}-${String(i + 1).padStart(2, "0")}`); return [name, m.sales, m.expenses, m.net, m.billed, m.withheld]; });
  const t = (c) => rows.reduce((s, r) => s + r[c], 0);
  rows.push(["Total", t(1), t(2), t(3), t(4), t(5)]);
  downloadCsv(["Month", "Sales (collected)", "Expenses", "Net", "Billed (invoices)", "Tax withheld"], rows, `sales-expenses-${year}`);
}

// ---- Folders the administrator adds (SQL 011). They appear in every month. ----
function folderNameDialog({ title, intro, value = "", ok }) {
  return new Promise((resolve) => {
    const m = openModal(`
      <div class="modal-head">${icon("folder")}<h2>${esc(title)}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
      <div class="modal-body"><p class="muted small" style="margin-top:0">${intro}</p>
        <label class="field"><span>Folder name</span><input class="input" id="fd-name" maxlength="60" value="${esc(value)}" placeholder="e.g. Payroll, Vehicle expenses, Warranties"></label></div>
      <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="fd-ok">${esc(ok)}</button></div>`, "medium");
    const inp = $("#fd-name", m.el); inp.focus(); inp.select();
    let done = false;
    const go = () => {
      const n = inp.value.replace(/\//g, "-").trim().replace(/\s+/g, " ");
      if (!n) return inp.focus();
      done = true; m.close(); resolve(n);
    };
    $("#fd-ok", m.el).addEventListener("click", go);
    inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    m.el.addEventListener("click", (e) => { if (e.target.closest("[data-close]") && !done) resolve(null); });
  });
}

async function newFolder() {
  const name = await folderNameDialog({ title: "New folder", intro: "It appears in <b>every month</b>, for everyone, next to the other folders.", ok: "Create" });
  if (!name) return;
  if (allCategories().some((c) => c.toLowerCase() === name.toLowerCase())) return toast(`There is already a folder called “${name}”.`, "error");
  const { error } = await sb.from("custom_folders").insert({ name, created_by: state.profile.id });
  if (error) return toast(/duplicate/i.test(error.message) ? `There is already a folder called “${name}”.` : error.message, "error");
  toast(`Created “${name}” in every month`, "success");
  await loadData(); refreshView();
}

async function renameFolder(old) {
  const name = await folderNameDialog({ title: "Rename folder", intro: `Its files and subfolders in every month move with it.`, value: old, ok: "Rename" });
  if (!name || name === old) return;
  if (allCategories().some((c) => c !== old && c.toLowerCase() === name.toLowerCase())) return toast(`There is already a folder called “${name}”.`, "error");
  const { error } = await sb.rpc("rename_custom_folder", { p_old: old, p_new: name });
  if (error) return toast(error.message, "error");
  const order = state.prefs.folderOrder?.[""];
  if (order) { const i = order.indexOf(old); if (i >= 0) { order[i] = name; savePrefs(); } }
  state.monthNav.category = name;
  toast(`Renamed to “${name}”`, "success");
  await loadData(); refreshView();
}

async function deleteFolder(name) {
  if (!(await confirmDialog({ title: "Delete this folder?", body: `“<b>${esc(name)}</b>” is empty in every month, so nothing else is deleted.`, confirmText: "Delete", danger: true }))) return;
  const { error } = await sb.from("custom_folders").delete().eq("name", name);
  if (error) return toast(error.message, "error");
  state.monthNav.category = null; state.monthNav.sub = "";
  toast("Folder deleted", "success");
  await loadData(); refreshView();
}

async function newSubfolder() {
  const nav = state.monthNav;
  const m = openModal(`
    <div class="modal-head">${icon("folder")}<h2>New subfolder</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body"><p class="muted small" style="margin-top:0">Inside <b>${esc([nav.category, ...(nav.sub ? nav.sub.split("/") : [])].join(" › "))}</b>. It appears in every month.</p>
      <label class="field"><span>Name</span><input class="input" id="sf-name" maxlength="80" placeholder="e.g. South Cotabato, or Koronadal Central Elementary School"></label>
      <p class="small faint">Tip: type several names separated by commas to make many at once.</p></div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="sf-ok">Create</button></div>`, "medium");
  const inp = $("#sf-name", m.el); inp.focus();
  const go = async () => {
    const names = inp.value.split(",").map((x) => x.replace(/\//g, "-").trim().replace(/\s+/g, " ")).filter(Boolean);
    if (!names.length) return;
    const rows = names.map((n) => ({ category: nav.category, path: cleanPath(nav.sub ? `${nav.sub}/${n}` : n), created_by: state.profile.id }))
      .filter((r) => !subPaths(nav.category).includes(r.path));
    if (nav.sub && !state.subfolders.some((f) => f.category === nav.category && f.path === nav.sub)) rows.push({ category: nav.category, path: nav.sub, created_by: state.profile.id });
    if (rows.length) {
      const { error } = await sb.from("subfolders").insert(rows);
      if (error && !/duplicate/i.test(error.message)) return toast(error.message, "error");
    }
    m.close();
    toast(names.length === 1 ? `Created “${names[0]}”` : `Created ${names.length} subfolders`, "success");
    await loadData(); refreshView();
  };
  $("#sf-ok", m.el).addEventListener("click", go);
  inp.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
}

async function deleteSubfolder(path) {
  const nav = state.monthNav;
  if (!(await confirmDialog({ title: "Delete this subfolder?", body: `“<b>${esc(subLabel(path))}</b>” is empty in every month, so nothing else is deleted.`, confirmText: "Delete", danger: true }))) return;
  const ids = state.subfolders.filter((f) => f.category === nav.category && (f.path === path || f.path.startsWith(path + "/"))).map((f) => f.id);
  if (ids.length) {
    const { error } = await sb.from("subfolders").delete().in("id", ids);
    if (error) return toast(error.message, "error");
  }
  nav.sub = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
  toast("Subfolder deleted", "success");
  await loadData(); refreshView();
}

// Jump to the upload box with this month, folder and subfolder already chosen.
function uploadHere() {
  const nav = state.monthNav;
  state.lastMonth = `${nav.year}-${String(nav.month).padStart(2, "0")}`;
  state.lastCategory = nav.category;
  state.lastSub = nav.sub || "";
  if (state.view === "admin") { state.tab = "mine"; renderAdminTab(); } else { state.empTab = "files"; renderEmployeeTab(); }
  $("#drop")?.scrollIntoView({ block: "start" });
  toast(`Files will go to ${[nav.category, ...(nav.sub ? nav.sub.split("/") : [])].join(" › ")}, ${MONTH_NAMES[nav.month - 1]}`, "info");
  $("#picker")?.click();   // straight away, so phones still count it as your tap
}

function monthRows() {
  const { year, month, category } = state.monthNav;
  const key = `${year}-${String(month).padStart(2, "0")}`;
  const sub = state.monthNav.sub || "";
  return state.docs.filter((d) => !d.deleted_at && monthKeyOf(d.period_month) === key && (category == null || (d.category === category && (d.subfolder || "") === sub)));
}

function updateMonths() {
  const head = $("#m-head"), body = $("#m-body");
  if (!head) return;
  const nav = state.monthNav;
  const docs = state.docs.filter((d) => !d.deleted_at);
  const key = nav.month ? `${nav.year}-${String(nav.month).padStart(2, "0")}` : null;
  head.innerHTML = `<div class="crumbs">
      <button class="icon-btn" data-year-step="-1" title="Previous year">‹</button>
      <button class="crumb ${nav.month ? "" : "current"}" data-crumb="year">${nav.year}</button>
      <button class="icon-btn" data-year-step="1" title="Next year">›</button>
      ${nav.month ? `<span class="sep">/</span><button class="crumb ${nav.category == null ? "current" : ""}" data-crumb="month">${MONTH_NAMES[nav.month - 1]}</button>` : ""}
      ${nav.category != null ? `<span class="sep">/</span>${nav.sub ? `<button class="crumb" data-sub="">${esc(nav.category)}</button>` : `<span class="crumb current">${esc(nav.category)}</span>`}` : ""}
      ${nav.category != null && nav.sub ? nav.sub.split("/").map((part, i, arr) => `<span class="sep">/</span>${i === arr.length - 1 ? `<span class="crumb current">${esc(part)}</span>` : `<button class="crumb" data-sub="${esc(arr.slice(0, i + 1).join("/"))}">${esc(part)}</button>`}`).join("") : ""}
    </div>
    ${nav.month ? `<div style="display:flex;gap:8px">${hasLogbook() ? `<button class="btn sm" data-goto-logbook="${key}">${icon("book")} Logbook for ${MONTH_NAMES[nav.month - 1]}</button>` : ""}<button class="btn sm" data-m-export>${icon("csv")} Export list</button></div>` : `<span class="small muted">Click a month to open its folders</span>`}`;

  if (!nav.month) {
    const nowKey = thisMonthKey();
    body.innerHTML = `<div class="month-grid">${MONTH_NAMES.map((name, i) => {
      const k = `${nav.year}-${String(i + 1).padStart(2, "0")}`;
      const md = docs.filter((d) => monthKeyOf(d.period_month) === k);
      const lb = state.logbook.filter((e) => monthKeyOf(e.period_month) === k).length;
      const cats = allCategories().map((c) => [c, md.filter((d) => d.category === c).length]).filter(([, n]) => n);
      const people = new Set(md.map((d) => d.owner_id)).size;
      const mny = state.view === "admin" && lb ? monthMoney(k) : null;
      return `<button class="month-card ${k === nowKey ? "now" : ""} ${md.length || lb ? "" : "empty-month"}" data-month="${i + 1}">
        <div class="month-name">${name}</div>
        <div class="month-count"><b>${md.length}</b> file${md.length === 1 ? "" : "s"}${people && state.view === "admin" ? ` · ${people} ${people === 1 ? "person" : "people"}` : ""}${lb ? ` · ${lb} logbook` : ""}</div>
        ${mny && (mny.sales || mny.expenses) ? `<div class="month-money"><span class="up">Sales ${money(mny.sales)}</span><span class="down">Exp. ${money(mny.expenses)}</span></div>` : ""}
        <div class="month-cats">${cats.slice(0, 4).map(([c, n]) => `<span class="cat-chip cat-${allCategories().indexOf(c) % 12}">${esc(c)} ${n}</span>`).join("")}${cats.length > 4 ? `<span class="small faint">+${cats.length - 4}</span>` : ""}</div>
      </button>`;
    }).join("")}</div>${state.view === "admin" ? yearSummaryHtml(nav.year) : ""}`;
    return;
  }

  const md = docs.filter((d) => monthKeyOf(d.period_month) === key);
  if (nav.category == null) {
    const lb = state.logbook.filter((e) => monthKeyOf(e.period_month) === key);
    const cats = allCategories();
    const items = sortFolders(cats.map((c) => ({ name: c, path: c, ...folderStats(md.filter((d) => d.category === c)) })), "");
    const arranging = state.arrange === "";
    body.innerHTML = `${folderBarHtml("", `Folders in ${MONTH_NAMES[nav.month - 1]}`)}<div class="cat-grid ${arranging ? "arrange-grid" : ""}" id="fold-grid">${items.map((it) => {
      const tone = `cat-${cats.indexOf(it.name) % 12}`;
      if (arranging) return arrangeCardHtml(it, tone);
      return `<button class="cat-card ${tone}" data-cat="${esc(it.name)}" title="Click to open · hold and drag to move">
        <div class="cat-icon">${icon("folder")}</div>
        <div><div class="cat-name">${esc(it.name)}</div><div class="small muted">${it.files} file${it.files === 1 ? "" : "s"}${it.recent && it.files ? ` · last ${relTime(it.recent)}` : ""}${sortHint(it)}</div></div>
      </button>`;
    }).join("")}${arranging || !hasLogbook() ? "</div>" : `
      <button class="cat-card logbook-card" data-goto-logbook="${key}">
        <div class="cat-icon">${icon("book")}</div>
        <div><div class="cat-name">Agency logbook</div><div class="small muted">${lb.length} entr${lb.length === 1 ? "y" : "ies"}${lb.length ? ` · ${money(lb.filter((e) => e.entry_type === "Collection").reduce((s, e) => s + (+e.amount || 0), 0))} collected` : ""}${lb.filter(isReceivable).length ? ` · ${lb.filter(isReceivable).length} unpaid` : ""}</div></div>
      </button></div>`}
      ${state.view === "admin" ? monthSummaryHtml(key) : ""}
      <div class="section-label">All files in ${MONTH_NAMES[nav.month - 1]} ${nav.year}</div>
      <div class="table-wrap" id="m-table"></div>`;
  } else {
    const kids = subChildren(nav.category, nav.sub);
    const subCtx = nav.sub ? `${nav.category}/${nav.sub}` : nav.category;
    const monthDocs = md.filter((d) => d.category === nav.category);
    const canDelete = (p) => state.view === "admin" && !state.docs.some((d) => d.category === nav.category && inSub(d, p)) && !subPaths(nav.category).some((x) => x.startsWith(p + "/"));
    body.innerHTML = `<div class="sub-bar">
        <button class="btn sm primary" data-upload-here>${icon("upload")} Upload here</button>
        <button class="btn sm" data-new-sub>${icon("plus")} New subfolder</button>
        ${nav.sub && canDelete(nav.sub) ? `<button class="btn sm ghost danger-text" data-del-sub="${esc(nav.sub)}">${icon("trash")} Delete this empty subfolder</button>` : ""}
        ${!nav.sub && isCustomFolder(nav.category) ? `${state.view === "admin" ? `<button class="btn sm ghost" data-rename-folder>${icon("edit")} Rename folder</button>` : ""}${(state.view === "admin" || state.customFolders.find((f) => f.name === nav.category)?.created_by === state.profile.id) && !state.docs.some((d) => d.category === nav.category) && !state.subfolders.some((f) => f.category === nav.category) ? `<button class="btn sm ghost danger-text" data-del-folder>${icon("trash")} Delete this empty folder</button>` : ""}` : ""}
      </div>
      ${kids.length ? `${kids.length > 1 ? folderBarHtml(subCtx, "Subfolders") : ""}<div class="cat-grid sub-grid ${state.arrange === subCtx ? "arrange-grid" : ""}" id="fold-grid">${sortFolders(kids.map((p) => ({ name: p.split("/").pop(), path: `${nav.category}/${p}`, sub: p, ...folderStats(monthDocs.filter((d) => inSub(d, p))) })), subCtx).map((it) => {
        if (state.arrange === subCtx) return arrangeCardHtml(it, "sub-card");
        const deeper = subChildren(nav.category, it.sub).length;
        return `<button class="cat-card sub-card" data-sub="${esc(it.sub)}" title="Click to open · hold and drag to move"><div class="cat-icon">${icon("folder")}</div>
          <div><div class="cat-name">${esc(it.name)}</div><div class="small muted">${it.files} file${it.files === 1 ? "" : "s"} this month${deeper ? ` · ${deeper} subfolder${deeper === 1 ? "" : "s"}` : ""}${sortHint(it)}</div></div></button>`;
      }).join("")}</div>` : ""}
      <div class="section-label">${kids.length ? "Files here" : "Files"}</div>
      <div class="table-wrap" id="m-table"></div>`;
  }
  if (state.arrange != null) bindArrange($("#fold-grid"), state.arrange);
  else if (nav.category == null) bindFolderDrag($("#fold-grid"), "");
  else bindFolderDrag($("#fold-grid"), nav.sub ? `${nav.category}/${nav.sub}` : nav.category);
  const rows = sortDocs(monthRows());
  const wrap = $("#m-table");
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">${icon("folder")}<div>No files ${nav.category != null ? `in ${esc(nav.sub ? subLabel(nav.sub) : nav.category)} ` : ""}for ${MONTH_NAMES[nav.month - 1]} ${nav.year} yet.</div></div>`;
  } else {
    wrap.innerHTML = docTableHtml(rows, { admin: state.view === "admin", showMonth: false, showCategory: nav.category == null });
    bindSortHeaders(wrap, updateMonths);
  }
  setTimeout(() => state.flash.clear(), 3000);
}

// ---------- All files ----------
function renderEmployeeFilterOptions() {
  const sel = $("#f-employee");
  if (!sel) return;
  const owners = state.profiles.filter((p) => state.docs.some((d) => d.owner_id === p.id && !d.deleted_at));
  sel.innerHTML = `<option value="">All employees</option>${owners.map((p) => `<option value="${p.id}">${esc(p.full_name || p.email)}</option>`).join("")}`;
  sel.value = state.filters.employee;
}

function filteredDocs() {
  const f = state.filters;
  const q = f.q.trim().toLowerCase();
  let rows = state.docs.filter((d) => !d.deleted_at);
  if (f.employee) rows = rows.filter((d) => d.owner_id === f.employee);
  if (f.status) rows = rows.filter((d) => d.status === f.status);
  if (f.month) rows = rows.filter((d) => monthKeyOf(d.period_month) === f.month);
  if (f.category) rows = rows.filter((d) => d.category === f.category);
  if (f.type) rows = rows.filter((d) => d.latest && fileKind(d.latest.file_ext) === f.type);
  if (f.from) rows = rows.filter((d) => d.latest && localDay(d.latest.uploaded_at) >= f.from);
  if (f.to) rows = rows.filter((d) => d.latest && localDay(d.latest.uploaded_at) <= f.to);
  if (q) rows = rows.filter((d) => [d.title, d.category, d.owner?.full_name, d.owner?.email, d.owner?.username, ...d.versions.map((v) => v.original_filename)].some((s) => (s || "").toLowerCase().includes(q)));
  return sortDocs(rows);
}

function renderSubmissionsTable() {
  const wrap = $("#sub-table");
  if (!wrap) return;
  const rows = filteredDocs();
  const total = state.docs.filter((d) => !d.deleted_at).length;
  $("#sub-foot").textContent = rows.length === total ? `${total} document${total === 1 ? "" : "s"}` : `Showing ${rows.length} of ${total} documents`;
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">${icon("file")}<div>${total ? "No documents match these filters." : "No submissions yet. When an employee uploads a file it will appear here instantly."}</div></div>`;
    return;
  }
  wrap.innerHTML = docTableHtml(rows, { group: state.group });
  bindSortHeaders(wrap, renderSubmissionsTable);
  setTimeout(() => state.flash.clear(), 3000);
}

async function onStatusChange(e) {
  const sel = e.target.closest("[data-status]");
  if (!sel) return;
  const id = sel.dataset.status;
  const doc = state.docs.find((d) => d.id === id);
  const value = sel.value;
  let note = doc.admin_note;
  if (value === "needs_changes") {
    note = await promptNote(doc);
    if (note === null) { sel.value = doc.status; return; }
  }
  const { error } = await sb.from("documents").update({ status: value, admin_note: note }).eq("id", id);
  if (error) { sel.value = doc.status; return toast(error.message, "error"); }
  doc.status = value; doc.admin_note = note;
  toast(`Marked “${doc.title}” as ${STATUSES[value].toLowerCase()}`, "success");
}

function promptNote(doc) {
  return new Promise((resolve) => {
    let done = false;
    const m = openModal(`
      <div class="modal-head"><h2>What needs to change?</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
      <div class="modal-body"><label class="field">Note to ${esc(doc.owner?.full_name || "the employee")} (shown on their page)
        <textarea class="input" id="note" rows="4" maxlength="1000">${esc(doc.admin_note || "")}</textarea></label></div>
      <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="note-ok">Save</button></div>`);
    $("#note", m.el).focus();
    $("#note-ok", m.el).addEventListener("click", () => { done = true; const v = $("#note", m.el).value.trim(); m.close(); resolve(v || null); });
    const obs = new MutationObserver(() => { if (!document.body.contains(m.el)) { obs.disconnect(); if (!done) resolve(null); } });
    obs.observe(document.body, { childList: true });
  });
}

function csvText(header, rows) {
  const cell = (v) => {
    const s = String(v ?? "");
    return `"${(/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
  };
  return "\ufeff" + [header.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))].join("\r\n");
}

function downloadCsv(header, rows, name) {
  const blob = new Blob([csvText(header, rows)], { type: "text/csv" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `${name}-${localDay(new Date().toISOString())}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function exportDocsCsv(rows, name) {
  downloadCsv(["Employee", "Email", "Month", "Folder", "Document", "Latest file", "Type", "Version", "Uploaded", "Status", "Size (bytes)"],
    rows.map((d) => {
      const v = d.latest;
      return [d.owner?.full_name, d.owner?.email, monthLabel(monthKeyOf(d.period_month)), d.category, d.title, v?.original_filename, v?.file_ext, d.latest_version, v ? new Date(v.uploaded_at).toLocaleString() : "", STATUSES[d.status], v?.size_bytes];
    }), name);
}

// ---------------------------------------------------------------------
// Agency logbook (shared by employees and the administrator)
// ---------------------------------------------------------------------
const LB_VIEWS = [["", "All entries"], ["bids", "Open bids"], ["receivable", "Unpaid by customers"], ["payable", "Owed to suppliers"], ["due", "Due in 14 days / overdue"]];

function renderLogbookPanel(body) {
  const admin = state.profile.role === "admin";
  const f = state.lbFilters;
  body.innerHTML = `<div class="stats" id="lb-stats"></div>
    <section class="card" id="lb-card">
      <div class="seg" id="lb-views">${LB_VIEWS.map(([k, l]) => `<button class="seg-btn ${f.view === k ? "active" : ""}" data-view="${k}">${l}</button>`).join("")}</div>
      <div class="filters">
        <label class="field">Month<input type="month" class="input" id="lb-month" value="${esc(f.month)}"></label>
        <label class="field">Type<select class="select" id="lb-type"><option value="">All types</option>${LB_TYPES.map((t) => `<option ${t === f.type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="field">Status<select class="select" id="lb-status"><option value="">Any status</option>${LB_STATUSES.map((t) => `<option ${t === f.status ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        ${admin ? `<label class="field">Added by<select class="select" id="lb-person"></select></label>` : ""}
        <label class="field">Project<select class="select" id="lb-project"></select></label>
        <label class="field grow">Search<input class="input search" id="lb-q" placeholder="Agency, school, supplier, city, number, reference" value="${esc(f.q)}"></label>
        <div style="display:flex;gap:8px">
          <button class="btn" id="lb-all">All months</button>
          <button class="btn" id="lb-import">${icon("upload")} Import</button>
          <button class="btn" id="lb-export" title="Download the entries shown below as an Excel file">${icon("download")} Download Excel</button>
          ${viewSwitchHtml()}
          <button class="btn" id="lb-cols" title="Choose which columns to show">${icon("sheet")} Columns</button>
          <button class="btn primary" id="lb-add">${icon("plus")} New entry</button>
        </div>
      </div>
      <div id="lb-project-sum"></div>
      <div class="table-wrap" id="lb-table"></div>
      <div class="preview-note" id="lb-foot" style="border-top:1px solid var(--border);border-bottom:none"></div>
    </section>`;
  const bind = (id, key, ev = "change") => $(id).addEventListener(ev, (e) => { f[key] = e.target.value; updateLogbook(); });
  bind("#lb-month", "month"); bind("#lb-type", "type"); bind("#lb-status", "status"); bind("#lb-q", "q", "input");
  if (admin) bind("#lb-person", "person");
  $("#lb-project").addEventListener("change", (e) => { f.project = e.target.value; if (f.project) { f.month = ""; $("#lb-month").value = ""; } updateLogbook(); });
  $("#lb-views").addEventListener("click", (e) => {
    const b = e.target.closest("[data-view]");
    if (!b) return;
    f.view = b.dataset.view;
    if (f.view) { f.month = ""; $("#lb-month").value = ""; }
    $("#lb-views").querySelectorAll(".seg-btn").forEach((x) => x.classList.toggle("active", x === b));
    updateLogbook();
  });
  $("#lb-all").addEventListener("click", () => { f.month = ""; $("#lb-month").value = ""; updateLogbook(); });
  $("#lb-add").addEventListener("click", () => openLogbookForm());
  $("#lb-export").addEventListener("click", exportLogbookCsv);
  $("#lb-cols").addEventListener("click", openLbColumns);
  $("#lb-import").addEventListener("click", openImportDialog);
  $("#lb-table").addEventListener("click", onLogbookAction);
  $("#lb-table").addEventListener("change", onLogbookStatusChange);
  updateLogbook();
}

// Projects group entries (for example every supplier and expense of one job).
const lbProjects = () => [...new Map(state.logbook.filter((e) => (e.project || "").trim()).map((e) => [e.project.trim().toLowerCase(), e.project.trim()])).values()].sort((a, b) => a.localeCompare(b));
const paymentsOf = (e) => (Array.isArray(e.payments) ? e.payments.filter((p) => p && p.amount != null) : []);
function projectSummaryHtml(name) {
  const list = state.logbook.filter((e) => (e.project || "").trim().toLowerCase() === name.toLowerCase());
  const sum = (fn) => list.reduce((t, e) => t + (+fn(e) || 0), 0);
  const total = sum((e) => e.amount), paid = sum((e) => e.amount_paid), bal = sum(balanceOf);
  const pays = list.flatMap((e) => paymentsOf(e).map((p) => ({ ...p, who: e.supplier || e.agency || e.description || e.entry_type })));
  return `<div class="project-sum">
    <div class="project-sum-head">${icon("folder")} <b>${esc(name)}</b> <span class="muted">· ${list.length} entr${list.length === 1 ? "y" : "ies"}</span></div>
    <div class="project-sum-nums">
      <div><span class="muted">Total</span><b>${esc(money(total))}</b></div>
      <div><span class="muted">Paid</span><b>${esc(money(paid))}</b></div>
      <div><span class="muted">Still to pay</span><b class="${bal > 0 ? "danger-text" : ""}">${esc(money(bal))}</b></div>
      <div><span class="muted">Payments made</span><b>${pays.length}</b></div>
    </div>
    ${pays.length ? `<details><summary>See all payments</summary><table class="data"><thead><tr><th>Date</th><th>For</th><th>How</th><th>Details</th><th class="num">Amount</th></tr></thead><tbody>
      ${pays.sort((a, b) => (a.date || "").localeCompare(b.date || "")).map((p) => `<tr><td class="nowrap">${esc(p.date ? fmtDay(p.date) : "")}</td><td>${esc(p.who)}</td><td>${esc(p.method || "")}</td><td>${esc(p.details || "")}</td><td class="num nowrap">${esc(money(p.amount))}</td></tr>`).join("")}
    </tbody></table></details>` : ""}
  </div>`;
}

function filteredLogbook(ignoreView = false) {
  const f = ignoreView ? { ...state.lbFilters, view: "" } : state.lbFilters;
  const q = f.q.trim().toLowerCase();
  let rows = [...state.logbook];
  if (f.month) rows = rows.filter((e) => monthKeyOf(e.period_month) === f.month);
  if (f.type) rows = rows.filter((e) => e.entry_type === f.type);
  if (f.status) rows = rows.filter((e) => e.status === f.status);
  if (f.person) rows = rows.filter((e) => e.created_by === f.person);
  if (f.project) rows = rows.filter((e) => (e.project || "").trim().toLowerCase() === f.project.toLowerCase());
  if (f.view === "receivable") rows = rows.filter(isReceivable);
  if (f.view === "payable") rows = rows.filter(isPayable);
  if (f.view === "bids") rows = rows.filter(isOpenBid);
  if (f.view === "due") rows = rows.filter((e) => balanceOf(e) > 0 && e.due_date && daysUntil(e.due_date) <= 14);
  if (q) rows = rows.filter((e) => [e.project, e.philgeps_ref, e.agency, e.school, e.supplier, e.city, e.contact_number, e.reference_no, e.description, e.notes, e.created_by_name].some((s) => (s || "").toLowerCase().includes(q)));
  if (f.view === "bids") return rows.sort((a, b) => (nextBidDate(a)?.at || "9999").localeCompare(nextBidDate(b)?.at || "9999"));
  if (f.view) return rows.sort((a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999"));
  return rows.sort((a, b) => (b.entry_date || "").localeCompare(a.entry_date || "") || (b.created_at || "").localeCompare(a.created_at || ""));
}

function dueHtml(e) {
  if (!e.due_date) return "";
  const n = daysUntil(e.due_date);
  const open = balanceOf(e) > 0;
  const hint = !open ? "" : n < 0 ? `<div class="danger-text small">${-n} day${n === -1 ? "" : "s"} overdue</div>` : n <= 7 ? `<div class="warn-text small">${n === 0 ? "due today" : `in ${n} day${n === 1 ? "" : "s"}`}</div>` : "";
  return `${esc(fmtDay(e.due_date))}${hint}`;
}

function bidDatesHtml(e) {
  if (!BID_TYPES.includes(e.entry_type)) return "";
  return BID_DATES.filter(([k]) => e[k]).map(([k, l]) => {
    const days = Math.floor((new Date(e[k]) - new Date()) / 86400000);
    const soon = isOpenBid(e) && new Date(e[k]) > new Date() && days <= 3;
    return `<div class="small ${soon ? "warn-text" : "muted"}">${l}: ${esc(fmtDateTime(e[k]))}</div>`;
  }).join("");
}

function updateLogbook() {
  const wrap = $("#lb-table");
  if (!wrap) return;
  const admin = state.profile.role === "admin";
  const personSel = $("#lb-person");
  if (personSel) {
    // Only the admin and logins with logbook access (e.g. Bookkeeper) can add entries.
    const people = state.profiles.filter((p) => p.role === "admin" || p.can_logbook || state.logbook.some((e) => e.created_by === p.id));
    personSel.innerHTML = `<option value="">Bookkeeper &amp; Admin</option>${people.map((p) => `<option value="${p.id}">${esc(p.full_name || p.email)}</option>`).join("")}`;
    personSel.value = state.lbFilters.person;
  }
  const projSel = $("#lb-project");
  if (projSel) {
    const names = lbProjects();
    if (state.lbFilters.project && !names.some((n) => n.toLowerCase() === state.lbFilters.project.toLowerCase())) state.lbFilters.project = "";
    projSel.innerHTML = `<option value="">All projects</option>${names.map((n) => `<option ${n.toLowerCase() === state.lbFilters.project.toLowerCase() ? "selected" : ""}>${esc(n)}</option>`).join("")}`;
  }
  const rows = filteredLogbook();
  const periodRows = filteredLogbook(true);
  $("#lb-project-sum").innerHTML = state.lbFilters.project ? projectSummaryHtml(state.lbFilters.project) : "";
  const of = (types) => periodRows.filter((e) => types.includes(e.entry_type));
  const total = (list, field = "amount") => list.reduce((s, e) => s + (+e[field] || 0), 0);
  const collected = total(of(["Collection"]));
  const spent = total(of(["Procurement", "Expense"]));
  const bids = of(["Bid"]);
  const won = bids.filter((e) => e.status === "Awarded").length, lost = bids.filter((e) => e.status === "Lost").length;
  // Unpaid balances ignore the month filter on purpose: an old unpaid invoice still matters.
  const recv = state.logbook.filter(isReceivable), pay = state.logbook.filter(isPayable);
  const overdue = recv.filter(isOverdue).length;
  const period = state.lbFilters.month ? monthLabel(state.lbFilters.month) : "All months";
  $("#lb-stats").innerHTML = `
    <div class="card stat"><div class="label">Collected · ${esc(period)}</div><div class="value">${money(collected)}</div><div class="sub">${of(["Collection"]).length} collection${of(["Collection"]).length === 1 ? "" : "s"}${(() => { const w = total(periodRows, "amount_withheld"); return w ? ` · ${money(w)} tax withheld (BIR 2307)` : ""; })()}</div></div>
    <div class="card stat"><div class="label">Procurements + expenses · ${esc(period)}</div><div class="value">${money(spent)}</div><div class="sub">Net ${money(collected - spent)}</div></div>
    <div class="card stat"><div class="label">Unpaid by customers</div><div class="value">${money(total(recv.map((e) => ({ amount: balanceOf(e) }))))}</div><div class="sub">${recv.length} open${overdue ? ` · <span class="danger-text">${overdue} overdue</span>` : ""}</div></div>
    <div class="card stat"><div class="label">Owed to suppliers</div><div class="value">${money(total(pay.map((e) => ({ amount: balanceOf(e) }))))}</div><div class="sub">${pay.length} unpaid bill${pay.length === 1 ? "" : "s"}</div></div>
    <div class="card stat"><div class="label">Bids · ${esc(period)}</div><div class="value">${bids.length}</div><div class="sub">${won + lost ? `${won} won, ${lost} lost (${Math.round((won / (won + lost)) * 100)}% win rate)` : `Total bid prices ${money(total(bids, "bid_price"))}`}${(() => { const nb = state.logbook.filter(isOpenBid).map((e) => ({ e, d: nextBidDate(e) })).filter((x) => x.d && new Date(x.d.at) > new Date()).sort((a, b) => new Date(a.d.at) - new Date(b.d.at))[0]; return nb ? `<div class="warn-text">Next: ${esc(nb.d.label)} ${esc(fmtDateTime(nb.d.at))}</div>` : ""; })()}</div></div>
    <div class="card stat"><div class="label">Schools · Cities</div><div class="value">${new Set(periodRows.map((e) => (e.school || "").trim().toLowerCase()).filter(Boolean)).size} · ${new Set(periodRows.map((e) => (e.city || "").trim().toLowerCase()).filter(Boolean)).size}</div><div class="sub">${rows.length} entries shown</div></div>`;
  $("#lb-foot").textContent = `${rows.length} of ${state.logbook.length} entries`;
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">${icon("book")}<div>${state.logbook.length ? "No entries match these filters." : "No logbook entries yet. Click “New entry” to add the first one."}</div></div>`;
    return;
  }
  const cols = lbColumns(admin).filter((c) => c.always || !lbHidden().includes(c.key));
  pruneSelection("lb", rows.map((e) => e.id));
  wrap.innerHTML = `${bulkBarHtml("lb")}<table class="data logbook selectable"><thead><tr>${selHead("lb", rows.map((e) => e.id))}${cols.map((c) => `<th class="${c.num ? "num" : ""}">${c.label}</th>`).join("")}<th></th></tr></thead><tbody>
    ${rows.map((e) => { const bal = balanceOf(e); return `<tr class="${isOverdue(e) ? "overdue" : ""} ${selection.lb.has(e.id) ? "selected" : ""}">
      ${selCell("lb", e.id)}${cols.map((c) => c.cell(e, bal)).join("")}
      <td class="actions">
        ${bal > 0 ? `<button class="icon-btn" data-lb="paid" data-id="${e.id}" title="Mark fully paid">${icon("check")}</button>` : ""}
        <button class="icon-btn" data-lb="view" data-id="${e.id}" title="View the whole entry">${icon("eye")}</button>
        <button class="icon-btn" data-lb="edit" data-id="${e.id}" title="Edit">${icon("edit")}</button>
        <button class="icon-btn" data-lb="more" data-id="${e.id}" title="More: download, duplicate, delete" aria-haspopup="menu">${icon("more")}</button>
      </td></tr>`; }).join("")}</tbody></table>`;
}

// Small menu under the ⋯ button of a logbook row.
function openRowMenu(btn, entry) {
  $("#row-menu")?.remove();
  const admin = state.view === "admin";
  const menu = document.createElement("div");
  menu.id = "row-menu"; menu.className = "row-menu"; menu.setAttribute("role", "menu");
  menu.innerHTML = `<button role="menuitem" data-lb="download" data-id="${entry.id}">${icon("download")} Download (Excel)</button>
    <button role="menuitem" data-lb="copy" data-id="${entry.id}">${icon("plus")} Duplicate as new entry</button>
    ${hasLogbook() ? `<button role="menuitem" class="danger-text" data-lb="delete" data-id="${entry.id}">${icon("trash")} Delete</button>` : ""}`;
  document.body.appendChild(menu);
  const r = btn.getBoundingClientRect();
  menu.style.top = `${Math.min(r.bottom + 4, innerHeight - menu.offsetHeight - 8)}px`;
  menu.style.left = `${Math.max(8, r.right - menu.offsetWidth)}px`;
  const close = () => { menu.remove(); document.removeEventListener("click", away, true); removeEventListener("scroll", close, true); };
  const away = (ev) => { if (!menu.contains(ev.target) && ev.target !== btn) close(); };
  menu.addEventListener("click", (ev) => { if (ev.target.closest("[data-lb]")) { close(); onLogbookAction(ev); } });
  menu.addEventListener("keydown", (ev) => { if (ev.key === "Escape") { close(); btn.focus(); } });
  setTimeout(() => { document.addEventListener("click", away, true); addEventListener("scroll", close, true); }, 0);
  menu.querySelector("button")?.focus();
}

// Logbook table columns. People can hide the ones they don't need (saved per login).
// Costing breakdown (like the office costing sheet): what the job costs and what is left as income.
const COSTING_FIELDS = [
  ["canvas_unit", "Canvas price per unit", "What the supplier charges for one unit"],
  ["capital", "Capital (canvas total)", "Quantity × canvas price"],
  ["tax", "Tax", "Usual: amount ÷ 1.12 × 6% (5% VAT + 1% EWT)"],
  ["net", "Net", "Amount minus tax"],
  ["royalty", "Royalty", "Usual: 4% of net"],
  ["interest", "Interest", "Usual: 2% a month of capital"],
  ["resibo", "Resibo", "Usual: 1.5% of net"],
  ["sop", "SOP", "Usual: 25% of net"],
  ["other_exp", "Other expenses", "Delivery, labor, anything else"],
];
const COSTING_COSTS = ["capital", "royalty", "interest", "resibo", "sop", "other_exp"];
function costingIncome(c) {
  if (!c || c.net == null) return null;
  return Math.round((c.net - COSTING_COSTS.reduce((t, k) => t + (+c[k] || 0), 0)) * 100) / 100;
}
// The sheet's second total: income plus royalty plus interest.
const costingPlus = (c) => { const inc = costingIncome(c); return inc == null ? null : Math.round((inc + (+c.royalty || 0) + (+c.interest || 0)) * 100) / 100; };
const pctOf = (part, whole) => (whole ? `${(Math.round((part / whole) * 10000) / 100).toFixed(2)}%` : "");

function lbColumns(admin) {
  return [
    { key: "date", label: "Date", always: true, cell: (e) => `<td class="lb-date">${esc(fmtDay(e.entry_date))}${e.created_at ? `<div class="small faint" title="Added to the portal ${esc(fmtDate(e.created_at))}">Added ${esc(fmtDateTime(e.created_at))}${admin && e.created_by_name ? ` by ${esc(e.created_by_name)}` : ""}</div>` : ""}</td>` },
    { key: "type", label: "Type", cell: (e) => `<td><span class="badge lb-${slug(e.entry_type)}">${esc(e.entry_type)}</span>${e.project ? `<div class="small muted" title="Project">${esc(e.project)}</div>` : ""}</td>` },
    { key: "who", label: "Agency / school", cell: (e) => `<td class="lb-who">${esc(e.agency)}${e.school ? `<div class="small muted">${esc(e.school)}</div>` : ""}</td>` },
    { key: "supplier", label: "Supplier", cell: (e) => `<td class="lb-who">${esc(e.supplier)}</td>` },
    { key: "city", label: "City / contact", cell: (e) => `<td>${esc(e.city)}${e.contact_number ? `<div class="small muted nowrap">${esc(e.contact_number)}</div>` : ""}</td>` },
    { key: "ref", label: "Reference", cell: (e) => `<td>${esc(e.reference_no)}${e.item_no ? `<div class="small faint">Item ${esc(e.item_no)}</div>` : ""}${e.philgeps_ref ? `<div class="small faint">PhilGEPS ${esc(e.philgeps_ref)}</div>` : ""}</td>` },
    { key: "desc", label: "Description", always: true, cell: (e) => `<td class="small lb-desc">${esc(e.description)}${itemsOf(e).length ? `<div class="faint">${itemsOf(e).length} item${itemsOf(e).length === 1 ? "" : "s"}: ${esc(itemsOf(e).slice(0, 3).map((x) => [x.quantity != null ? moneyInputValue(x.quantity) : "", x.unit, x.description].filter(Boolean).join(" ")).join(", "))}${itemsOf(e).length > 3 ? "…" : ""}</div>` : ""}${hasExpSheet(e) ? (() => { const t = expTotals(e.expense_sheet); return `<div class="faint">Total ${esc(money(t.total))} · SOP ${esc(money(t.sop))} · Other expenses ${esc(money(t.other))}</div><div class="faint">Total budget out ${esc(money(t.budgetOut))}${t.balance ? ` · Balance ${esc(money(t.balance))}` : ""}</div>`; })() : ""}${e.notes ? `<div class="faint lb-notes" title="${esc(e.notes)}">${esc(e.notes)}</div>` : ""}</td>` },
    { key: "qty", label: "Quantity", num: true, cell: (e) => `<td class="num">${e.quantity != null ? `<span class="nowrap">${esc(moneyInputValue(e.quantity))}${e.unit ? ` ${esc(e.unit)}` : ""}</span>` : esc(e.unit || "")}${e.unit_price != null ? `<div class="small faint nowrap">@ ${esc(money(e.unit_price))}</div>` : ""}</td>` },
    { key: "income", label: "Income", num: true, cell: (e) => { const inc = costingIncome(e.costing); return `<td class="num">${inc != null ? `<span class="nowrap">${esc(money(inc))}</span><div class="small faint nowrap">${esc(pctOf(inc, e.costing.net))} of net</div><div class="small faint" title="Income + royalty + interest">With royalty + interest ${esc(money(costingPlus(e.costing)))} (${esc(pctOf(costingPlus(e.costing), e.costing.net))})</div>` : ""}${e.costing?.capital != null ? `<div class="small faint nowrap">Capital ${esc(money(e.costing.capital))}</div>` : ""}</td>`; } },
    { key: "amount", label: "Amount", num: true, cell: (e) => `<td class="num"><span class="nowrap">${esc(money(e.amount))}</span>${e.bid_price != null ? `<div class="small faint nowrap">Bid ${esc(money(e.bid_price))}</div>` : ""}${e.abc ? `<div class="small faint nowrap">ABC ${esc(money(e.abc))}</div>` : ""}</td>` },
    { key: "paid", label: "Paid", num: true, cell: (e) => `<td class="num"><span class="nowrap">${esc(money(e.amount_paid))}</span>${paymentsOf(e).length ? `<div class="small faint">${paymentsOf(e).length} payment${paymentsOf(e).length === 1 ? "" : "s"}</div>` : ""}${e.amount_withheld ? `<div class="small faint">+ ${esc(money(e.amount_withheld))} tax</div>` : ""}</td>` },
    { key: "balance", label: "Balance", num: true, cell: (e, bal) => `<td class="num nowrap">${bal > 0 ? `<b>${esc(money(bal))}</b>` : ""}</td>` },
    { key: "due", label: "Due / bid dates", cell: (e) => `<td class="lb-due">${dueHtml(e)}${bidDatesHtml(e)}</td>` },
    { key: "status", label: "Status", always: true, cell: (e) => `<td><select class="badge status-pill lbs-${slug(e.status)}" data-lb-status="${e.id}" aria-label="Status" title="Click to change the status">${(LB_STATUSES.includes(e.status) ? LB_STATUSES : [e.status, ...LB_STATUSES]).map((st) => `<option ${st === e.status ? "selected" : ""}>${esc(st)}</option>`).join("")}</select></td>` },
  ];
}
const lbHidden = () => (Array.isArray(state.prefs?.lbHidden) ? state.prefs.lbHidden : []);
function openLbColumns() {
  const cols = lbColumns(state.view === "admin").filter((c) => !c.always);
  const m = openModal(`
    <div class="modal-head">${icon("sheet")}<h2>Columns to show</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body"><p class="small muted" style="margin-top:0">Hide columns you don't need so the table fits your screen. Date, Description and Status always show. Saved for your login.</p>
      <div class="col-picks">${cols.map((c) => `<label class="check"><input type="checkbox" value="${c.key}" ${lbHidden().includes(c.key) ? "" : "checked"}> ${c.label}</label>`).join("")}</div></div>
    <div class="modal-foot"><button class="btn ghost" id="col-all">Show all</button><button class="btn primary" data-close>Done</button></div>`);
  const save = () => { state.prefs.lbHidden = [...m.el.querySelectorAll(".col-picks input")].filter((i) => !i.checked).map((i) => i.value); savePrefs(); updateLogbook(); };
  m.el.querySelectorAll(".col-picks input").forEach((i) => i.addEventListener("change", save));
  $("#col-all", m.el).addEventListener("click", () => { m.el.querySelectorAll(".col-picks input").forEach((i) => { i.checked = true; }); save(); });
}

// Change an entry's status straight from the table (click the coloured status).
async function onLogbookStatusChange(e) {
  const sel = e.target.closest("[data-lb-status]");
  if (!sel) return;
  const entry = state.logbook.find((x) => x.id === sel.dataset.lbStatus);
  if (!entry) return;
  const status = sel.value, before = entry.status;
  sel.className = `badge status-pill lbs-${slug(status)}`;
  sel.disabled = true;
  const { error } = await sb.from("logbook_entries").update({ status }).eq("id", entry.id);
  sel.disabled = false;
  if (error) { sel.value = before; sel.className = `badge status-pill lbs-${slug(before)}`; return toast(error.message, "error"); }
  entry.status = status;
  toast(`Status changed to ${status}`, "success");
  updateLogbook();
}

// Suggestions for the text boxes, from the directory and earlier entries.
function suggestions(field, kind) {
  const set = new Set(state.logbook.map((e) => (e[field] || "").trim()).filter(Boolean));
  for (const c of state.contacts) {
    if (field === "city" && c.city) set.add(c.city);
    else if (kind && c.kind === kind) set.add(c.name);
  }
  return [...set].sort((a, b) => a.localeCompare(b)).slice(0, 500).map((v) => `<option value="${esc(v)}">`).join("");
}

// Money boxes show thousands commas while you type (400000 → 400,000).
const moneyInputValue = (n) => (n == null || n === "" || !Number.isFinite(+n) ? "" : (+n).toLocaleString("en-US", { maximumFractionDigits: 2 }));
function formatMoneyInput(el) {
  const before = el.value, caret = el.selectionStart ?? before.length;
  const digitsBeforeCaret = before.slice(0, caret).replace(/[^0-9.]/g, "").length;
  let clean = before.replace(/[^0-9.]/g, "");
  const dot = clean.indexOf(".");
  if (dot >= 0) clean = clean.slice(0, dot + 1) + clean.slice(dot + 1).replace(/\./g, "").slice(0, 2);
  let [int, dec] = clean.split(".");
  int = int.replace(/^0+(?=\d)/, "");
  const out = int.replace(/\B(?=(\d{3})+(?!\d))/g, ",") + (dec !== undefined ? "." + dec : "");
  if (out === before) return;
  el.value = out;
  // Put the cursor back after the same number of digits.
  let pos = 0, seen = 0;
  while (pos < out.length && seen < digitsBeforeCaret) { if (/[0-9.]/.test(out[pos])) seen++; pos++; }
  if (document.activeElement === el) el.setSelectionRange(pos, pos);
}
document.addEventListener("input", (e) => { if (e.target.matches?.("input[data-money]")) formatMoneyInput(e.target); });

// ---------------------------------------------------------------------
// Expense sheet (Type = Expense): one project's suppliers, initial and final
// payments, SOP, issued cheques and the total budget out, like the office's
// Excel expense sheet.
// ---------------------------------------------------------------------
const r2 = (n) => +(+n || 0).toFixed(2); // rounds the exact value, like Excel shows it
const hasExpSheet = (e) => !!(e?.expense_sheet && (e.expense_sheet.rows?.length || e.expense_sheet.cheques?.length || e.expense_sheet.sop?.amount != null));
function expTotals(s) {
  const rows = s?.rows || [], cheques = s?.cheques || [], sop = s?.sop || {};
  // Sums keep full precision; only the final results are rounded, like Excel.
  const sum = (list, k) => list.reduce((t, x) => t + (+x[k] || 0), 0);
  const t = {
    total: sum(rows, "total"), initial: sum(rows, "initial"), final: sum(rows, "final"),
    finalPaid: sum(rows.filter((x) => x.paid), "final"),
    balance: sum(rows.filter((x) => !x.paid), "final"),
    sop: r2(sop.amount), sopPaid: r2(sop.paid), other: sum(cheques, "amount"),
  };
  // Numbers the person typed over (s.overrides) replace the worked-out ones.
  const ov = s?.overrides || {};
  for (const k of ["total", "initial", "final", "balance", "other"]) if (ov[k] != null) t[k] = r2(ov[k]);
  if (ov.final != null || ov.balance != null) t.finalPaid = r2(t.final - t.balance);
  t.sopBalance = ov.sopBalance != null ? r2(ov.sopBalance) : r2(t.sop - t.sopPaid);
  t.budgetOut = ov.budgetOut != null ? r2(ov.budgetOut) : r2(t.initial + t.finalPaid + t.sopPaid + t.other);
  t.owed = r2(t.balance + Math.max(0, t.sopBalance));
  for (const k of ["total", "initial", "final", "finalPaid", "balance", "other"]) t[k] = r2(t[k]);
  return t;
}
function expSheetHtml(s) {
  s = s || {};
  // data-raw keeps a value with more than 2 decimals (from Excel) until the person changes it.
  const mi = (attr, val, ph = "") => `<input class="input" ${attr} type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(val)}" ${val != null && Math.abs(+val * 100 - Math.round(+val * 100)) > 1e-6 ? `data-raw="${+val}"` : ""} placeholder="${ph}">`;
  const row = (x = {}) => `<tr class="exp-row">
      <td data-label="Company"><input class="input" data-x="company" maxlength="200" value="${esc(x.company || "")}" list="dl-supplier"></td>
      <td data-label="Product"><input class="input" data-x="product" maxlength="200" value="${esc(x.product || "")}"></td>
      <td data-label="Unit price">${mi('data-x="unit_price"', x.unit_price)}</td>
      <td data-label="Quantity">${mi('data-x="quantity"', x.quantity)}</td>
      <td data-label="Total">${mi('data-x="total"', x.total)}</td>
      <td data-label="Initial">${mi('data-x="initial"', x.initial)}</td>
      <td data-label="Final" class="exp-final ${x.paid ? "is-paid" : ""}">${mi('data-x="final"', x.final)}</td>
      <td data-label="Paid" class="exp-paid"><label class="check"><input type="checkbox" data-x="paid" ${x.paid ? "checked" : ""}> Paid</label></td>
      <td data-label="" class="exp-del"><button type="button" class="icon-btn" data-exp-del title="Remove this row" aria-label="Remove this row">${icon("x")}</button></td>
    </tr>`;
  const cheque = (c = {}) => `<tr class="exp-cheque">
      <td data-label="Date"><input type="date" class="input" data-c="date" value="${esc(c.date || "")}"></td>
      <td data-label="Issued cheque / payment">${mi('data-c="amount"', c.amount)}</td>
      <td data-label="Details"><input class="input" data-c="details" maxlength="200" value="${esc(c.details || "")}" placeholder="e.g. DP for PVC, bid docs, performance bond"></td>
      <td data-label="" class="exp-del"><button type="button" class="icon-btn" data-exp-del title="Remove this payment" aria-label="Remove this payment">${icon("x")}</button></td>
    </tr>`;
  return `<div class="exp-sheet">
    <div class="exp-tools">
      <div class="small muted">Laid out like your expense sheet. Totals, balances and total budget out are worked out for you. You can type over any of them; press <b>Auto</b> to go back to the worked-out number.</div>
      <button type="button" class="btn sm" id="exp-from-file">${icon("upload")} Fill from Excel file</button>
      <input type="file" id="exp-file" hidden accept=".xlsx,.xls,.xlsm,.csv">
    </div>
    <div class="section-mini">Suppliers and products</div>
    <div class="exp-table-wrap"><table class="exp-table" id="exp-rows">
      <thead><tr><th>Company</th><th>Product</th><th>Unit price</th><th>Quantity</th><th>Total</th><th>Initial</th><th>Final</th><th>Paid?</th><th></th></tr></thead>
      <tbody>${(s.rows?.length ? s.rows : [{}]).map(row).join("")}</tbody>
      <tfoot><tr><td colspan="4" data-label=""><b>Totals</b></td><td data-label="Total"><span class="ov-wrap"><input class="input ov-input" data-ov="total" type="text" inputmode="decimal" autocomplete="off" data-money aria-label="Total" value="${moneyInputValue(s.overrides?.total)}" data-typed="${s.overrides?.total != null ? "1" : ""}"><button type="button" class="link-btn ov-reset" data-ov-reset="total" title="Go back to the worked-out number" hidden>Auto</button></span></td><td data-label="Initial"><span class="ov-wrap"><input class="input ov-input" data-ov="initial" type="text" inputmode="decimal" autocomplete="off" data-money aria-label="Initial total" value="${moneyInputValue(s.overrides?.initial)}" data-typed="${s.overrides?.initial != null ? "1" : ""}"><button type="button" class="link-btn ov-reset" data-ov-reset="initial" title="Go back to the worked-out number" hidden>Auto</button></span></td><td data-label="Final"><span class="ov-wrap"><input class="input ov-input" data-ov="final" type="text" inputmode="decimal" autocomplete="off" data-money aria-label="Final total" value="${moneyInputValue(s.overrides?.final)}" data-typed="${s.overrides?.final != null ? "1" : ""}"><button type="button" class="link-btn ov-reset" data-ov-reset="final" title="Go back to the worked-out number" hidden>Auto</button></span></td><td colspan="2" data-label=""></td></tr></tfoot>
    </table></div>
    <button type="button" class="btn sm" id="exp-add-row">${icon("plus")} Add a row</button>
    <div class="exp-boxes">
      <div class="exp-box"><div class="muted">Balance</div><span class="ov-wrap"><input class="input ov-input" data-ov="balance" type="text" inputmode="decimal" autocomplete="off" data-money aria-label="Balance" value="${moneyInputValue(s.overrides?.balance)}" data-typed="${s.overrides?.balance != null ? "1" : ""}"><button type="button" class="link-btn ov-reset" data-ov-reset="balance" title="Go back to the worked-out number" hidden>Auto</button></span><div class="small muted">Final payments not yet paid</div></div>
      <div class="exp-box">
        <div class="muted">SOP</div>
        <label class="field"><span>SOP</span>${mi('id="exp-sop"', s.sop?.amount)}</label>
        <label class="field"><span>Paid</span>${mi('id="exp-sop-paid"', s.sop?.paid)}</label>
        <label class="field"><span>Balance</span><span class="ov-wrap"><input class="input ov-input" data-ov="sopBalance" type="text" inputmode="decimal" autocomplete="off" data-money aria-label="SOP balance" value="${moneyInputValue(s.overrides?.sopBalance)}" data-typed="${s.overrides?.sopBalance != null ? "1" : ""}"><button type="button" class="link-btn ov-reset" data-ov-reset="sopBalance" title="Go back to the worked-out number" hidden>Auto</button></span></label>
      </div>
    </div>
    <div class="section-mini">Issued cheques / payments (other expenses)</div>
    <div class="exp-table-wrap"><table class="exp-table" id="exp-cheques">
      <thead><tr><th>Date</th><th>Issued cheque / payment</th><th>Details</th><th></th></tr></thead>
      <tbody>${(s.cheques || []).map(cheque).join("")}</tbody>
      <tfoot><tr><td data-label=""><b>Other expenses</b></td><td data-label=""><span class="ov-wrap"><input class="input ov-input" data-ov="other" type="text" inputmode="decimal" autocomplete="off" data-money aria-label="Other expenses" value="${moneyInputValue(s.overrides?.other)}" data-typed="${s.overrides?.other != null ? "1" : ""}"><button type="button" class="link-btn ov-reset" data-ov-reset="other" title="Go back to the worked-out number" hidden>Auto</button></span></td><td colspan="2" data-label=""></td></tr></tfoot>
    </table></div>
    <button type="button" class="btn sm" id="exp-add-cheque">${icon("plus")} Add a cheque or payment</button>
    <div class="exp-out"><label class="field"><span>Total budget out</span><span class="ov-wrap"><input class="input ov-input" data-ov="budgetOut" type="text" inputmode="decimal" autocomplete="off" data-money aria-label="Total budget out" value="${moneyInputValue(s.overrides?.budgetOut)}" data-typed="${s.overrides?.budgetOut != null ? "1" : ""}"><button type="button" class="link-btn ov-reset" data-ov-reset="budgetOut" title="Go back to the worked-out number" hidden>Auto</button></span></label><div class="small muted">Initial payments + final payments marked paid + SOP paid + other expenses</div></div>
  </div>`;
}
// Wires up the sheet inside the logbook form. Returns read() for saving.
function bindExpSheet(root) {
  const num = (el) => {
    if (el?.dataset.raw && el.value === moneyInputValue(+el.dataset.raw)) return +el.dataset.raw;
    const t = (el?.value || "").replace(/,/g, "").trim(); return t === "" ? null : +t;
  };
  const read = () => ({
    rows: [...root.querySelectorAll(".exp-row")].map((tr) => {
      const g = (k) => tr.querySelector(`[data-x="${k}"]`);
      return { company: g("company").value.trim(), product: g("product").value.trim(), unit_price: num(g("unit_price")), quantity: num(g("quantity")), total: num(g("total")), initial: num(g("initial")), final: num(g("final")), paid: g("paid").checked };
    }).filter((x) => x.company || x.product || x.total != null || x.initial != null || x.final != null),
    sop: { amount: num($("#exp-sop", root)), paid: num($("#exp-sop-paid", root)) },
    overrides: Object.fromEntries([...root.querySelectorAll("[data-ov]")].filter((i) => i.dataset.typed === "1" && num(i) != null).map((i) => [i.dataset.ov, num(i)])),
    cheques: [...root.querySelectorAll(".exp-cheque")].map((tr) => ({ date: tr.querySelector('[data-c="date"]').value || null, amount: num(tr.querySelector('[data-c="amount"]')), details: tr.querySelector('[data-c="details"]').value.trim() }))
      .filter((c) => c.amount != null || c.details || c.date),
  });
  const show = () => {
    const t = expTotals(read());
    root.querySelectorAll("[data-ov]").forEach((i) => {
      const typed = i.dataset.typed === "1";
      i.classList.toggle("typed", typed);
      i.title = typed ? "You typed this number. Press Auto to go back to the worked-out number." : "Worked out for you. Type to change it.";
      i.parentElement.querySelector("[data-ov-reset]").hidden = !typed;
      if (!typed && document.activeElement !== i) i.value = moneyInputValue(t[i.dataset.ov]);
    });
    root.querySelectorAll(".exp-row").forEach((tr) => tr.querySelector(".exp-final").classList.toggle("is-paid", tr.querySelector('[data-x="paid"]').checked));
  };
  root._expShow = () => show();
  if (!root._expBound) { root._expBound = true;
  root.addEventListener("input", (ev) => {
    if (!ev.target.closest(".exp-sheet")) return;
    const tr = ev.target.closest(".exp-row");
    const k = ev.target.dataset.x;
    if (tr && (k === "unit_price" || k === "quantity")) {
      // Unit price × quantity fills Total, unless the person typed their own total.
      const tot = tr.querySelector('[data-x="total"]');
      const p = num(tr.querySelector('[data-x="unit_price"]')), q = num(tr.querySelector('[data-x="quantity"]'));
      if (!tot.value || tot.dataset.auto === "1") { tot.value = p != null && q != null ? moneyInputValue(r2(p * q)) : ""; tot.dataset.auto = "1"; }
    }
    if (tr && k === "total") ev.target.dataset.auto = "";
    if (ev.target.dataset.ov) ev.target.dataset.typed = ev.target.value.trim() ? "1" : "";
    root._expShow();
  });
  root.addEventListener("change", () => root._expShow());
  // Like Excel: ↓ / Enter go to the box below in the same column, ↑ goes up.
  root.addEventListener("keydown", (ev) => {
    const el = ev.target;
    if ((ev.key === "ArrowLeft" || ev.key === "ArrowRight") && !ev.altKey && !ev.ctrlKey && !ev.metaKey && !ev.shiftKey && el.closest(".exp-table td")) {
      // ← / → move to the box beside, once the cursor is at the start / end of the text.
      if (el.type === "date" || el.tagName === "SELECT") return;
      const isText = el.tagName === "INPUT" && el.type !== "checkbox";
      if (isText) {
        const a = el.selectionStart, b = el.selectionEnd, len = el.value.length;
        if (a !== b) return;
        if (ev.key === "ArrowLeft" && a > 0) return;
        if (ev.key === "ArrowRight" && a < len) return;
      }
      const boxes = [...el.closest("tbody, tfoot").querySelectorAll('input:not([type="hidden"])')].filter((x) => x.offsetParent !== null);
      const next = boxes[boxes.indexOf(el) + (ev.key === "ArrowRight" ? 1 : -1)];
      if (!next) return;
      ev.preventDefault();
      next.focus();
      if (next.type !== "checkbox" && next.type !== "date") { const p = ev.key === "ArrowRight" ? 0 : next.value.length; next.setSelectionRange(p, p); }
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Enter"].includes(ev.key) || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const td = el.closest(".exp-table td");
    if (!td || el.tagName === "SELECT" || el.tagName === "BUTTON" || el.type === "checkbox" || (el.type === "date" && ev.key !== "Enter")) return;
    const tr = td.parentElement, col = [...tr.children].indexOf(td);
    const go = ev.key === "ArrowUp" ? tr.previousElementSibling : tr.nextElementSibling;
    ev.preventDefault();
    if (go) return go.children[col]?.querySelector("input")?.focus();
    if (ev.key === "Enter") { // Enter on the last row adds a new row
      const add = tr.closest("#exp-rows") ? $("#exp-add-row", root) : $("#exp-add-cheque", root);
      add.click();
      tr.parentElement.lastElementChild.children[col]?.querySelector("input")?.focus();
    }
  });
  root.addEventListener("click", (ev) => {
    const d = ev.target.closest("[data-exp-del]");
    if (d) { d.closest("tr").remove(); root._expShow(); }
    const rs = ev.target.closest("[data-ov-reset]");
    if (rs) { const i = root.querySelector(`[data-ov="${rs.dataset.ovReset}"]`); i.dataset.typed = ""; root._expShow(); }
  });
  }
  const fresh = expSheetHtml({ rows: [{}], cheques: [{}] });
  const tpl = document.createElement("div"); tpl.innerHTML = fresh;
  const blankRow = tpl.querySelector(".exp-row").outerHTML, blankCheque = tpl.querySelector(".exp-cheque").outerHTML;
  $("#exp-add-row", root).addEventListener("click", () => { $("#exp-rows tbody", root).insertAdjacentHTML("beforeend", blankRow); $("#exp-rows tbody", root).lastElementChild.querySelector("input").focus(); });
  $("#exp-add-cheque", root).addEventListener("click", () => { $("#exp-cheques tbody", root).insertAdjacentHTML("beforeend", blankCheque); const r = $("#exp-cheques tbody", root).lastElementChild; r.querySelector('[data-c="date"]').value = localDay(new Date().toISOString()); r.querySelector('[data-c="amount"]').focus(); });
  $("#exp-from-file", root).addEventListener("click", () => $("#exp-file", root).click());
  $("#exp-file", root).addEventListener("change", async (ev) => {
    const file = ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    try {
      const parsed = await parseExpenseSheet(file);
      if (!parsed.rows.length && !parsed.cheques.length) return toast("Couldn't find a Company / Product table in that file.", "error");
      root.querySelector(".exp-sheet").outerHTML = expSheetHtml(parsed);
      const form = root.closest("form");
      if (parsed.project && form?.project && !form.project.value) form.project.value = parsed.project;
      bindExpSheet(root);
      toast(`Read ${parsed.rows.length} row${parsed.rows.length === 1 ? "" : "s"}${parsed.cheques.length ? ` and ${parsed.cheques.length} cheque${parsed.cheques.length === 1 ? "" : "s"}` : ""} from ${file.name}. Check them, then save.`, "success");
    } catch (err) { console.warn("EXP", err?.stack || err); toast("Couldn't read that file.", "error"); }
  });
  show();
  root._expRead = read;
  return { read, show };
}
// Read an expense sheet laid out like the office's Excel file.
async function parseExpenseSheet(file) {
  const XLSX = await import(SHEETJS_URL);
  const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: "array", cellDates: true });
  const all = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: "" });
  const txt = (c) => String(c ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  // Keep full precision from Excel (e.g. 1,173,236.475) so totals match the sheet to the centavo.
  const n = (c) => (typeof c === "number" && Number.isFinite(c) ? c : parseNumber(c));
  const out = { rows: [], sop: {}, cheques: [], project: "" };
  // Header row: has "company" (or supplier) and "product" (or item).
  const hi = all.findIndex((r) => r.some((c) => /^(company|supplier)/.test(txt(c))) && r.some((c) => /^(product|item|description)/.test(txt(c))));
  if (hi >= 0) {
    const h = all[hi].map(txt);
    const col = (re) => h.findIndex((c) => re.test(c));
    const C = { company: col(/^(company|supplier)/), product: col(/^(product|item|description)/), unit_price: col(/unit (price|cost)/), quantity: col(/^(quantity|qty)/), total: col(/^total/), initial: col(/^(initial|dp|down)/), final: col(/^final/) };
    let statusCol = -1;
    const title = all.slice(0, hi).map((r) => r.filter((c) => String(c).trim())).find((r) => r.length === 1 && typeof r[0] === "string");
    if (title) out.project = title[0].trim().replace(/\s+/g, " ").replace(/\b\w+/g, (w) => (w.length <= 3 ? w : w[0] + w.slice(1).toLowerCase()));
    for (let i = hi + 1; i < all.length; i++) {
      const r = all[i];
      const company = String(r[C.company] ?? "").trim(), product = C.product >= 0 ? String(r[C.product] ?? "").trim() : "";
      if (r.every((c) => String(c ?? "").trim() === "")) { if (out.rows.length) break; continue; }
      if (!company && !product) break; // the totals row ends the table
      if (statusCol < 0) statusCol = r.findIndex((c, j) => j > Math.max(...Object.values(C)) && /^paid$/i.test(String(c).trim()));
      const get = (k) => (C[k] >= 0 ? n(r[C[k]]) : null);
      out.rows.push({ company, product, unit_price: get("unit_price"), quantity: get("quantity"), total: get("total"), initial: get("initial"), final: get("final"), paid: false, _r: r });
    }
    // A column after the table that says PAID marks paid rows.
    const sc = statusCol >= 0 ? statusCol : -1;
    out.rows = out.rows.map(({ _r, ...x }) => ({ ...x, paid: sc >= 0 ? /^paid$/i.test(String(_r[sc] ?? "").trim()) : false }));
  }
  // SOP block: "SOP" with its amount, then "PAID" under it.
  all.forEach((r, i) => r.forEach((c, j) => {
    if (txt(c) !== "sop" || out.sop.amount != null) return;
    const val = r.slice(j + 1).map(n).find((x) => x != null);
    out.sop.amount = val ?? null;
    const next = all[i + 1] || [];
    if (txt(next[j]) === "paid") out.sop.paid = next.slice(j + 1).map(n).find((x) => x != null) ?? null;
  }));
  // Cheque list: a row with "date" and "cheque"/"payment"/"details" headers.
  const ci = all.findIndex((r) => r.some((c) => txt(c) === "date") && r.some((c) => /cheque|check|payment|details/.test(txt(c))));
  if (ci >= 0) {
    const h = all[ci].map(txt);
    const dc = h.findIndex((c) => c === "date"), ac = h.findIndex((c) => /cheque|check|payment|amount/.test(c)), tc = h.findIndex((c) => /details|particulars|for/.test(c));
    for (let i = ci + 1; i < all.length; i++) {
      const r = all[i];
      if (/^total/i.test(String(r[dc] ?? "").trim()) || /^total/i.test(String(r[ac] ?? "").trim())) break;
      const amount = n(r[ac]), details = tc >= 0 ? String(r[tc] ?? "").trim() : "";
      if (amount == null && !details) { if (r.every((c) => !String(c).trim()) && out.cheques.length) break; continue; }
      out.cheques.push({ date: dayString(parseDateAny(r[dc])) || null, amount, details });
    }
  }
  return out;
}
async function downloadExpenseSheetXlsx(e) {
  const s = e.expense_sheet || {}, t = expTotals(s);
  const XLSX = await import(SHEETJS_URL);
  const aoa = [[e.project || "Expense sheet"], [], ["Company", "Product", "Unit price", "Quantity", "Total", "Initial", "Final", "Paid?"]];
  (s.rows || []).forEach((x) => aoa.push([x.company, x.product, x.unit_price ?? "", x.quantity ?? "", x.total ?? "", x.initial ?? "", x.final ?? "", x.paid ? "PAID" : ""]));
  aoa.push(["Total", "", "", "", t.total, t.initial, t.final, ""], ["", "", "", "", "", "Balance", t.balance, ""], []);
  aoa.push(["SOP", s.sop?.amount ?? ""], ["Paid", s.sop?.paid ?? ""], ["Balance", t.sopBalance], []);
  aoa.push(["Date", "Issued cheque / payment", "Details"]);
  (s.cheques || []).forEach((c) => aoa.push([c.date || "", c.amount ?? "", c.details || ""]));
  aoa.push(["Other expenses", t.other], [], ["Total budget out", t.budgetOut]);
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  for (const k of Object.keys(ws)) if (k[0] !== "!" && typeof ws[k].v === "number") ws[k].z = "#,##0.00";
  ws["!cols"] = [{ wch: 26 }, { wch: 26 }, { wch: 14 }, { wch: 12 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 8 }];
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Expense sheet");
  XLSX.writeFile(wb, `${(e.project || "expense-sheet").replace(/[\\/:*?"<>|]+/g, "-")}-${localDay(new Date().toISOString())}.xlsx`);
}

// ---------------------------------------------------------------------
// Items list on an entry (Collections, Quotations, POs, Deliveries, Invoices): several items, each with item no.,
// description, quantity, unit, unit price and amount. The total fills Amount.
// ---------------------------------------------------------------------
const ITEM_TYPES = ["Collection", "Quotation", "Purchase Order", "Delivery", "Invoice"];
const itemsOf = (e) => (Array.isArray(e?.items) ? e.items.filter((x) => x && (x.description || x.amount != null || x.quantity != null)) : []);
const itemsSum = (items) => r2(items.reduce((t, x) => t + (+x.amount || 0), 0));
const money2 = (n) => (n == null || n === "" ? "" : (+n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const itemsTotalOf = (e) => (e?.items_total != null ? +e.items_total : itemsSum(itemsOf(e)));
function itemsHtml(e) {
  const mi = (k, v, ph = "") => `<input class="input" data-it="${k}" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(v)}" placeholder="${ph}">`;
  const row = (x = {}) => `<tr class="it-row">
    <td data-label="Item no."><input class="input" data-it="item_no" maxlength="40" value="${esc(x.item_no || "")}"></td>
    <td data-label="Description"><input class="input" data-it="description" maxlength="300" value="${esc(x.description || "")}"></td>
    <td data-label="Quantity">${mi("quantity", x.quantity)}</td>
    <td data-label="Unit"><input class="input" data-it="unit" maxlength="40" list="dl-unit" value="${esc(x.unit || "")}"></td>
    <td data-label="Unit price">${mi("unit_price", x.unit_price)}</td>
    <td data-label="Amount"><input class="input" data-it="amount" type="text" inputmode="decimal" autocomplete="off" data-money value="${money2(x.amount)}"></td>
    <td data-label="" class="exp-del"><button type="button" class="icon-btn" data-it-del title="Remove this item" aria-label="Remove this item">${icon("x")}</button></td></tr>`;
  const items = itemsOf(e);
  return `<div class="section-mini">Items</div>
    <div class="small muted">One row per item. Amount fills in from quantity × unit price. The total becomes the entry's Amount. Arrow keys and Enter move between boxes.</div>
    <div class="exp-table-wrap"><table class="exp-table" id="it-table">
      <thead><tr><th>Item no.</th><th>Description</th><th>Quantity</th><th>Unit</th><th>Unit price</th><th>Amount</th><th></th></tr></thead>
      <tbody>${(items.length ? items : [{}, {}]).map(row).join("")}</tbody>
      <tfoot><tr><td colspan="5" data-label=""><b>Total</b></td><td data-label="Total"><span class="ov-wrap"><input class="input ov-input" id="it-total" type="text" inputmode="decimal" autocomplete="off" data-money data-typed="${e?.items_total != null ? "1" : ""}" value="${money2(e?.items_total)}" aria-label="Items total"><button type="button" class="link-btn ov-reset" id="it-total-reset" title="Go back to the worked-out number" hidden>Auto</button></span></td><td data-label=""></td></tr></tfoot>
    </table></div>
    <button type="button" class="btn sm" id="it-add" style="margin-top:8px">${icon("plus")} Add an item</button>`;
}
function bindItems(root, form) {
  const num = (el) => { const t = (el?.value || "").replace(/,/g, "").trim(); return t === "" ? null : +t; };
  const tbody = $("#it-table tbody", root), totalEl = $("#it-total", root);
  const blank = () => { const d = document.createElement("tbody"); d.innerHTML = itemsHtml({ items: [{}] }).match(/<tr class="it-row">[\s\S]*?<\/tr>/)[0]; return d.firstElementChild; };
  const read = () => [...tbody.querySelectorAll(".it-row")].map((tr) => {
    const g = (k) => tr.querySelector(`[data-it="${k}"]`);
    return { item_no: g("item_no").value.trim(), description: g("description").value.trim(), quantity: num(g("quantity")), unit: g("unit").value.trim(), unit_price: num(g("unit_price")), amount: num(g("amount")) };
  }).filter((x) => x.item_no || x.description || x.quantity != null || x.unit_price != null || x.amount != null);
  const typedTotal = () => (totalEl.dataset.typed === "1" ? num(totalEl) : null);
  const show = () => {
    const items = read(), typed = totalEl.dataset.typed === "1";
    totalEl.classList.toggle("typed", typed);
    $("#it-total-reset", root).hidden = !typed;
    const total = typed ? num(totalEl) : itemsSum(items);
    if (!typed && document.activeElement !== totalEl) totalEl.value = items.length ? money2(total) : "";
    // The items total is the entry's Amount.
    const on = form.classList.contains("has-items") && items.length > 0;
    form.amount.readOnly = on;
    form.amount.title = on ? "This is the total of the items" : "";
    if (on) form.amount.value = money2(total);
  };
  root.addEventListener("input", (ev) => {
    const tr = ev.target.closest(".it-row"), k = ev.target.dataset.it;
    if (tr && (k === "quantity" || k === "unit_price")) {
      const a = tr.querySelector('[data-it="amount"]'), q = num(tr.querySelector('[data-it="quantity"]')), p = num(tr.querySelector('[data-it="unit_price"]'));
      if (!a.value || a.dataset.auto === "1") { a.value = q != null && p != null ? money2(r2(q * p)) : ""; a.dataset.auto = "1"; }
    }
    if (tr && k === "amount") ev.target.dataset.auto = "";
    if (ev.target === totalEl) totalEl.dataset.typed = totalEl.value.trim() ? "1" : "";
    show();
  });
  root.addEventListener("click", (ev) => {
    const d = ev.target.closest("[data-it-del]");
    if (d) { d.closest("tr").remove(); show(); }
    if (ev.target.closest("#it-total-reset")) { totalEl.dataset.typed = ""; show(); }
  });
  $("#it-add", root).addEventListener("click", () => { tbody.appendChild(blank()); tbody.lastElementChild.querySelector("input").focus(); });
  // Like Excel: ↑ ↓ Enter between rows, ← → between boxes at the edge of the text.
  root.addEventListener("keydown", (ev) => {
    const el = ev.target, td = el.closest("#it-table tbody td");
    if (!td || el.tagName !== "INPUT" || ev.altKey || ev.ctrlKey || ev.metaKey) return;
    const tr = td.parentElement, col = [...tr.children].indexOf(td);
    let target = null;
    if (ev.key === "ArrowDown" || ev.key === "Enter") {
      if (!tr.nextElementSibling && ev.key === "Enter") { tbody.appendChild(blank()); target = tbody.lastElementChild.children[col]?.querySelector("input"); }
      else target = tr.nextElementSibling?.children[col]?.querySelector("input");
    } else if (ev.key === "ArrowUp") target = tr.previousElementSibling?.children[col]?.querySelector("input");
    else if (ev.key === "ArrowRight" && !ev.shiftKey && el.selectionStart === el.value.length && el.selectionEnd === el.value.length) target = td.nextElementSibling?.querySelector("input");
    else if (ev.key === "ArrowLeft" && !ev.shiftKey && el.selectionStart === 0 && el.selectionEnd === 0) target = td.previousElementSibling?.querySelector("input");
    else return;
    ev.preventDefault();
    if (target) target.focus();
  });
  show();
  return { read, typedTotal, show };
}

// Read-only view of a whole logbook entry (no editing), like a preview.
function openLogbookView(e) {
  const row = (label, val) => (val == null || val === "" ? "" : `<div class="lv-row"><div class="lv-label">${label}</div><div class="lv-val">${val}</div></div>`);
  const mn = (v) => (v == null || v === "" ? "" : esc(money(v)));
  const pays = paymentsOf(e), c = e.costing, sheet = hasExpSheet(e) ? e.expense_sheet : null;
  const t = sheet ? expTotals(sheet) : null;
  const tbl = (head, rows, foot = "") => `<div class="table-wrap"><table class="data lv-table"><thead><tr>${head.map((h) => `<th class="${/price|quantity|total|initial|final|amount|cheque/i.test(h) ? "num" : ""}">${h}</th>`).join("")}</tr></thead><tbody>${rows}</tbody>${foot}</table></div>`;
  const m = openModal(`
    <div class="modal-head">${icon("eye")}<h2>${esc(e.entry_type)}${e.project ? ` · ${esc(e.project)}` : ""}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body stack lv">
      <div class="lv-grid">
        ${row("Date", esc(fmtDay(e.entry_date)))}
        ${row("Type", `<span class="badge lb-${slug(e.entry_type)}">${esc(e.entry_type)}</span>`)}
        ${row("Status", `<span class="badge lbs-${slug(e.status)}">${esc(e.status)}</span>`)}
        ${row("Project", esc(e.project))}
        ${row("Agency / customer", esc(e.agency))}${row("School", esc(e.school))}${row("Supplier", esc(e.supplier))}
        ${row("City", esc(e.city))}${row("Contact number", esc(e.contact_number))}
        ${row("Reference", esc(e.reference_no))}${row("PhilGEPS ref", esc(e.philgeps_ref))}${row("Item no.", esc(e.item_no))}
        ${row(sheet ? "Description" : "Item &amp; description", esc(e.description))}
        ${!sheet ? row("Quantity", e.quantity != null ? `${esc(moneyInputValue(e.quantity))} ${esc(e.unit || "")}` : esc(e.unit || "")) + row("Unit price", mn(e.unit_price)) : ""}
        ${row(sheet ? "Everything it costs" : "Amount", mn(e.amount))}${row(sheet ? "Total budget out" : "Paid", mn(e.amount_paid))}${row("Tax withheld", mn(e.amount_withheld))}
        ${row("Balance", balanceOf(e) ? `<b>${mn(balanceOf(e))}</b>` : "")}${row("Due date", e.due_date ? esc(fmtDay(e.due_date)) : "")}
        ${row("ABC", mn(e.abc))}${row("Bid price", mn(e.bid_price))}${row("Bid security", mn(e.bid_security))}
        ${BID_DATES.map(([k, l]) => row(l, e[k] ? esc(fmtDateTime(e[k])) : "")).join("")}
        ${row("Notes", e.notes ? esc(e.notes).replace(/\n/g, "<br>") : "")}
        ${row("Added", e.created_at ? `${esc(fmtDateTime(e.created_at))}${e.created_by_name ? ` by ${esc(e.created_by_name)}` : ""}` : "")}
      </div>
      ${sheet ? `<div class="section-mini">Suppliers and products</div>
        ${tbl(["Company", "Product", "Unit price", "Quantity", "Total", "Initial", "Final", "Paid?"], (sheet.rows || []).map((x) => `<tr><td>${esc(x.company)}</td><td>${esc(x.product)}</td><td class="num">${esc(moneyInputValue(x.unit_price))}</td><td class="num">${esc(moneyInputValue(x.quantity))}</td><td class="num">${mn(x.total)}</td><td class="num">${mn(x.initial)}</td><td class="num ${x.paid ? "lv-paid" : ""}">${mn(x.final)}</td><td>${x.paid ? "PAID" : ""}</td></tr>`).join(""),
          `<tfoot><tr><td colspan="4"><b>Total</b></td><td class="num"><b>${mn(t.total)}</b></td><td class="num"><b>${mn(t.initial)}</b></td><td class="num"><b>${mn(t.final)}</b></td><td></td></tr></tfoot>`)}
        <div class="lv-boxes">
          <div class="exp-box"><div class="muted">Balance</div><b>${mn(t.balance)}</b><div class="small muted">Final payments not yet paid</div></div>
          <div class="exp-box"><div class="muted">SOP</div><div>SOP <b>${mn(t.sop) || "₱0.00"}</b></div><div>Paid <b>${mn(t.sopPaid) || "₱0.00"}</b></div><div>Balance <b>${mn(t.sopBalance)}</b></div></div>
        </div>
        ${(sheet.cheques || []).length ? `<div class="section-mini">Issued cheques / payments</div>${tbl(["Date", "Issued cheque / payment", "Details"], sheet.cheques.map((x) => `<tr><td class="nowrap">${x.date ? esc(fmtDay(x.date)) : ""}</td><td class="num">${mn(x.amount)}</td><td>${esc(x.details)}</td></tr>`).join(""), `<tfoot><tr><td><b>Other expenses</b></td><td class="num"><b>${mn(t.other)}</b></td><td></td></tr></tfoot>`)}` : ""}
        <div class="exp-out">Total budget out: <b>${mn(t.budgetOut)}</b></div>` : ""}
      ${itemsOf(e).length ? `<div class="section-mini">Items</div>${tbl(["Item no.", "Description", "Quantity", "Unit", "Unit price", "Amount"], itemsOf(e).map((x) => `<tr><td>${esc(x.item_no || "")}</td><td>${esc(x.description || "")}</td><td class="num">${esc(moneyInputValue(x.quantity))}</td><td>${esc(x.unit || "")}</td><td class="num">${mn(x.unit_price)}</td><td class="num">${mn(x.amount)}</td></tr>`).join(""), `<tfoot><tr><td colspan="5"><b>Total</b></td><td class="num"><b>${mn(itemsTotalOf(e))}</b></td></tr></tfoot>`)}` : ""}
      ${pays.length ? `<div class="section-mini">Payments</div>${tbl(["Date", "Amount", "How", "Details"], pays.map((p) => `<tr><td class="nowrap">${p.date ? esc(fmtDay(p.date)) : ""}</td><td class="num">${mn(p.amount)}</td><td>${esc(p.method || "")}</td><td>${esc(p.details || "")}</td></tr>`).join(""))}` : ""}
      ${c ? `<div class="section-mini">Costing and income</div><div class="lv-grid">${COSTING_FIELDS.map(([k, l]) => row(l, mn(c[k]))).join("")}${row("Interest months", c.months != null ? esc(String(c.months)) : "")}${costingIncome(c) != null ? row("Income", `<b>${mn(costingIncome(c))}</b> (${esc(pctOf(costingIncome(c), c.net))} of net)`) + row("Income + royalty + interest", `${mn(costingPlus(c))} (${esc(pctOf(costingPlus(c), c.net))} of net)`) : ""}</div>` : ""}
    </div>
    <div class="modal-foot"><button class="btn" data-close>Close</button><button class="btn" id="lv-dl">${icon("download")} Download Excel</button>${hasLogbook() ? `<button class="btn primary" id="lv-edit">${icon("edit")} Edit</button>` : ""}</div>`, sheet ? "wide-form" : "medium");
  $("#lv-dl", m.el).addEventListener("click", () => (sheet ? downloadExpenseSheetXlsx(e) : downloadLogbookXlsx([e], `${e.entry_type}-${e.reference_no || e.entry_date}`.toLowerCase().replace(/\s+/g, "-"))));
  $("#lv-edit", m.el)?.addEventListener("click", () => { m.close(); openLogbookForm(e); });
}

function openLogbookForm(entry = null, copyFrom = null, prefill = null) {
  const base = prefill ? prefill : copyFrom ? { ...copyFrom, id: undefined, entry_date: localDay(new Date().toISOString()), amount_paid: null, amount_withheld: null, prebid_at: null, deadline_at: null, opening_at: null, status: "Open" } : null;
  const e = entry || base || { entry_date: localDay(new Date().toISOString()), entry_type: state.lbFilters.type || "Collection", status: "Open" };
  const v = (k) => esc(e[k] ?? "");
  const m = openModal(`
    <div class="modal-head">${icon("book")}<h2>${entry ? "Edit logbook entry" : "New logbook entry"}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <form class="modal-body" id="lb-form">
      <datalist id="dl-agency">${suggestions("agency", "Agency")}</datalist>
      <datalist id="dl-school">${suggestions("school", "School")}</datalist>
      <datalist id="dl-supplier">${suggestions("supplier", "Supplier")}</datalist>
      <datalist id="dl-city">${suggestions("city")}</datalist>
      <div class="form-grid">
        <label class="field keep">Date<input type="date" class="input" name="entry_date" value="${v("entry_date")}" required></label>
        <label class="field keep">Type<select class="select" name="entry_type">${LB_TYPES.map((t) => `<option ${t === e.entry_type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="field span2 keep"><span>Project <span class="opt">(optional)</span></span><input class="input" name="project" list="dl-project" value="${esc(e.project ?? state.lbFilters.project ?? "")}" maxlength="200" placeholder="e.g. LGU Malolos Christmas Pack. Groups entries so you can see the project's totals"></label>
        <datalist id="dl-project">${lbProjects().map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
        <div class="span2 keep exp-only" id="exp-mount">${expSheetHtml(e.expense_sheet)}</div>
        <div class="span2 keep small muted exp-switch"><span class="exp-only">Want the regular form instead? <button type="button" class="link-btn" data-exp-mode="simple">Use the regular form</button></span><span class="exp-simple-only">This is an expense. <button type="button" class="link-btn" data-exp-mode="sheet">Use the expense sheet layout</button> (company, product, initial, final, SOP, cheques).</span></div>
        <label class="field"><span>Agency / customer <span class="opt">(optional)</span></span><input class="input" name="agency" list="dl-agency" value="${v("agency")}" maxlength="200" placeholder="e.g. DepEd Division Office"></label>
        <label class="field"><span>School <span class="opt">(optional)</span></span><input class="input" name="school" list="dl-school" value="${v("school")}" maxlength="200"></label>
        <label class="field"><span>Supplier <span class="opt">(optional)</span></span><input class="input" name="supplier" list="dl-supplier" value="${v("supplier")}" maxlength="200" placeholder="Who you bought from"></label>
        <label class="field"><span>City <span class="opt">(optional)</span></span><input class="input" name="city" list="dl-city" value="${v("city")}" maxlength="120"></label>
        <label class="field"><span>Contact number <span class="opt">(optional)</span></span><input class="input" name="contact_number" value="${v("contact_number")}" maxlength="60" inputmode="tel"></label>
        <label class="field"><span>Reference / PO / OR / invoice no. <span class="opt">(optional)</span></span><input class="input" name="reference_no" value="${v("reference_no")}" maxlength="120"></label>
        <label class="field single-item"><span>Item no. <span class="opt">(optional)</span></span><input class="input" name="item_no" value="${v("item_no")}" maxlength="40" placeholder="e.g. 1"></label>
        <label class="field span2"><span>Item &amp; description <span class="opt">(optional)</span></span><input class="input" name="description" value="${v("description")}" maxlength="500" placeholder="e.g. Bike racks, customized, 10 slots"></label>
        <label class="field single-item"><span>Quantity <span class="opt">(optional)</span></span><input class="input" name="quantity" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.quantity)}" placeholder="e.g. 150"></label>
        <label class="field single-item"><span>Unit <span class="opt">(optional)</span></span><input class="input" name="unit" list="dl-unit" value="${v("unit")}" maxlength="40" placeholder="e.g. unit, pcs, set, box, ream"></label>
        <label class="field single-item"><span>Unit price (${esc(CURRENCY)}) <span class="opt">(optional)</span></span><input class="input" name="unit_price" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.unit_price)}" placeholder="Price for one unit"></label>
        <div class="field small muted single-item" style="align-self:end">Fill in quantity and unit price and the amount is worked out for you. You can still type your own amount.</div>
        <div class="span2 items-only" id="it-mount">${itemsHtml(e)}</div>
        <datalist id="dl-unit">${[...new Set(["unit", "pcs", "set", "lot", "box", "pack", "ream", "roll", "pair", "kg", "meter", "liter", "gallon", "bottle", "can", "bag", "dozen", ...state.logbook.map((x) => x.unit).filter(Boolean)])].map((u) => `<option value="${esc(u)}">`).join("")}</datalist>
        <label class="field"><span>Amount (${esc(CURRENCY)}) <span class="opt">(optional)</span></span><input class="input" name="amount" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.amount)}" placeholder="Total of this entry"></label>
        <label class="field"><span>Amount paid so far (${esc(CURRENCY)}) <span class="opt">(optional)</span></span><input class="input" name="amount_paid" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.amount_paid)}" placeholder="For invoices, POs and bills"></label>
        <details class="span2 payments-box" ${paymentsOf(e).length ? "open" : ""}>
          <summary><b>Payments</b> <span class="opt">(optional)</span> <span class="small muted">initial, final, cheques. They add up to "Amount paid so far"</span></summary>
          <div id="pay-rows" class="stack"></div>
          <button type="button" class="btn sm" id="pay-add" style="margin-top:8px">${icon("plus")} Add a payment</button>
        </details>
        <label class="field"><span>Tax withheld by buyer (${esc(CURRENCY)}) <span class="opt">(optional)</span></span><input class="input" name="amount_withheld" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.amount_withheld)}" placeholder="e.g. 5% VAT + 1% EWT kept by the agency"></label>
        <label class="field"><span>Due date <span class="opt">(optional)</span></span><input type="date" class="input" name="due_date" value="${v("due_date")}"></label>
        <div class="span2 bid-fields" ${BID_TYPES.includes(e.entry_type) ? "" : "hidden"}>
          <div class="section-mini">PhilGEPS bid details</div>
          <div class="form-grid">
            <label class="field"><span>PhilGEPS reference no. <span class="opt">(optional)</span></span><input class="input" name="philgeps_ref" value="${v("philgeps_ref")}" maxlength="60" inputmode="numeric"></label>
            <label class="field"><span>ABC, approved budget (${esc(CURRENCY)}) <span class="opt">(optional)</span></span><input class="input" name="abc" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.abc)}"></label>
            <label class="field"><span>Your bid price (${esc(CURRENCY)}) <span class="opt">(optional)</span></span><input class="input" name="bid_price" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.bid_price)}"></label>
            <label class="field"><span>Bid security (${esc(CURRENCY)}) <span class="opt">(optional)</span></span><input class="input" name="bid_security" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.bid_security)}"></label>
            <label class="field"><span>Pre-bid conference <span class="opt">(optional)</span></span><input class="input" name="prebid_at" type="datetime-local" value="${esc(toLocalInput(e.prebid_at))}"></label>
            <label class="field"><span>Submission deadline <span class="opt">(optional)</span></span><input class="input" name="deadline_at" type="datetime-local" value="${esc(toLocalInput(e.deadline_at))}"></label>
            <label class="field"><span>Bid opening <span class="opt">(optional)</span></span><input class="input" name="opening_at" type="datetime-local" value="${esc(toLocalInput(e.opening_at))}"></label>
            <div class="field small muted" style="align-self:end">You'll get a phone reminder at 8:00 AM up to 3 days before each date.</div>
          </div>
        </div>
        <details class="span2 costing" ${e.costing ? "open" : ""}>
          <summary><b>Costing and income</b> <span class="opt">(optional)</span> <span class="small muted">canvas price, tax, royalty, SOP and what's left</span></summary>
          <div class="form-grid">
            ${COSTING_FIELDS.map(([k, label, hint]) => `<label class="field"><span>${label} (${esc(CURRENCY)})</span><input class="input" name="c_${k}" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(e.costing?.[k])}" placeholder="${esc(hint)}"></label>`).join("")}
            <label class="field"><span>Interest for how many months</span><input class="input" name="c_months" type="text" inputmode="numeric" data-money value="${moneyInputValue(e.costing?.months ?? 3)}"></label>
            <div class="field span2 costing-sum" id="c-sum"></div>
            <div class="span2"><button type="button" class="btn" id="c-fill">${icon("refresh")} Work it out with the usual rates</button>
              <div class="small muted" style="margin-top:6px">Uses the amount, quantity and canvas price above: tax 6% of the amount before VAT, royalty 4%, resibo 1.5% and SOP 25% of net, interest 2% a month of capital. You can change any number afterwards.</div></div>
          </div>
        </details>
        <label class="field keep">Status<select class="select" name="status">${LB_STATUSES.map((t) => `<option ${t === e.status ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <div class="field small muted" style="align-self:end">Balance is worked out for you: amount minus paid minus tax withheld, until the status is Paid, Completed, Lost or Cancelled.</div>
        <label class="field span2 keep"><span>Notes <span class="opt">(optional)</span></span><textarea class="input" name="notes" rows="2" maxlength="1000">${v("notes")}</textarea></label>
      </div>
    </form>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="lb-save">${entry ? "Save changes" : "Add entry"}</button></div>`, "medium");
  const form = $("#lb-form", m.el);
  form.querySelector("[name=agency]").focus();
  form.entry_type.addEventListener("change", () => { $(".bid-fields", m.el).hidden = !BID_TYPES.includes(form.entry_type.value); });
  // Expense entries use the expense sheet layout (new ones, and ones saved that way).
  let expMode = hasExpSheet(e) || (!entry && !(e.supplier || e.amount != null)) ? "sheet" : "simple";
  const expMount = $("#exp-mount", m.el);
  bindExpSheet(expMount);
  const applyExpMode = () => {
    const isExp = form.entry_type.value === "Expense";
    form.classList.toggle("is-expense", isExp && expMode === "sheet");
    form.classList.toggle("expense-simple", isExp && expMode !== "sheet");
    (m.el.closest(".modal") || m.el.querySelector(".modal")).classList.toggle("wide-form", isExp && expMode === "sheet");
  };
  applyExpMode();
  form.entry_type.addEventListener("change", applyExpMode);
  // Collections list their items in a table; the total is the Amount.
  const itBox = $("#it-mount", m.el);
  const applyItems = () => { form.classList.toggle("has-items", ITEM_TYPES.includes(form.entry_type.value)); itemsCtl?.show(); };
  form.classList.toggle("has-items", ITEM_TYPES.includes(form.entry_type.value));
  const itemsCtl = bindItems(itBox, form);
  form.entry_type.addEventListener("change", applyItems);
  form.addEventListener("click", (ev) => { const b = ev.target.closest("[data-exp-mode]"); if (b) { expMode = b.dataset.expMode; applyExpMode(); } });
  // Quantity × unit price fills in the amount, unless the person typed their own.
  const num = (el) => { const t = el.value.replace(/,/g, "").trim(); return t === "" ? null : +t; };
  let autoAmount = !form.amount.value || (num(form.quantity) != null && num(form.unit_price) != null && Math.abs(num(form.quantity) * num(form.unit_price) - num(form.amount)) < 0.01);
  form.amount.addEventListener("input", () => { autoAmount = !form.amount.value; });
  // Costing: income = net minus all costs, shown as you type.
  const cval = (k) => num(form[`c_${k}`]);
  const showSum = () => {
    const c = Object.fromEntries(COSTING_FIELDS.map(([k]) => [k, cval(k)]));
    const inc = costingIncome(c);
    $("#c-sum", m.el).innerHTML = inc == null ? `<span class="muted">Fill in Net to see the income.</span>` : `Income: <b>${esc(money(inc))}</b> <span class="muted">(${esc(pctOf(inc, c.net))} of net)</span><br>Income + royalty + interest: <b>${esc(money(costingPlus(c)))}</b> <span class="muted">(${esc(pctOf(costingPlus(c), c.net))} of net)</span>`;
  };
  showSum();
  form.addEventListener("input", (ev) => { if (ev.target.name?.startsWith("c_")) showSum(); });
  // Payments: each row is one payment; together they make "Amount paid so far".
  const PAY_METHODS = ["Cash", "Cheque", "Bank transfer", "GCash", "Other"];
  const payRow = (p = {}) => { const other = p.method && !PAY_METHODS.includes(p.method) ? p.method : ""; const sel = other ? "Other" : p.method; return `<div class="pay-row">
      <label class="field"><span>Date</span><input type="date" class="input" data-pay="date" value="${esc(p.date || "")}"></label>
      <label class="field"><span>Amount (${esc(CURRENCY)})</span><input class="input" data-pay="amount" type="text" inputmode="decimal" autocomplete="off" data-money value="${moneyInputValue(p.amount)}"></label>
      <label class="field"><span>How</span><select class="select" data-pay="method"><option value=""></option>${PAY_METHODS.map((x) => `<option ${x === sel ? "selected" : ""}>${x}</option>`).join("")}</select>
        <input class="input pay-other" data-pay="other" maxlength="60" value="${esc(other)}" placeholder="Type how it was paid" aria-label="Type how it was paid" ${sel === "Other" ? "" : "hidden"}></label>
      <label class="field grow"><span>Details</span><input class="input" data-pay="details" maxlength="200" value="${esc(p.details || "")}" placeholder="e.g. Initial, Final, cheque no., DP for PVC"></label>
      <button type="button" class="icon-btn" data-pay-del title="Remove this payment" aria-label="Remove this payment">${icon("x")}</button>
    </div>`; };
  const payBox = $("#pay-rows", m.el);
  payBox.innerHTML = paymentsOf(e).map(payRow).join("");
  const readPays = () => [...payBox.querySelectorAll(".pay-row")].map((r) => {
    const g = (k) => r.querySelector(`[data-pay="${k}"]`).value.trim();
    const amt = g("amount").replace(/,/g, "");
    // "Other" means the person types the method themselves.
    return { date: g("date") || null, amount: amt === "" ? null : +amt, method: g("method") === "Other" ? g("other") : g("method"), details: g("details") };
  }).filter((p) => p.amount != null || p.details || p.date);
  const syncPaid = () => {
    const pays = readPays().filter((p) => Number.isFinite(p.amount));
    form.amount_paid.readOnly = pays.length > 0;
    form.amount_paid.title = pays.length ? "This is the total of the payments below" : "";
    if (pays.length) form.amount_paid.value = moneyInputValue(Math.round(pays.reduce((t, p) => t + p.amount, 0) * 100) / 100);
  };
  syncPaid();
  $("#pay-add", m.el).addEventListener("click", () => { payBox.insertAdjacentHTML("beforeend", payRow({ date: localDay(new Date().toISOString()) })); payBox.lastElementChild.querySelector('[data-pay="amount"]').focus(); });
  payBox.addEventListener("click", (ev) => { const d = ev.target.closest("[data-pay-del]"); if (d) { d.closest(".pay-row").remove(); syncPaid(); } });
  payBox.addEventListener("input", syncPaid);
  payBox.addEventListener("change", (ev) => {
    if (ev.target.dataset.pay !== "method") return;
    const o = ev.target.closest(".pay-row").querySelector('[data-pay="other"]');
    o.hidden = ev.target.value !== "Other";
    if (!o.hidden) o.focus();
  });
  $("#c-fill", m.el).addEventListener("click", () => {
    const amt = num(form.amount), q = num(form.quantity), cu = cval("canvas_unit"), months = cval("months") ?? 3;
    if (amt == null) return toast("Fill in the Amount first", "error");
    const r2 = (n) => Math.round(n * 100) / 100;
    const set = (k, n) => { if (n != null && Number.isFinite(n)) form[`c_${k}`].value = moneyInputValue(r2(n)); };
    const capital = q != null && cu != null ? q * cu : cval("capital");
    const tax = amt / 1.12 * 0.06, net = amt - tax;
    set("capital", capital); set("tax", tax); set("net", net);
    set("royalty", net * 0.04); set("resibo", net * 0.015); set("sop", net * 0.25);
    if (capital != null) set("interest", capital * 0.02 * months);
    showSum();
  });
  form.addEventListener("input", (ev) => {
    if (!["quantity", "unit_price"].includes(ev.target.name) || !autoAmount) return;
    const q = num(form.quantity), p = num(form.unit_price);
    form.amount.value = q != null && p != null && Number.isFinite(q * p) ? moneyInputValue(Math.round(q * p * 100) / 100) : "";
  });
  // Picking a known name fills in the city and phone from the directory.
  form.addEventListener("change", (ev) => {
    if (!["agency", "school", "supplier"].includes(ev.target.name)) return;
    const c = state.contacts.find((x) => x.name.toLowerCase() === ev.target.value.trim().toLowerCase());
    if (!c) return;
    if (c.city && !form.city.value) form.city.value = c.city;
    if (c.phone && !form.contact_number.value) form.contact_number.value = c.phone;
  });
  const save = async () => {
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    const rec = Object.fromEntries(["entry_date", "entry_type", "agency", "school", "supplier", "city", "contact_number", "reference_no", "status", "description", "unit"].map((k) => [k, String(fd.get(k) || "").trim()]));
    rec.notes = String(fd.get("notes") || "").trim() || null;
    rec.due_date = String(fd.get("due_date") || "") || null;
    for (const k of ["quantity", "unit_price", "amount", "amount_paid", "amount_withheld", "bid_price", "abc", "bid_security"]) {
      const raw = String(fd.get(k) || "").replace(/,/g, "").trim();
      rec[k] = raw === "" ? null : +raw;
      if (rec[k] != null && !(Number.isFinite(rec[k]) && rec[k] >= 0)) return toast("Quantities and amounts must be numbers, like 150 or 400,000.50", "error");
    }
    rec.philgeps_ref = String(fd.get("philgeps_ref") || "").trim();
    rec.item_no = String(fd.get("item_no") || "").trim();
    rec.project = String(fd.get("project") || "").trim();
    const useSheet = form.classList.contains("is-expense");
    if (form.classList.contains("has-items")) {
      const items = itemsCtl.read();
      if (items.some((x) => [x.quantity, x.unit_price, x.amount].some((n) => n != null && !(Number.isFinite(n) && n >= 0)))) return toast("Item quantities and prices must be numbers, like 150 or 1,250.50", "error");
      rec.items = items.length ? items : null;
      rec.items_total = items.length ? itemsCtl.typedTotal() : null;
      if (items.length) rec.amount = rec.items_total != null ? rec.items_total : itemsSum(items);
      if (items.length) Object.assign(rec, { quantity: null, unit_price: null, unit: "", item_no: "" });
    } else if (itemsOf(e).length) { rec.items = null; rec.items_total = null; }
    if (useSheet) {
      const sheet = expMount._expRead();
      const t = expTotals(sheet);
      rec.expense_sheet = sheet;
      rec.amount = r2(t.budgetOut + t.owed);
      rec.amount_paid = t.budgetOut;
      if (!rec.description) rec.description = `Expense sheet: ${sheet.rows.length} supplier row${sheet.rows.length === 1 ? "" : "s"}${sheet.cheques.length ? `, ${sheet.cheques.length} cheque${sheet.cheques.length === 1 ? "" : "s"}` : ""}`;
      if (!rec.project) return toast("Give the expense sheet a project name, like LGU Malolos Christmas Pack", "error");
    } else if (hasExpSheet(e)) rec.expense_sheet = null;
    const pays = useSheet ? [] : readPays();
    const noOther = useSheet ? null : [...payBox.querySelectorAll(".pay-row")].find((r) => r.querySelector('[data-pay="method"]').value === "Other" && !r.querySelector('[data-pay="other"]').value.trim());
    if (noOther) { noOther.querySelector('[data-pay="other"]').focus(); return toast("You picked Other under How. Type how it was paid, like Online banking or PayMaya", "error"); }
    if (pays.some((p) => p.amount == null || !(Number.isFinite(p.amount) && p.amount >= 0))) return toast("Each payment needs an amount, like 500,000", "error");
    if (!useSheet) rec.payments = pays.length ? pays : null;
    if (pays.length) rec.amount_paid = Math.round(pays.reduce((t, p) => t + p.amount, 0) * 100) / 100;
    const costing = {};
    for (const k of [...COSTING_FIELDS.map(([k]) => k), "months"]) {
      const raw = String(fd.get(`c_${k}`) || "").replace(/,/g, "").trim();
      if (raw === "") continue;
      if (!(Number.isFinite(+raw) && +raw >= 0)) return toast("Costing numbers must be numbers, like 76,500", "error");
      costing[k] = +raw;
    }
    rec.costing = Object.keys(costing).some((k) => k !== "months") ? costing : null;
    for (const [k] of BID_DATES) { const raw = String(fd.get(k) || ""); rec[k] = raw ? new Date(raw).toISOString() : null; }
    const btn = $("#lb-save", m.el);
    btn.disabled = true;
    const res = entry
      ? await sb.from("logbook_entries").update(rec).eq("id", entry.id)
      : await sb.from("logbook_entries").insert({ ...rec, created_by: state.profile.id });
    btn.disabled = false;
    if (res.error) return toast(res.error.message, "error");
    m.close();
    toast(entry ? "Entry updated" : "Entry added", "success");
    if (!entry && !state.lbFilters.view) state.lbFilters.month = monthKeyOf(rec.entry_date) || state.lbFilters.month;
    const mi = $("#lb-month"); if (mi) mi.value = state.lbFilters.month;
    await loadData(); refreshView();
  };
  $("#lb-save", m.el).addEventListener("click", save);
  form.addEventListener("submit", (ev) => { ev.preventDefault(); save(); });
}

async function onLogbookAction(ev) {
  const b = ev.target.closest("[data-lb]");
  if (!b) return;
  const entry = state.logbook.find((e) => e.id === b.dataset.id);
  if (!entry) return;
  if (b.dataset.lb === "edit") return openLogbookForm(entry);
  if (b.dataset.lb === "more") return openRowMenu(b, entry);
  if (b.dataset.lb === "copy") return openLogbookForm(null, entry);
  if (b.dataset.lb === "view") return openLogbookView(entry);
  if (b.dataset.lb === "download" && hasExpSheet(entry)) return downloadExpenseSheetXlsx(entry);
  if (b.dataset.lb === "download") return downloadLogbookXlsx([entry], `${entry.entry_type}-${entry.reference_no || entry.entry_date}`.toLowerCase().replace(/\s+/g, "-"));
  if (b.dataset.lb === "paid") {
    const ok = await confirmDialog({ title: "Mark as fully paid?", body: `${esc(entry.entry_type)} · ${esc(entry.agency || entry.school || entry.supplier || "")} · ${esc(money(balanceOf(entry)))} balance. The amount paid becomes ${esc(money((+entry.amount || 0) - (+entry.amount_withheld || 0)))}${entry.amount_withheld ? ` (after ${esc(money(entry.amount_withheld))} tax withheld)` : ""} and the status becomes Paid.`, confirmText: "Mark paid" });
    if (!ok) return;
    const full = Math.max(0, (+entry.amount || 0) - (+entry.amount_withheld || 0));
    const patch = { amount_paid: full, status: "Paid" };
    if (paymentsOf(entry).length && full > (+entry.amount_paid || 0)) patch.payments = [...paymentsOf(entry), { date: localDay(new Date().toISOString()), amount: Math.round((full - (+entry.amount_paid || 0)) * 100) / 100, method: "", details: "Marked fully paid" }];
    const { error } = await sb.from("logbook_entries").update(patch).eq("id", entry.id);
    if (error) return toast(error.message, "error");
    toast("Marked as paid", "success");
    await loadData(); return refreshView();
  }
  const ok = await confirmDialog({
    title: "Delete this entry?",
    body: `${esc(entry.entry_type)} · ${esc(entry.agency || entry.school || "")} · ${esc(fmtDay(entry.entry_date))}. This can't be undone.`,
    confirmText: "Delete", danger: true,
  });
  if (!ok) return;
  const { error } = await sb.from("logbook_entries").delete().eq("id", entry.id);
  if (error) return toast(error.message, "error");
  toast("Entry deleted", "success");
  await loadData(); refreshView();
}

function logbookCsv(list) {
  return [["Date", "Month", "Type", "Agency / customer", "School", "Supplier", "City", "Contact number", "Reference", "PhilGEPS ref", "Item no.", "Description", "Quantity", "Unit", "Unit price", "Amount", "Paid", "Tax withheld", "Balance", "Due date", "ABC", "Bid price", "Bid security", "Pre-bid", "Submission deadline", "Bid opening", "Status", "Notes", "Added by", "Project", "Payments", "Items", ...COSTING_FIELDS.map(([, l]) => l), "Interest months", "Income", "Income + royalty + interest"],
    list.map((e) => [e.entry_date, monthLabel(monthKeyOf(e.period_month)), e.entry_type, e.agency, e.school, e.supplier, e.city, e.contact_number, e.reference_no, e.philgeps_ref, e.item_no || "", e.description, e.quantity ?? "", e.unit || "", e.unit_price ?? "", e.amount ?? "", e.amount_paid ?? "", e.amount_withheld ?? "", balanceOf(e) || "", e.due_date || "", e.abc ?? "", e.bid_price ?? "", e.bid_security ?? "", fmtDateTime(e.prebid_at), fmtDateTime(e.deadline_at), fmtDateTime(e.opening_at), e.status, e.notes, e.created_by_name, e.project || "", paymentsOf(e).map((p) => [p.date, p.method, p.details, money(p.amount)].filter(Boolean).join(" ")).join("; "), itemsOf(e).map((x) => [x.item_no && `#${x.item_no}`, x.quantity != null && moneyInputValue(x.quantity), x.unit, x.description, x.unit_price != null && `@ ${money(x.unit_price)}`, x.amount != null && `= ${money(x.amount)}`].filter(Boolean).join(" ")).join("; "), ...COSTING_FIELDS.map(([k]) => e.costing?.[k] ?? ""), e.costing?.months ?? "", costingIncome(e.costing) ?? "", costingPlus(e.costing) ?? ""])];
}

function exportLogbookCsv() {
  const type = state.lbFilters.type;
  downloadLogbookXlsx(filteredLogbook(), type ? `${type.toLowerCase().replace(/\s+/g, "-")}-entries` : "agency-logbook");
}

// Download logbook entries as a real Excel file (amounts with commas).
// Falls back to CSV if the Excel library can't load.
async function downloadLogbookXlsx(list, name) {
  const [header, rows] = logbookCsv(list);
  const MONEY = new Set(["Amount", "Paid", "Tax withheld", "Balance", "ABC", "Bid price", "Bid security"]);
  try {
    const XLSX = await import(SHEETJS_URL);
    const data = rows.map((r) => r.map((v, i) => (MONEY.has(header[i]) && v !== "" && v != null ? +v : v ?? "")));
    const ws = XLSX.utils.aoa_to_sheet([header, ...data]);
    const range = XLSX.utils.decode_range(ws["!ref"]);
    for (let R = 1; R <= range.e.r; R++) header.forEach((h, C) => {
      const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })];
      if (cell && MONEY.has(h) && typeof cell.v === "number") cell.z = "#,##0.00";
    });
    ws["!cols"] = header.map((h) => ({ wch: h === "Description" ? 44 : MONEY.has(h) ? 14 : Math.max(12, h.length + 2) }));
    ws["!autofilter"] = { ref: ws["!ref"] };
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, "Logbook");
    // A second tab lists the items of entries that have them (Collections).
    const withItems = list.filter((e) => itemsOf(e).length);
    if (withItems.length) {
      const ih = ["Date", "Agency / customer", "Reference", "Item no.", "Description", "Quantity", "Unit", "Unit price", "Amount"];
      const ir = withItems.flatMap((e) => [...itemsOf(e).map((x) => [e.entry_date, e.agency || "", e.reference_no || "", x.item_no || "", x.description || "", x.quantity ?? "", x.unit || "", x.unit_price ?? "", x.amount ?? ""]),
        [e.entry_date, e.agency || "", e.reference_no || "", "", "Total", "", "", "", itemsTotalOf(e)]]);
      const iws = XLSX.utils.aoa_to_sheet([ih, ...ir]);
      for (let R = 1; R <= ir.length; R++) for (const C of [7, 8]) { const c = iws[XLSX.utils.encode_cell({ r: R, c: C })]; if (c && typeof c.v === "number") c.z = "#,##0.00"; }
      iws["!cols"] = ih.map((h) => ({ wch: h === "Description" ? 40 : 14 }));
      XLSX.utils.book_append_sheet(wb, iws, "Items");
    }
    XLSX.writeFile(wb, `${name}-${localDay(new Date().toISOString())}.xlsx`.replace(/[\\/:*?"<>|]+/g, "-"));
  } catch (err) {
    console.warn("Excel download failed, using CSV:", err);
    downloadCsv(header, rows, name);
  }
}

// ---------------------------------------------------------------------
// Import into the logbook: Excel/CSV lists, or a PhilGEPS bid notice
// ---------------------------------------------------------------------
const IMPORT_FIELDS = [
  ["entry_date", "Date", ["date", "entry date", "transaction date", "date published", "po date", "invoice date", "or date"]],
  ["entry_type", "Type", ["type", "entry type", "transaction type", "category of entry"]],
  ["agency", "Agency / customer", ["agency", "customer", "client", "procuring entity", "buyer", "office", "client agency", "sold to"]],
  ["school", "School", ["school", "school name", "beneficiary school"]],
  ["supplier", "Supplier", ["supplier", "vendor", "seller", "bought from", "supplier name", "company", "company name", "brand"]],
  ["city", "City", ["city", "municipality", "location", "area", "area of delivery", "address", "province"]],
  ["contact_number", "Contact number", ["contact", "contact number", "contact no", "phone", "mobile", "tel", "telephone"]],
  ["reference_no", "Reference / PO / OR no.", ["reference", "ref", "ref no", "po", "po no", "po number", "or", "or no", "invoice", "invoice no", "si no", "dr no", "solicitation number"]],
  ["philgeps_ref", "PhilGEPS ref", ["philgeps", "philgeps ref", "philgeps reference", "reference number", "bid reference", "ref number"]],
  ["description", "Description", ["description", "item", "items", "product", "products", "particulars", "title", "project", "project name", "details", "item description"]],
  ["item_no", "Item no.", ["item no", "item number", "item no.", "line no"]],
  ["quantity", "Quantity", ["quantity", "qty", "qty.", "no of units", "number of units", "quantity ordered", "quantity delivered"]],
  ["unit_price", "Unit price", ["unit price", "unit cost", "price per unit", "price unit", "unit amount"]],
  ["unit", "Unit", ["unit", "units", "uom", "unit of measure", "unit of measurement", "unit of issue"]],
  ["amount", "Amount", ["amount", "total", "total amount", "net amount", "price", "cost", "grand total", "amount php"]],
  ["pay1", "First payment (initial)", ["initial", "initial payment", "downpayment", "down payment", "dp", "1st payment", "first payment"]],
  ["pay2", "Second payment (final)", ["final", "final payment", "2nd payment", "second payment", "balance payment", "full payment"]],
  ["amount_paid", "Paid", ["paid", "amount paid", "payment", "collected"]],
  ["amount_withheld", "Tax withheld", ["withheld", "tax withheld", "ewt", "withholding", "withholding tax", "vat withheld"]],
  ["due_date", "Due date", ["due", "due date", "payment due", "terms date"]],
  ["abc", "ABC", ["abc", "approved budget", "approved budget for the contract", "budget"]],
  ["bid_price", "Bid price", ["bid price", "bid amount", "our bid", "offer", "quoted price", "quotation amount"]],
  ["bid_security", "Bid security", ["bid security", "bid bond", "security"]],
  ["deadline_at", "Submission deadline", ["deadline", "closing", "closing date", "closing date time", "submission", "submission deadline", "bid submission"]],
  ["opening_at", "Bid opening", ["opening", "bid opening", "opening date"]],
  ["prebid_at", "Pre-bid", ["pre-bid", "prebid", "pre bid", "pre-bid conference"]],
  ["status", "Status", ["status", "remarks status", "bid status"]],
  ["notes", "Notes", ["notes", "remarks", "comment", "comments", "note", "memo"]],
];
const NUM_FIELDS = ["pay1", "pay2", "quantity", "unit_price", "amount", "amount_paid", "amount_withheld", "abc", "bid_price", "bid_security"];
const DATE_FIELDS = ["entry_date", "due_date"];
const DATETIME_FIELDS = ["deadline_at", "opening_at", "prebid_at"];
const normHead = (h) => String(h ?? "").toLowerCase().replace(/[₱().:#/_\-]+/g, " ").replace(/\s+/g, " ").trim();

function parseNumber(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
  const s = String(v).replace(/php|₱|p(?=\s*\d)|,|\s/gi, "");
  const n = parseFloat(s.replace(/[^0-9.\-]/g, ""));
  return Number.isFinite(n) ? Math.round(n * 100) / 100 : null;
}
function parseDateAny(v, dayFirst = false) {
  if (v == null || v === "") return null;
  if (v instanceof Date && !isNaN(v)) return v;
  if (typeof v === "number" && v > 20000 && v < 80000) return new Date(Math.round((v - 25569) * 86400000));   // Excel serial date
  const s = String(v).trim().replace(/\s+/g, " ").replace(/\b([ap])\.\s?m\.?/gi, "$1m").replace(/\bnn\b|\bnoon\b/gi, "12:00 pm");
  let m = s.match(/^(\d{1,2})[\/\-.](\d{1,2})[\/\-.](\d{2,4})(?:,?\s+(\d{1,2}):(\d{2})\s*(am|pm)?)?/i);
  if (m) {
    let [, a1, a2, y, hh, mi, ap] = m; y = +y < 100 ? 2000 + +y : +y;
    let [mo, d] = dayFirst ? [a2, a1] : [a1, a2];
    if (+mo > 12 && +d <= 12) [mo, d] = [d, mo];
    let h = hh ? +hh : 0;
    if (ap) h = (h % 12) + (/pm/i.test(ap) ? 12 : 0);
    return new Date(y, +mo - 1, +d, h, mi ? +mi : 0);
  }
  const t = Date.parse(s.replace(/(\d)(st|nd|rd|th)\b/gi, "$1").replace(/,/g, " ").replace(/\s*\/\s*/g, " ").replace(/\s+/g, " "));
  return isNaN(t) ? null : new Date(t);
}
const dayString = (d) => (d ? `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}` : null);
const matchOption = (v, list) => list.find((x) => x.toLowerCase() === String(v || "").trim().toLowerCase()) || list.find((x) => String(v || "").toLowerCase().includes(x.toLowerCase())) || null;

function openImportDialog() {
  const m = openModal(`
    <div class="modal-head">${icon("upload")}<h2>Import into the logbook</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body" id="imp-body">
      <div class="dropzone" id="imp-drop" tabindex="0" role="button">
        <div class="big-icon">${icon("upload")}</div>
        <h3><span class="desk-only">Drop a file here, or click to choose</span><span class="phone-only">Tap to choose a file</span></h3>
        <p><b>Excel or CSV:</b> every row becomes a logbook entry. <b>PhilGEPS bid notice (PDF):</b> fills in a new bid for you to check.</p>
      </div>
      <input type="file" id="imp-file" hidden accept=".xlsx,.xls,.xlsm,.csv,.pdf">
      <details class="imp-paste"><summary>Or paste the bid notice text from the PhilGEPS website</summary>
        <textarea class="input" id="imp-text" rows="6" placeholder="Open the bid notice on PhilGEPS, select all the text, copy, and paste it here."></textarea>
        <button class="btn" id="imp-text-go" style="margin-top:8px">Read this text</button>
      </details>
    </div>
    <div class="modal-foot" id="imp-foot"><button class="btn" data-close>Cancel</button></div>`, "wide");
  const drop = $("#imp-drop", m.el), input = $("#imp-file", m.el);
  drop.addEventListener("click", () => input.click());
  drop.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); input.click(); } });
  drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
  drop.addEventListener("dragleave", () => drop.classList.remove("over"));
  const handle = async (file) => {
    if (!file) return;
    const ext = extOf(file.name);
    drop.innerHTML = `<div class="spinner"></div><p>Reading ${esc(file.name)}…</p>`;
    try {
      if (ext === "pdf") { const text = await pdfText(file); m.close(); return openBidFromText(text, file.name); }
      if (!["xlsx", "xls", "xlsm", "csv"].includes(ext)) throw new Error("Choose an Excel, CSV or PDF file.");
      // A project expense sheet (Company, Product, Initial, Final…) opens the Expense form, filled in.
      const exp = await parseExpenseSheet(file).catch(() => null);
      if (exp && exp.rows.length && (exp.rows.some((x) => x.initial != null || x.final != null) || exp.cheques.length || exp.sop.amount != null)) {
        m.close();
        const { project, ...sheet } = exp;
        openLogbookForm(null, null, { entry_date: localDay(new Date().toISOString()), entry_type: "Expense", status: "Open", project, expense_sheet: sheet });
        return toast(`Read ${exp.rows.length} row${exp.rows.length === 1 ? "" : "s"}${exp.cheques.length ? ` and ${exp.cheques.length} cheque${exp.cheques.length === 1 ? "" : "s"}` : ""} from ${file.name}. Check them, then press Add entry.`, "success");
      }
      await showSheetImport(m, file);
    } catch (e) {
      toast(e.message || String(e), "error");
      m.close();
    }
  };
  drop.addEventListener("drop", (e) => { e.preventDefault(); drop.classList.remove("over"); handle(e.dataTransfer.files[0]); });
  input.addEventListener("change", () => handle(input.files[0]));
  $("#imp-text-go", m.el).addEventListener("click", () => { const t = $("#imp-text", m.el).value; if (!t.trim()) return; m.close(); openBidFromText(t, "pasted text"); });
}

async function pdfText(file) {
  const pdfjs = await import(new URL("vendor/pdfjs/pdf.min.mjs", location.href).href);
  pdfjs.GlobalWorkerOptions.workerSrc = new URL("vendor/pdfjs/pdf.worker.min.mjs", location.href).href;
  const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  let out = "";
  for (let p = 1; p <= Math.min(doc.numPages, 15); p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    let lastY = null;
    for (const it of tc.items) {
      const y = it.transform ? Math.round(it.transform[5]) : null;
      if (lastY !== null && y !== null && Math.abs(y - lastY) > 3) out += "\n"; else if (out && !out.endsWith("\n")) out += " ";
      out += it.str; lastY = y;
    }
    out += "\n";
  }
  if (out.replace(/\s/g, "").length < 40) throw new Error("This PDF has no readable text (it may be a scan or photo). Fill in the entry by hand, or paste the text from the PhilGEPS website.");
  return out;
}

// Pull bid details out of a PhilGEPS bid notice (printable PDF or text copied from the website).
const BN_LABELS = ["Reference Number", "Procuring Entity", "Title", "Area of Delivery", "Solicitation Number:", "Trade Agreement:", "Procurement Mode:",
  "Classification:", "Category:", "Approved Budget for the Contract:", "Delivery Period:", "Client Agency:", "Contact Person:", "Status", "Associated Components",
  "Bid Supplements", "Document Request List", "Date Published", "Last Updated / Time", "Closing Date / Time", "Description"];
const flexLabel = (l) => l.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/ /g, "\\s+").replace(/\\\//g, "\\s*/\\s*");
const DATE_RX = String.raw`(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\.?,?\s+\d{4}|[A-Za-z]{3,9}\.?\s+\d{1,2}(?:st|nd|rd|th)?,?\s+\d{4}|\d{1,2}\/\d{1,2}\/\d{4})(?:[\s,@at]*?(\d{1,2}:\d{2}\s*(?:[ap]\.?\s?m\.?)?|\d{1,2}\s*[ap]\.?\s?m\.?|noon))?`;

function parseBidNotice(raw) {
  const flat = raw.replace(/\s+/g, " ").trim();
  const descAt = flat.search(/\bDescription\b/);
  const head = descAt > 0 ? flat.slice(0, descAt + 11) : flat.slice(0, 2500);
  const body = descAt > 0 ? flat.slice(descAt) : flat;
  const field = (label) => {
    const re = new RegExp(flexLabel(label) + "\\s*:?\\s*", "i");
    const mm = re.exec(head);
    if (!mm) return "";
    const start = mm.index + mm[0].length;
    let end = head.length;
    for (const other of BN_LABELS) {
      if (other === label) continue;
      const r2 = new RegExp("\\s" + flexLabel(other), "ig"); r2.lastIndex = start;
      const m2 = r2.exec(head);
      if (m2 && m2.index >= start && m2.index < end) end = m2.index;
    }
    return head.slice(start, end).trim();
  };
  const when = (dateStr, timeStr, dayFirst = true) => { const d = parseDateAny(`${dateStr}${timeStr ? " " + timeStr : ""}`, dayFirst); return d && !isNaN(d) ? d.toISOString() : null; };
  const findIn = (labelRx) => {
    const re = new RegExp(labelRx + String.raw`[^0-9A-Za-z]{0,3}(?:[^.]{0,140}?)` + DATE_RX, "i");
    const mm = body.match(re) || flat.match(re);
    return mm ? when(mm[1], mm[2]) : null;
  };
  const ref = (field("Reference Number").match(/\d{5,}/) || flat.match(/Reference\s+Number\s*:?\s*(\d{5,})/i) || [])[0]?.match(/\d{5,}/)?.[0] || "";
  const abc = parseNumber((field("Approved Budget for the Contract:").match(/[\d,]+(?:\.\d+)?/) || [])[0]);
  const closing = field("Closing Date / Time");
  const mode = field("Procurement Mode:");
  const title = field("Title");
  const contact = field("Contact Person:");
  const phone = (contact.match(/(?<![\d])(?:\+?63|0)[\d\- ]{7,14}\d(?:\s*(?:ext\.?|local)\s*\d+)?/i) || [])[0] || "";
  const isRfq = /quotation|rfq|small value|shopping/i.test(mode) || /request for quotation/i.test(head.slice(0, 120));
  return {
    entry_type: isRfq ? "Quotation" : "Bid",
    philgeps_ref: ref,
    agency: field("Procuring Entity").slice(0, 200),
    city: field("Area of Delivery").slice(0, 120),
    reference_no: field("Solicitation Number:").slice(0, 120),
    description: title.slice(0, 500),
    abc,
    deadline_at: (closing && when(...(closing.match(/(\d{1,2}\/\d{1,2}\/\d{4})\s*(\d{1,2}:\d{2}\s*(?:AM|PM)?)?/i) || [null, closing, ""]).slice(1))) || findIn(String.raw`(?:deadline|submission|closing)`),
    prebid_at: findIn(String.raw`pre-?\s?bid\s+conference`),
    opening_at: findIn(String.raw`(?:bid\s+opening|opening\s+of\s+(?:bids|quotations|proposals))`),
    contact_number: phone.trim().slice(0, 60),
    notes: [mode && `Mode: ${mode}`, field("Delivery Period:") && `Delivery period: ${field("Delivery Period:")}`, field("Category:") && `Category: ${field("Category:")}`, contact && `Contact: ${contact.slice(0, 160)}`].filter(Boolean).join(" · ").slice(0, 1000) || null,
    status: "Open",
    entry_date: localDay(new Date().toISOString()),
  };
}

function openBidFromText(text, source) {
  const bid = parseBidNotice(text);
  const found = ["philgeps_ref", "agency", "description", "abc", "deadline_at", "prebid_at", "opening_at", "city"].filter((k) => bid[k]).length;
  if (!found) toast(`Couldn't find bid details in ${source}. Fill in the entry by hand.`, "error");
  else toast(`Read ${found} detail${found === 1 ? "" : "s"} from ${source}. Check them, then press Add entry.`, "success");
  openLogbookForm(null, null, bid);
}

async function showSheetImport(m, file) {
  const XLSX = await import(SHEETJS_URL);
  const wb = XLSX.read(new Uint8Array(await file.arrayBuffer()), { type: "array", cellDates: true });
  const body = $("#imp-body", m.el), foot = $("#imp-foot", m.el);
  const ALL = "__all__";
  const multi = wb.SheetNames.length > 1;
  // With several tabs, start with "All tabs" so nothing is missed.
  const st = { sheet: multi ? ALL : wb.SheetNames[0], headerRow: 0, map: {}, type: state.lbFilters.type || "Procurement", rows: [] };
  st.baseType = st.type;

  // Every tab on its own: its own header row, column matches and type.
  const analyzeTab = (name) => {
    const saved = { sheet: st.sheet, headerRow: st.headerRow, map: st.map, type: st.type, headers: st.headers, rows: st.rows };
    st.sheet = name; loadSheet();
    const recs = st.rows.map(toRecord).filter(isUseful);
    const out = { name, type: st.type, records: recs, matched: Object.keys(st.map).length };
    Object.assign(st, saved);
    return out;
  };

  const loadSheet = () => {
    if (st.sheet === ALL) { st.headers = []; st.rows = []; st.map = {}; return; }
    const all = XLSX.utils.sheet_to_json(wb.Sheets[st.sheet], { header: 1, raw: true, defval: "", blankrows: false });
    // Header row = the first of the top 15 rows that names the most known columns.
    let best = 0, bestScore = -1;
    all.slice(0, 15).forEach((r, i) => {
      const score = r.filter((c) => { const h = normHead(c); return h && IMPORT_FIELDS.some(([, , syn]) => syn.includes(h)); }).length;
      if (score > bestScore) { bestScore = score; best = i; }
    });
    st.headerRow = best;
    // A sheet named "Collections", "Bids", "POs"... sets the default type.
    const sn = st.sheet.toLowerCase();
    const fromName = LB_TYPES.find((t) => sn.includes(t.toLowerCase())) || (/\bpo'?s?\b/.test(sn) ? "Purchase Order" : /\b(dr|deliver)/.test(sn) ? "Delivery" : /expens|receipt/.test(sn) ? "Expense" : /rfq/.test(sn) ? "Quotation" : null);
    const fn = file.name.toLowerCase();
    st.type = fromName || (/expens/.test(fn) ? "Expense" : null) || st.baseType;
    st.headers = (all[best] || []).map((h, i) => String(h || "").trim() || `Column ${i + 1}`);
    // A second table further down (its own header row) is not part of this list.
    const headScore = (r) => r.filter((c) => { const h = normHead(c); return h && IMPORT_FIELDS.some(([, , syn]) => syn.includes(h)); }).length;
    let end = all.length;
    for (let i = best + 1; i < all.length; i++) if (headScore(all[i]) >= 2) { end = i; break; }
    // A title line above the header (e.g. "LGU MALOLOS CHRISTMAS PACK PROJECT") becomes the project name.
    if (st.project == null) {
      const title = all.slice(0, best).map((r) => r.filter((c) => String(c).trim() !== "")).find((r) => r.length === 1 && typeof r[0] === "string");
      st.project = title ? title[0].trim().replace(/\s+/g, " ").replace(/\b\w+/g, (w) => (w.length <= 3 ? w : w[0] + w.slice(1).toLowerCase())) : "";
    }
    st.rows = all.slice(best + 1, end).filter((r) => r.some((c) => String(c).trim() !== "") && !r.some((c) => /^\s*(sub-?\s?total|grand\s+total|total)\s*:?\s*$/i.test(String(c))));
    st.map = {};
    const used = new Set();
    for (const [key, , syn] of IMPORT_FIELDS) {
      let idx = st.headers.findIndex((h, i) => !used.has(i) && syn.includes(normHead(h)));
      if (idx < 0) idx = st.headers.findIndex((h, i) => !used.has(i) && syn.some((s) => s.length > 3 && normHead(h).includes(s)));
      if (idx >= 0) { st.map[key] = idx; used.add(idx); }
    }
    // A column without a header that holds statuses (PAID, Open…) is the status.
    if (st.map.status == null) {
      const idx = st.headers.findIndex((h, i) => {
        if (used.has(i)) return false;
        const vals = st.rows.map((r) => String(r[i]).trim()).filter(Boolean);
        return vals.length && vals.filter((v) => matchOption(v, LB_STATUSES)).length >= vals.length * 0.6;
      });
      if (idx >= 0) st.map.status = idx;
    }
  };

  const toRecord = (r) => {
    const get = (k) => (st.map[k] == null ? "" : r[st.map[k]]);
    const rec = { entry_type: matchOption(get("entry_type"), LB_TYPES) || st.type, status: matchOption(get("status"), LB_STATUSES) || "Open" };
    for (const k of ["agency", "school", "supplier", "city", "contact_number", "reference_no", "philgeps_ref", "description"]) rec[k] = String(get(k) ?? "").trim().slice(0, k === "description" ? 500 : 200);
    rec.unit = String(get("unit") ?? "").trim().slice(0, 40);
    rec.item_no = String(get("item_no") ?? "").trim().slice(0, 40);
    rec.notes = String(get("notes") ?? "").trim().slice(0, 1000) || null;
    for (const k of NUM_FIELDS) rec[k] = parseNumber(get(k));
    for (const k of DATE_FIELDS) rec[k] = dayString(parseDateAny(get(k)));
    for (const k of DATETIME_FIELDS) { const d = parseDateAny(get(k)); rec[k] = d ? d.toISOString() : null; }
    rec.entry_date = rec.entry_date || localDay(new Date().toISOString());
    if (rec.amount == null && rec.quantity != null && rec.unit_price != null) rec.amount = Math.round(rec.quantity * rec.unit_price * 100) / 100;
    // On a sheet where finished rows say PAID, a row without PAID hasn't paid its final amount yet.
    if (st.map.status != null && !String(get("status") ?? "").trim() && rec.pay2 != null && st.rows.some((x) => matchOption(x[st.map.status], LB_STATUSES) === "Paid")) {
      rec.notes = [rec.notes, `Final payment of ${money(rec.pay2)} still to pay`].filter(Boolean).join(" · ");
      rec.pay2 = null;
    }
    const pays = [["pay1", "Initial"], ["pay2", "Final"]].filter(([k]) => rec[k] != null).map(([k, d]) => ({ date: null, amount: rec[k], method: "", details: d }));
    delete rec.pay1; delete rec.pay2;
    rec.payments = pays.length ? pays : null;
    if (pays.length && rec.amount_paid == null) {
      rec.amount_paid = Math.round(pays.reduce((t, p) => t + p.amount, 0) * 100) / 100;
      // Half-centavo splits (e.g. 1,173,236.475 twice) round up by a centavo; match the total.
      const diff = Math.round((rec.amount_paid - (rec.amount ?? rec.amount_paid)) * 100) / 100;
      if (diff && Math.abs(diff) <= 0.05) { pays[pays.length - 1].amount = Math.round((pays[pays.length - 1].amount - diff) * 100) / 100; rec.amount_paid = rec.amount; }
    }
    rec.project = (st.project || "").trim();
    return rec;
  };

  // Rows with only numbers are totals; skip them.
  const isUseful = (r) => !!(r.agency || r.supplier || r.school || r.description || r.reference_no || r.philgeps_ref);

  const render = () => {
    const allMode = st.sheet === ALL;
    const tabs = allMode ? wb.SheetNames.map(analyzeTab) : [];
    const useful = allMode ? tabs.flatMap((t) => t.records) : st.rows.map(toRecord).filter(isUseful);
    st.records = useful;
    const colOpts = (key) => `<option value="">(skip)</option>${st.headers.map((h, i) => `<option value="${i}" ${st.map[key] === i ? "selected" : ""}>${esc(h)}</option>`).join("")}`;
    body.innerHTML = `
      <div class="imp-top">
        <div><b>${esc(file.name)}</b> <span class="muted small">· ${allMode ? `${wb.SheetNames.length} tabs` : `${st.rows.length} rows found`}</span></div>
        <div style="display:flex;gap:10px;flex-wrap:wrap">
          ${multi ? `<label class="field">Sheet (tab)<select class="select" id="imp-sheet"><option value="${ALL}" ${allMode ? "selected" : ""}>All tabs (${wb.SheetNames.length})</option>${wb.SheetNames.map((n) => `<option value="${esc(n)}" ${n === st.sheet ? "selected" : ""}>${esc(n)}</option>`).join("")}</select></label>` : ""}
          <label class="field"><span>Project for these rows <span class="opt">(optional)</span></span><input class="input" id="imp-project" list="dl-imp-project" value="${esc(st.project || "")}" maxlength="200"><datalist id="dl-imp-project">${lbProjects().map((n) => `<option value="${esc(n)}">`).join("")}</datalist></label>
          <label class="field">Type for rows without one<select class="select" id="imp-type">${LB_TYPES.map((t) => `<option ${t === st.type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        </div>
      </div>
      ${allMode ? `<div class="section-mini">Tabs in this file</div>
      <div class="table-wrap"><table class="data"><thead><tr><th>Tab</th><th>Type for rows without one</th><th class="num">Entries to add</th><th></th></tr></thead><tbody>
        ${tabs.map((t) => `<tr><td><b>${esc(t.name)}</b></td><td><span class="badge lb-${slug(t.type)}">${esc(t.type)}</span></td><td class="num">${t.records.length}</td><td class="small muted">${t.records.length ? `${t.matched} columns matched` : "Skipped: nothing to import"}</td></tr>`).join("")}
      </tbody></table></div>` : ""}
      <div class="section-mini">Preview (first 5 of ${useful.length} entries to add)</div>
      <div class="table-wrap"><table class="data logbook"><thead><tr><th>Date</th><th>Type</th><th>Agency</th><th>Supplier</th><th>Reference</th><th>Description</th><th class="num">Amount</th><th class="num">Paid</th><th>Status</th></tr></thead><tbody>
        ${useful.slice(0, 5).map((r) => `<tr><td class="nowrap">${esc(fmtDay(r.entry_date))}</td><td><span class="badge lb-${slug(r.entry_type)}">${esc(r.entry_type)}</span></td><td>${esc(r.agency || r.school)}</td><td>${esc(r.supplier)}</td><td>${esc(r.reference_no || r.philgeps_ref)}</td><td class="small">${esc(r.description)}</td><td class="num nowrap">${esc(money(r.amount))}</td><td class="num nowrap">${esc(money(r.amount_paid))}</td><td class="nowrap"><span class="badge lbs-${slug(r.status)}">${esc(r.status)}</span></td></tr>`).join("") || `<tr><td colspan="9" class="muted">No rows to import yet. Check the column matches above.</td></tr>`}
      </tbody></table></div>
      ${allMode ? `<p class="small muted" style="margin:12px 0 0">Columns are matched automatically on every tab, and a tab named "Collections", "Procurement", "Bids"… sets the type of its rows. To check or change the column matches of one tab, pick that tab in <b>Sheet (tab)</b>.</p>` : `<div class="section-mini">Match your columns to the logbook</div>
      <div class="imp-map">${IMPORT_FIELDS.map(([k, label]) => `<label class="field"><span>${esc(label)}</span><select class="select" data-map="${k}">${colOpts(k)}</select></label>`).join("")}</div>`}`;
    foot.innerHTML = `<button class="btn" data-close>Cancel</button><button class="btn primary" id="imp-go" ${useful.length ? "" : "disabled"}>${icon("plus")} Add ${useful.length} entr${useful.length === 1 ? "y" : "ies"}</button>`;
    $("#imp-sheet", m.el)?.addEventListener("change", (e) => { st.sheet = e.target.value; loadSheet(); render(); });
    $("#imp-type", m.el).addEventListener("change", (e) => { st.type = st.baseType = e.target.value; render(); });
    $("#imp-project", m.el).addEventListener("change", (e) => { st.project = e.target.value; st.records = st.records.map((r) => ({ ...r, project: st.project.trim() })); });
    body.querySelectorAll("[data-map]").forEach((s) => s.addEventListener("change", () => { const v = s.value; if (v === "") delete st.map[s.dataset.map]; else st.map[s.dataset.map] = +v; render(); }));
    $("#imp-go", m.el).addEventListener("click", doImport);
  };

  const doImport = async () => {
    const btn = $("#imp-go", m.el); btn.disabled = true;
    const list = st.records.map((r) => ({ ...r, created_by: state.profile.id }));
    let added = 0;
    for (let i = 0; i < list.length; i += 200) {
      btn.textContent = `Adding… ${added} of ${list.length}`;
      const { error } = await sb.from("logbook_entries").insert(list.slice(i, i + 200));
      if (error) { toast(`Stopped after ${added} entries: ${error.message}`, "error"); btn.disabled = false; break; }
      added += Math.min(200, list.length - i);
    }
    if (added) {
      m.close();
      toast(`Added ${added} logbook entr${added === 1 ? "y" : "ies"} from ${file.name}${st.sheet === ALL ? ` (${wb.SheetNames.length} tabs)` : ""}`, "success");
      Object.assign(state.lbFilters, { month: "", view: "", project: (st.project || "").trim() });
      await loadData(); refreshView();
    }
  };

  loadSheet();
  render();
}

// ---------------------------------------------------------------------
// Guide: an easy, step-by-step help page for admins and employees
// ---------------------------------------------------------------------
const GUIDE = [
  { id: "navigate", for: "all", ic: "home", title: "Find your way around", go: null, body: `
    <ul class="plain">
      <li><b>Computer:</b> the menu on the left takes you everywhere. Hover over an icon when the menu is collapsed to see its name. <b>Collapse menu</b> at the bottom makes more room.</li>
      <li><b>Phone:</b> use the bar at the bottom. Less-used pages (Directory, Permits<span class="admin-only">, Employees, Activity history, Trash</span>, Guide) are under <b>More</b>.</li>
      <li><b>Home</b> shows what needs your attention and shortcuts to common jobs.</li>
      <li><b>Months</b> → a month → a folder → a subfolder. The path at the top (for example <i>2026 / December / Schools</i>) takes you back a step.</li>
      <li><b>Questions?</b> Tap the green chat bubble at the bottom-right and type your question, or search this Guide.</li>
      <li><b>Table or boxes:</b> press <b>Table</b> or <b>Boxes</b> above the logbook or file list, or open <b>Layout</b> (bottom of the left menu; on a phone, under More) to also show months and folders as boxes or as a list. Your choice is saved to your login and doesn't change anyone else's screen.</li>
    </ul>` },
  { id: "start-admin", for: "admin", ic: "flag", title: "First-time setup (do this once)", go: null, body: `
    <ol class="steps">
      <li><b>Put the portal on your phone.</b> Open <b>Phone app and alerts</b> (bottom of the left menu; on a phone, under More) and follow the steps for your phone.</li>
      <li><b>Turn on alerts</b> in the same place, so you hear about new uploads and new people.</li>
      <li><b>Make logins</b> in <b>Employees &amp; logins</b> → <b>Create login</b> (for example "bookkeeper" or "pos"). Press <b>Copy</b> and send the details to the person. The website is <span class="mono">ethann16.github.io/employee-portal</span>.</li>
      <li><b>Make a username login for yourself too</b> (role: Administrator), so you can sign in on your phone without Google.</li>
      <li><b>Choose alerts</b> for each person in <b>Employees &amp; logins</b> → <b>Alerts</b> (for example overdue invoices for the Bookkeeper).</li>
      <li><b>Add your permits</b> (Mayor's permit, PhilGEPS certificate, tax clearance…) in <b>Permits &amp; certificates</b> so you get reminders before they expire.</li>
    </ol>` },
  { id: "start-emp", for: "employee", ic: "flag", title: "Getting started", go: null, body: `
    <ol class="steps">
      <li><b>Sign in</b> with the username and password your administrator gave you.</li>
      <li><b>Change your password:</b> tap your name at the top → <b>My account</b>.</li>
      <li><b>Put the portal on your phone</b> (optional): tap <b>Get the app</b> (the phone icon at the top).</li>
      <li><b>Upload your first file</b> in <b>My files</b> (see below).</li>
    </ol>` },
  { id: "upload", for: "all", ic: "upload", title: "Upload a file", go: "files", body: `
    <ol class="steps">
      <li>Open <b>My files</b><span class="admin-only"> (called <b>Upload</b> on phones)</span>.</li>
      <li>Tap the big box (on a computer you can also drag files onto it). You can pick several files, or photos from your phone.</li>
      <li>For each file, choose the <b>month</b>, the <b>folder</b> (Quotations, Purchase Orders, Deliveries…) and, if you use them, the <b>subfolder</b>. The name is filled in for you; change it if you like.</li>
      <li>Add a short note if it helps (optional), then press <b>Upload</b>.</li>
    </ol>
    <p class="tip"><b>Good to know:</b> files are never overwritten. Every upload is kept as its own version.</p>` },
  { id: "type-file", for: "all", ic: "sheet", title: "Type a new file (no file to upload)", go: "files", body: `
    <p>No file yet? Make one in the portal. Open <b>My files</b><span class="admin-only"> (<b>Upload &amp; my files</b>)</span> and, under the big box, press:</p>
    <ul class="plain">
      <li><b>New sheet (Excel):</b> rows and columns like Excel. Type the column names in the first row. Use the <b>arrow keys</b> or <b>Enter</b> to move between boxes. The <b>Total</b> row adds up the numbers for you. <b>Add a row</b> and <b>Add a column</b> make it bigger.</li>
      <li><b>New note (text):</b> a plain page to type on, for notes, reminders or minutes.</li>
    </ul>
    <ol class="steps">
      <li>Give it a <b>file name</b> and type your content.</li>
      <li>Press <b>Add to my upload list</b>. It becomes a normal file (Excel or text).</li>
      <li>Choose the <b>month</b> and <b>folder</b>, then press <b>Upload</b>, the same as any other file.</li>
    </ol>` },
  { id: "version", for: "all", ic: "history", title: "Fix or update a file you already sent", go: "files", body: `
    <ol class="steps">
      <li>In <b>My files</b>, find the file in <b>My submissions</b>.</li>
      <li>Press <b>New version</b> next to it and choose the corrected file.</li>
      <li>It becomes v2, v3 and so on. The older versions stay in <b>Version history</b> (the clock icon).</li>
      <li><b>Name too long or wrong?</b> Double-click the name, type the new one and press Enter (or press the pencil icon). <b>Tidy name</b> turns underscores into spaces for you.</li>
    </ol>` },
  { id: "status", for: "employee", ic: "check", title: "What the file statuses mean", go: "files", body: `
    <ul class="plain">
      <li><span class="badge b-submitted">Submitted</span> Sent. The administrator hasn't looked yet.</li>
      <li><span class="badge b-reviewed">Reviewed</span> The administrator has seen it.</li>
      <li><span class="badge b-approved">Approved</span> All good, nothing to do.</li>
      <li><span class="badge b-needs_changes">Needs changes</span> Read the note under the file name, fix it, then send a <b>New version</b>.</li>
    </ul>` },
  { id: "arrange", for: "all", ic: "sort", title: "Sort or arrange your folders", go: "months", body: `
    <ol class="steps">
      <li>Open <b>Months</b> and tap a month to see its folders.</li>
      <li><b>To sort:</b> use the <b>Sort</b> menu above the folders. Choose Name A to Z, Name Z to A, Most files, Biggest size, Most used (the folders you open and upload to most) or Recently updated.</li>
      <li><b>To put them in your own order on a computer:</b> hold the left mouse button on a folder and drag it to a new spot. A normal click still opens the folder.</li>
      <li><b>On a phone or tablet:</b> press <b>Arrange</b>, then press and drag a folder with your finger, or use the ‹ › arrows. Press <b>Done</b> when finished.</li>
      <li>Your order is saved to your login, so it is the same on your phone and computer. Other people keep their own order. <b>Reset</b> puts the folders back the usual way.</li>
      <li>The same works for subfolders inside a folder.</li>
    </ol>` },
  { id: "subfolders", for: "all", ic: "folder", title: "Make subfolders (provinces, schools…)", go: "months", body: `
    <ol class="steps">
      <li>Open <b>Months</b>, tap any month, then a folder (for example <b>Schools</b>).</li>
      <li>Press <b>New subfolder</b> and type a name, like <i>South Cotabato</i>. Type several names with commas to make many at once.</li>
      <li>Open that subfolder and press <b>New subfolder</b> again to go one level deeper (for example the school's name).</li>
      <li>Press <b>Upload here</b> inside a subfolder to send files straight into it.</li>
    </ol>
    <p class="tip">Subfolders show up in every month. To move a file into one, use the folder button ${icon("folder")} on the file. Admins can delete a subfolder once it's empty.</p>
    <p class="admin-only"><b>Need a whole new folder</b> (like Payroll)? In any month press <b>New folder</b> next to Arrange. It appears in every month for everyone. Open it to <b>Rename</b> it, or delete it while it's empty.</p>
    <p class="emp-only"><b>Need a whole new folder</b> (like Payroll)? In any month press <b>New folder</b> next to Arrange. It appears in every month for everyone. You can delete a folder you made while it's empty; ask the administrator to rename one.</p>` },
  { id: "find", for: "all", ic: "calendar", title: "Find a file", go: "months", body: `
    <p class="emp-only">Open <b>Months</b>, tap a month, then a folder. You see the files you uploaded. <b>My files</b> also lists everything you've sent, newest first.</p>
    <ol class="steps admin-only">
      <li><b>By month:</b> open <b>Months</b>, tap a month, then a folder. Use the arrows to change the year.</li>
      <li><b>By search:</b> open <b>All files</b> and type a name, a file name or an employee. Narrow it with the Employee, Month, Folder, File type, Status and date filters.</li>
      <li>Tap a column title (Document, Uploaded…) to sort.</li>
    </ol>` },
  { id: "review", for: "admin", ic: "eye", title: "Check, download or remove a file", go: "all", body: `
    <p>Each file has small buttons on the right:</p>
    <ul class="plain icons">
      <li>${icon("eye")} <b>Preview</b>: look at it without downloading (Excel, PDF, pictures, text).</li>
      <li>${icon("download")} <b>Download</b> the latest version.</li>
      <li>${icon("history")} <b>Version history</b>: see and download every older version.</li>
      <li>${icon("folder")} <b>Change month or folder</b> if it was filed in the wrong place.</li>
      <li>${icon("edit")} <b>Rename</b> (or double-click the name).</li>
      <li>${icon("trash")} <b>Move to trash.</b> Nothing is lost: restore it from <b>Trash</b>. Only <b>Delete forever</b> there removes it for good.</li>
      <li><b>Many at once:</b> tick the boxes on the left, then use the bar that appears (Download as one zip, Change status, Move to trash). The Trash has the same tick boxes for <b>Restore</b> and <b>Delete forever</b>.</li>
    </ul>
    <p>Use the <b>Status</b> box to mark a file Reviewed, Approved or <b>Needs changes</b>. With Needs changes you can type a note; the employee sees it under the file.</p>` },
  { id: "logbook", for: "all", ic: "book", title: "Record something in the logbook", go: "logbook", body: `
    <p>The logbook is your record of every collection, purchase, bid, delivery and invoice.</p>
    <ol class="steps">
      <li>Open <b>Logbook</b> and press <b>New entry</b>.</li>
      <li>Pick the <b>Type</b> (Collection, Procurement, Bid, Purchase Order…) and the date.</li>
      <li>Fill in what you know. Anything marked <span class="opt">(optional)</span> can stay empty. Agency and school names you've used before pop up as you type, with their city and number.</li>
      <li>Press <b>Add entry</b>.</li>
    </ol>
    <p class="tip"><b>On each row:</b> click the <b>status</b> (Open, Pending, Awarded, Paid…) to change it straight away. ${icon("check")} marks it fully paid, ${icon("eye")} <b>View</b> opens the whole entry to read (with Download Excel and Edit at the bottom), ${icon("edit")} edits it, and ${icon("more")} has <b>Download</b>, <b>Duplicate as new entry</b> and <b>Delete</b>.</p>
    <ul class="plain">
      <li><b>Too many columns?</b> Press <b>Columns</b> and untick the ones you don't need. Your choice is saved for your login.</li>
      <li><b>Several entries at once:</b> tick the boxes on the left, then Change status, Download Excel or Delete.</li>
      <li><b>Added by</b> filter: see only what one person entered.</li>
      <li><b>Private:</b> only administrators and logins given logbook access (like the Bookkeeper) can see the logbook.</li>
    </ul>
    <p><b>Extra boxes in New entry</b> (all optional):</p>
    <ul class="plain">
      <li><b>Project:</b> groups entries of one job (for example "LGU Malolos Christmas Pack"). Pick it in the <b>Project</b> filter to see the job's total, paid and still to pay.</li>
      <li><b>Item no., Quantity, Unit, Unit price:</b> quantity × unit price fills in the Amount for you (you can still type your own).</li>
      <li><b>Several items:</b> choose Type <b>Collection</b>, <b>Quotation</b>, <b>Purchase Order</b>, <b>Delivery</b> or <b>Invoice</b> and an <b>Items</b> table appears: one row per item (item no., description, quantity, unit, unit price, amount). Each amount is quantity × unit price, and the <b>Total</b> becomes the entry's Amount. Arrow keys and Enter move between boxes like Excel, and Enter on the last row adds a row. You can type over any amount or the Total; press <b>Auto</b> to go back to the worked-out total. Download Excel puts the items on an "Items" tab.</li>
      <li><b>Payments:</b> list each payment (Initial, Final, cheques) with its date, how it was paid (cash, cheque… or pick <b>Other</b> and type it), and details. Together they make "Amount paid so far".</li>
      <li><b>Costing and income:</b> see "Work out costing and income" below.</li>
    </ul>` },
  { id: "expense", for: "all", ic: "csv", title: "Record team / project expenses (expense sheet)", go: "logbook", body: `
    <p>For a project's expenses, like your Excel expense sheet:</p>
    <ol class="steps">
      <li>In <b>Logbook</b>, press <b>New entry</b> and choose Type <b>Expense</b>. The form changes to the expense sheet.</li>
      <li>Type the <b>Project</b> name.</li>
      <li><b>Suppliers and products:</b> one row per company: Product, Unit price, Quantity, Total, Initial, Final. Tick <b>Paid</b> when the final payment is paid (the Final box turns yellow). Total fills in from unit price × quantity.</li>
      <li><b>SOP:</b> type the SOP and how much is paid; the balance is worked out.</li>
      <li><b>Issued cheques / payments:</b> date, amount and details (DP for PVC, bid docs, performance bond…). Their total is <b>Other expenses</b>.</li>
      <li>Press <b>Add entry</b>.</li>
    </ol>
    <ul class="plain">
      <li><b>Worked out for you:</b> column totals, <b>Balance</b> (finals not yet paid), SOP balance, Other expenses and <b>Total budget out</b> (initial payments + paid finals + SOP paid + other expenses).</li>
      <li><b>Want a different number?</b> Type over any worked-out number. It gets an orange border; press <b>Auto</b> to go back to the worked-out number.</li>
      <li><b>Move like Excel:</b> ↑ ↓ ← → and Enter move between boxes. Enter on the last row adds a new row.</li>
      <li><b>Already have the Excel file?</b> Press <b>Fill from Excel file</b> in the form, or use <b>Import</b>: an expense sheet opens this form already filled in. Check it, then press Add entry.</li>
      <li><b>Download (Excel)</b> in the ${icon("more")} menu gives it back in the same layout.</li>
      <li>Prefer the old form? Press <b>Use the regular form</b> under the project name.</li>
    </ul>` },
  { id: "costing", for: "all", ic: "csv", title: "Work out costing and income", go: "logbook", body: `
    <p>In <b>New entry</b>, open <b>Costing and income</b> (optional). It follows your costing sheet:</p>
    <ul class="plain">
      <li><b>Canvas price per unit</b> (what the supplier charges), <b>Capital</b>, <b>Tax</b>, <b>Net</b>, <b>Royalty</b>, <b>Interest</b>, <b>Resibo</b>, <b>SOP</b> and <b>Other expenses</b>.</li>
      <li><b>Work it out with the usual rates</b> fills them in: tax 6% of the amount before VAT, royalty 4%, resibo 1.5% and SOP 25% of net, interest 2% a month of capital. Change any number afterwards.</li>
      <li><b>Income</b> (net minus all costs) and <b>Income + royalty + interest</b> show as you type, with the % of net. They also show in the logbook list and in Download Excel.</li>
    </ul>` },
  { id: "import", for: "all", ic: "upload", title: "Fill the logbook from a file (Import)", go: "logbook", body: `
    <p>No need to type everything. In <b>Logbook</b>, press <b>Import</b>:</p>
    <ul class="plain">
      <li><b>Excel or CSV list:</b> every row becomes an entry. Check the preview, fix any column that matched wrongly, then press <b>Add … entries</b>.</li>
      <li><b>Excel file with several tabs:</b> all tabs are imported together (empty tabs are skipped). To bring in just one tab, or fix its column matches, pick it in <b>Sheet (tab)</b>.</li>
      <li><b>Project expense sheet</b> (Company, Product, Initial, Final, SOP, cheques): the <b>Expense</b> form opens already filled in. Check it, then press <b>Add entry</b>.</li>
      <li><b>PhilGEPS bid notice (PDF):</b> a new Bid opens with the reference number, agency, ABC, deadline and opening already filled in. Check it, then press <b>Add entry</b>.</li>
      <li><b>Notice open on the PhilGEPS website?</b> Select all the text, copy, and paste it under "Or paste the bid notice text".</li>
    </ul>
    <p class="tip">A scanned PDF (just a picture) can't be read. Paste the text instead.</p>` },
  { id: "bids", for: "all", ic: "clock", title: "Track a PhilGEPS bid", go: "logbook", body: `
    <ol class="steps">
      <li>Add a logbook entry with Type <b>Bid</b> or <b>Quotation</b> (or use Import with the bid notice).</li>
      <li>Fill in the PhilGEPS reference, ABC, your bid price and the pre-bid, deadline and opening dates.</li>
      <li>Press <b>Open bids</b> at the top of the logbook to see every open bid, soonest first.</li>
      <li>When you hear back, edit the entry and set Status to <b>Awarded</b> or <b>Lost</b>. Your win rate shows on the Bids card.</li>
    </ol>
    <p class="tip">Administrators get a phone reminder at 8 AM up to 3 days before each bid date.</p>` },
  { id: "money", for: "admin", ic: "csv", title: "Keep track of who owes what", go: "logbook", body: `
    <ul class="plain">
      <li><b>Unpaid by customers:</b> invoices and deliveries not paid yet. Set a <b>Due date</b> and you'll get a morning alert once it's overdue.</li>
      <li><b>Owed to suppliers:</b> what you still need to pay.</li>
      <li><b>Paid part of it?</b> Edit the entry and type the amount in <b>Amount paid so far</b>.</li>
      <li><b>Tax withheld:</b> government buyers usually withhold tax. Type it in <b>Tax withheld by buyer</b> so the balance is right. The total shows on the Collected card for your BIR 2307.</li>
      <li><b>Download Excel</b> saves the list you're looking at as an Excel file (pick a Type first, e.g. Procurement, to get just those). To save one entry, use ${icon("more")} → <b>Download</b> on its row.</li>
      <li><b>Month-end sales and expenses:</b> open <b>Months</b> and tap a month. The summary shows sales collected, expenses, net income and top customers and suppliers. <b>Excel</b> downloads it; the year view has a 12-month table.</li>
    </ul>` },
  { id: "directory", for: "all", ic: "contacts", title: "Save agencies, schools and suppliers", go: "directory", body: `
    <p>The <b>Directory</b><span class="admin-only"> (in More on phones)</span> is your phone book. Add an agency, school, supplier or customer once, with its city, contact person and number. After that it fills itself in when you type the name in the logbook.</p>` },
  { id: "permits", for: "all", ic: "shield", title: "Permits and certificates", go: "permits", body: `
    <p>Keep every eligibility document in one place with its expiry date: Mayor's permit, PhilGEPS certificate, tax clearance, DTI, BIR and so on.</p>
    <ul class="plain">
      <li class="admin-only">Press <b>Add permit</b>, type the name and expiry date, and attach the scanned copy (optional).</li>
      <li>Red means expired, yellow means it expires within 30 days.</li>
      <li class="admin-only">You get reminders 30, 14, 7, 3 and 1 days before, and every Monday after it expires.</li>
      <li class="emp-only">Employees can view and download them; only the administrator can change them.</li>
    </ul>` },
  { id: "employees", for: "admin", ic: "users", title: "Create logins and manage employees", go: "employees", body: `
    <ol class="steps">
      <li>Open <b>Employees &amp; logins</b> → <b>Create login</b>.</li>
      <li>Type the name to show (e.g. <i>Bookkeeper</i>). The username fills in by itself and a password is suggested.</li>
      <li>Press <b>Create login</b>, then <b>Copy</b>, and send it to the person by Messenger or Viber.</li>
      <li>Forgot password? Press <b>Reset password</b> on their row.</li>
    </ol>
    <ul class="plain">
      <li><b>Give logbook access</b> lets a login (like the Bookkeeper) see and add to the Agency logbook. You can also pick <i>Employee + Agency logbook</i> when creating the login.</li>
      <li><b>Alerts</b> chooses which phone alerts that person gets.</li>
    </ul>
    <p>When someone leaves, press <b>Disable</b>. Their files stay. <b>Make admin</b> gives a trusted person the same access as you.</p>` },
  { id: "phone", for: "all", ic: "bell", title: "Phone app and notifications", go: "app", body: `
    <ol class="steps">
      <li><b>iPhone:</b> open the portal in <b>Safari</b> → Share → <b>Add to Home Screen</b>. Open it from the new IMES icon.</li>
      <li><b>Android:</b> open it in <b>Chrome</b> → ⋮ menu → <b>Install app</b>.</li>
      <li>Inside the app, tap the bell or phone icon at the top → <b>Turn on notifications</b> → Allow.</li>
    </ol>
    <p class="admin-only">Administrators get an alert saying <b>who</b> did <b>what</b>: each upload or new version (with the file name, folder and month), renamed files, new logbook entries (an import counts as one alert) and status changes such as Awarded or Paid. You never get alerts for your own actions. Untick the ones you don't want in <b>Phone app and alerts</b>, and choose what each employee gets in <b>Employees &amp; logins</b> → <b>Alerts</b>.</p>
    <p class="emp-only">Tick the alerts you want in <b>Get the app</b>. Your administrator can also choose them for you.</p>
    <p class="tip">Updates install themselves. Just close and reopen the app.</p>` },
  { id: "activity", for: "admin", ic: "history", title: "See who did what (Activity history)", go: "activity", body: `
    <p>Open <b>Activity history</b> (under Administration; on a phone, under More). It lists every upload, new version, rename, file moved to Trash or restored, logbook entry added, edited or deleted, status change, new login, access change and sign-in, newest first.</p>
    <p>Filter by <b>Who</b>, <b>What</b> and dates, or search. <b>Download Excel</b> saves the list you're looking at. Only administrators can see it, and nobody can edit it.</p>` },
  { id: "backup", for: "admin", ic: "download", title: "Back up everything (weekly)", go: "backup", body: `
    <ol class="steps">
      <li>Press <b>Download a backup</b> at the bottom of the left menu (on a phone: More) (or press <b>Back up</b> on the storage card).</li>
      <li>Press <b>Download</b>. You get one zip with every file, sorted by month and folder, plus the logbook, directory and permits as spreadsheets.</li>
      <li>Save it to Google Drive or a USB stick.</li>
    </ol>
    <p class="tip">The free plan has 1 GB of space and keeps no backups of its own, so do this once a week.</p>` },
  { id: "faq", for: "all", ic: "info", title: "Common questions", go: null, body: `
    <dl class="faq">
      <dt>Can I upload the same file twice by mistake and lose the old one?</dt><dd>No. Nothing is ever overwritten. Use <b>New version</b> to replace a file properly.</dd>
      <dt>Which files can I upload?</dt><dd>Excel (.xlsx, .xls, .xlsm), CSV, PDF, Word, TXT and pictures (PNG, JPG), up to 50 MB each.</dd>
      <dt>Who can see my files?</dt><dd>You and the administrators. Other employees can't.</dd>
      <dt>Who can see the Agency logbook?</dt><dd>Only administrators and logins given logbook access (like the Bookkeeper).</dd>
      <dt>Do I need to fill in every box?</dt><dd>No. Only boxes without <span class="opt">(optional)</span> are needed.</dd>
      <dt>I forgot my password.</dt><dd>Ask the administrator to press <b>Reset password</b> for your username.</dd>
      <dt>Can I pick several files or entries at once?</dt><dd>Yes. Tick the boxes on the left (the box at the top ticks everything shown; on a computer, Shift-click ticks a whole range). A bar appears with what you can do to all of them, like <b>Download</b>, <b>Change status</b> or <b>Delete</b>.</dd>
      <dt>The page looks old after an update.</dt><dd>Close the app or tab and open it again.</dd>
    </dl>` },
];

const GUIDE_GO_LABEL = { activity: "Open Activity history", files: "Open My files", months: "Open Months", all: "Open All files", logbook: "Open the logbook", directory: "Open the Directory", permits: "Open Permits", employees: "Open Employees", app: "Set up the phone app", backup: "Download a backup" };

// Guide topics this login may see (admin-only and logbook topics are hidden from others).
function visibleGuide() {
  const role = state.view === "admin" ? "admin" : "employee";
  return GUIDE.filter((g) => (g.for === "all" || g.for === role) && (hasLogbook() || g.go !== "logbook"));
}

function guideGo(go) {
  if (go === "app") return openAppDialog();
  if (go === "backup") return downloadBackup();
  goSection(go);
}

function renderGuidePanel(body) {
  const role = state.view === "admin" ? "admin" : "employee";
  const items = GUIDE.filter((g) => (g.for === "all" || g.for === role) && (hasLogbook() || g.go !== "logbook"));
  const goLabel = GUIDE_GO_LABEL;
  body.innerHTML = `<div class="stack guide ${role}">
    <section class="card guide-hero">
      <div class="card-body">
        <h2>${icon("info")} How to use the portal</h2>
        <p class="muted">Short, step-by-step help${role === "admin" ? " for administrators" : ""}. Tap a topic to open it.</p>
        <input class="input search" id="guide-q" placeholder="Search, e.g. bid, version, backup" autocomplete="off">
      </div>
    </section>
    <section class="card guide-list" id="guide-list">
      ${items.map((g, i) => `<details class="guide-item" data-guide="${g.id}" ${i === 0 ? "open" : ""}>
        <summary>${icon(g.ic)}<span>${esc(g.title)}</span>${icon("chevron")}</summary>
        <div class="guide-body">${g.body}${g.go ? `<button class="btn sm" data-guide-go="${g.go}">${esc(goLabel[g.go])} →</button>` : ""}</div>
      </details>`).join("")}
      <p class="muted small guide-none" hidden>Nothing matches. Try another word.</p>
    </section>
  </div>`;
  const q = $("#guide-q", body);
  q.addEventListener("input", () => {
    const t = q.value.trim().toLowerCase();
    let shown = 0;
    body.querySelectorAll(".guide-item").forEach((d) => {
      const hit = !t || d.textContent.toLowerCase().includes(t);
      d.hidden = !hit; if (hit) shown++;
      if (t) d.open = hit;
    });
    $(".guide-none", body).hidden = shown > 0;
  });
  body.addEventListener("click", (e) => {
    const b = e.target.closest("[data-guide-go]");
    if (!b) return;
    guideGo(b.dataset.guideGo);
  });
}

// ---------------------------------------------------------------------
// Help assistant: a free chat bubble (bottom-right) that answers questions
// about the website from the Guide. No paid AI: it matches keywords.
// It only knows the topics this login is allowed to see.
// ---------------------------------------------------------------------
const BOT_STOP = new Set("a an the i me my we our you your it its is are am was be do does did can could would should will how what where when why who which to of in on at for from with and or if this that there here please pls po ba ko ang sa ng mga na lang just want need way get got have has any some about into then so make".split(" "));
const BOT_SYN = {
  rename: ["name", "rename"], name: ["rename"], title: ["name", "rename"],
  delete: ["remove", "trash"], remove: ["trash", "delete"], erase: ["delete", "trash"], recover: ["restore", "trash"], undo: ["restore", "trash"],
  phone: ["app", "mobile", "notification"], mobile: ["phone", "app"], install: ["app", "phone"], notification: ["alert", "notification"], alert: ["notification"], iphone: ["phone", "app"], android: ["phone", "app"],
  money: ["owe", "paid", "balance"], owe: ["balance", "paid"], unpaid: ["owe", "balance"], invoice: ["paid", "owe", "logbook"], receivable: ["owe", "balance"], collect: ["owe", "paid"],
  excel: ["xlsx", "import", "sheet"], spreadsheet: ["excel", "import"], xlsx: ["excel"], csv: ["import", "excel"], tab: ["import", "sheet"],
  sort: ["arrange", "order"], order: ["arrange", "sort"], drag: ["arrange"], move: ["arrange"], reorder: ["arrange"],
  subfolder: ["folder", "subfolder"], province: ["subfolder"], school: ["subfolder", "directory"],
  login: ["username", "password", "account"], account: ["login", "username"], user: ["login", "username"], username: ["login"], employee: ["login"], bookkeeper: ["login"],
  password: ["password", "reset"], forgot: ["password", "reset"],
  send: ["upload"], submit: ["upload"], add: ["upload", "new"], attach: ["upload"],
  update: ["version"], replace: ["version"], fix: ["version", "change"], wrong: ["version", "rename"], correct: ["version"],
  permit: ["certificate", "expire"], certificate: ["permit"], expire: ["permit"], expiry: ["permit"], license: ["permit"], mayor: ["permit"],
  contact: ["directory"], agency: ["directory", "logbook"], supplier: ["directory"], customer: ["directory"], phonebook: ["directory"],
  backup: ["back"], save: ["backup", "download"], download: ["download"],
  bid: ["philgeps", "bid"], philgeps: ["bid", "philgeps"], notice: ["bid", "philgeps"], procurement: ["logbook"], status: ["status"],
  find: ["search", "find"], search: ["find"], month: ["month"], file: ["file", "upload"],
};
const botStem = (w) => w.replace(/(ings?|ed|es|s|y|e)$/, "") || w;
function botTokens(text) {
  return (text.toLowerCase().match(/[a-z0-9]+/g) || []).filter((w) => w.length > 1 && !BOT_STOP.has(w)).map(botStem);
}
const stripHtml = (h) => { const d = document.createElement("div"); d.innerHTML = h; return d.textContent || ""; };

// Extra words people may use for each Guide topic.
const BOT_KEYS = {
  "start-admin": "start begin first setup new", "start-emp": "start begin first new sign in change my password my account",
  upload: "upload send add submit put attach", version: "rename name change wrong long tidy replace fix update correct new version",
  status: "status mean approved submitted reviewed needs changes", arrange: "sort order drag move reorder arrange",
  subfolders: "subfolder inside folder province school new folder extra add folder", find: "find search look locate where",
  review: "check approve review download delete remove open preview trash restore many several tick select bulk", logbook: "record add entry logbook new edit columns column hide show status duplicate view eye read items item list multiple several collection collections quotation purchase order delivery invoice tick several quantity qty unit price item costing canvas capital royalty resibo sop income interest net tax project team expenses payment payments initial final cheque check cash",
  import: "import excel xlsx csv tab tabs sheet read automatic fill drop", bids: "bid philgeps notice deadline closing opening",
  money: "owe paid balance invoice collect receivable unpaid payment", directory: "directory contact agency school supplier customer phonebook",
  permits: "permit certificate expire expiry license mayor reminder", employees: "login account username password reset create user bookkeeper employee approve disable",
  phone: "phone app install notification alert iphone android mobile", backup: "backup save download everything zip",
  navigate: "find way around menu navigate where page more bottom bar sidebar home back lost help layout arrange arrangement view table boxes box cards columns list grid look",
  "type-file": "type new sheet note blank create make write typing manual manually input area excel without file",
  expense: "expense expenses team project sheet company product initial final sop cheque check issued budget out balance other paid yellow christmas pack",
  costing: "costing cost canvas capital royalty resibo sop income interest net tax profit margin",
  activity: "history log activity who did what audit track changes sign in login deleted edited",
};

// Answers that the Guide doesn't cover, for this login.
function botExtras() {
  const admin = state.view === "admin";
  const out = [
    { title: "What is this website?", keys: "what website portal about purpose", html: `<p>This is the ${esc(COMPANY_NAME)} portal. ${admin ? "Employees upload their files here and you see everything in one place: files by month and folder, the Agency logbook, the Directory, permits and logins." : `You upload your work files here (Excel, PDF, pictures) so the office has them in one place, sorted by month and folder.${hasLogbook() ? " You can also use the Agency logbook." : ""}`}</p>` },
    { title: "Website address", keys: "address link url open website site where", html: `<p>Open <span class="mono">ethann16.github.io/employee-portal</span> in any browser, or use the phone app.</p>`, go: "app" },
  ];
  if (!hasLogbook()) out.push({ title: "The Agency logbook", keys: "logbook bid philgep invoice procurement money owe paid balanc import agency", html: `<p>The Agency logbook (bids, invoices and payments) is private. Only the administrator and logins given logbook access can open it. If you need it, ask your administrator.</p>` });
  if (!admin) out.push({ title: "Things only the administrator does", keys: "create login new account add user employee backup approve review delete someone else other employee see all files", html: `<p>Creating logins, approving or reviewing files, seeing other people's files and downloading backups are done by the administrator. Ask them if you need one of these.</p>` });
  return out;
}

function botKnowledge() {
  const items = [];
  for (const g of visibleGuide()) {
    if (g.id === "faq") {
      const d = document.createElement("div"); d.innerHTML = g.body;
      d.querySelectorAll("dt").forEach((dt) => { const dd = dt.nextElementSibling; if (dd) items.push({ title: dt.textContent, html: `<p>${dd.innerHTML}</p>`, go: null }); });
    } else items.push({ title: g.title, keys: BOT_KEYS[g.id], html: g.body, go: g.go });
  }
  items.push(...botExtras());
  return items.map((it) => ({ ...it, tTitle: new Set(botTokens(it.title)), tKeys: new Set(botTokens(it.keys || "")), tBody: botTokens(stripHtml(it.html)) }));
}

function botAnswer(q) {
  q = q.toLowerCase().replace(/\bback\s+up\b/g, "backup").replace(/\b(log|sign)\s+in\b/g, "login").replace(/\bsub\s+folders?\b/g, "subfolder").replace(/\bphil\s*geps\b/g, "philgeps");
  const raw = botTokens(q);
  if (!raw.length) return null;
  const words = new Set(raw);
  q.toLowerCase().match(/[a-z0-9]+/g)?.forEach((w) => (BOT_SYN[w] || BOT_SYN[botStem(w)] || []).forEach((x) => words.add(botStem(x))));
  const scored = botKnowledge().map((it) => {
    let sc = 0;
    for (const w of words) {
      const main = raw.includes(w) ? 1 : 0.5;
      if (it.tTitle.has(w)) sc += 4 * main;
      if (it.tKeys.has(w)) sc += 4 * main;
      sc += Math.min(3, it.tBody.filter((b) => b === w).length) * main;
    }
    return { it, sc };
  }).sort((a, b) => b.sc - a.sc);
  if (!scored.length || scored[0].sc < 3) return null;
  const best = scored[0];
  const more = scored.slice(1, 4).filter((x) => x.sc >= Math.max(3, best.sc * 0.5)).slice(0, 2).map((x) => x.it);
  return { best: best.it, more };
}

function botStarters() {
  const admin = state.view === "admin";
  const list = admin
    ? ["How do I create a login?", "How do I back up everything?", "How do I import an Excel file?", "How do I track a PhilGEPS bid?"]
    : ["How do I upload a file?", "How do I rename a file?", "I forgot my password", "Put the app on my phone"];
  if (!admin && hasLogbook()) list.splice(2, 0, "How do I import into the logbook?");
  return list;
}

let botLog = [];
function mountHelpBot() {
  const shell = $("#shell");
  if (!shell || $("#bot-fab")) return;
  const role = state.view === "admin" ? "admin" : "employee";
  document.body.classList.add("has-bot");
  shell.insertAdjacentHTML("beforeend", `
    <button class="bot-fab" id="bot-fab" aria-label="Help assistant" aria-expanded="false" aria-controls="bot-panel">${icon("chat")}</button>
    <section class="bot-panel" id="bot-panel" role="dialog" aria-label="Help assistant" hidden>
      <header class="bot-head">
        <div class="bot-avatar">${icon("chat")}</div>
        <div><b>Help assistant</b><span>Questions about this website</span></div>
        <button class="icon-btn" id="bot-close" aria-label="Close">${icon("x")}</button>
      </header>
      <div class="bot-msgs guide ${role}" id="bot-msgs" aria-live="polite"></div>
      <form class="bot-form" id="bot-form">
        <input class="input" id="bot-q" placeholder="Type a question…" autocomplete="off" maxlength="300">
        <button class="btn primary" aria-label="Send">${icon("send")}</button>
      </form>
    </section>`);
  const fab = $("#bot-fab"), panel = $("#bot-panel"), msgs = $("#bot-msgs"), q = $("#bot-q");
  const first = (state.profile?.full_name || "").split(" ")[0];
  const chips = (list) => `<div class="bot-chips">${list.map((t) => `<button type="button" class="bot-chip" data-ask="${esc(t)}">${esc(t)}</button>`).join("")}</div>`;
  const push = (html) => { botLog.push(html); msgs.insertAdjacentHTML("beforeend", html); msgs.scrollTop = msgs.scrollHeight; };
  const say = (inner) => push(`<div class="bot-msg bot">${inner}</div>`);
  const answerHtml = (it) => `<div class="bot-ans"><b class="bot-ans-title">${esc(it.title)}</b>${it.html}${it.go && GUIDE_GO_LABEL[it.go] ? `<button type="button" class="btn sm" data-bot-go="${it.go}">${esc(GUIDE_GO_LABEL[it.go])} →</button>` : ""}</div>`;
  const ask = (text) => {
    text = text.trim();
    if (!text) return;
    push(`<div class="bot-msg me">${esc(text)}</div>`);
    const t = text.toLowerCase();
    if (/^(hi|hello|hey|good (morning|afternoon|evening)|kumusta|musta)\b/.test(t) && botTokens(text).length <= 2) return say(`<p>Hi${first ? ` ${esc(first)}` : ""}! What would you like to know about the portal?</p>${chips(botStarters())}`);
    if (/^(thanks|thank you|ty|salamat|ok|okay|great|nice|cool)\b/.test(t) && botTokens(text).length <= 3) return say(`<p>You're welcome! Ask me anything else about the portal.</p>`);
    const a = botAnswer(text);
    if (!a) return say(`<p>Sorry, I couldn't find an answer to that. Try other words, or pick one of these. For anything else, ask your administrator.</p>${chips(botStarters())}`);
    say(`${answerHtml(a.best)}${a.more.length ? `<p class="muted small">Related:</p>${chips(a.more.map((m) => m.title))}` : ""}`);
  };
  if (botLog.length) msgs.innerHTML = botLog.join("");
  else say(`<p>Hi${first ? ` ${esc(first)}` : ""}! I can help you use this website. Ask a question, or tap one below.</p>${chips(botStarters())}`);
  const open = (on) => {
    panel.hidden = !on; fab.setAttribute("aria-expanded", String(on)); fab.classList.toggle("open", on);
    if (on) { msgs.scrollTop = msgs.scrollHeight; if (matchMedia("(pointer: fine)").matches) q.focus(); }
  };
  fab.addEventListener("click", () => open(panel.hidden));
  $("#bot-close").addEventListener("click", () => { open(false); fab.focus(); });
  panel.addEventListener("keydown", (e) => { if (e.key === "Escape") { open(false); fab.focus(); } });
  $("#bot-form").addEventListener("submit", (e) => { e.preventDefault(); const v = q.value; q.value = ""; ask(v); });
  msgs.addEventListener("click", (e) => {
    const c = e.target.closest("[data-ask]");
    if (c) return ask(c.dataset.ask);
    const g = e.target.closest("[data-bot-go]");
    if (g) { if (innerWidth <= 720) open(false); guideGo(g.dataset.botGo); }
  });
}

// ---------------------------------------------------------------------
// Directory of agencies, schools, suppliers and customers
// ---------------------------------------------------------------------
function renderDirectoryPanel(body) {
  const f = state.ctFilters;
  body.innerHTML = `<section class="card">
      <div class="filters">
        <label class="field">Kind<select class="select" id="ct-kind"><option value="">Everyone</option>${CONTACT_KINDS.map((k) => `<option ${k === f.kind ? "selected" : ""}>${k}</option>`).join("")}</select></label>
        <label class="field grow">Search<input class="input search" id="ct-q" placeholder="Name, contact person, phone, city, TIN" value="${esc(f.q)}"></label>
        <div style="display:flex;gap:8px">
          <button class="btn" id="ct-export">${icon("csv")} Export</button>
          <button class="btn primary" id="ct-add">${icon("plus")} New contact</button>
        </div>
      </div>
      <div class="table-wrap" id="ct-table"></div>
      <div class="preview-note" id="ct-foot" style="border-top:1px solid var(--border);border-bottom:none"></div>
    </section>`;
  $("#ct-kind").addEventListener("change", (e) => { f.kind = e.target.value; updateDirectory(); });
  $("#ct-q").addEventListener("input", (e) => { f.q = e.target.value; updateDirectory(); });
  $("#ct-add").addEventListener("click", () => openContactForm());
  $("#ct-export").addEventListener("click", () => downloadCsv(["Name", "Kind", "Contact person", "Phone", "Email", "City", "Address", "TIN", "Notes", "Unpaid balance"],
    filteredContacts().map((c) => [c.name, c.kind, c.contact_person, c.phone, c.email, c.city, c.address, c.tin, c.notes, contactStats(c).balance || ""]), "directory"));
  $("#ct-table").addEventListener("click", onContactAction);
  updateDirectory();
}

function filteredContacts() {
  const f = state.ctFilters, q = f.q.trim().toLowerCase();
  return state.contacts.filter((c) => (!f.kind || c.kind === f.kind)
    && (!q || [c.name, c.contact_person, c.phone, c.email, c.city, c.address, c.tin, c.notes].some((s) => (s || "").toLowerCase().includes(q))));
}

function contactStats(c) {
  const n = c.name.trim().toLowerCase();
  const rows = state.logbook.filter((e) => [e.agency, e.school, e.supplier].some((s) => (s || "").trim().toLowerCase() === n));
  return { count: rows.length, balance: rows.reduce((s, e) => s + balanceOf(e), 0), last: rows.map((e) => e.entry_date).sort().pop() };
}

function updateDirectory() {
  const wrap = $("#ct-table");
  if (!wrap) return;
  const admin = state.profile.role === "admin";
  const rows = filteredContacts();
  $("#ct-foot").textContent = `${rows.length} of ${state.contacts.length} contacts`;
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">${icon("users")}<div>${state.contacts.length ? "No contacts match." : "No contacts yet. Add the agencies, schools and suppliers you deal with, and the logbook will suggest them as you type."}</div></div>`;
    return;
  }
  wrap.innerHTML = `<table class="data"><thead><tr><th>Name</th><th>Kind</th><th>Contact person</th><th>Phone</th><th>Email</th><th>City</th><th>TIN</th><th class="num">Logbook</th><th class="num">Unpaid</th><th></th></tr></thead><tbody>
    ${rows.map((c) => { const st = contactStats(c); return `<tr>
      <td><b>${esc(c.name)}</b>${c.address ? `<div class="small faint">${esc(c.address)}</div>` : ""}${c.notes ? `<div class="small muted">${esc(c.notes)}</div>` : ""}</td>
      <td><span class="badge ct-${esc(c.kind)}">${esc(c.kind)}</span></td>
      <td>${esc(c.contact_person)}</td>
      <td class="nowrap">${c.phone ? `<a href="tel:${esc(c.phone.replace(/[^0-9+]/g, ""))}">${esc(c.phone)}</a>` : ""}</td>
      <td>${c.email ? `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>` : ""}</td>
      <td>${esc(c.city)}</td><td class="nowrap">${esc(c.tin)}</td>
      <td class="num">${st.count ? `<button class="link-btn" data-ct="entries" data-id="${c.id}">${st.count} entr${st.count === 1 ? "y" : "ies"}</button>` : ""}</td>
      <td class="num nowrap">${st.balance ? `<b>${esc(money(st.balance))}</b>` : ""}</td>
      <td class="actions">
        <button class="icon-btn" data-ct="edit" data-id="${c.id}" title="Edit">${icon("edit")}</button>
        ${admin ? `<button class="icon-btn danger" data-ct="delete" data-id="${c.id}" title="Delete">${icon("trash")}</button>` : ""}
      </td></tr>`; }).join("")}</tbody></table>`;
}

function openContactForm(c = null) {
  const e = c || { kind: state.ctFilters.kind || "Agency" };
  const v = (k) => esc(e[k] ?? "");
  const m = openModal(`
    <div class="modal-head">${icon("users")}<h2>${c ? "Edit contact" : "New contact"}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <form class="modal-body" id="ct-form"><div class="form-grid">
      <label class="field span2">Name<input class="input" name="name" value="${v("name")}" maxlength="200" required placeholder="Agency, school or company name"></label>
      <label class="field">Kind<select class="select" name="kind">${CONTACT_KINDS.map((k) => `<option ${k === e.kind ? "selected" : ""}>${k}</option>`).join("")}</select></label>
      <label class="field"><span>Contact person <span class="opt">(optional)</span></span><input class="input" name="contact_person" value="${v("contact_person")}" maxlength="200"></label>
      <label class="field"><span>Phone <span class="opt">(optional)</span></span><input class="input" name="phone" value="${v("phone")}" maxlength="60" inputmode="tel"></label>
      <label class="field"><span>Email <span class="opt">(optional)</span></span><input class="input" name="email" type="email" value="${v("email")}" maxlength="200"></label>
      <label class="field"><span>City <span class="opt">(optional)</span></span><input class="input" name="city" value="${v("city")}" maxlength="120"></label>
      <label class="field"><span>TIN <span class="opt">(optional)</span></span><input class="input" name="tin" value="${v("tin")}" maxlength="40"></label>
      <label class="field span2"><span>Address <span class="opt">(optional)</span></span><input class="input" name="address" value="${v("address")}" maxlength="300"></label>
      <label class="field span2"><span>Notes <span class="opt">(optional)</span></span><textarea class="input" name="notes" rows="2" maxlength="1000" placeholder="Payment terms, delivery instructions, office hours">${v("notes")}</textarea></label>
    </div></form>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="ct-save">${c ? "Save changes" : "Add contact"}</button></div>`, "medium");
  const form = $("#ct-form", m.el);
  form.name.focus();
  const save = async () => {
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    const rec = Object.fromEntries(["name", "kind", "contact_person", "phone", "email", "city", "tin", "address"].map((k) => [k, String(fd.get(k) || "").trim()]));
    rec.notes = String(fd.get("notes") || "").trim() || null;
    if (!c && state.contacts.some((x) => x.name.toLowerCase() === rec.name.toLowerCase())) return toast(`${rec.name} is already in the directory`, "error");
    const btn = $("#ct-save", m.el);
    btn.disabled = true;
    const res = c ? await sb.from("contacts").update(rec).eq("id", c.id) : await sb.from("contacts").insert({ ...rec, created_by: state.profile.id });
    btn.disabled = false;
    if (res.error) return toast(res.error.message, "error");
    m.close();
    toast(c ? "Contact updated" : "Contact added", "success");
    await loadData(); refreshView();
  };
  $("#ct-save", m.el).addEventListener("click", save);
  form.addEventListener("submit", (ev) => { ev.preventDefault(); save(); });
}

async function onContactAction(ev) {
  const b = ev.target.closest("[data-ct]");
  if (!b) return;
  const c = state.contacts.find((x) => x.id === b.dataset.id);
  if (!c) return;
  if (b.dataset.ct === "edit") return openContactForm(c);
  if (b.dataset.ct === "entries") {
    Object.assign(state.lbFilters, { month: "", type: "", status: "", person: "", view: "", q: c.name });
    if (state.view === "admin") { state.tab = "logbook"; renderAdminTab(); } else { state.empTab = "logbook"; renderEmployeeTab(); }
    return;
  }
  const ok = await confirmDialog({ title: `Delete ${esc(c.name)}?`, body: "Logbook entries that mention this name are kept. This can't be undone.", confirmText: "Delete", danger: true });
  if (!ok) return;
  const { error } = await sb.from("contacts").delete().eq("id", c.id);
  if (error) return toast(error.message, "error");
  toast("Contact deleted", "success");
  await loadData(); refreshView();
}

// ---------------------------------------------------------------------
// Permits and certificates (expiry tracking)
// ---------------------------------------------------------------------
const PERMIT_SUGGESTIONS = ["PhilGEPS Certificate of Registration (Platinum)", "Mayor's / Business Permit", "BIR Tax Clearance", "BIR Certificate of Registration (Form 2303)",
  "DTI Business Name Registration", "SEC Registration", "Audited Financial Statements", "Latest Income Tax Return", "Omnibus Sworn Statement",
  "Net Financial Contracting Capacity (NFCC)", "Barangay Clearance", "Fire Safety Inspection Certificate", "Sanitary Permit", "PCAB License"];
const permitDays = (p) => (p.expires_on ? daysUntil(p.expires_on) : null);
const permitAlerts = () => state.permits.filter((p) => { const d = permitDays(p); return d != null && d <= 30; }).length;
function permitBadge(p) {
  const d = permitDays(p);
  if (d == null) return `<span class="badge">No expiry date</span>`;
  if (d < 0) return `<span class="badge b-needs_changes">Expired ${-d} day${d === -1 ? "" : "s"} ago</span>`;
  if (d === 0) return `<span class="badge b-needs_changes">Expires today</span>`;
  if (d <= 30) return `<span class="badge lbs-Pending">Expires in ${d} day${d === 1 ? "" : "s"}</span>`;
  return `<span class="badge b-approved">Valid</span>`;
}

function renderPermitsPanel(body) {
  const admin = state.profile.role === "admin";
  body.innerHTML = `<div class="stats" id="pm-stats"></div>
    <section class="card">
      <div class="card-head"><h2>Permits and certificates</h2>
        <div style="display:flex;gap:8px;flex-wrap:wrap">
          <button class="btn" id="pm-export">${icon("csv")} Export</button>
          ${admin ? `<button class="btn primary" id="pm-add">${icon("plus")} Add permit</button>` : ""}
        </div></div>
      <p class="small muted" style="padding:0 18px">Keep your PhilGEPS eligibility documents current. ${admin ? "You'll get a phone reminder 30, 14, 7, 3 and 1 days before each one expires." : "Only the administrator can change this list."}</p>
      <div class="table-wrap" id="pm-table"></div>
    </section>`;
  if (admin) $("#pm-add").addEventListener("click", () => openPermitForm());
  $("#pm-export").addEventListener("click", () => downloadCsv(...permitsCsv(), "permits"));
  $("#pm-table").addEventListener("click", onPermitAction);
  updatePermits();
}

function permitsCsv() {
  return [["Document", "Issued by", "Number", "Issued on", "Expires on", "Status", "Linked file", "Notes"],
    state.permits.map((p) => [p.name, p.issuer, p.number, p.issued_on || "", p.expires_on || "", permitBadge(p).replace(/<[^>]+>/g, ""), state.docs.find((d) => d.id === p.document_id)?.title || "", p.notes])];
}

function updatePermits() {
  const wrap = $("#pm-table");
  if (!wrap) return;
  const admin = state.profile.role === "admin";
  const list = [...state.permits].sort((a, b) => (a.expires_on || "9999").localeCompare(b.expires_on || "9999"));
  const expired = list.filter((p) => permitDays(p) != null && permitDays(p) < 0).length;
  const soon = list.filter((p) => { const d = permitDays(p); return d != null && d >= 0 && d <= 30; }).length;
  $("#pm-stats").innerHTML = `
    <div class="card stat"><div class="label">Expired</div><div class="value ${expired ? "danger-text" : ""}">${expired}</div><div class="sub">Renew these before your next bid</div></div>
    <div class="card stat"><div class="label">Expiring within 30 days</div><div class="value ${soon ? "warn-text" : ""}">${soon}</div><div class="sub">${list.length} documents tracked</div></div>`;
  if (!list.length) {
    wrap.innerHTML = `<div class="empty">${icon("shield")}<div>No permits yet.${admin ? " Click “Add permit” and enter your Mayor's permit, PhilGEPS certificate, tax clearance and other documents with their expiry dates." : ""}</div></div>`;
    return;
  }
  wrap.innerHTML = `<table class="data"><thead><tr><th>Document</th><th>Status</th><th>Expires</th><th>Issued by</th><th>Number</th><th>File</th><th></th></tr></thead><tbody>
    ${list.map((p) => { const doc = state.docs.find((d) => d.id === p.document_id); return `<tr class="${permitDays(p) != null && permitDays(p) < 0 ? "overdue" : ""}">
      <td><b>${esc(p.name)}</b>${p.notes ? `<div class="small muted">${esc(p.notes)}</div>` : ""}</td>
      <td>${permitBadge(p)}</td>
      <td class="nowrap">${esc(fmtDay(p.expires_on))}</td>
      <td>${esc(p.issuer)}</td><td class="nowrap">${esc(p.number)}</td>
      <td>${doc ? `<button class="link-btn" data-pm="file" data-id="${p.id}">${esc(doc.title)}</button>` : ""}</td>
      <td class="actions">${admin ? `<button class="icon-btn" data-pm="edit" data-id="${p.id}" title="Edit">${icon("edit")}</button><button class="icon-btn danger" data-pm="delete" data-id="${p.id}" title="Delete">${icon("trash")}</button>` : ""}</td>
    </tr>`; }).join("")}</tbody></table>`;
}

function openPermitForm(p = null) {
  const e = p || {};
  const v = (k) => esc(e[k] ?? "");
  const docs = state.docs.filter((d) => !d.deleted_at).sort((a, b) => (a.category === "Contracts & Permits" ? -1 : 0) - (b.category === "Contracts & Permits" ? -1 : 0) || a.title.localeCompare(b.title));
  const m = openModal(`
    <div class="modal-head">${icon("shield")}<h2>${p ? "Edit permit" : "Add permit"}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <form class="modal-body" id="pm-form"><datalist id="dl-permits">${PERMIT_SUGGESTIONS.map((x) => `<option value="${esc(x)}">`).join("")}</datalist>
      <div class="form-grid">
        <label class="field span2">Document name<input class="input" name="name" list="dl-permits" value="${v("name")}" maxlength="200" required placeholder="e.g. Mayor's / Business Permit"></label>
        <label class="field"><span>Expires on <span class="opt">(optional)</span></span><input class="input" type="date" name="expires_on" value="${v("expires_on")}"></label>
        <label class="field"><span>Issued on <span class="opt">(optional)</span></span><input class="input" type="date" name="issued_on" value="${v("issued_on")}"></label>
        <label class="field"><span>Issued by <span class="opt">(optional)</span></span><input class="input" name="issuer" value="${v("issuer")}" maxlength="200" placeholder="e.g. City of Manila, BIR RDO 33"></label>
        <label class="field"><span>Permit / certificate no. <span class="opt">(optional)</span></span><input class="input" name="number" value="${v("number")}" maxlength="100"></label>
        <label class="field span2"><span>Scanned copy <span class="opt">(optional)</span></span><select class="select" name="document_id"><option value="">None. Upload it first in My files, then pick it here</option>
          ${docs.map((d) => `<option value="${d.id}" ${d.id === e.document_id ? "selected" : ""}>${esc(d.title)} · ${esc(d.category)}, ${esc(monthShort(monthKeyOf(d.period_month)))}</option>`).join("")}</select></label>
        <label class="field span2"><span>Notes <span class="opt">(optional)</span></span><textarea class="input" name="notes" rows="2" maxlength="1000" placeholder="Where to renew, requirements, fees">${v("notes")}</textarea></label>
      </div></form>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="pm-save">${p ? "Save changes" : "Add permit"}</button></div>`, "medium");
  const form = $("#pm-form", m.el);
  form.name.focus();
  const save = async () => {
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    const rec = { name: String(fd.get("name")).trim(), issuer: String(fd.get("issuer") || "").trim(), number: String(fd.get("number") || "").trim(),
      issued_on: fd.get("issued_on") || null, expires_on: fd.get("expires_on") || null, document_id: fd.get("document_id") || null, notes: String(fd.get("notes") || "").trim() || null };
    const btn = $("#pm-save", m.el); btn.disabled = true;
    const res = p ? await sb.from("permits").update(rec).eq("id", p.id) : await sb.from("permits").insert({ ...rec, created_by: state.profile.id });
    btn.disabled = false;
    if (res.error) return toast(res.error.message, "error");
    m.close(); toast(p ? "Permit updated" : "Permit added", "success");
    await loadData(); refreshView();
  };
  $("#pm-save", m.el).addEventListener("click", save);
  form.addEventListener("submit", (ev) => { ev.preventDefault(); save(); });
}

async function onPermitAction(ev) {
  const b = ev.target.closest("[data-pm]");
  if (!b) return;
  const p = state.permits.find((x) => x.id === b.dataset.id);
  if (!p) return;
  if (b.dataset.pm === "edit") return openPermitForm(p);
  if (b.dataset.pm === "file") { const doc = state.docs.find((d) => d.id === p.document_id); if (doc?.latest) return previewVersion(doc, doc.latest); return toast("That file is no longer available", "error"); }
  const ok = await confirmDialog({ title: `Delete ${esc(p.name)}?`, body: "The linked file is not deleted. This can't be undone.", confirmText: "Delete", danger: true });
  if (!ok) return;
  const { error } = await sb.from("permits").delete().eq("id", p.id);
  if (error) return toast(error.message, "error");
  toast("Permit deleted", "success"); await loadData(); refreshView();
}

// ---------------------------------------------------------------------
// Backup: one zip with every file version and every list as CSV
// ---------------------------------------------------------------------
const BACKUP_KEY = "imes-last-backup";
function backupAge() {
  const t = localStorage.getItem(BACKUP_KEY);
  if (!t) return "Never downloaded on this device. Do this once a week.";
  const days = Math.floor((Date.now() - +t) / 86400000);
  return `Last backup ${days === 0 ? "today" : days === 1 ? "yesterday" : `${days} days ago`} on this device`;
}

async function downloadBackup() {
  const safe = (t) => String(t || "").replace(/[\\/:*?"<>|]+/g, "-").replace(/\s+/g, " ").trim().slice(0, 80) || "untitled";
  const files = state.docs.flatMap((d) => d.versions.map((v) => ({ d, v })));
  const total = files.reduce((n, x) => n + (x.v.size_bytes || 0), 0);
  const ok = await confirmDialog({ title: "Download a backup?", body: `This saves one zip file with all ${files.length} file versions (${fmtSize(total)}) plus the logbook, directory, permits and employee lists as spreadsheets. Keep it on your computer or in Google Drive.`, confirmText: "Download" });
  if (!ok) return;
  const m = openModal(`<div class="modal-head">${icon("download")}<h2>Preparing backup</h2></div><div class="modal-body"><p id="bk-msg">Loading…</p><div class="meter"><span id="bk-bar" style="width:2%"></span></div></div>`);
  const msg = $("#bk-msg", m.el), bar = $("#bk-bar", m.el);
  try {
    const { default: JSZip } = await import("https://cdn.jsdelivr.net/npm/jszip@3.10.1/+esm");
    const zip = new JSZip();
    const day = localDay(new Date().toISOString());
    const docRows = state.docs.map((d) => [d.owner?.full_name, monthLabel(monthKeyOf(d.period_month)), d.category, d.title, d.latest_version, STATUSES[d.status], d.deleted_at ? "In trash" : "", d.admin_note]);
    zip.file("documents.csv", csvText(["Employee", "Month", "Folder", "Document", "Versions", "Status", "Trash", "Admin note"], docRows));
    zip.file("logbook.csv", csvText(...logbookCsv(state.logbook)));
    zip.file("directory.csv", csvText(["Name", "Kind", "Contact person", "Phone", "Email", "City", "Address", "TIN", "Notes"], state.contacts.map((c) => [c.name, c.kind, c.contact_person, c.phone, c.email, c.city, c.address, c.tin, c.notes])));
    zip.file("permits.csv", csvText(...permitsCsv()));
    zip.file("employees.csv", csvText(["Name", "Email or username", "Role", "Access", "First sign-in"], state.profiles.map((p) => [p.full_name, p.username || p.email, p.role, p.status, p.created_at])));
    zip.file("README.txt", `${COMPANY_NAME} portal backup, ${day}\r\n\r\nfiles/ holds every uploaded file, sorted by month and folder. Older versions end in "v1", "v2" and so on.\r\nThe .csv files open in Excel.\r\n`);
    let done = 0, failed = 0;
    for (const { d, v } of files) {
      const { data, error } = await sb.storage.from(BUCKET).download(v.storage_path);
      if (error || !data) failed++;
      else zip.file(`files/${monthKeyOf(d.period_month)} ${MONTH_NAMES[+monthKeyOf(d.period_month).slice(5) - 1] || ""}/${safe(d.category)}/${d.subfolder ? d.subfolder.split("/").map(safe).join("/") + "/" : ""}${safe(d.owner?.full_name)} - ${safe(d.title)} v${v.version}.${v.file_ext}`, data);
      done++;
      msg.textContent = `Adding files… ${done} of ${files.length}`;
      bar.style.width = `${Math.max(2, (done / Math.max(1, files.length)) * 90)}%`;
    }
    msg.textContent = "Creating the zip file…";
    const blob = await zip.generateAsync({ type: "blob" }, (meta) => { bar.style.width = `${90 + meta.percent / 10}%`; });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob); a.download = `${safe(COMPANY_NAME)} backup ${day}.zip`; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    localStorage.setItem(BACKUP_KEY, String(Date.now()));
    m.close();
    toast(failed ? `Backup downloaded, but ${failed} file${failed === 1 ? "" : "s"} could not be added` : "Backup downloaded", failed ? "error" : "success");
  } catch (e) {
    m.close(); toast(`Backup failed: ${e.message || e}`, "error");
  }
}

// ---------- Employees tab ----------
function renderEmployeesPanel() {
  const wrap = $("#emp-table");
  if (!wrap) return;
  const order = { pending: 0, active: 1, disabled: 2 };
  const people = [...state.profiles].sort((a, b) => order[a.status] - order[b.status] || (a.full_name || "").localeCompare(b.full_name || ""));
  if (!people.length) { wrap.innerHTML = `<div class="empty">No one has signed in yet.</div>`; return; }
  wrap.innerHTML = `<table class="data"><thead><tr><th>Person</th><th>Role</th><th>Access</th><th>Documents</th><th>First sign-in</th><th></th></tr></thead><tbody>
    ${people.map((p) => {
      const me = p.id === state.profile.id;
      const n = state.docs.filter((d) => d.owner_id === p.id && !d.deleted_at).length;
      const actions = me ? `<span class="small faint">This is you</span> <button class="btn sm ghost" data-emp="alerts" data-id="${p.id}">${icon("bell")} Alerts</button>` : [
        p.status === "pending" ? `<button class="btn sm primary" data-emp="approve" data-id="${p.id}">${icon("check")} Approve</button>` : "",
        p.status === "disabled" ? `<button class="btn sm" data-emp="approve" data-id="${p.id}">Re-enable</button>` : "",
        p.status !== "disabled" ? `<button class="btn sm" data-emp="disable" data-id="${p.id}">${p.status === "pending" ? "Deny" : "Disable"}</button>` : "",
        p.status === "active" ? `<button class="btn sm ghost" data-emp="${p.role === "admin" ? "demote" : "promote"}" data-id="${p.id}">${p.role === "admin" ? "Remove admin" : "Make admin"}</button>` : "",
        p.role !== "admin" && p.status === "active" ? `<button class="btn sm ${p.can_logbook ? "" : "ghost"}" data-emp="${p.can_logbook ? "lb-off" : "lb-on"}" data-id="${p.id}" title="${p.can_logbook ? "Remove access to the Agency logbook" : "Let this account see and add to the Agency logbook"}">${icon("book")} ${p.can_logbook ? "Remove logbook access" : "Give logbook access"}</button>` : "",
        p.status === "active" ? `<button class="btn sm ghost" data-emp="alerts" data-id="${p.id}">${icon("bell")} Alerts</button>` : "",
        p.username ? `<button class="btn sm ghost" data-emp="password" data-id="${p.id}">${icon("key")} Reset password</button>` : "",
      ].join(" ");
      return `<tr>
        <td><div class="person">${avatarHtml(p)}<div><div>${esc(p.full_name || "")}</div><div class="email">${esc(accountOf(p))}</div></div></div></td>
        <td>${badge(p.role, p.role === "admin" ? "Admin" : "Employee")}${p.role !== "admin" && p.can_logbook ? `<div class="small" style="margin-top:4px;color:var(--brand)">${icon("book")} Logbook access</div>` : ""}</td>
        <td>${badge(p.status, { pending: "Waiting for approval", active: "Active", disabled: "Disabled" }[p.status])}</td>
        <td>${n}</td>
        <td class="nowrap">${fmtDate(p.created_at, false)}</td>
        <td class="actions">${actions}</td></tr>`;
    }).join("")}</tbody></table>`;
}

async function onEmployeeAction(e) {
  const b = e.target.closest("[data-emp]");
  if (!b) return;
  const p = state.profiles.find((x) => x.id === b.dataset.id);
  const act = b.dataset.emp;
  const name = esc(p.full_name || p.username || p.email);
  if (act === "password") return openLoginForm(p);
  if (act === "alerts") return openAlertSettingsFor(p);
  let patch;
  if (act === "approve") patch = { status: "active" };
  else if (act === "disable") {
    if (p.status === "active" && !(await confirmDialog({ title: "Disable access?", body: `${name} will no longer be able to sign in or upload. Their files stay in the dashboard.`, confirmText: "Disable", danger: true }))) return;
    patch = { status: "disabled" };
  } else if (act === "promote") {
    if (!(await confirmDialog({ title: "Make administrator?", body: `${name} will be able to see, download and delete <b>every</b> employee's files and manage access.`, confirmText: "Make admin" }))) return;
    patch = { role: "admin" };
  } else if (act === "demote") patch = { role: "employee" };
  else if (act === "lb-on") {
    if (!(await confirmDialog({ title: "Give logbook access?", body: `${name} will be able to see <b>every</b> Agency logbook entry (sales, purchases, bids, invoices and amounts), and add, edit or delete entries.`, confirmText: "Give access" }))) return;
    patch = { can_logbook: true };
  } else if (act === "lb-off") patch = { can_logbook: false };
  b.disabled = true;
  const { error } = await sb.from("profiles").update(patch).eq("id", p.id);
  if (error) { b.disabled = false; return toast(error.message, "error"); }
  toast("Saved", "success");
  await loadData(); updateAdmin();
}

// ---------- Username logins ----------
function makePassword() {
  const words = ["mango", "river", "pencil", "tiger", "cloud", "basket", "orange", "rocket", "island", "garden", "silver", "window", "coconut", "jeepney", "harbor", "lantern"];
  const r = (n) => crypto.getRandomValues(new Uint32Array(1))[0] % n;
  return `${words[r(words.length)]}-${words[r(words.length)]}-${100 + r(900)}`;
}

async function callManageUsers(payload) {
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(MANAGE_USERS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${session?.access_token || ""}` },
    body: JSON.stringify(payload),
  }).catch(() => null);
  if (!res) throw new Error("Couldn't reach the server. Check your internet connection.");
  const out = await res.json().catch(() => ({}));
  if (res.status === 404) throw new Error("The account manager isn't set up on Supabase yet (README step 5c).");
  if (!res.ok || out.error) throw new Error(out.error || `Server error ${res.status}`);
  return out;
}

// Create a username login, or (with person) set a new password for one.
function openLoginForm(person = null) {
  const pw = makePassword();
  const m = openModal(`
    <div class="modal-head">${icon("key")}<h2>${person ? `New password for ${esc(person.full_name || person.username)}` : "Create a login"}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body"><form id="lg-form" class="stack" autocomplete="off">
      ${person ? `<p class="small muted" style="margin:0">Username: <b>${esc(person.username)}</b>. The old password stops working once you save.</p>` : `
      <label class="field"><span>Name shown in the portal</span><input class="input" name="full_name" maxlength="100" placeholder="e.g. Bookkeeper, Purchase Orders, Juan (Deliveries)" required></label>
      <label class="field"><span>Username</span><input class="input" name="username" maxlength="30" autocapitalize="none" autocorrect="off" spellcheck="false" placeholder="e.g. bookkeeper" required>
        <span class="small faint">Small letters and numbers, no spaces. You can use . _ or -</span></label>`}
      <label class="field"><span>Password</span><span class="pw-wrap"><input class="input" name="password" value="${esc(pw)}" minlength="8" maxlength="72" autocomplete="new-password" required><button type="button" class="pw-eye" id="lg-new" title="Make another password">${icon("refresh")}</button></span>
        <span class="small faint">At least 8 characters. We suggest an easy-to-type one; they can change it later.</span></label>
      ${person ? "" : `<label class="field"><span>Access</span><select class="select" name="role"><option value="employee">Employee (uploads their own files)</option><option value="logbook">Employee + Agency logbook (e.g. Bookkeeper)</option><option value="admin">Administrator (sees everything)</option></select></label>`}
      <div class="danger-text small" id="lg-err" hidden></div>
    </form></div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="lg-save">${person ? "Save new password" : "Create login"}</button></div>`, "medium");
  const f = $("#lg-form", m.el);
  if (!person) f.username.addEventListener("input", () => { f.username.value = f.username.value.toLowerCase().replace(/\s+/g, ""); });
  if (!person) f.full_name.addEventListener("input", () => { if (!f.username.dataset.touched) f.username.value = f.full_name.value.toLowerCase().replace(/[^a-z0-9]+/g, "").slice(0, 30); });
  if (!person) f.username.addEventListener("keydown", () => (f.username.dataset.touched = "1"));
  $("#lg-new", m.el).addEventListener("click", () => { f.password.value = makePassword(); });
  f.addEventListener("submit", (e) => { e.preventDefault(); $("#lg-save", m.el).click(); });
  $("#lg-save", m.el).addEventListener("click", async () => {
    const err = $("#lg-err", m.el), btn = $("#lg-save", m.el);
    err.hidden = true;
    const password = f.password.value;
    const username = person ? person.username : f.username.value.trim().toLowerCase();
    const problem = !person && !f.full_name.value.trim() ? "Type the name to show." : !USERNAME_RX.test(username) ? "Usernames are 3 to 30 small letters or numbers, with no spaces." : password.length < 8 ? "The password needs at least 8 characters." : "";
    if (problem) { err.textContent = problem; err.hidden = false; return; }
    btn.disabled = true; btn.textContent = "Saving…";
    try {
      if (person) await callManageUsers({ action: "set_password", user_id: person.id, password });
      else {
        const role = f.role.value;
        const out = await callManageUsers({ action: "create", username, full_name: f.full_name.value.trim(), password, role: role === "admin" ? "admin" : "employee" });
        if (role === "logbook" && out.id) {
          const { error } = await sb.from("profiles").update({ can_logbook: true }).eq("id", out.id);
          if (error) toast(`Login made, but logbook access wasn't saved: ${error.message}. Use "Give logbook access" in the list.`, "error");
        }
      }
    } catch (e2) {
      err.textContent = e2.message; err.hidden = false; btn.disabled = false; btn.textContent = person ? "Save new password" : "Create login";
      return;
    }
    m.close();
    showLoginDetails(username, password, !person);
    await loadData(); updateAdmin();
  });
}

function showLoginDetails(username, password, isNew) {
  const link = location.origin + location.pathname;
  const text = `${COMPANY_NAME} portal\n${link}\nUsername: ${username}\nPassword: ${password}`;
  const m = openModal(`
    <div class="modal-head">${icon("check")}<h2>${isNew ? "Login created" : "Password changed"}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body">
      <p style="margin-top:0">Give these details to the person who will use this login. You won't see the password again.</p>
      <div class="login-card"><div><span class="muted small">Website</span><b>${esc(link)}</b></div><div><span class="muted small">Username</span><b>${esc(username)}</b></div><div><span class="muted small">Password</span><b>${esc(password)}</b></div></div>
    </div>
    <div class="modal-foot"><button class="btn" id="lg-copy">${icon("copy")} Copy</button><button class="btn primary" data-close>Done</button></div>`, "medium");
  $("#lg-copy", m.el).addEventListener("click", async () => {
    try { await navigator.clipboard.writeText(text); toast("Copied. Paste it in Messenger or Viber.", "success"); } catch { toast("Couldn't copy. Write the details down instead.", "error"); }
  });
}

// My account: name, how you sign in, and (for username logins) change password.
function openAccountDialog() {
  const p = state.profile;
  const m = openModal(`
    <div class="modal-head">${icon("users")}<h2>My account</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body stack">
      <div class="person">${avatarHtml(p)}<div><div><b>${esc(p.full_name || "")}</b></div><div class="email">${esc(accountOf(p))} · ${p.role === "admin" ? "Administrator" : "Employee"}</div></div></div>
      ${p.username ? `<form id="ac-form" class="stack" autocomplete="on">
        <input type="text" name="username" value="${esc(p.username)}" autocomplete="username" hidden>
        <div class="section-mini">Change my password</div>
        <label class="field"><span>New password</span><span class="pw-wrap"><input class="input" name="password" type="password" minlength="8" maxlength="72" autocomplete="new-password" required><button type="button" class="pw-eye" id="ac-eye" aria-label="Show password">${icon("eye")}</button></span></label>
        <label class="field"><span>Type it again</span><input class="input" name="password2" type="password" autocomplete="new-password" required></label>
        <div class="danger-text small" id="ac-err" hidden></div>
      </form>` : `<p class="small muted" style="margin:0">You sign in with Google, so your password is your Google password. Change it in your Google account.</p>`}
      <div class="section-mini">How the portal looks</div>
      <button class="btn" id="ac-layout" type="button" style="justify-self:start">${icon("layout")} Layout: table or boxes</button>
    </div>
    <div class="modal-foot"><button class="btn" data-close>Close</button>${p.username ? `<button class="btn primary" id="ac-save">Save new password</button>` : ""}</div>`, "medium");
  $("#ac-layout", m.el).addEventListener("click", () => { m.close(); openLayoutDialog(); });
  if (!p.username) return;
  const f = $("#ac-form", m.el);
  $("#ac-eye", m.el).addEventListener("click", () => { const t = f.password.type === "password" ? "text" : "password"; f.password.type = t; f.password2.type = t; });
  f.addEventListener("submit", (e) => { e.preventDefault(); $("#ac-save", m.el).click(); });
  $("#ac-save", m.el).addEventListener("click", async () => {
    const err = $("#ac-err", m.el), btn = $("#ac-save", m.el);
    err.hidden = true;
    const problem = f.password.value.length < 8 ? "Use at least 8 characters." : f.password.value !== f.password2.value ? "The two passwords don't match." : "";
    if (problem) { err.textContent = problem; err.hidden = false; return; }
    btn.disabled = true;
    const { error } = await sb.auth.updateUser({ password: f.password.value });
    if (error) { err.textContent = /different from the old/i.test(error.message) ? "That's your current password. Choose a new one." : error.message; err.hidden = false; btn.disabled = false; return; }
    m.close(); toast("Password changed", "success");
  });
}

// ---------- Trash tab ----------
function renderTrashPanel() {
  const wrap = $("#trash-table");
  if (!wrap) return;
  const rows = state.docs.filter((d) => d.deleted_at).sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));
  if (!rows.length) { wrap.innerHTML = `<div class="empty">${icon("trash")}<div>The trash is empty.</div></div>`; return; }
  pruneSelection("trash", rows.map((d) => d.id));
  wrap.innerHTML = `${bulkBarHtml("trash")}<table class="data selectable"><thead><tr>${selHead("trash", rows.map((d) => d.id))}<th>Employee</th><th>Document</th><th>Versions</th><th>Deleted</th><th></th></tr></thead><tbody>
    ${rows.map((d) => `<tr class="${selection.trash.has(d.id) ? "selected" : ""}">
      ${selCell("trash", d.id)}
      <td><div class="person">${avatarHtml(d.owner)}<div><div>${esc(d.owner?.full_name || "")}</div><div class="email">${esc(accountOf(d.owner))}</div></div></div></td>
      <td><div class="doc-cell">${fileIcon(d.latest?.file_ext)}<div><div class="title" title="${esc(d.title)}">${esc(d.title)}</div><div class="file">${esc(d.latest?.original_filename || "")}</div></div></div></td>
      <td>${d.versions.length}</td>
      <td class="nowrap">${fmtDate(d.deleted_at)}</td>
      <td class="actions">
        <button class="icon-btn" data-tr="download" data-doc="${d.id}" title="Download latest" ${d.latest ? "" : "disabled"}>${icon("download")}</button>
        <button class="btn sm" data-tr="restore" data-doc="${d.id}">${icon("restore")} Restore</button>
        <button class="btn sm danger" data-tr="purge" data-doc="${d.id}">Delete forever</button>
      </td></tr>`).join("")}</tbody></table>`;
}

async function onTrashAction(e) {
  const b = e.target.closest("[data-tr]");
  if (!b) return;
  const doc = state.docs.find((d) => d.id === b.dataset.doc);
  if (b.dataset.tr === "download") return downloadVersion(doc.latest);
  if (b.dataset.tr === "restore") {
    const { error } = await sb.from("documents").update({ deleted_at: null }).eq("id", doc.id);
    if (error) return toast(error.message, "error");
    toast("Restored", "success");
  } else {
    const ok = await confirmDialog({
      title: "Delete forever?",
      body: `This permanently deletes “<b>${esc(doc.title)}</b>” and all ${doc.versions.length} of its stored file versions. This cannot be undone.`,
      confirmText: "Delete forever",
      danger: true,
      requireCheck: "I understand these files can't be recovered",
    });
    if (!ok) return;
    const paths = doc.versions.map((v) => v.storage_path);
    if (paths.length) {
      const { error: sErr } = await sb.storage.from(BUCKET).remove(paths);
      if (sErr) return toast(`Could not delete files: ${sErr.message}`, "error");
    }
    const { error } = await sb.from("documents").delete().eq("id", doc.id);
    if (error) return toast(error.message, "error");
    toast("Deleted permanently", "success");
  }
  await loadData(); updateAdmin();
}

boot().catch((e) => {
  console.error(e);
  appEl.innerHTML = `<div class="center-screen"><div class="card auth-card"><h1>Couldn't start</h1><p>${esc(e.message || e)}</p></div></div>`;
});
