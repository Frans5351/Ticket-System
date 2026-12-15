// functions/local-feeds.js
// Live local updates under the notices on the report page — City outages near the
// complex, SA Weather Service warnings, the weather and local news.
//
//   GET /api/local-feeds?prefix=   → { at, area, outages, warnings, weather, water, sea, beaches, traffic, myciti, refuse, fuel,
//                                     localNews, dunoonNews, news, joburgNews, tshwaneNews, gqeberhaNews, afriforumNews, digests, errors }
//
// News stories may carry also: [{source, link}] (the same story from other outlets), sum (a one-line
// summary) and urgent: true (our own lists only); digests is { list: "What's happening" text }.
// Summaries, digests and Claude's urgent verdicts come from the scheduled local-news-ai.js.
//
// Each source is fetched here (never by the page) and kept in Netlify Blobs with its
// own freshness: outages and news 5 min, warnings 15 min, weather 30 min.
// The first visitor after that refreshes it; everyone else gets the saved copy, so the
// outside services are asked at most a few times an hour whatever the traffic. A source
// that fails keeps showing its last good copy. What is fetched, and for where, is the
// settings row "local_feeds" (trustees edit it in Settings ▸ The report page ▸ Around us);
// see _local-feeds-shared.js for the sources and defaults.

import { getStore } from "@netlify/blobs";
import { getConfig } from "./_passkey-shared.js";
import {
  cleanSettings, SOURCES, URLS, parseOutages, parseFeed, pickNews, pickLocal, pickDunoon, pickJoburg, pickAfriforum, parseDams, parseRestrictionLevel, sawsCandidates, parseCap,
  openMeteoUrl, parseWeather, isUrgent,
  marineUrl, windUrl, parseSea, parseBeaches, pickSharks, parseRoadAlerts, pickTraffic, parseMyCiti, pickMyCiti, pickRefuse, pickFuel, nextFuelChange,
} from "./_local-feeds-shared.js";
import { MEMO_KEY, AI_LISTS, decorate, digests, aiStatus } from "./_news-ai.js";

export const config = { path: "/api/local-feeds" };

const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNwYWdjbXpobG5ndHF2cnlkenZpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg1MTA1OTgsImV4cCI6MjA5NDA4NjU5OH0.TfRrz2iUPFm7AUL55BRNJtyhNl--s8yBbtejcD9yjPU";
const UA = "ParkManorNoticeBoard/1.0";
const TIMEOUT_MS = 5000;
let budget = TIMEOUT_MS;       // per request; the scheduled refresh allows longer

async function get(url, kind = "json", ms = 0) {
  const r = await fetch(url, { headers: { "User-Agent": UA, Accept: kind === "json" ? "application/json" : "application/rss+xml, application/xml, text/xml, */*" }, signal: AbortSignal.timeout(Math.max(budget, ms)) });
  if (!r.ok) throw new Error(new URL(url).hostname + " " + r.status);
  return kind === "json" ? r.json() : r.text();
}

async function loadSettings(prefix) {
  const cfg = getConfig(), key = cfg.supaServiceKey || ANON_KEY;
  try {
    const r = await fetch(cfg.supaUrl + "/rest/v1/settings?select=value&key=eq." + encodeURIComponent(prefix + "local_feeds"), { headers: { apikey: key, Authorization: "Bearer " + key, Accept: "application/json" }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!r.ok) return cleanSettings(null);
    const rows = await r.json();
    let v = rows && rows[0] ? rows[0].value : null;
    if (typeof v === "string") { try { v = JSON.parse(v); } catch { v = null; } }
    return cleanSettings(v);
  } catch { return cleanSettings(null); }
}

// Another metro's list: its searches, kept when the headline names a council, politics or service word.
async function cityNews(feeds, words) {
  if (!feeds.length) return [];
  const got = await Promise.allSettled(feeds.map((u) => get(u, "text").then((x) => parseFeed(x, new URL(u).hostname))));
  if (got.every((x) => x.status === "rejected")) throw got[0].reason;
  return pickJoburg(got.filter((x) => x.status === "fulfilled").map((x) => x.value), words);
}
// Read several RSS feeds; fails only when every one of them fails.
async function feeds(urls) {
  if (!urls.length) return [];
  const got = await Promise.allSettled(urls.map((u) => get(u, "text").then((x) => parseFeed(x, new URL(u).hostname))));
  if (got.every((x) => x.status === "rejected")) throw got[0].reason;
  return got.filter((x) => x.status === "fulfilled").map((x) => x.value);
}
const val = (x) => (x.status === "fulfilled" ? x.value : null);
const FETCHERS = {
  async sea(s) {
    const [m, w] = await Promise.allSettled([get(marineUrl(s)), get(windUrl(s))]);
    if (m.status === "rejected" && w.status === "rejected") throw m.reason;
    return parseSea(val(m), val(w));
  },
  async beaches(s) {
    const [b, a, sh] = await Promise.allSettled([get(URLS.beaches), get(URLS.beachAlerts), feeds(s.sharkFeeds)]);
    if (b.status === "rejected") throw b.reason;
    return Object.assign(parseBeaches(b.value, val(a), s.beachCodes), { sharks: sh.status === "fulfilled" ? pickSharks(sh.value) : [] });
  },
  async traffic(s) {
    const [u, p, n] = await Promise.allSettled([get(URLS.outagesUnplanned), get(URLS.outagesPlanned), feeds(s.trafficFeeds)]);
    if ([u, p, n].every((x) => x.status === "rejected")) throw u.reason;
    const recs = [].concat(...[u, p].map((x) => (x.status === "fulfilled" && Array.isArray(x.value) ? x.value : [])));
    return { roads: parseRoadAlerts(recs, s.trafficSuburbs), news: n.status === "fulfilled" ? pickTraffic(n.value) : [] };
  },
  async myciti(s) {
    const [h, n] = await Promise.allSettled([get(URLS.myciti, "text", 15000), feeds(s.mycitiFeeds)]);
    if (h.status === "rejected" && n.status === "rejected") throw h.reason;
    return pickMyCiti(h.status === "fulfilled" ? parseMyCiti(h.value) : { diag: { err: String(h.reason && h.reason.message || h.reason).slice(0, 80) } }, val(n) || []);
  },
  async refuse(s) { return pickRefuse(await feeds(s.refuseFeeds)); },
  async fuel(s) { return { next: nextFuelChange(), news: pickFuel(await feeds(s.fuelFeeds)) }; },
  async outages(s) {
    const lists = await Promise.allSettled([get(URLS.outagesUnplanned), get(URLS.outagesPlanned)]);
    if (lists.every((x) => x.status === "rejected")) throw lists[0].reason;
    return parseOutages([].concat(...lists.map((x) => (x.status === "fulfilled" && Array.isArray(x.value) ? x.value : []))), s.suburbs);
  },
  async warnings(s) {
    const rss = await get(URLS.sawsRss.replace(/^http:/, "https:"), "text").catch(() => get(URLS.sawsRss, "text"));
    const links = sawsCandidates(rss);
    const caps = await Promise.allSettled(links.map((l) => get(l.replace(/^http:/, "https:"), "text").catch(() => get(l, "text")).then((x) => parseCap(x, s.warnArea, Date.now(), l))));
    const seen = new Set();
    return caps.filter((x) => x.status === "fulfilled" && x.value).map((x) => x.value)
      .filter((w) => { const k = w.event + "|" + w.expires; return !seen.has(k) && seen.add(k); }).slice(0, 5);
  },
  async weather(s) { return parseWeather(await get(openMeteoUrl(s))); },
  async water() {
    const [dams, lvl] = await Promise.allSettled([get(URLS.damLevels, "text"), get(URLS.restrictions, "text")]);
    if (dams.status === "rejected" && lvl.status === "rejected") throw dams.reason;
    return { dams: dams.status === "fulfilled" ? parseDams(dams.value) : null, level: lvl.status === "fulfilled" ? parseRestrictionLevel(lvl.value) : "" };
  },
  async localNews(s) {
    const urls = s.localFeeds.concat(s.news);
    if (!urls.length) return [];
    const got = await Promise.allSettled(urls.map((u) => get(u, "text").then((x) => parseFeed(x, new URL(u).hostname))));
    if (got.every((x) => x.status === "rejected")) throw got[0].reason;
    return pickLocal(got.filter((x) => x.status === "fulfilled").map((x) => x.value), s.localWords, Date.now(), s.show.dunoonNews ? s.dunoonWords : "");
  },
  async dunoonNews(s) {
    const own = s.dunoonFeeds, other = s.localFeeds.concat(s.news);
    if (!own.length && !other.length) return [];
    const read = (u) => get(u, "text").then((x) => parseFeed(x, new URL(u).hostname));
    const got = await Promise.allSettled(own.concat(other).map(read));
    if (got.every((x) => x.status === "rejected")) throw got[0].reason;
    const ok = (x) => (x.status === "fulfilled" ? x.value : []);
    return pickDunoon(got.slice(0, own.length).map(ok), got.slice(own.length).map(ok), s.dunoonWords, s.dunoonNot);
  },
  async afriforumNews(s) {
    if (!s.afriforumFeeds.length) return [];
    const got = await Promise.allSettled(s.afriforumFeeds.map((u) => get(u, "text").then((x) => parseFeed(x, new URL(u).hostname))));
    if (got.every((x) => x.status === "rejected")) throw got[0].reason;
    return pickAfriforum(got.filter((x) => x.status === "fulfilled").map((x) => x.value));
  },
  async tshwaneNews(s) { return cityNews(s.tshwaneFeeds, s.joburgWords + ", " + s.cityExtraWords); },
  async gqeberhaNews(s) { return cityNews(s.gqeberhaFeeds, s.joburgWords + ", " + s.cityExtraWords); },
  async joburgNews(s) {
    if (!s.joburgFeeds.length) return [];
    const got = await Promise.allSettled(s.joburgFeeds.map((u) => get(u, "text").then((x) => parseFeed(x, new URL(u).hostname))));
    if (got.every((x) => x.status === "rejected")) throw got[0].reason;
    return pickJoburg(got.filter((x) => x.status === "fulfilled").map((x) => x.value), s.joburgWords);
  },
  async news(s) {
    if (!s.news.length) return [];
    const got = await Promise.allSettled(s.news.map((u) => get(u, "text").then((x) => parseFeed(x, new URL(u).hostname))));
    if (got.every((x) => x.status === "rejected")) throw got[0].reason;
    return pickNews(got.filter((x) => x.status === "fulfilled").map((x) => x.value), s.newsWords);
  },
};

// The page's Refresh button (?fresh=1) re-reads these at once, not waiting for their 5-minute turn —
// but never more than once a minute each, however often it is pressed. Weather, sea, water and the
// slow SA Weather Service keep their own pace.
const FORCE = ["localNews", "dunoonNews", "news", "joburgNews", "tshwaneNews", "gqeberhaNews", "afriforumNews", "outages", "traffic", "myciti", "refuse", "fuel"];
const FORCE_MIN_MS = 60e3;

// Bring the cached copy for one scheme up to date (only the sources that are due) and return it.
export async function refresh(prefix, opts = {}) {
  const s = await loadSettings(prefix);
  if (!s.on) return { s, cache: null };
  const store = getStore("local-feeds"), key = "cache:" + (prefix || "_");
  const sig = JSON.stringify(s);
  let cache = null;
  try { cache = await store.get(key, { type: "json" }); } catch { cache = null; }
  if (!cache || cache.sig !== sig) cache = { sig, src: {} };       // settings changed: start again

  const now = Date.now(), early = opts.early || 0;
  const due = (k) => !cache.src[k] || now - (cache.src[k].at || 0) > SOURCES[k].ttl - early
    || (opts.force && FORCE.includes(k) && now - (cache.src[k].at || 0) > FORCE_MIN_MS);   // the Refresh button
  const todo = Object.keys(FETCHERS).filter((k) => s.show[k] && due(k));
  if (todo.length) {
    budget = opts.timeoutMs || TIMEOUT_MS;
    const res = await Promise.allSettled(todo.map((k) => FETCHERS[k](s)));
    todo.forEach((k, i) => {
      const prev = cache.src[k] || {};
      if (res[i].status === "fulfilled") cache.src[k] = { at: now, ok: now, data: res[i].value };
      else {
        const why = String((res[i].reason && (res[i].reason.name === "TimeoutError" ? "timed out" : res[i].reason.message)) || res[i].reason).slice(0, 80);
        console.warn("local-feeds", k, why);
        cache.src[k] = { at: now - SOURCES[k].ttl + 2 * 60e3, ok: prev.ok || 0, data: prev.data ?? null, err: why };   // try again in 2 minutes
      }
    });
    try { await store.setJSON(key, cache); } catch (e) { console.warn("local-feeds save", e && e.message); }
  }
  return { s, cache };
}

export default async function handler(req) {
  const url = new URL(req.url);
  const prefix = url.searchParams.get("prefix") || "";
  if (!/^([\w-]{1,40}:)?$/.test(prefix)) return json({ error: "bad prefix" }, 400);
  const fresh = url.searchParams.get("fresh") === "1";
  const { s, cache } = await refresh(prefix, { force: fresh });
  if (!cache) return json({ on: false, area: s.area });
  const out = { on: true, at: new Date().toISOString(), area: s.area, lat: s.lat, lon: s.lon, waterRules: s.show.water ? s.waterRules : null, errors: [] };
  let memo = null;
  try { memo = await getStore("local-feeds").get(MEMO_KEY, { type: "json" }); } catch { memo = null; }
  const now = Date.now();
  out.digests = digests(memo, now);
  out.ai = aiStatus(memo);
  for (const k of Object.keys(FETCHERS)) {
    const c = s.show[k] ? cache.src[k] : null;
    out[k] = c ? (k in AI_LISTS ? decorate(k, c.data, memo, isUrgent, now) : c.data) : null;
    if (!out[k] || !out[k].length) delete out.digests[k];
    if (c) out[k + "At"] = c.ok ? new Date(c.ok).toISOString() : "";
    if (c && c.err) out.errors.push(k + ": " + c.err);
  }
  return json(out, 200, fresh);
}

function json(body, status = 200, noCache = false) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": noCache ? "no-store" : "public, max-age=60", "X-Content-Type-Options": "nosniff" },
  });
}
