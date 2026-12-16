import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

// docs:     every saved item. `col` is "tasks", "workstreams" or "packing";
//           `key` is the item's id; `data` is the item itself.
// sessions: one row per device that has typed the passcode.
// guard:    counts wrong passcode tries so guessing gets shut out.
export default defineSchema({
  docs: defineTable({
    col: v.string(),
    key: v.string(),
    data: v.any(),
  }).index("by_col_key", ["col", "key"]),
  sessions: defineTable({
    token: v.string(),
    stamp: v.string(),
    createdAt: v.number(),
  }).index("by_token", ["token"]),
  guard: defineTable({
    fails: v.number(),
    firstFailAt: v.number(),
    lockedUntil: v.number(),
  }),
});
