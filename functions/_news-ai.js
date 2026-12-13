// functions/_news-ai.js
// Smart extras for the news lists in "Around us" on the report page, written by Claude:
//   - a one-line summary under each story (only from what the headline and the outlet's own
//     snippet say; left empty when the headline already says it all), and
//   - whether a story in our own lists (Table View, Dunoon) is urgent — a fire, a shooting, a
//     protest and the like — so the page can show it in red at the top, and
//   - a short "What's happening" digest at the top of each list, renewed every few hours.
//
// Runs from the scheduled function local-news-ai.js (never while a resident waits for the page).
// It reads the news that local-feeds.js keeps in Netlify Blobs and writes its results to a blob of
// its own ("ai:memo"), which /api/local-feeds merges in when it answers. Without ANTHROPIC_API_KEY
// nothing is written and the page simply has no summaries or digests; urgent stories are then found
// by word (isUrgent in _local-feeds-shared.js).
//
// Environment (Netlify):
//   ANTHROPIC_API_KEY   the same key the water-meter photo reader uses
//   NEWS_AI_MODEL       optional, default claude-opus-5-5

const API = "https://api.anthropic.com/v1/messages";
export const MEMO_KEY = "ai:memo";
export const AI_LISTS = {
  localNews: "news from Table View, Blouberg and the suburbs around it, in Cape Town",
  dunoonNews: "news from Dunoon (also written Du Noon), an informal settlement next to Table View in Cape Town",
  news: "Cape Town news",
  tshwaneNews: "Tshwane (Pretoria) news: city politics and council, and service problems such as power and water outages",
  gqeberhaNews: "Gqeberha (Port Elizabeth, Nelson Mandela Bay) news: city politics and council, and service problems such as water and power outages",
  afriforumNews: "news about AfriForum and Solidarity (Solidariteit), the South African civil rights group and trade union movement",
  joburgNews: "Johannesburg news: city politics and council, and current problems such as power and water outages",
};
export const URGENT_LISTS = ["localNews", "dunoonNews"];
const BATCH = 10;                 // stories per request, so each request stays well inside the function's 30 seconds
const DIGEST_EVERY = 3 * 3600e3;  // a digest is renewed at most every 3 hours (and on a new day)
const KEEP = 40 * 86400e3;        // summaries are kept 40 days (the longest list goes back 30)

export const aiConfigured = () => !!process.env.ANTHROPIC_API_KEY;
const model = () => process.env.NEWS_AI_MODEL || "claude-opus-5-5";
const saDay = (t) => new Date(t).toLocaleDateString("en-CA", { timeZone: "Africa/Johannesburg" });

export function emptyMemo() { return { s: {}, d: {}, fail: 0 }; }

const SUMMARY_SYSTEM = `You write for the notice board of Park Manor, a small sectional-title complex in Table View, Cape Town, South Africa. Residents glance at it on their phones.

You get news items as JSON. Each has an id, the list it appears in, its headline, the outlet, and sometimes a short snippet from the article. For each item return:

summary: one plain sentence of at most 25 words that says what happened, for someone who only reads this line. Use only what the headline and snippet say: never add names, numbers, places, causes or outcomes that are not there. When there is no snippet and the headline already says everything, return an empty string rather than rewording the headline.

urgent: true only when the item is about something happening now or in the last day or two that people living in that list's area may need to act on or know about for their safety: a fire, a shooting or other violent crime, a protest or unrest, flooding, an evacuation, a road closure, a gas leak, a missing child, a dangerous suspect on the run. False for court cases and arrests about older events, awards, crime statistics, opinion, sport, business, politics and general news, and for events far from that list's area.

Return every id you were given, once.`;

const DIGEST_SYSTEM = `You write the "What's happening" line for the notice board of Park Manor, a small sectional-title complex in Table View, Cape Town, South Africa. Residents glance at it on their phones.

You get one or more news lists as JSON, each with its key, what the list is about, and its stories (newest first) with headline, outlet, age and sometimes a summary. For each list write at most two short sentences (45 words in all) naming the main things going on in those stories, the most important or most local first. Plain, calm words; no greeting, no "in today's news", no advice. Use only facts in the stories.`;

const SUMMARY_SCHEMA = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { id: { type: "integer" }, summary: { type: "string" }, urgent: { type: "boolean" } },
        required: ["id", "summary", "urgent"],
        additionalProperties: false,
      },
    },
  },
  required: ["items"],
  additionalProperties: false,
};
const DIGEST_SCHEMA = {
  type: "object",
  properties: {
    digests: {
      type: "array",
      items: {
        type: "object",
        properties: { list: { type: "string" }, text: { type: "string" } },
        required: ["list", "text"],
        additionalProperties: false,
      },
    },
  },
  required: ["digests"],
  additionalProperties: false,
};

// One request to the Messages API with a JSON answer in a fixed shape. Asks for the server-side
// fallback on a declined request; if the model or account does not take that (400), asks again plainly.
async function ask(system, user, schema, timeoutMs) {
  const key = process.env.ANTHROPIC_API_KEY;
  const body = {
    model: model(), max_tokens: 4000, system,
    messages: [{ role: "user", content: user }],
    output_config: { effort: "low", format: { type: "json_schema", schema } },
  };
  const headers = { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" };
  const signal = AbortSignal.timeout(timeoutMs);
  let r = await fetch(API, { method: "POST", headers: Object.assign({ "anthropic-beta": "server-side-fallback-2026-07-01" }, headers), body: JSON.stringify(Object.assign({ fallbacks: "default" }, body)), signal });
  if (r.status === 400) r = await fetch(API, { method: "POST", headers, body: JSON.stringify(body), signal });
  if (!r.ok) throw new Error("anthropic " + r.status + " " + (await r.text().catch(() => "")).slice(0, 160));
  const j = await r.json();
  if (j.stop_reason === "refusal") throw new Error("declined");
  if (j.stop_reason === "max_tokens") throw new Error("answer cut off");
  const text = (j.content || []).filter((b) => b.type === "text").map((b) => b.text).join("");
  return JSON.parse(text);
}

const clean = (s, n) => String(s || "").replace(/\s+/g, " ").trim().slice(0, n);
const ageText = (at, now) => { const m = at ? Math.round((now - Date.parse(at)) / 60000) : NaN; return !(m >= 0) ? "" : m < 60 ? m + " min ago" : m < 2880 ? Math.round(m / 60) + " h ago" : Math.round(m / 1440) + " days ago"; };

// Stories in the lists that have no summary yet, newest first, each once.
export function pendingStories(lists, memo) {
  const seen = new Set(), out = [];
  for (const k of Object.keys(AI_LISTS)) for (const n of lists[k] || []) {
    if (!n || !n.link || seen.has(n.link) || memo.s[n.link]) continue;
    seen.add(n.link); out.push({ k, n });
  }
  return out.sort((a, b) => String(b.n.at).localeCompare(String(a.n.at)));
}
// A list's digest is due when it has none, it is from another day, or it is 3 hours old and the stories changed.
export function digestsDue(lists, memo, now) {
  return Object.keys(AI_LISTS).filter((k) => {
    const items = lists[k] || []; if (!items.length) return false;
    const d = memo.d[k], sig = items.slice(0, 8).map((n) => n.link).join("|");
    return !d || d.day !== saDay(now) || (now - d.at > DIGEST_EVERY && d.sig !== sig);
  });
}

// One step of work (a batch of summaries, or else the digests that are due). Returns what it did.
export async function step(lists, memo, { now = Date.now(), timeoutMs = 22000 } = {}) {
  const todo = pendingStories(lists, memo).slice(0, BATCH);
  // A list with no digest at all gets one first, so the top line shows up without waiting for every summary.
  const firstDigest = Object.keys(AI_LISTS).some((k) => (lists[k] || []).length && !memo.d[k]);
  if (todo.length && !firstDigest) {
    const input = todo.map((t, i) => ({ id: i, list: AI_LISTS[t.k], headline: t.n.title, outlet: t.n.source || "", snippet: t.n.text || "" }));
    const got = await ask(SUMMARY_SYSTEM, JSON.stringify(input), SUMMARY_SCHEMA, timeoutMs);
    const byId = new Map((got.items || []).map((x) => [x.id, x]));
    todo.forEach((t, i) => {
      const x = byId.get(i) || { summary: "", urgent: null };
      let sum = clean(x.summary, 220);
      if (sum && sum.toLowerCase().replace(/\W+/g, "") === t.n.title.toLowerCase().replace(/\W+/g, "")) sum = "";   // only the headline again
      memo.s[t.n.link] = { sum, u: typeof x.urgent === "boolean" ? x.urgent : null, at: now };
    });
    return { summaries: todo.length };
  }
  const due = digestsDue(lists, memo, now).slice(0, 4);
  if (due.length) {
    const input = due.map((k) => ({
      list: k, about: AI_LISTS[k],
      stories: (lists[k] || []).slice(0, 12).map((n) => ({ headline: n.title, outlet: n.source || "", age: ageText(n.at, now), summary: (memo.s[n.link] || {}).sum || "" })),
    }));
    const got = await ask(DIGEST_SYSTEM, JSON.stringify(input), DIGEST_SCHEMA, timeoutMs);
    for (const k of due) {
      const x = (got.digests || []).find((d) => d.list === k);
      memo.d[k] = { text: clean(x && x.text, 400), at: now, day: saDay(now), sig: (lists[k] || []).slice(0, 8).map((n) => n.link).join("|") };
    }
    return { digests: due.length };
  }
  return {};
}

export function prune(memo, now = Date.now()) {
  for (const [k, v] of Object.entries(memo.s)) if (!v || now - (v.at || 0) > KEEP) delete memo.s[k];
  return memo;
}

// What /api/local-feeds adds to a list: each story's summary and (own lists only) whether it is urgent.
// isUrgentByWord is the word check from _local-feeds-shared.js, used when Claude has not looked yet.
export function decorate(k, items, memo, isUrgentByWord, now = Date.now()) {
  if (!Array.isArray(items)) return items;
  const own = URGENT_LISTS.includes(k);
  return items.map((n) => {
    const m = (memo && memo.s && memo.s[n.link]) || null;
    const recent = !n.at || now - Date.parse(n.at) < 36 * 3600e3;
    const urgent = own && recent && (m && typeof m.u === "boolean" ? m.u : isUrgentByWord(n, now));
    const out = Object.assign({}, n);
    if (m && m.sum) out.sum = m.sum;
    if (urgent) out.urgent = true;
    return out;
  });
}
// For /api/local-feeds: when the AI last ran and its last error, so a trustee can see why nothing shows.
export function aiStatus(memo) {
  if (!aiConfigured()) return { on: false };
  return { on: true, ran: memo && memo.ran ? new Date(memo.ran).toISOString() : "", err: (memo && memo.err) || "", summaries: memo && memo.s ? Object.keys(memo.s).length : 0 };
}
export function digests(memo, now = Date.now()) {
  const out = {};
  for (const [k, d] of Object.entries((memo && memo.d) || {})) if (d && d.text && now - d.at < 26 * 3600e3) out[k] = d.text;
  return out;
}
