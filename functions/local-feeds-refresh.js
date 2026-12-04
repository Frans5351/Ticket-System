// functions/local-feeds-refresh.js
// Every 10 minutes, brings the "Around us" copy on the report page up to date in the
// background (see local-feeds.js), with more time per source than a page visit allows —
// the SA Weather Service in particular can be slow. Runs on the published site only
// (Netlify does not run schedules on deploy previews); a visit still refreshes anything
// that is out of date.
import { refresh } from "./local-feeds.js";

export const config = { schedule: "*/10 * * * *" };

export default async function handler() {
  try { await refresh("", { timeoutMs: 20000, early: 3 * 60e3 }); }
  catch (e) { console.warn("local-feeds-refresh", e && e.message); }
  return new Response("ok");
}
