// Reminders PWA — talks to a Rool machine over WebDAV, push arrives via APNs.
// Nothing machine-specific is baked into this file, so one clone of the repo
// serves every install: the machine's address is entered in the app and stored
// on the phone, and the VAPID public key is read from the machine's status.json
// (the private half of that keypair never leaves the machine).
// The one name that must match the machine: the folder in /rool-drive that holds
// the install. Rename it and change this line, or leave both alone.
const FOLDER = "Reminder App";
const BRIDGE = "/" + encodeURIComponent(FOLDER) + "/bridge";
const INBOX = BRIDGE + "/inbox";
const STATUS = BRIDGE + "/outbox/status.json";

// ---------- credential store ----------
// Credentials live in IndexedDB, never in localStorage: they are read only
// when a request needs them and are never placed in the DOM, a URL or a log.
const DB_NAME = "reminders", DB_STORE = "creds";
const CRED = { dav: "", email: "", pass: "", clientId: "", secret: "" };

function idb() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(DB_STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

async function idbGet(k) {
  const db = await idb();
  return new Promise((res, rej) => {
    const q = db.transaction(DB_STORE, "readonly").objectStore(DB_STORE).get(k);
    q.onsuccess = () => res(q.result || "");
    q.onerror = () => rej(q.error);
  });
}

async function idbPut(k, v) {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE).put(v, k);
    t.onsuccess = () => res();
    t.onerror = () => rej(t.error);
  });
}

async function idbClear() {
  const db = await idb();
  return new Promise((res, rej) => {
    const t = db.transaction(DB_STORE, "readwrite").objectStore(DB_STORE).clear();
    t.onsuccess = () => res();
    t.onerror = () => rej(t.error);
  });
}

// Loads the store into memory once at boot; also absorbs values an earlier
// version left in localStorage, then deletes them from there.
async function loadCreds() {
  for (const k of Object.keys(CRED)) {
    try { CRED[k] = await idbGet(k); } catch { CRED[k] = ""; }
  }
  for (const k of Object.keys(CRED)) {
    try {
      const old = localStorage.getItem(k);
      if (old) { CRED[k] = old; await idbPut(k, old); localStorage.removeItem(k); }
    } catch { /* storage disabled */ }
  }
}

function b64ToU8(b64) {
  const pad = "=".repeat((4 - b64.length % 4) % 4);
  const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from([...raw].map(c => c.charCodeAt(0)));
}

function machineUrl() {
  const d = (CRED.dav || "").trim().replace(/\/+$/, "");
  if (!d) throw new Error("Enter your machine's file-server address first.");
  return d;
}

function authHeader() {
  return "Basic " + btoa(unescape(encodeURIComponent(CRED.email + ":" + CRED.pass)));
}

async function dav(method, path, body, type = "application/json") {
  const res = await fetch(machineUrl() + path, {
    method,
    headers: { Authorization: authHeader(), "Content-Type": type },
    body: body === undefined ? undefined : (typeof body === "string" ? body : JSON.stringify(body))
  });
  if (res.status === 401) throw new Error("Wrong file-access username or password");
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${method} ${res.status}`);
  return res;
}

async function putCmd(cmd) {
  const name = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}.json`;
  try { await dav("PUT", `${INBOX}/${name}`, cmd); }
  catch (e) {
    // first run: the folder may not exist yet
    await dav("MKCOL", "/Reminder%20App").catch(() => {});
    await dav("MKCOL", "/Reminder%20App/bridge").catch(() => {});
    await dav("MKCOL", INBOX).catch(() => {});
    await dav("PUT", `${INBOX}/${name}`, cmd);
  }
}

async function loadStatus() {
  let base;
  try { base = machineUrl(); } catch { return null; }
  try {
    const r = await fetch(base + STATUS + "?t=" + Date.now(), { headers: { Authorization: authHeader() }, cache: "no-store" });
    if (!r.ok) return null;
    return await r.json();
  } catch { return null; }
}

function fmt(ts) {
  return new Date(ts * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" });
}

// 5 -> "5 min", 90 -> "1.5 h", 180 -> "3 h"
function snoozeLabel(m) {
  if (m < 60) return `${m} min`;
  const h = m / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} h`;
}

let focusChain = new URLSearchParams(location.search).get("chain") || "";

function renderFocus(status) {
  const box = document.getElementById("focus");
  const item = (status?.upcoming || []).find(c => c.chain === focusChain);
  const s = focusChain ? sentFor(focusChain) : null;
  if (!focusChain || !item || s?.kind === "dismiss") { box.classList.add("hidden"); box.innerHTML = ""; return; }
  box.classList.remove("hidden");
  box.innerHTML = `<h2>Needs you</h2><div class="ft"></div><div class="s"></div>`;
  box.querySelector(".ft").textContent = item.title;
  box.querySelector(".s").textContent = s?.kind === "snooze"
    ? `Snoozed — back at ${clock(s.until)}`
    : `${fmt(new Date(item.event_start).getTime() / 1000)} · ${item.repeats}/${item.max_repeats} sent`;
  if (s?.kind === "snooze") return;
  const acts = document.createElement("div");
  acts.className = "acts";
  for (const m of (status?.rules?.snooze_options || [5, 10, 30])) {
    const b = document.createElement("button");
    b.textContent = snoozeLabel(m);
    b.onclick = () => { b.disabled = true; doSnooze(focusChain, m).then(refresh); };
    acts.appendChild(b);
  }
  const d = document.createElement("button");
  d.textContent = "Dismiss";
  d.className = "primary";
  d.onclick = () => { d.disabled = true; doDismiss(focusChain).then(refresh); };
  acts.appendChild(d);
  box.appendChild(acts);
}

if ("serviceWorker" in navigator) {
  navigator.serviceWorker.addEventListener("message", e => {
    if (e.data?.type === "open-chain") { focusChain = e.data.chain; refresh(); }
  });
}

// The login command is processed by the engine on its next run (up to a minute),
// so google_connected only becomes true after that. Track the wait explicitly
// rather than flashing "not connected" at the user right after they consented.
let googlePendingUntil = 0;

// ---------- button colours ----------
// A button is blue only when tapping it is the next thing to do. When the
// action is already done, its button goes back to the plain dark style.
// Snooze and Dismiss are left alone: Dismiss stays the standout in a reminder.
let lastStatus = null;

// ---------- feedback for taps the machine hasn't processed yet ----------
// The engine runs once a minute, so a tap that only writes a command file looks
// like a dead button for up to that long. Remember what this phone just sent and
// show it straight away; drop the note once status.json agrees or it goes stale.
const sent = new Map(); // chain -> { kind: "snooze", until: ms } | { kind: "dismiss" }

function sentFor(chain) {
  const s = sent.get(chain);
  if (!s) return null;
  if (s.kind === "snooze" && Date.now() > s.until + 120000) { sent.delete(chain); return null; }
  return s;
}

function clock(ms) {
  return new Date(ms).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

// The machine has caught up: forget notes its status now confirms.
function reconcile(status) {
  const items = status?.upcoming || [];
  const now = Date.now();
  for (const [chain, s] of [...sent]) {
    const it = items.find(c => c.chain === chain);
    if (!it) { sent.delete(chain); continue; }
    if (s.kind === "dismiss" && it.status === "done") sent.delete(chain);
    if (s.kind === "snooze" && it.next * 1000 > now + 20000) sent.delete(chain);
  }
}

async function doSnooze(chain, m) {
  if (sentFor(chain)) return;
  const until = Date.now() + m * 60000;
  sent.set(chain, { kind: "snooze", until });
  if (lastStatus) render(lastStatus);
  toast(`Snoozed ${snoozeLabel(m)} — back at ${clock(until)}.`);
  try { await putCmd({ type: "snooze", chain, minutes: m }); }
  catch (e) { sent.delete(chain); if (lastStatus) render(lastStatus); toast("Could not reach the machine: " + e.message); return; }
  refresh();
}

async function doDismiss(chain) {
  if (sentFor(chain)) return;
  sent.set(chain, { kind: "dismiss" });
  if (lastStatus) render(lastStatus);
  toast("Dismissed.");
  try { await putCmd({ type: "dismiss", chain }); }
  catch (e) { sent.delete(chain); if (lastStatus) render(lastStatus); toast("Could not reach the machine: " + e.message); return; }
  refresh();
}

function leadValue() {
  const raw = document.getElementById("uLead").value.trim();
  const mins = Number(raw);
  if (raw === "" || !Number.isInteger(mins) || mins < 0 || mins > 1440) return null;
  return mins;
}

// Blue while the field holds a valid value the machine doesn't have yet.
function leadEdited() {
  const v = leadValue();
  return v !== null && v !== lastStatus?.rules?.lead_minutes;
}

// Blue while setup is incomplete, and after that only for unsaved edits.
function credsUnsaved() {
  const $ = id => document.getElementById(id);
  const changed =
    $("uDav").value.trim() !== CRED.dav ||
    $("uEmail").value.trim() !== CRED.email ||
    $("uPass").value !== CRED.pass ||
    $("uClient").value.trim() !== CRED.clientId ||
    $("uSecret").value.trim() !== CRED.secret;
  const incomplete = !CRED.dav || !CRED.email || !CRED.pass;
  return changed || incomplete;
}

function syncButtons(status) {
  const $ = id => document.getElementById(id);
  // Push: blue when push is off. With no status yet we don't know, so leave it
  // blue — the useful action is still to get push working.
  $("btnPush").classList.toggle("primary", !status?.push_enabled);
  // Google: blue until connected, but not while the machine is still picking
  // up a connection just made (clicking again would only duplicate it).
  const connecting = googlePendingUntil && Date.now() < googlePendingUntil;
  $("btnGoogle").classList.toggle("primary", !status?.google_connected && !connecting);
  $("btnLead").classList.toggle("primary", leadEdited());
  $("btnSave").classList.toggle("primary", credsUnsaved());
}

function render(status) {
  reconcile(status);
  renderFocus(status);
  lastStatus = status;
  const $ = id => document.getElementById(id);
  const alertBox = $("alert");
  $("sPush").textContent = status?.push_enabled ? "on" : "off";
  const lead = status?.rules?.lead_minutes;
  $("sLead").textContent = Number.isFinite(lead) ? `${lead} min` : "\u2014";
  const leadInput = $("uLead");
  if (document.activeElement !== leadInput) {
    leadInput.value = Number.isFinite(lead) ? String(lead) : "";
  }
  if (status?.google_connected) {
    googlePendingUntil = 0;
    $("sGoogle").textContent = "connected";
  } else if (Date.now() < googlePendingUntil) {
    $("sGoogle").textContent = "connecting\u2026";
  } else if (googlePendingUntil) {
    googlePendingUntil = 0;
    $("sGoogle").textContent = "not connected (the machine hasn\u2019t picked it up yet)";
  } else {
    $("sGoogle").textContent = "not connected";
  }
  if (!CRED.dav && (CRED.email || CRED.pass)) {
    // Upgrading from a build that had the machine address compiled in: the
    // credentials survived but the address did not, so say so plainly.
    alertBox.textContent = "Enter your machine's file-server address under Machine, then Save.";
    alertBox.classList.remove("hidden");
  } else if (Notification.permission === "denied") {
    alertBox.textContent = "Notifications are blocked for this app. Delete it from the Home Screen, add it again, and allow notifications.";
    alertBox.classList.remove("hidden");
  } else if (status?.errors?.google) {
    alertBox.textContent = "Calendar error: " + status.errors.google + " — try reconnecting Google.";
    alertBox.classList.remove("hidden");
  } else alertBox.classList.add("hidden");

  const ul = $("pending");
  ul.innerHTML = "";
  const items = (status?.upcoming || []).filter(c => c.status !== "done" && sentFor(c.chain)?.kind !== "dismiss");
  $("pendingEmpty").style.display = items.length ? "none" : "block";
  for (const c of items) {
    const li = document.createElement("li");
    const left = c.repeats >= c.max_repeats ? "finished" :
      (c.next > Date.now() / 1000 ? `next in ${Math.max(1, Math.round((c.next - Date.now() / 1000) / 60))} min` : "sending…");
    li.innerHTML = `<div class="t"></div><div class="s"></div>`;
    li.querySelector(".t").textContent = c.title;
    const s = sentFor(c.chain);
    li.querySelector(".s").textContent = s?.kind === "snooze"
      ? `${fmt(new Date(c.event_start).getTime() / 1000)} · snoozed — back at ${clock(s.until)}`
      : `${fmt(new Date(c.event_start).getTime() / 1000)} · ${c.repeats}/${c.max_repeats} sent · ${left}`;
    if (s?.kind === "snooze") { ul.appendChild(li); continue; }
    const acts = document.createElement("div");
    acts.className = "acts";
    for (const m of (status?.rules?.snooze_options || [5, 10, 30])) {
      const b = document.createElement("button");
      b.textContent = snoozeLabel(m);
      b.onclick = () => { b.disabled = true; doSnooze(c.chain, m).then(refresh); };
      acts.appendChild(b);
    }
    const d = document.createElement("button");
    d.textContent = "Dismiss";
    d.className = "primary";
    d.onclick = () => { d.disabled = true; doDismiss(c.chain).then(refresh); };
    acts.appendChild(d);
    li.appendChild(acts);
    ul.appendChild(li);
  }
  const stamp = $("stamp");
  stamp.textContent = status ? "machine checked " + new Date(status.updated * 1000).toLocaleTimeString() : "can't reach the machine yet";
  document.getElementById("dot").className = "dot " + (status ? (status.errors?.google ? "warn" : "on") : "off");
  syncButtons(status);
}

async function refresh() {
  const s = await loadStatus();
  render(s);
  return s;
}

// ---------- push ----------
async function enablePush() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window))
    throw new Error("Push needs the app added to the Home Screen first (iOS 16.4+).");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Notification permission was not granted.");
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    // The engine publishes the matching public key on every run. Reading it here
    // instead of hard-coding it means a clone of this repo works against any
    // machine, and a rotated keypair needs no redeploy of the web app.
    const s = await loadStatus();
    const key = s && s.vapid_public_key;
    if (!key) throw new Error("The machine hasn't published its push key yet. Check the machine address and credentials, then try again in a minute.");
    const existing = await reg.pushManager.getSubscription();
    if (existing) await existing.unsubscribe();
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToU8(key) });
  }
  await putCmd({ type: "subscribe", subscription: sub.toJSON(), device: navigator.userAgent });
  return true;
}

// The engine now reads every calendar the account can see, so it needs both
// the events on calendars shared with Jonas and each calendar's own default
// reminder settings:
//   calendar.events.readonly      = see events on all visible calendars
//   calendar.calendarlist.readonly = see the calendar list and its settings
// Read-only. No write scope, no sharing changes. Both are "sensitive" scopes,
// so an External app may show the unverified-app warning.
const SCOPE = [
  "https://www.googleapis.com/auth/calendar.events.readonly",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
].join(" ");

// ---------- google oauth (PKCE, no server) ----------
async function connectGoogle() {
  const c = CRED;
  if (!c.clientId) throw new Error("Paste your Google client ID first.");
  // A "Web application" OAuth client in Google Cloud is a confidential client:
  // Google rejects the token exchange without the secret. PKCE does not replace
  // it. Only installed-app client types are public clients, and Google will not
  // let those use an https redirect URI, so there is no secret-free path here.
  if (!c.secret) throw new Error("Paste the client secret too. Google requires it for \u201CWeb application\u201D clients \u2014 it is not optional for this setup.");
  const verifier = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(48)))).replace(/[^a-zA-Z0-9]/g, "").slice(0, 96);
  sessionStorage.setItem("pkce", verifier);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  const challenge = btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const p = new URLSearchParams({
    client_id: c.clientId, response_type: "code", redirect_uri: redirectUri(),
    scope: SCOPE,
    access_type: "offline", prompt: "consent", code_challenge: challenge, code_challenge_method: "S256"
  });
  location.href = "https://accounts.google.com/o/oauth2/v2/auth?" + p;
}

function redirectUri() {
  // Google matches redirect URIs as exact strings. Normalise the one variation
  // we can control: drop a trailing "index.html" so the URI is the directory,
  // with a trailing slash, whatever way the page was opened or installed.
  let path = location.pathname.replace(/index\.html$/, "");
  if (!path.endsWith("/")) path += "/";
  return location.origin + path;
}

async function finishGoogle(code) {
  const c = CRED;
  const body = new URLSearchParams({
    client_id: c.clientId, code, code_verifier: sessionStorage.getItem("pkce") || "",
    grant_type: "authorization_code", redirect_uri: redirectUri()
  });
  if (c.secret) body.set("client_secret", c.secret);
  const r = await fetch("https://oauth2.googleapis.com/token", { method: "POST", body });
  const j = await r.json();
  sessionStorage.removeItem("pkce");
  if (!j.refresh_token) throw new Error(j.error_description || "No refresh token returned — remove the app's access at myaccount.google.com/permissions and retry.");
  await putCmd({ type: "login", refresh_token: j.refresh_token, client_id: c.clientId, client_secret: c.secret || "" });
  history.replaceState({}, "", location.pathname);
  return true;
}

// ---------- boot ----------
let toastTimer = 0;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add("hidden"), 6000);
}

document.addEventListener("DOMContentLoaded", async () => {
  const $ = id => document.getElementById(id);
  await loadCreds();
  $("uDav").value = CRED.dav;
  $("uEmail").value = CRED.email;
  $("uPass").value = CRED.pass;
  $("uClient").value = CRED.clientId;
  $("uSecret").value = CRED.secret;

  // Button colours follow what is typed, not just what the machine reports.
  for (const id of ["uLead", "uDav", "uEmail", "uPass", "uClient", "uSecret"]) {
    $(id).addEventListener("input", () => syncButtons(lastStatus));
  }

  $("btnSave").onclick = async () => {
    CRED.dav = $("uDav").value.trim();
    CRED.email = $("uEmail").value.trim();
    CRED.pass = $("uPass").value;
    CRED.clientId = $("uClient").value.trim();
    CRED.secret = $("uSecret").value.trim();
    try {
      for (const k of Object.keys(CRED)) await idbPut(k, CRED[k]);
      toast("Saved in this app on this phone.");
    } catch (e) { toast("Could not save: " + e.message); }
    syncButtons(lastStatus);
    refresh();
  };
  $("btnForget").onclick = async () => {
    try { await idbClear(); } catch {}
    for (const k of Object.keys(CRED)) CRED[k] = "";
    $("uDav").value = $("uEmail").value = $("uPass").value = $("uClient").value = $("uSecret").value = "";
    toast("Credentials deleted from this phone. The machine keeps working until you revoke its access.");
    syncButtons(lastStatus);
    refresh();
  };
  $("btnPush").onclick = async () => { try { await enablePush(); toast("Push enabled."); } catch (e) { toast(e.message); } refresh(); };
  $("btnGoogle").onclick = async () => { try { await connectGoogle(); } catch (e) { toast(e.message); } };
  $("btnTest").onclick = async () => { await putCmd({ type: "test_push" }); toast("Test queued — it lands within a minute."); };
  $("btnLead").onclick = async () => {
    const raw = $("uLead").value.trim();
    const mins = Number(raw);
    if (raw === "" || !Number.isInteger(mins) || mins < 0 || mins > 1440) {
      toast("Enter whole minutes between 0 and 1440.");
      return;
    }
    try {
      await putCmd({ type: "set_lead", minutes: mins });
      toast(`Lead time set to ${mins} min — the machine applies it within a minute.`);
    } catch (e) { toast("Could not send: " + e.message); }
  };

  if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js").catch(() => {});

  // Fast poll (5s, up to 2 min) while a Google connection is pending.
  setInterval(() => {
    if (googlePendingUntil && Date.now() < googlePendingUntil) refresh();
  }, 5000);

  const params = new URLSearchParams(location.search);
  if (params.get("code")) {
    try {
      await finishGoogle(params.get("code"));
      googlePendingUntil = Date.now() + 120000;
      toast("Google Calendar connected \u2014 the machine picks it up within a minute.");
    }
    catch (e) { toast(e.message); }
  }
  await refresh();
  setInterval(refresh, 30000);
});
