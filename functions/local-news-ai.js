// functions/local-news-ai.js
// Every 5 minutes: summaries for new stories in the "Around us" news lists, urgent flags for our own
// lists, and the "What's happening" digest at the top of each list (see _news-ai.js). One small request
// per run (up to 10 stories, or the digests that are due), so it fits easily inside the 30 seconds a
// scheduled function gets. Does nothing without ANTHROPIC_API_KEY. After a failed request it waits
// 10 minutes before trying again.
import { getStore } from "@netlify/blobs";
import { MEMO_KEY, aiConfigured, emptyMemo, step, prune } from "./_news-ai.js";

export const config = { schedule: "*/5 * * * *" };

export default async function handler() {
  if (!aiConfigured()) return new Response("no key");
  const store = getStore("local-feeds"), now = Date.now();
  let memo = null, cache = null;
  try { memo = await store.get(MEMO_KEY, { type: "json" }); } catch { memo = null; }
  if (!memo || typeof memo !== "object" || !memo.s) memo = emptyMemo();
  if (now - (memo.fail || 0) < 10 * 60e3) return new Response("waiting");
  try { cache = await store.get("cache:_", { type: "json" }); } catch { cache = null; }
  if (!cache || !cache.src) return new Response("no news yet");
  const lists = {};
  for (const [k, v] of Object.entries(cache.src)) if (v && Array.isArray(v.data)) lists[k] = v.data;
  let did = {};
  memo.ran = now;
  try { did = await step(lists, memo, { now, timeoutMs: 22000 }); memo.fail = 0; memo.err = ""; }
  catch (e) { console.warn("local-news-ai", e && e.message); memo.fail = now; memo.err = String((e && e.message) || e).slice(0, 200); }
  prune(memo, now);
  try { await store.setJSON(MEMO_KEY, memo); } catch (e) { console.warn("local-news-ai save", e && e.message); }
  return new Response(JSON.stringify(did));
}
