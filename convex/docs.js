import { queryGeneric as query, mutationGeneric as mutation } from "convex/server";
import { v } from "convex/values";

// The passcode lives in the Convex environment variable APP_PASSCODE.
// A device types it once (unlock), gets a session, and every read or
// write after that must carry the session token.

const COLLECTIONS = ["tasks", "workstreams", "packing"];
const MIN_PASSCODE_LENGTH = 10;
const MAX_FAILS = 8; // wrong tries allowed inside the window
const WINDOW_MS = 15 * 60 * 1000;
const LOCK_MS = 15 * 60 * 1000; // how long unlocking is shut after that
const MAX_DOC_BYTES = 200000;

function currentPasscode() {
  const p = process.env.APP_PASSCODE;
  return typeof p === "string" && p.length >= MIN_PASSCODE_LENGTH ? p : null;
}

// Changes whenever the passcode changes, so old sessions stop working.
function stampOf(passcode) {
  let h = 5381;
  for (let i = 0; i < passcode.length; i++) h = ((h << 5) + h + passcode.charCodeAt(i)) >>> 0;
  return passcode.length + ":" + h.toString(36);
}

function validToken(token) {
  return typeof token === "string" && token.length >= 32 && token.length <= 200;
}

async function findSession(ctx, token) {
  if (!validToken(token)) return null;
  return await ctx.db
    .query("sessions")
    .withIndex("by_token", (q) => q.eq("token", token))
    .first();
}

async function signedIn(ctx, token) {
  const passcode = currentPasscode();
  if (!passcode) return false;
  const session = await findSession(ctx, token);
  return !!session && session.stamp === stampOf(passcode);
}

function goodDoc(col, key, data) {
  if (!COLLECTIONS.includes(col)) return false;
  if (typeof key !== "string" || key.length < 1 || key.length > 200) return false;
  if (data === null || typeof data !== "object" || Array.isArray(data)) return false;
  return JSON.stringify(data).length <= MAX_DOC_BYTES;
}

async function findDoc(ctx, col, key) {
  return await ctx.db
    .query("docs")
    .withIndex("by_col_key", (q) => q.eq("col", col).eq("key", key))
    .first();
}

async function upsert(ctx, col, key, data) {
  const existing = await findDoc(ctx, col, key);
  if (existing) await ctx.db.patch("docs", existing._id, { data });
  else await ctx.db.insert("docs", { col, key, data });
}

/* ---------- passcode ---------- */

export const unlock = mutation({
  args: { passcode: v.string(), token: v.string() },
  handler: async (ctx, args) => {
    const passcode = currentPasscode();
    if (!passcode) return { ok: false, reason: "setup" };
    if (!validToken(args.token)) return { ok: false, reason: "wrong" };

    const now = Date.now();
    const guard = await ctx.db.query("guard").first();
    if (guard && guard.lockedUntil > now) {
      return { ok: false, reason: "locked", retryAt: guard.lockedUntil };
    }

    if (args.passcode !== passcode) {
      const fresh = !guard || now - guard.firstFailAt > WINDOW_MS;
      const fails = fresh ? 1 : guard.fails + 1;
      const shut = fails >= MAX_FAILS;
      const next = {
        fails: shut ? 0 : fails,
        firstFailAt: fresh ? now : guard.firstFailAt,
        lockedUntil: shut ? now + LOCK_MS : 0,
      };
      if (guard) await ctx.db.patch("guard", guard._id, next);
      else await ctx.db.insert("guard", next);
      return shut
        ? { ok: false, reason: "locked", retryAt: next.lockedUntil }
        : { ok: false, reason: "wrong" };
    }

    if (guard) await ctx.db.patch("guard", guard._id, { fails: 0, firstFailAt: 0, lockedUntil: 0 });
    const existing = await findSession(ctx, args.token);
    const stamp = stampOf(passcode);
    if (existing) await ctx.db.patch("sessions", existing._id, { stamp });
    else await ctx.db.insert("sessions", { token: args.token, stamp, createdAt: now });
    return { ok: true };
  },
});

// Locks the device that calls it.
export const signOut = mutation({
  args: { token: v.string() },
  handler: async (ctx, args) => {
    const session = await findSession(ctx, args.token);
    if (session) await ctx.db.delete("sessions", session._id);
    return { ok: true };
  },
});

/* ---------- the list itself ---------- */

export const list = query({
  args: { token: v.string(), col: v.string() },
  handler: async (ctx, args) => {
    if (!(await signedIn(ctx, args.token))) return { ok: false, reason: "signed_out" };
    if (!COLLECTIONS.includes(args.col)) return { ok: true, docs: [] };
    const rows = await ctx.db
      .query("docs")
      .withIndex("by_col_key", (q) => q.eq("col", args.col))
      .collect();
    return { ok: true, docs: rows.map((r) => ({ key: r.key, data: r.data })) };
  },
});

export const setDoc = mutation({
  args: { token: v.string(), col: v.string(), key: v.string(), data: v.any() },
  handler: async (ctx, args) => {
    if (!(await signedIn(ctx, args.token))) return { ok: false, reason: "signed_out" };
    if (!goodDoc(args.col, args.key, args.data)) return { ok: false, reason: "invalid" };
    await upsert(ctx, args.col, args.key, args.data);
    return { ok: true };
  },
});

// Merges the given fields into an item that already exists.
export const updateDoc = mutation({
  args: { token: v.string(), col: v.string(), key: v.string(), data: v.any() },
  handler: async (ctx, args) => {
    if (!(await signedIn(ctx, args.token))) return { ok: false, reason: "signed_out" };
    if (!goodDoc(args.col, args.key, args.data)) return { ok: false, reason: "invalid" };
    const existing = await findDoc(ctx, args.col, args.key);
    if (!existing) return { ok: false, reason: "missing" };
    const merged = { ...existing.data, ...args.data };
    if (!goodDoc(args.col, args.key, merged)) return { ok: false, reason: "invalid" };
    await ctx.db.patch("docs", existing._id, { data: merged });
    return { ok: true };
  },
});

export const removeDoc = mutation({
  args: { token: v.string(), col: v.string(), key: v.string() },
  handler: async (ctx, args) => {
    if (!(await signedIn(ctx, args.token))) return { ok: false, reason: "signed_out" };
    if (!COLLECTIONS.includes(args.col)) return { ok: false, reason: "invalid" };
    const existing = await findDoc(ctx, args.col, args.key);
    if (existing) await ctx.db.delete("docs", existing._id);
    return { ok: true };
  },
});

// Used once, to bring a list over from the export file.
export const importAll = mutation({
  args: {
    token: v.string(),
    items: v.array(v.object({ col: v.string(), key: v.string(), data: v.any() })),
  },
  handler: async (ctx, args) => {
    if (!(await signedIn(ctx, args.token))) return { ok: false, reason: "signed_out" };
    if (args.items.length > 500) return { ok: false, reason: "invalid" };
    let count = 0;
    for (const item of args.items) {
      if (!goodDoc(item.col, item.key, item.data)) continue;
      await upsert(ctx, item.col, item.key, item.data);
      count++;
    }
    return { ok: true, count };
  },
});
