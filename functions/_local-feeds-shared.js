// functions/_local-feeds-shared.js
// "Around Park Manor" — live local updates for the notices on the report page.
// Everything here is pure (no Netlify, no Blobs) so it can be tested on its own;
// functions/local-feeds.js does the caching and serves /api/local-feeds.
//
// Sources (all fetched server-side, so the page never talks to them directly):
//   outages  City of Cape Town service alerts — water, electricity, refuse, roads —
//            current planned + unplanned, published as JSON by the City's data-science
//            team (no key). Kept only when the alert's area is one of our suburbs.
//   warnings SA Weather Service CAP warnings (RSS + one small XML file per warning, no
//            key). Kept only while not expired and when an area names our municipality.
//   weather  Open-Meteo forecast for the complex's coordinates (no key).
//   traffic  TomTom Traffic Incident Details v5 in a box around the complex. Needs the
//            Netlify env var TOMTOM_API_KEY (free tier: 2 500 requests a day); skipped
//            quietly without it.
//   news     Any RSS/Atom feeds the trustees list (default: Cape Town ETC).

export const DEFAULTS = {
  on: true,
  area: "Table View",
  // City of Cape Town alert "area" names (upper case in the feed) that count as ours
  suburbs: ["TABLE VIEW", "FLAMINGO VLEI", "BLOUBERG RISE", "PARKLANDS", "SUNNINGDALE", "BAYSIDE"],
  lat: -33.824,
  lon: 18.494,
  radiusKm: 4,            // traffic box: this far each way from the complex
  warnArea: "Cape Town",  // SAWS warning areas must mention this
  news: ["https://www.capetownetc.com/feed/"],
  newsWords: "",          // optional: only headlines containing one of these words (comma-separated)
  show: { outages: true, warnings: true, weather: true, traffic: true, news: true },
};

export const SOURCES = {
  outages: { ttl: 10 * 60e3 },
  warnings: { ttl: 15 * 60e3 },
  weather: { ttl: 30 * 60e3 },
  traffic: { ttl: 10 * 60e3 },
  news: { ttl: 15 * 60e3 },
};

export const URLS = {
  outagesUnplanned: "https://service-alerts.cct-datascience.xyz/v1/coct-service_alerts-current-unplanned.json",
  outagesPlanned: "https://service-alerts.cct-datascience.xyz/v1/coct-service_alerts-current-planned.json",
  sawsRss: "http://caps.weathersa.co.za/Home/RssFeed",
  openMeteo: "https://api.open-meteo.com/v1/forecast",
  tomtom: "https://api.tomtom.com/traffic/services/5/incidentDetails",
};

const str = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const num = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : d; };
const httpUrl = (u) => { try { const x = new URL(String(u).trim()); return /^https?:$/.test(x.protocol) ? x.href : ""; } catch { return ""; } };
export const normName = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

// The trustees' saved settings ("local_feeds"), made safe and filled in with defaults.
export function cleanSettings(v) {
  v = v && typeof v === "object" ? v : {};
  const list = (x, n, f) => (Array.isArray(x) ? x : String(x || "").split(/[,\n]/)).map(f).filter(Boolean).slice(0, n);
  const show = Object.assign({}, DEFAULTS.show);
  if (v.show && typeof v.show === "object") for (const k of Object.keys(show)) if (k in v.show) show[k] = v.show[k] !== false;
  const suburbs = list(v.suburbs, 20, (s) => normName(s).slice(0, 40));
  const news = "news" in v ? list(v.news, 5, httpUrl) : DEFAULTS.news.slice();
  return {
    on: v.on !== false,
    area: str(v.area, 40) || DEFAULTS.area,
    suburbs: suburbs.length ? suburbs : DEFAULTS.suburbs.slice(),
    lat: num(v.lat, -35, -22, DEFAULTS.lat),
    lon: num(v.lon, 16, 33, DEFAULTS.lon),
    radiusKm: num(v.radiusKm, 1, 25, DEFAULTS.radiusKm),
    warnArea: str(v.warnArea, 40) || DEFAULTS.warnArea,
    news,
    newsWords: str(v.newsWords, 200),
    show,
  };
}

// ── City of Cape Town service alerts ────────────────────────────────────────
export function areaMatches(area, suburbs) {
  const a = normName(area); if (!a) return false;
  return suburbs.some((s) => s && (a === s || (" " + a + " ").includes(" " + s + " ")));
}
export function parseOutages(records, suburbs, now = Date.now()) {
  const out = [], seen = new Set();
  for (const r of Array.isArray(records) ? records : []) {
    if (!r || typeof r !== "object" || !areaMatches(r.area, suburbs)) continue;
    const id = String(r.Id ?? r.id ?? ""), same = normName([r.service_area, r.title, r.area, r.location, String(r.start_timestamp || "").slice(0, 10)].join(" "));
    if ((id && seen.has(id)) || seen.has(same)) continue; if (id) seen.add(id); seen.add(same);       // the City often lists one job twice
    const end = Date.parse(r.forecast_end_timestamp || "") || 0;
    const exp = Date.parse(r.expiry_date || "") || 0;
    if ((end && end < now - 2 * 3600e3) || (exp && exp < now)) continue;          // long over
    out.push({
      id, service: str(r.service_area, 40), title: str(r.title, 120), text: str(r.description, 300),
      area: str(r.area, 60), location: str(r.location, 160), planned: r.planned === true,
      start: str(r.start_timestamp, 40), end: str(r.forecast_end_timestamp, 40),
    });
  }
  out.sort((a, b) => (a.planned - b.planned) || String(b.start).localeCompare(String(a.start)));
  return out.slice(0, 12);
}

// ── Tiny XML helpers (RSS / Atom / CAP) — no dependencies ──────────────────
function decode(s) {
  return String(s || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&amp;/g, "&");
}
function tag(xml, name) { const m = new RegExp("<(?:\\w+:)?" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?" + name + ">", "i").exec(xml); return m ? m[1] : ""; }
function tags(xml, name) { const re = new RegExp("<(?:\\w+:)?" + name + "(?:\\s[^>]*)?>([\\s\\S]*?)</(?:\\w+:)?" + name + ">", "gi"), out = []; let m; while ((m = re.exec(xml))) out.push(m[1]); return out; }

export function parseFeed(xml, source = "") {
  xml = String(xml || "");
  const items = [];
  const isAtom = !/<item[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);
  const channelTitle = str(decode(tag(xml.replace(/<(item|entry)[\s>][\s\S]*$/i, ""), "title")), 60) || source;
  for (const raw of tags(xml, isAtom ? "entry" : "item")) {
    let link = decode(tag(raw, "link")).trim();
    if (!link) { const m = /<link[^>]*href="([^"]+)"/i.exec(raw); if (m) link = decode(m[1]); }
    const when = Date.parse(decode(tag(raw, "pubDate") || tag(raw, "published") || tag(raw, "updated") || tag(raw, "date")).trim()) || 0;
    const title = str(decode(tag(raw, "title")), 200);
    if (!title || !httpUrl(link)) continue;
    items.push({ title, link: httpUrl(link), at: when ? new Date(when).toISOString() : "", source: channelTitle, text: str(decode(tag(raw, "description") || tag(raw, "summary")), 220) });
  }
  return items;
}
export function pickNews(lists, words, now = Date.now()) {
  const ws = String(words || "").split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
  const all = [].concat(...lists).filter((n) => !n.at || now - Date.parse(n.at) < 3 * 86400e3)
    .filter((n) => !ws.length || ws.some((w) => (n.title + " " + n.text).toLowerCase().includes(w)));
  const seen = new Set();
  return all.filter((n) => !seen.has(n.link) && seen.add(n.link))
    .sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, 10);
}

// ── SA Weather Service CAP warnings ─────────────────────────────────────────
// The RSS lists every province's warnings; the file name starts with the province
// (WC_CAP_…). Only the Western Cape ones from the last 3 days are opened.
export function sawsCandidates(rssXml, now = Date.now()) {
  return parseFeed(rssXml).filter((i) => /\/WC_CAP_[^/]*\.xml$/i.test(i.link) && (!i.at || now - Date.parse(i.at) < 3 * 86400e3)).slice(0, 10).map((i) => i.link);
}
export function parseCap(xml, warnArea, now = Date.now(), link = "") {
  xml = String(xml || "");
  const info = tag(xml, "info") || xml;
  const expires = Date.parse(decode(tag(info, "expires")).trim()) || 0;
  if (expires && expires < now) return null;
  if (/^\s*cancel\s*$/i.test(decode(tag(xml, "msgType")))) return null;
  const areas = tags(info, "areaDesc").map((a) => decode(a).replace(/^M_/, "").trim()).filter(Boolean);
  const want = String(warnArea || "").toLowerCase();
  if (want && !areas.some((a) => a.toLowerCase().includes(want))) return null;
  const nearby = areas.filter((a) => a.toLowerCase().includes(want));
  return {
    id: str(decode(tag(xml, "identifier")), 120) || link,
    event: str(decode(tag(info, "event")), 80), headline: str(decode(tag(info, "headline")), 160),
    severity: str(decode(tag(info, "severity")), 20), text: str(decode(tag(info, "description")), 400),
    advice: str(decode(tag(info, "instruction")), 300),
    areas: nearby.slice(0, 6), onset: str(decode(tag(info, "onset") || tag(xml, "sent")), 40),
    expires: expires ? new Date(expires).toISOString() : "", link,
  };
}

// ── Open-Meteo ──────────────────────────────────────────────────────────────
export function openMeteoUrl(s) {
  const q = new URLSearchParams({
    latitude: String(s.lat), longitude: String(s.lon), timezone: "Africa/Johannesburg", forecast_days: "2", wind_speed_unit: "kmh",
    current: "temperature_2m,apparent_temperature,weather_code,wind_speed_10m,wind_gusts_10m,precipitation,is_day",
    daily: "weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,precipitation_sum,wind_gusts_10m_max,uv_index_max,sunset",
  });
  return URLS.openMeteo + "?" + q;
}
export function parseWeather(j) {
  if (!j || !j.current || !j.daily) throw new Error("weather: unexpected reply");
  const c = j.current, d = j.daily, day = (i) => ({
    date: d.time?.[i] || "", code: d.weather_code?.[i], max: d.temperature_2m_max?.[i], min: d.temperature_2m_min?.[i],
    rainChance: d.precipitation_probability_max?.[i], rainMm: d.precipitation_sum?.[i], gusts: d.wind_gusts_10m_max?.[i], uv: d.uv_index_max?.[i], sunset: d.sunset?.[i] || "",
  });
  return { now: { temp: c.temperature_2m, feels: c.apparent_temperature, code: c.weather_code, wind: c.wind_speed_10m, gusts: c.wind_gusts_10m, rain: c.precipitation, day: c.is_day !== 0 }, today: day(0), tomorrow: day(1) };
}

// ── TomTom traffic incidents ────────────────────────────────────────────────
const TT_KIND = { 0: "Incident", 1: "Accident", 2: "Fog", 3: "Dangerous conditions", 4: "Rain", 5: "Ice", 6: "Traffic jam", 7: "Lane closed", 8: "Road closed", 9: "Roadworks", 10: "Wind", 11: "Flooding", 14: "Broken-down vehicle" };
export function tomtomUrl(s, key) {
  const dLat = s.radiusKm / 111, dLon = s.radiusKm / (111 * Math.cos((s.lat * Math.PI) / 180));
  const bbox = [s.lon - dLon, s.lat - dLat, s.lon + dLon, s.lat + dLat].map((x) => x.toFixed(5)).join(",");
  const fields = "{incidents{properties{id,iconCategory,magnitudeOfDelay,events{description},startTime,endTime,from,to,length,delay,roadNumbers}}}";
  return URLS.tomtom + "?" + new URLSearchParams({ key, bbox, fields, language: "en-GB", timeValidityFilter: "present", categoryFilter: "1,3,6,7,8,9,11,14" });
}
export function parseTraffic(j) {
  const out = [];
  for (const inc of (j && Array.isArray(j.incidents)) ? j.incidents : []) {
    const p = inc && inc.properties; if (!p) continue;
    const cat = Number(p.iconCategory), mag = Number(p.magnitudeOfDelay) || 0;
    if (cat === 6 && mag < 3) continue;                                    // ordinary slow traffic: only the big jams
    if (cat === 9 && mag < 2 && !(p.roadNumbers || []).length) continue;  // minor side-street works
    out.push({
      id: str(p.id, 80), kind: TT_KIND[cat] || "Incident", cat, severity: mag,
      what: str((p.events || []).map((e) => e && e.description).filter(Boolean).join(", "), 160),
      road: str((p.roadNumbers || []).join(", "), 40), from: str(p.from, 80), to: str(p.to, 80),
      delayMin: p.delay ? Math.round(p.delay / 60) : 0, start: str(p.startTime, 40), end: str(p.endTime, 40),
    });
  }
  const rank = (x) => (x.cat === 1 || x.cat === 8 ? 0 : x.cat === 11 || x.cat === 3 ? 1 : 2);
  out.sort((a, b) => rank(a) - rank(b) || b.severity - a.severity || b.delayMin - a.delayMin);
  return out.slice(0, 8);
}
