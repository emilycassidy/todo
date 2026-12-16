// Connects the to-do page to its Convex database.
//
// The page was first built to run inside Claude, where saved data comes from
// `claude.use("db")`. index.html defines a small stand-in for that, and this
// file fulfils it with an object of the same shape backed by Convex, so the
// page's own code did not have to change.

import { ConvexClient } from "convex/browser";

const CONVEX_URL = import.meta.env.VITE_CONVEX_URL;
const SESSION_KEY = "todo.session";
const IMPORT_KEY = "todo.import.done";
const COLLECTIONS = ["tasks", "workstreams", "packing"];

const $ = (id) => document.getElementById(id);
const store = {
  get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch (e) { /* private mode */ } },
  remove(k) { try { localStorage.removeItem(k); } catch (e) { /* private mode */ } },
};

let client = null;
let token = store.get(SESSION_KEY);
let handedOver = false;
const cols = new Map();

/* ---------- one collection: server copy + changes still on their way ---------- */

function getCol(name) {
  let c = cols.get(name);
  if (!c) {
    c = { name, server: new Map(), loaded: false, pending: [], subs: new Set(), stop: null };
    cols.set(name, c);
  }
  return c;
}

function viewOf(c) {
  const m = new Map(c.server);
  for (const op of c.pending) {
    if (op.type === "set") m.set(op.key, op.data);
    else if (op.type === "update") { if (m.has(op.key)) m.set(op.key, { ...m.get(op.key), ...op.data }); }
    else m.delete(op.key);
  }
  return m;
}

function snapshotOf(c) {
  const metadata = { fromCache: !c.loaded, hasPendingWrites: c.pending.length > 0 };
  const docs = [...viewOf(c).entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([id, data]) => {
      const frozen = Object.freeze({ ...data });
      return { id, exists: true, data: () => frozen, metadata };
    });
  return { docs, size: docs.length, empty: docs.length === 0, docChanges: () => [], metadata };
}

function emit(c) {
  if (!c.loaded && !c.pending.length) return;
  const snap = snapshotOf(c);
  for (const next of [...c.subs]) { try { next(snap); } catch (e) { console.error(e); } }
}

function listen(c) {
  if (c.stop) { try { c.stop(); } catch (e) { /* already stopped */ } c.stop = null; }
  if (!client || !token) return;
  const mine = token;
  c.stop = client.onUpdate("docs:list", { token: mine, col: c.name }, (result) => {
    if (mine !== token) return;
    if (!result || !result.ok) { signedOut(); return; }
    c.server = new Map(result.docs.map((d) => [d.key, d.data]));
    c.loaded = true;
    c.pending = c.pending.filter((op) => !op.settled);
    emit(c);
    maybeOfferImport();
  }, (err) => console.error("Could not read " + c.name, err));
}

function drop(c, op) {
  const i = c.pending.indexOf(op);
  if (i !== -1) { c.pending.splice(i, 1); emit(c); }
}

function send(c, op, fn, args) {
  if (!client || !token) return Promise.reject({ code: "not_granted", message: "Locked" });
  c.pending.push(op);
  emit(c);
  return client.mutation(fn, { token, col: c.name, ...args }).then(
    (res) => {
      if (res && res.ok) {
        // Keep showing the change until the server's own copy arrives.
        op.settled = true;
        setTimeout(() => drop(c, op), 2000);
        return;
      }
      drop(c, op);
      const reason = res && res.reason;
      if (reason === "signed_out") { signedOut(); throw { code: "revoked", message: "This device is locked" }; }
      throw { code: "invalid_argument", message: reason === "missing" ? "That item no longer exists" : "The change was refused" };
    },
    (err) => { drop(c, op); throw { code: "unavailable", message: String((err && err.message) || err) }; },
  );
}

function newId() {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const copy = (data) => JSON.parse(JSON.stringify(data));

function docRef(c, id) {
  return {
    id,
    path: c.name + "/" + id,
    async get() {
      const m = viewOf(c);
      const data = m.get(id);
      return { id, exists: m.has(id), data: () => data, metadata: { fromCache: !c.loaded, hasPendingWrites: false } };
    },
    set(data) { const d = copy(data); return send(c, { type: "set", key: id, data: d }, "docs:setDoc", { key: id, data: d }); },
    update(data) {
      if (c.loaded && !viewOf(c).has(id)) return Promise.reject({ code: "invalid_argument", message: "That item no longer exists" });
      const d = copy(data);
      return send(c, { type: "update", key: id, data: d }, "docs:updateDoc", { key: id, data: d });
    },
    delete() { return send(c, { type: "delete", key: id }, "docs:removeDoc", { key: id }); },
  };
}

function collectionRef(name) {
  const c = getCol(name);
  return {
    path: name,
    doc: (id) => docRef(c, id || newId()),
    async add(data) { const ref = docRef(c, newId()); await ref.set(data); return ref; },
    onSnapshot(next) {
      c.subs.add(next);
      if (!c.stop) listen(c);
      else if (c.loaded) queueMicrotask(() => { if (c.subs.has(next)) next(snapshotOf(c)); });
      return () => c.subs.delete(next);
    },
  };
}

const db = {
  collection: collectionRef,
  doc(path) { const parts = String(path).split("/"); return docRef(getCol(parts[0]), parts[1]); },
};

/* ---------- lock screen ---------- */

function showLock(message) {
  $("lock-msg").textContent = message || "";
  $("lock").hidden = false;
  $("lock-btn").hidden = true;
  $("import").hidden = true;
  setTimeout(() => $("lock-pass").focus(), 50);
}
function hideLock() {
  $("lock").hidden = true;
  $("lock-pass").value = "";
  $("lock-btn").hidden = false;
}

function start() {
  hideLock();
  if (!handedOver) { handedOver = true; window.__todoDb.resolve(db); }
  for (const c of cols.values()) { c.loaded = false; listen(c); }
  // Read every collection once so an empty list can offer the import.
  for (const name of COLLECTIONS) { const c = getCol(name); if (!c.stop) listen(c); }
}

function signedOut() {
  if (!token) return;
  token = null;
  store.remove(SESSION_KEY);
  for (const c of cols.values()) { if (c.stop) { try { c.stop(); } catch (e) { /* stopped */ } c.stop = null; } }
  showLock("This device needs the passcode again.");
}

function newToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

$("lock-form").addEventListener("submit", async (ev) => {
  ev.preventDefault();
  const passcode = $("lock-pass").value;
  if (!passcode || !client) return;
  const button = $("lock-go");
  button.disabled = true;
  $("lock-msg").textContent = "Checking…";
  const candidate = newToken();
  try {
    const res = await client.mutation("docs:unlock", { passcode, token: candidate });
    if (res && res.ok) {
      token = candidate;
      store.set(SESSION_KEY, token);
      start();
    } else if (res && res.reason === "setup") {
      $("lock-msg").textContent = "No passcode is set yet. Add APP_PASSCODE (10 characters or more) to this deployment's environment variables in the Convex dashboard.";
    } else if (res && res.reason === "locked") {
      const at = new Date(res.retryAt).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      $("lock-msg").textContent = "Too many wrong tries. Unlocking is paused until " + at + ".";
    } else {
      $("lock-msg").textContent = "That passcode is not right.";
      $("lock-pass").select();
    }
  } catch (e) {
    $("lock-msg").textContent = "Could not reach the database. Check your connection and try again.";
  }
  button.disabled = false;
});

$("lock-btn").addEventListener("click", () => {
  const old = token;
  if (!old) return;
  signedOut();
  $("lock-msg").textContent = "Locked on this device.";
  if (client) client.mutation("docs:signOut", { token: old }).catch(() => {});
});

/* ---------- one-time import of the list exported from Claude ---------- */

function maybeOfferImport() {
  if (store.get(IMPORT_KEY) || !token) return;
  const all = COLLECTIONS.map(getCol);
  if (!all.every((c) => c.loaded)) return;
  const empty = all.every((c) => c.server.size === 0 && c.pending.length === 0);
  $("import").hidden = !empty;
}

$("import-skip").addEventListener("click", () => { store.set(IMPORT_KEY, "skipped"); $("import").hidden = true; });

$("import-file").addEventListener("change", async (ev) => {
  const file = ev.target.files && ev.target.files[0];
  if (!file) return;
  const say = (t) => { $("import-text").textContent = t; };
  try {
    const parsed = JSON.parse(await file.text());
    const items = [];
    for (const col of COLLECTIONS) {
      for (const row of Array.isArray(parsed[col]) ? parsed[col] : []) {
        if (row && typeof row.id === "string" && row.data && typeof row.data === "object") items.push({ col, key: row.id, data: row.data });
      }
    }
    if (!items.length) { say("That file has no list in it. Choose the todo-export.json file."); return; }
    say("Bringing over " + items.length + " items…");
    let done = 0;
    for (let i = 0; i < items.length; i += 200) {
      const res = await client.mutation("docs:importAll", { token, items: items.slice(i, i + 200) });
      if (!res || !res.ok) throw new Error((res && res.reason) || "refused");
      done += res.count;
    }
    store.set(IMPORT_KEY, "done");
    say("Brought over " + done + " items.");
    setTimeout(() => { $("import").hidden = true; }, 2500);
  } catch (e) {
    say("That did not work. Check that you chose todo-export.json, then try again.");
  }
  ev.target.value = "";
});

/* ---------- go ---------- */

if (!CONVEX_URL) {
  showLock("This site is not connected to its database yet (VITE_CONVEX_URL is missing). See the README.");
  $("lock-form").hidden = true;
} else {
  client = new ConvexClient(CONVEX_URL);
  if (token) start();
  else showLock("");
}
