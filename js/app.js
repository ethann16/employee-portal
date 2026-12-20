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
document.title = COMPANY_NAME;

const configured = !SUPABASE_URL.includes("YOUR-PROJECT") && !SUPABASE_ANON_KEY.startsWith("YOUR-");
const sb = configured ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

const state = {
  session: null,
  profile: null,
  docs: [],
  profiles: [],
  logbook: [],
  view: null,
  tab: "months",
  empTab: "files",
  myMonth: "",
  monthNav: { year: new Date().getFullYear(), month: null, category: null },
  lbFilters: { month: "", type: "", status: "", person: "", q: "" },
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
  return fmtDate(iso, false);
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
  upload: '<path d="M12 16V4m0 0-4 4m4-4 4 4"/><path d="M4 16v3a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-3"/>',
  download: '<path d="M12 4v12m0 0-4-4m4 4 4-4"/><path d="M4 18v1a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-1"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  external: '<path d="M14 4h6v6"/><path d="M20 4 10 14"/><path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  trash: '<path d="M4 7h16"/><path d="M10 11v6m4-6v6"/><path d="M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12"/><path d="M9 7V4h6v3"/>',
  restore: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  file: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/>',
  logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4"/><path d="M10 17l5-5-5-5"/><path d="M15 12H3"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M16 4.5a3.5 3.5 0 0 1 0 7"/><path d="M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  ban: '<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  sheet: '<rect x="4" y="3" width="16" height="18" rx="2"/><path d="M4 9h16M4 15h16M10 3v18"/>',
  csv: '<path d="M14 3H6a1 1 0 0 0-1 1v16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V8z"/><path d="M14 3v5h5"/><path d="M9 13h6M9 17h6"/>',
  refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7L20 8"/><path d="M20 3v5h-5"/>',
  folder: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  book: '<path d="M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z"/><path d="M5 17a3 3 0 0 1 3-3h11"/><path d="M9 8h6"/>',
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
  state.profiles = [];
  state.queue = [];
  state.view = null;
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
  const [docsRes, profRes, lbRes] = await Promise.all([
    docsQ,
    isAdmin ? sb.from("profiles").select("*").order("full_name") : Promise.resolve({ data: [state.profile] }),
    sb.from("logbook_entries").select("*").order("entry_date", { ascending: false }).limit(5000),
  ]);
  if (lbRes.error) console.error(lbRes.error); else state.logbook = lbRes.data || [];
  if (docsRes.error) { console.error(docsRes.error); toast(`Could not load files: ${docsRes.error.message}`, "error"); return; }
  state.docs = (docsRes.data || []).map((d) => {
    const versions = (d.versions || []).sort((a, b) => b.version - a.version);
    return { ...d, versions, latest: versions[0] || null };
  });
  if (profRes.data) state.profiles = profRes.data;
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
      ${isAdmin ? `<div class="preview-note">Submitted by ${esc(doc.owner?.full_name || "")} (${esc(doc.owner?.email || "")}). Every upload is kept; older versions are never overwritten.</div>` : `<div class="preview-note">Every upload is kept. Older versions are never overwritten.</div>`}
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
    <div class="brand"><div class="brand-logo">${icon("sheet")}</div>${esc(COMPANY_NAME)}</div>
    <div class="spacer"></div>
    ${liveHtml()}
    <div class="user-chip">${avatarHtml(p)}<div class="user-meta"><div class="name">${esc(p.full_name || p.email)}</div><div class="role">${p.role === "admin" ? "Administrator" : "Employee"}</div></div></div>
    <button class="btn ghost sm" id="signout" title="Sign out">${icon("logout")}<span class="hide-sm">Sign out</span></button>
  </header>`;
}
function bindTopbar() { $("#signout").addEventListener("click", signOut); }

function refreshView() {
  if (state.view === "admin") updateAdmin();
  else if (state.view === "employee") updateEmployee();
}

// ---------------------------------------------------------------------
// Screens: not configured, sign in, pending/disabled
// ---------------------------------------------------------------------
function renderNotConfigured() {
  appEl.innerHTML = `<div class="center-screen"><div class="card auth-card">
    <div class="brand-logo">${icon("sheet")}</div><h1>Almost there</h1>
    <div class="notice" style="margin-top:18px">This site isn't connected to Supabase yet. Open <code>js/config.js</code> and paste your Supabase <b>Project URL</b> and <b>anon / publishable key</b>, then reload. See <b>README.md</b>, step 4.</div>
  </div></div>`;
}

function renderSignIn() {
  state.view = "signin";
  appEl.innerHTML = `<div class="center-screen"><div class="card auth-card">
    <div class="brand-logo">${icon("sheet")}</div>
    <h1>${esc(COMPANY_NAME)}</h1>
    <p>Upload your spreadsheets and documents securely. Sign in with your Google account to continue.</p>
    <button class="btn google-btn" id="google">${GOOGLE_G} Continue with Google</button>
    <div class="auth-foot">New here? After your first sign-in, an administrator will approve your account.</div>
  </div></div>`;
  $("#google").addEventListener("click", signIn);
}

function renderStatusScreen(status) {
  state.view = "status";
  const p = state.profile;
  const content = {
    pending: { ic: "clock", title: "Waiting for approval", text: `You're signed in as <b>${esc(p?.email)}</b>. An administrator needs to approve your account before you can upload files. This page will update automatically once you're approved.` },
    disabled: { ic: "ban", title: "Access disabled", text: `The account <b>${esc(p?.email)}</b> no longer has access to this portal. Contact your administrator if you think this is a mistake.` },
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
const LB_TYPES = ["Collection", "Procurement", "Bid", "Delivery", "Other"];
const LB_STATUSES = ["Open", "Pending", "Completed", "Cancelled"];
const thisMonthKey = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`; };
const monthKeyOf = (dateStr) => (dateStr || "").slice(0, 7);
const monthLabel = (key) => { if (!key) return ""; const [y, m] = key.split("-"); return `${MONTH_NAMES[+m - 1]} ${y}`; };
const monthShort = (key) => { if (!key) return ""; const [y, m] = key.split("-"); return `${MONTH_NAMES[+m - 1].slice(0, 3)} ${y}`; };
const money = (n) => (n == null || n === "" ? "" : new Intl.NumberFormat(undefined, { style: "currency", currency: CURRENCY }).format(+n));
const allCategories = () => [...new Set([...CATEGORIES, ...state.docs.map((d) => d.category).filter(Boolean)])];
const catChip = (c) => `<span class="cat-chip cat-${Math.max(0, allCategories().indexOf(c)) % 8}">${esc(c || "Other")}</span>`;
const categoryOptions = (selected) => allCategories().map((c) => `<option value="${esc(c)}" ${c === selected ? "selected" : ""}>${esc(c)}</option>`).join("");
const fmtDay = (d) => (d ? new Date(d + "T00:00:00").toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }) : "");

// Shared document table (used by the Months view, All files and the employee page).
function docTableHtml(rows, { admin = true, showMonth = true, showCategory = true, group = false } = {}) {
  let lastOwner = null;
  const cols = 4 + (admin ? 2 : 1) + (showMonth ? 1 : 0) + (showCategory ? 1 : 0);
  const body = rows.map((d) => {
    let groupRow = "";
    if (group && admin && d.owner_id !== lastOwner) {
      lastOwner = d.owner_id;
      const n = rows.filter((r) => r.owner_id === d.owner_id).length;
      groupRow = `<tr class="group"><td colspan="${cols}">${esc(d.owner?.full_name || d.owner?.email || "Unknown")} <span class="faint small" style="font-weight:500">· ${n} document${n === 1 ? "" : "s"}</span></td></tr>`;
    }
    const v = d.latest;
    return `${groupRow}<tr class="${state.flash.has(d.id) ? "flash" : ""}">
      ${admin ? `<td><div class="person">${avatarHtml(d.owner)}<div><div>${esc(d.owner?.full_name || "")}</div><div class="email">${esc(d.owner?.email || "")}</div></div></div></td>` : ""}
      <td><div class="doc-cell">${fileIcon(v?.file_ext)}<div><div class="title">${esc(d.title)}</div><div class="file">${esc(v?.original_filename || "Upload incomplete")}${v ? ` · ${fmtSize(v.size_bytes)}` : ""}</div>${v?.note ? `<div class="small muted" style="margin-top:2px">“${esc(v.note)}”</div>` : ""}${!admin && d.admin_note ? `<div class="small" style="margin-top:2px;color:var(--amber)">Admin: ${esc(d.admin_note)}</div>` : ""}</div></div></td>
      ${showMonth ? `<td class="nowrap">${esc(monthShort(monthKeyOf(d.period_month)))}</td>` : ""}
      ${showCategory ? `<td>${catChip(d.category)}</td>` : ""}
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
        <button class="icon-btn" data-act="move" data-doc="${d.id}" title="Change month or folder">${icon("folder")}</button>
        ${admin ? `<button class="icon-btn danger" data-act="trash" data-doc="${d.id}" title="Move to trash">${icon("trash")}</button>` : `<button class="btn sm" data-act="new-version" data-doc="${d.id}">${icon("upload")} New version</button>`}
      </td></tr>`;
  }).join("");
  const th = (key, label) => `<th class="sortable" data-sort="${key}">${label}${state.sort.key === key ? `<span class="arrow">${state.sort.dir > 0 ? "▲" : "▼"}</span>` : ""}</th>`;
  return `<table class="data"><thead><tr>
    ${admin ? th("employee", "Employee") : ""}${th("title", "Document")}${showMonth ? th("month", "Month") : ""}${showCategory ? th("category", "Folder") : ""}${th("version", "Version")}${th("uploaded", "Uploaded")}${th("status", "Status")}<th></th>
  </tr></thead><tbody>${body}</tbody></table>`;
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

function openMoveDialog(doc) {
  const m = openModal(`
    <div class="modal-head">${icon("folder")}<h2>Change month or folder</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <div class="modal-body"><p class="muted" style="margin-top:0">“${esc(doc.title)}”</p>
      <div class="form-grid">
        <label class="field">Month<input type="month" class="input" id="mv-month" value="${esc(monthKeyOf(doc.period_month))}" required></label>
        <label class="field">Folder<select class="select" id="mv-cat">${categoryOptions(doc.category)}</select></label>
      </div></div>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="mv-ok">Save</button></div>`);
  $("#mv-ok", m.el).addEventListener("click", async () => {
    const month = $("#mv-month", m.el).value;
    if (!month) return toast("Pick a month", "error");
    const { error } = await sb.from("documents").update({ period_month: `${month}-01`, category: $("#mv-cat", m.el).value }).eq("id", doc.id);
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
  appEl.innerHTML = `${topbar()}
  <main class="page">
    <div class="page-head"><div><h1>Hi, ${esc((state.profile.full_name || "").split(" ")[0] || "there")}</h1><p>Upload your files for the month, or record entries in the agency logbook.</p></div></div>
    <nav class="tabs" id="emp-tabs"></nav>
    <div id="emp-body"></div>
    <input type="file" id="picker-version" hidden accept="${ALLOWED_EXT.map((e) => "." + e).join(",")}">
  </main>`;
  bindTopbar();
  $("#emp-tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (b && b.dataset.tab !== state.empTab) { state.empTab = b.dataset.tab; renderEmployeeTab(); }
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
  const tab = (k, l, n) => `<button class="tab ${state.empTab === k ? "active" : ""}" data-tab="${k}">${l} <span class="count">${n}</span></button>`;
  $("#emp-tabs").innerHTML = tab("files", "My files", state.docs.length) + tab("logbook", "Agency logbook", state.logbook.length);
}

function renderEmployeeTab() {
  renderEmployeeTabs();
  const body = $("#emp-body");
  if (state.empTab === "logbook") return renderLogbookPanel(body);
  body.innerHTML = `<div class="stack">
    <section class="card">
      <div class="card-head"><h2>Upload files</h2><span class="small muted">Excel (.xlsx, .xls, .xlsm), CSV, PDF, Word, TXT, PNG, JPG · up to 50 MB each</span></div>
      <div class="card-body">
        <div class="dropzone" id="drop" tabindex="0" role="button" aria-label="Choose files to upload">
          <div class="big-icon">${icon("upload")}</div>
          <h3>Drag files here, or click to choose</h3>
          <p>Then choose the month and folder for each file before sending.</p>
        </div>
        <input type="file" id="picker" multiple hidden accept="${ALLOWED_EXT.map((e) => "." + e).join(",")}">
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
  $("#my-month").addEventListener("change", (e) => { state.myMonth = e.target.value; updateEmployeeFiles(); });
  $("#my-all").addEventListener("click", () => { state.myMonth = ""; $("#my-month").value = ""; updateEmployeeFiles(); });
  $("#my-table").addEventListener("click", onDocAction);
  updateEmployeeFiles();
  renderQueue();
}

function updateEmployee() {
  if (!$("#emp-tabs")) return;
  renderEmployeeTabs();
  if (state.empTab === "logbook") updateLogbook(); else updateEmployeeFiles();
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
      const match = state.docs.find((d) => d.title.toLowerCase() === baseName(f.name).toLowerCase() && monthKeyOf(d.period_month) === month);
      if (match) target = match.id;
    }
    state.queue.push({ id: uuid(), file: f, ext, target: target || "new", title: baseName(f.name).slice(0, 200), month, category: state.lastCategory || CATEGORIES[0], note: "", status: error ? "error" : "ready", error });
  }
  renderQueue();
}

function renderQueue() {
  const q = $("#queue");
  if (!q) return;
  if (!state.queue.length) { q.innerHTML = ""; return; }
  const docOptions = [...state.docs].sort((a, b) => (b.period_month || "").localeCompare(a.period_month || ""))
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
    if (sel) sel.value = state.docs.some((d) => d.id === it.target) ? it.target : "new";
    row.querySelectorAll("[data-q-field]").forEach((inp) => {
      const handler = () => {
        it[inp.dataset.qField] = inp.value;
        if (inp.dataset.qField === "target") row.querySelector("[data-new-only]").hidden = inp.value !== "new";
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
      if (docId === "new" || !state.docs.some((d) => d.id === docId)) {
        const title = (it.title || baseName(it.file.name)).trim().slice(0, 200) || it.file.name;
        const { data, error } = await sb.from("documents").insert({ owner_id: uid, title, period_month: `${it.month}-01`, category: it.category || "Other" }).select().single();
        if (error) throw error;
        docId = data.id;
        state.lastMonth = it.month;
        state.lastCategory = it.category;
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
  updateEmployee();
  setTimeout(() => { state.queue = state.queue.filter((x) => x.status !== "done"); renderQueue(); }, 2500);
}

function updateEmployeeFiles() {
  const t = $("#my-table");
  if (!t) return;
  let docs = [...state.docs];
  if (state.myMonth) docs = docs.filter((d) => monthKeyOf(d.period_month) === state.myMonth);
  docs = sortDocs(docs);
  $("#my-count").textContent = `${docs.length} document${docs.length === 1 ? "" : "s"}${state.myMonth ? ` in ${monthLabel(state.myMonth)}` : ""}`;
  if (!docs.length) {
    t.innerHTML = `<div class="empty">${icon("file")}<div>${state.docs.length ? "Nothing uploaded for this month yet." : "You haven't uploaded anything yet."}</div></div>`;
  } else {
    t.innerHTML = docTableHtml(docs, { admin: false });
    bindSortHeaders(t, updateEmployeeFiles);
  }
  if (!state.queue.some((x) => x.status === "uploading")) renderQueue();
}

// ---------------------------------------------------------------------
// Admin dashboard
// ---------------------------------------------------------------------
function renderAdmin() {
  state.view = "admin";
  appEl.innerHTML = `${topbar()}
  <main class="page">
    <div class="page-head"><div><h1>Administrator dashboard</h1><p>Every employee submission in one place, organized by month. New uploads appear automatically.</p></div></div>
    <div class="stats" id="stats"></div>
    <nav class="tabs" id="tabs"></nav>
    <div id="tab-body"></div>
  </main>`;
  bindTopbar();
  $("#tabs").addEventListener("click", (e) => {
    const b = e.target.closest("[data-tab]");
    if (b && b.dataset.tab !== state.tab) { state.tab = b.dataset.tab; renderAdminTab(); }
  });
  renderAdminTab();
}

function updateAdmin() {
  renderStats();
  renderTabs();
  if (state.tab === "months") updateMonths();
  else if (state.tab === "all") { renderEmployeeFilterOptions(); renderSubmissionsTable(); }
  else if (state.tab === "logbook") updateLogbook();
  else if (state.tab === "employees") renderEmployeesPanel();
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
  $("#stats").innerHTML = `
    <div class="card stat"><div class="label">Documents in ${MONTH_NAMES[new Date().getMonth()]}</div><div class="value">${thisMonth}</div><div class="sub">${active.length} documents in total</div></div>
    <div class="card stat"><div class="label">Uploads today</div><div class="value">${uploadsToday}</div><div class="sub">${new Date().toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })}</div></div>
    <div class="card stat"><div class="label">Logbook entries in ${MONTH_NAMES[new Date().getMonth()]}</div><div class="value">${state.logbook.filter((e) => monthKeyOf(e.period_month) === mk).length}</div><div class="sub">${pending ? `${pending} ${pending === 1 ? "person" : "people"} waiting for approval` : "No one waiting for approval"}</div></div>
    <div class="card stat"><div class="label">Storage used (free plan)</div><div class="value">${fmtSize(used)}</div><div class="sub">${pct.toFixed(1)}% of 1 GB</div>
      <div class="meter ${pct > 90 ? "full" : pct > 70 ? "warn" : ""}"><span style="width:${Math.max(pct, 0.5)}%"></span></div></div>`;
}

function renderTabs() {
  const pending = state.profiles.filter((p) => p.status === "pending").length;
  const trash = state.docs.filter((d) => d.deleted_at).length;
  const active = state.docs.filter((d) => !d.deleted_at).length;
  const tab = (key, label, count, alert = false) => `<button class="tab ${state.tab === key ? "active" : ""}" data-tab="${key}">${label}${count === null ? "" : ` <span class="count ${alert ? "alert" : ""}">${count}</span>`}</button>`;
  $("#tabs").innerHTML = tab("months", "Months", null) + tab("all", "All files", active) + tab("logbook", "Agency logbook", state.logbook.length)
    + tab("employees", "Employees", state.profiles.length, pending > 0) + tab("trash", "Trash", trash);
}

function renderAdminTab() {
  renderStats();
  renderTabs();
  const body = $("#tab-body");
  if (state.tab === "months") return renderMonthsPanel(body);
  if (state.tab === "logbook") return renderLogbookPanel(body);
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
    body.innerHTML = `<section class="card"><div class="card-head"><h2>Employees</h2><span class="small muted">Anyone who signs in with Google appears here. Approve the people who should have access.</span></div><div class="table-wrap" id="emp-table"></div></section>`;
    $("#emp-table").addEventListener("click", onEmployeeAction);
    renderEmployeesPanel();
  } else {
    body.innerHTML = `<section class="card"><div class="card-head"><h2>Trash</h2><span class="small muted">Deleted documents stay here (with all versions) until you restore them or delete them forever.</span></div><div class="table-wrap" id="trash-table"></div></section>`;
    $("#trash-table").addEventListener("click", onTrashAction);
    renderTrashPanel();
  }
}

// ---------- Months view ----------
function renderMonthsPanel(body) {
  body.innerHTML = `<section class="card" id="months-card"><div class="card-head" id="m-head"></div><div id="m-body"></div></section>`;
  const card = $("#months-card");
  card.addEventListener("click", async (e) => {
    const t = e.target.closest("[data-year-step],[data-month],[data-cat],[data-crumb],[data-goto-logbook],[data-m-export]");
    if (t) {
      const nav = state.monthNav;
      if (t.dataset.yearStep) { nav.year += +t.dataset.yearStep; nav.month = null; nav.category = null; }
      else if (t.dataset.month) { nav.month = +t.dataset.month; nav.category = null; }
      else if (t.dataset.cat !== undefined) nav.category = t.dataset.cat;
      else if (t.dataset.crumb === "year") { nav.month = null; nav.category = null; }
      else if (t.dataset.crumb === "month") nav.category = null;
      else if (t.dataset.gotoLogbook) { state.lbFilters.month = t.dataset.gotoLogbook; state.tab = "logbook"; return renderAdminTab(); }
      else if (t.dataset.mExport !== undefined) return exportDocsCsv(monthRows(), "month-files");
      return updateMonths();
    }
    onDocAction(e);
  });
  card.addEventListener("change", onStatusChange);
  updateMonths();
}

function monthRows() {
  const { year, month, category } = state.monthNav;
  const key = `${year}-${String(month).padStart(2, "0")}`;
  return state.docs.filter((d) => !d.deleted_at && monthKeyOf(d.period_month) === key && (category == null || d.category === category));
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
      ${nav.category != null ? `<span class="sep">/</span><span class="crumb current">${esc(nav.category)}</span>` : ""}
    </div>
    ${nav.month ? `<div style="display:flex;gap:8px"><button class="btn sm" data-goto-logbook="${key}">${icon("book")} Logbook for ${MONTH_NAMES[nav.month - 1]}</button><button class="btn sm" data-m-export>${icon("csv")} Export list</button></div>` : `<span class="small muted">Click a month to open its folders</span>`}`;

  if (!nav.month) {
    const nowKey = thisMonthKey();
    body.innerHTML = `<div class="month-grid">${MONTH_NAMES.map((name, i) => {
      const k = `${nav.year}-${String(i + 1).padStart(2, "0")}`;
      const md = docs.filter((d) => monthKeyOf(d.period_month) === k);
      const lb = state.logbook.filter((e) => monthKeyOf(e.period_month) === k).length;
      const cats = allCategories().map((c) => [c, md.filter((d) => d.category === c).length]).filter(([, n]) => n);
      const people = new Set(md.map((d) => d.owner_id)).size;
      return `<button class="month-card ${k === nowKey ? "now" : ""} ${md.length || lb ? "" : "empty-month"}" data-month="${i + 1}">
        <div class="month-name">${name}</div>
        <div class="month-count"><b>${md.length}</b> file${md.length === 1 ? "" : "s"}${people ? ` · ${people} ${people === 1 ? "person" : "people"}` : ""}${lb ? ` · ${lb} logbook` : ""}</div>
        <div class="month-cats">${cats.slice(0, 4).map(([c, n]) => `<span class="cat-chip cat-${allCategories().indexOf(c) % 8}">${esc(c)} ${n}</span>`).join("")}${cats.length > 4 ? `<span class="small faint">+${cats.length - 4}</span>` : ""}</div>
      </button>`;
    }).join("")}</div>`;
    return;
  }

  const md = docs.filter((d) => monthKeyOf(d.period_month) === key);
  if (nav.category == null) {
    const lb = state.logbook.filter((e) => monthKeyOf(e.period_month) === key);
    body.innerHTML = `<div class="cat-grid">${allCategories().map((c, i) => {
      const cd = md.filter((d) => d.category === c);
      const latest = cd.map((d) => d.latest?.uploaded_at).filter(Boolean).sort().pop();
      return `<button class="cat-card cat-${i % 8}" data-cat="${esc(c)}">
        <div class="cat-icon">${icon("folder")}</div>
        <div><div class="cat-name">${esc(c)}</div><div class="small muted">${cd.length} file${cd.length === 1 ? "" : "s"}${latest ? ` · last ${relTime(latest)}` : ""}</div></div>
      </button>`;
    }).join("")}
      <button class="cat-card logbook-card" data-goto-logbook="${key}">
        <div class="cat-icon">${icon("book")}</div>
        <div><div class="cat-name">Agency logbook</div><div class="small muted">${lb.length} entr${lb.length === 1 ? "y" : "ies"}${lb.length ? ` · ${money(lb.filter((e) => e.entry_type === "Collection").reduce((s, e) => s + (+e.amount || 0), 0))} collected` : ""}</div></div>
      </button></div>
      <div class="section-label">All files in ${MONTH_NAMES[nav.month - 1]} ${nav.year}</div>
      <div class="table-wrap" id="m-table"></div>`;
  } else {
    body.innerHTML = `<div class="table-wrap" id="m-table"></div>`;
  }
  const rows = sortDocs(monthRows());
  const wrap = $("#m-table");
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">${icon("folder")}<div>No files ${nav.category != null ? `in ${esc(nav.category)} ` : ""}for ${MONTH_NAMES[nav.month - 1]} ${nav.year} yet.</div></div>`;
  } else {
    wrap.innerHTML = docTableHtml(rows, { showMonth: false, showCategory: nav.category == null });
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
  if (q) rows = rows.filter((d) => [d.title, d.category, d.owner?.full_name, d.owner?.email, ...d.versions.map((v) => v.original_filename)].some((s) => (s || "").toLowerCase().includes(q)));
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

function downloadCsv(header, rows, name) {
  const cell = (v) => {
    const s = String(v ?? "");
    return `"${(/^[=+\-@]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? "'" + s : s).replace(/"/g, '""')}"`;
  };
  const lines = [header.map(cell).join(","), ...rows.map((r) => r.map(cell).join(","))];
  const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv" });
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
function renderLogbookPanel(body) {
  const admin = state.profile.role === "admin";
  const f = state.lbFilters;
  body.innerHTML = `<div class="stats" id="lb-stats"></div>
    <section class="card" id="lb-card">
      <div class="filters">
        <label class="field">Month<input type="month" class="input" id="lb-month" value="${esc(f.month)}"></label>
        <label class="field">Type<select class="select" id="lb-type"><option value="">All types</option>${LB_TYPES.map((t) => `<option ${t === f.type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="field">Status<select class="select" id="lb-status"><option value="">Any status</option>${LB_STATUSES.map((t) => `<option ${t === f.status ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        ${admin ? `<label class="field">Encoded by<select class="select" id="lb-person"></select></label>` : ""}
        <label class="field grow">Search<input class="input search" id="lb-q" placeholder="Agency, school, city, number, reference" value="${esc(f.q)}"></label>
        <div style="display:flex;gap:8px">
          <button class="btn" id="lb-all">All months</button>
          <button class="btn" id="lb-export">${icon("csv")} Export</button>
          <button class="btn primary" id="lb-add">${icon("plus")} New entry</button>
        </div>
      </div>
      <div class="table-wrap" id="lb-table"></div>
      <div class="preview-note" id="lb-foot" style="border-top:1px solid var(--border);border-bottom:none"></div>
    </section>`;
  const bind = (id, key, ev = "change") => $(id).addEventListener(ev, (e) => { f[key] = e.target.value; updateLogbook(); });
  bind("#lb-month", "month"); bind("#lb-type", "type"); bind("#lb-status", "status"); bind("#lb-q", "q", "input");
  if (admin) bind("#lb-person", "person");
  $("#lb-all").addEventListener("click", () => { f.month = ""; $("#lb-month").value = ""; updateLogbook(); });
  $("#lb-add").addEventListener("click", () => openLogbookForm());
  $("#lb-export").addEventListener("click", exportLogbookCsv);
  $("#lb-table").addEventListener("click", onLogbookAction);
  updateLogbook();
}

function filteredLogbook() {
  const f = state.lbFilters;
  const q = f.q.trim().toLowerCase();
  let rows = [...state.logbook];
  if (f.month) rows = rows.filter((e) => monthKeyOf(e.period_month) === f.month);
  if (f.type) rows = rows.filter((e) => e.entry_type === f.type);
  if (f.status) rows = rows.filter((e) => e.status === f.status);
  if (f.person) rows = rows.filter((e) => e.created_by === f.person);
  if (q) rows = rows.filter((e) => [e.agency, e.school, e.city, e.contact_number, e.reference_no, e.description, e.notes, e.created_by_name].some((s) => (s || "").toLowerCase().includes(q)));
  return rows.sort((a, b) => (b.entry_date || "").localeCompare(a.entry_date || "") || (b.created_at || "").localeCompare(a.created_at || ""));
}

function updateLogbook() {
  const wrap = $("#lb-table");
  if (!wrap) return;
  const admin = state.profile.role === "admin";
  const personSel = $("#lb-person");
  if (personSel) {
    const people = state.profiles.filter((p) => state.logbook.some((e) => e.created_by === p.id));
    personSel.innerHTML = `<option value="">Everyone</option>${people.map((p) => `<option value="${p.id}">${esc(p.full_name || p.email)}</option>`).join("")}`;
    personSel.value = state.lbFilters.person;
  }
  const rows = filteredLogbook();
  const sum = (type, field) => rows.filter((e) => e.entry_type === type).reduce((s, e) => s + (+e[field] || 0), 0);
  const bids = rows.filter((e) => e.entry_type === "Bid");
  const period = state.lbFilters.month ? monthLabel(state.lbFilters.month) : "All months";
  $("#lb-stats").innerHTML = `
    <div class="card stat"><div class="label">Collections · ${esc(period)}</div><div class="value">${money(sum("Collection", "amount")) || money(0)}</div><div class="sub">${rows.filter((e) => e.entry_type === "Collection").length} entries</div></div>
    <div class="card stat"><div class="label">Procurements · ${esc(period)}</div><div class="value">${money(sum("Procurement", "amount")) || money(0)}</div><div class="sub">${rows.filter((e) => e.entry_type === "Procurement").length} entries</div></div>
    <div class="card stat"><div class="label">Bids · ${esc(period)}</div><div class="value">${bids.length}</div><div class="sub">Total bid prices ${money(sum("Bid", "bid_price")) || money(0)}</div></div>
    <div class="card stat"><div class="label">Schools · Cities</div><div class="value">${new Set(rows.map((e) => e.school.trim().toLowerCase()).filter(Boolean)).size} · ${new Set(rows.map((e) => e.city.trim().toLowerCase()).filter(Boolean)).size}</div><div class="sub">${rows.length} entries shown</div></div>`;
  $("#lb-foot").textContent = `${rows.length} of ${state.logbook.length} entries`;
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty">${icon("book")}<div>${state.logbook.length ? "No entries match these filters." : "No logbook entries yet. Click “New entry” to add the first one."}</div></div>`;
    return;
  }
  wrap.innerHTML = `<table class="data logbook"><thead><tr>
      <th>Date</th><th>Type</th><th>Agency</th><th>School</th><th>City</th><th>Contact no.</th><th>Reference</th><th>Description</th>
      <th class="num">Amount</th><th class="num">Bid price</th><th>Status</th>${admin ? "<th>Encoded by</th>" : ""}<th></th></tr></thead><tbody>
    ${rows.map((e) => `<tr>
      <td class="nowrap">${esc(fmtDay(e.entry_date))}</td>
      <td><span class="badge lb-${esc(e.entry_type)}">${esc(e.entry_type)}</span></td>
      <td>${esc(e.agency)}</td><td>${esc(e.school)}</td><td>${esc(e.city)}</td>
      <td class="nowrap">${esc(e.contact_number)}</td><td class="nowrap">${esc(e.reference_no)}</td>
      <td class="small" style="max-width:240px">${esc(e.description)}${e.notes ? `<div class="faint">${esc(e.notes)}</div>` : ""}</td>
      <td class="num nowrap">${esc(money(e.amount))}</td><td class="num nowrap">${esc(money(e.bid_price))}</td>
      <td><span class="badge lbs-${esc(e.status)}">${esc(e.status)}</span></td>
      ${admin ? `<td class="small nowrap">${esc(e.created_by_name)}</td>` : ""}
      <td class="actions">
        <button class="icon-btn" data-lb="edit" data-id="${e.id}" title="Edit">${icon("edit")}</button>
        ${admin ? `<button class="icon-btn danger" data-lb="delete" data-id="${e.id}" title="Delete">${icon("trash")}</button>` : ""}
      </td></tr>`).join("")}</tbody></table>`;
}

function openLogbookForm(entry = null) {
  const e = entry || { entry_date: localDay(new Date().toISOString()), entry_type: state.lbFilters.type || "Collection", status: "Open" };
  const v = (k) => esc(e[k] ?? "");
  const m = openModal(`
    <div class="modal-head">${icon("book")}<h2>${entry ? "Edit logbook entry" : "New logbook entry"}</h2><button class="icon-btn" data-close aria-label="Close">${icon("x")}</button></div>
    <form class="modal-body" id="lb-form">
      <div class="form-grid">
        <label class="field">Date<input type="date" class="input" name="entry_date" value="${v("entry_date")}" required></label>
        <label class="field">Type<select class="select" name="entry_type">${LB_TYPES.map((t) => `<option ${t === e.entry_type ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="field">Agency<input class="input" name="agency" value="${v("agency")}" maxlength="200" placeholder="e.g. DepEd Division Office"></label>
        <label class="field">School<input class="input" name="school" value="${v("school")}" maxlength="200"></label>
        <label class="field">City<input class="input" name="city" value="${v("city")}" maxlength="120"></label>
        <label class="field">Contact number<input class="input" name="contact_number" value="${v("contact_number")}" maxlength="60" inputmode="tel"></label>
        <label class="field">Reference / PO / OR no.<input class="input" name="reference_no" value="${v("reference_no")}" maxlength="120"></label>
        <label class="field">Status<select class="select" name="status">${LB_STATUSES.map((t) => `<option ${t === e.status ? "selected" : ""}>${t}</option>`).join("")}</select></label>
        <label class="field">Amount (${esc(CURRENCY)})<input class="input" name="amount" type="number" step="0.01" min="0" value="${v("amount")}" placeholder="Collection or procurement amount"></label>
        <label class="field">Bid price (${esc(CURRENCY)})<input class="input" name="bid_price" type="number" step="0.01" min="0" value="${v("bid_price")}"></label>
        <label class="field span2">Description<input class="input" name="description" value="${v("description")}" maxlength="500" placeholder="What was collected, procured or bid on"></label>
        <label class="field span2">Notes<textarea class="input" name="notes" rows="2" maxlength="1000">${v("notes")}</textarea></label>
      </div>
    </form>
    <div class="modal-foot"><button class="btn" data-close>Cancel</button><button class="btn primary" id="lb-save">${entry ? "Save changes" : "Add entry"}</button></div>`, "medium");
  const form = $("#lb-form", m.el);
  form.querySelector("[name=agency]").focus();
  const save = async () => {
    if (!form.reportValidity()) return;
    const fd = new FormData(form);
    const rec = Object.fromEntries(["entry_date", "entry_type", "agency", "school", "city", "contact_number", "reference_no", "status", "description"].map((k) => [k, String(fd.get(k) || "").trim()]));
    rec.notes = String(fd.get("notes") || "").trim() || null;
    for (const k of ["amount", "bid_price"]) { const raw = String(fd.get(k) || "").trim(); rec[k] = raw === "" ? null : +raw; }
    const btn = $("#lb-save", m.el);
    btn.disabled = true;
    const res = entry
      ? await sb.from("logbook_entries").update(rec).eq("id", entry.id)
      : await sb.from("logbook_entries").insert({ ...rec, created_by: state.profile.id });
    btn.disabled = false;
    if (res.error) return toast(res.error.message, "error");
    m.close();
    toast(entry ? "Entry updated" : "Entry added", "success");
    if (!entry) state.lbFilters.month = monthKeyOf(rec.entry_date) || state.lbFilters.month;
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

function exportLogbookCsv() {
  downloadCsv(["Date", "Month", "Type", "Agency", "School", "City", "Contact number", "Reference", "Description", "Amount", "Bid price", "Status", "Notes", "Encoded by"],
    filteredLogbook().map((e) => [e.entry_date, monthLabel(monthKeyOf(e.period_month)), e.entry_type, e.agency, e.school, e.city, e.contact_number, e.reference_no, e.description, e.amount ?? "", e.bid_price ?? "", e.status, e.notes, e.created_by_name]),
    "agency-logbook");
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
      const actions = me ? `<span class="small faint">This is you</span>` : [
        p.status === "pending" ? `<button class="btn sm primary" data-emp="approve" data-id="${p.id}">${icon("check")} Approve</button>` : "",
        p.status === "disabled" ? `<button class="btn sm" data-emp="approve" data-id="${p.id}">Re-enable</button>` : "",
        p.status !== "disabled" ? `<button class="btn sm" data-emp="disable" data-id="${p.id}">${p.status === "pending" ? "Deny" : "Disable"}</button>` : "",
        p.status === "active" ? `<button class="btn sm ghost" data-emp="${p.role === "admin" ? "demote" : "promote"}" data-id="${p.id}">${p.role === "admin" ? "Remove admin" : "Make admin"}</button>` : "",
      ].join(" ");
      return `<tr>
        <td><div class="person">${avatarHtml(p)}<div><div>${esc(p.full_name || "")}</div><div class="email">${esc(p.email)}</div></div></div></td>
        <td>${badge(p.role, p.role === "admin" ? "Admin" : "Employee")}</td>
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
  const name = esc(p.full_name || p.email);
  let patch;
  if (act === "approve") patch = { status: "active" };
  else if (act === "disable") {
    if (p.status === "active" && !(await confirmDialog({ title: "Disable access?", body: `${name} will no longer be able to sign in or upload. Their files stay in the dashboard.`, confirmText: "Disable", danger: true }))) return;
    patch = { status: "disabled" };
  } else if (act === "promote") {
    if (!(await confirmDialog({ title: "Make administrator?", body: `${name} will be able to see, download and delete <b>every</b> employee's files and manage access.`, confirmText: "Make admin" }))) return;
    patch = { role: "admin" };
  } else if (act === "demote") patch = { role: "employee" };
  b.disabled = true;
  const { error } = await sb.from("profiles").update(patch).eq("id", p.id);
  if (error) { b.disabled = false; return toast(error.message, "error"); }
  toast("Saved", "success");
  await loadData(); updateAdmin();
}

// ---------- Trash tab ----------
function renderTrashPanel() {
  const wrap = $("#trash-table");
  if (!wrap) return;
  const rows = state.docs.filter((d) => d.deleted_at).sort((a, b) => new Date(b.deleted_at) - new Date(a.deleted_at));
  if (!rows.length) { wrap.innerHTML = `<div class="empty">${icon("trash")}<div>The trash is empty.</div></div>`; return; }
  wrap.innerHTML = `<table class="data"><thead><tr><th>Employee</th><th>Document</th><th>Versions</th><th>Deleted</th><th></th></tr></thead><tbody>
    ${rows.map((d) => `<tr>
      <td><div class="person">${avatarHtml(d.owner)}<div><div>${esc(d.owner?.full_name || "")}</div><div class="email">${esc(d.owner?.email || "")}</div></div></div></td>
      <td><div class="doc-cell">${fileIcon(d.latest?.file_ext)}<div><div class="title">${esc(d.title)}</div><div class="file">${esc(d.latest?.original_filename || "")}</div></div></div></td>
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
