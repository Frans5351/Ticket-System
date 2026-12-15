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
//   news     Any RSS/Atom feeds the trustees list (default: Cape Town ETC).
//   water    City of Cape Town dam storage (the "This week's dam levels" page) and the restriction
//            level the City's "Water restrictions explained" page names (no key). The do's and
//            don'ts for each level are the trustees' own text in settings (default: Level 1, Dec 2026).
//   localNews  Stories about our own area: Google News and Bing News searches for Table View,
//            Blouberg and the suburbs around (no key), plus any story in the feeds above,
//            kept only when it names one of the local words. Goes back 7 days (LOCAL_DAYS;
//            it was 3 weeks, which let old stories through). Stories about Dunoon are left out here: they have their own list.
//   dunoonNews  Stories about Dunoon, the settlement next to Table View, in a list of their own:
//            a Google News search for Dunoon together with a Cape Town word (there is a town called
//            Dunoon in Scotland, which a plain search is full of) and a Bing News search for
//            Dunoon Cape Town, plus any story in the feeds above whose headline names Dunoon.
//            Scottish stories are dropped by word. Goes back 14 days (DUNOON_DAYS), since there are few.
//   joburgNews  One Johannesburg list: politics and council news (Google News searches for the City
//            of Johannesburg, its council and mayor, and the parties in it) plus the city's current
//            problems: power and water outages, roads, refuse (searches for outages in Joburg and for
//            City Power, Johannesburg Water, Rand Water, Pikitup and the JRA). Kept only when the
//            headline names a council, politics or service word, so event notices drop out. Last 7 days.
//   tshwaneNews, gqeberhaNews  Tshwane (Pretoria) and Gqeberha (Nelson Mandela Bay): city politics and
//            council plus service problems, picked like the Johannesburg list (pickJoburg). Last 7 days.
//   afriforumNews  AfriForum and Solidarity (Solidariteit) news: Google News in English and Afrikaans,
//            Bing. Kept when the headline or snippet names them (see pickAfriforum). Last 14 days.
//
// Direct sources (Dec 2026): besides the Google/Bing searches, the lists read NovaNews (where
// TygerBurger and Table Talk now publish: its Table View and Dunoon tag feeds and its main feed),
// Iliso Labantu News (a free Xhosa/English paper for Dunoon, Joe Slovo Park, Milnerton and Table View),
// the City of Cape Town's own media releases and SAPS statements (both through a Google News
// search on the City's / SAPS site, since neither publishes a feed of its own).
// The same story from several outlets is shown once, with the other outlets listed under it (groupSame).
// Stories in our own lists about a fire, shooting, protest and the like are flagged urgent (urgentWords),
// and functions/_news-ai.js adds a one-line summary per story and a short digest per list when an
// Anthropic API key is set.

// The Joburg words before outages were added (Dec 2026): a saved copy of exactly this is upgraded.
const OLD_JOBURG_WORDS = "council, councillor, councillors, mayor, mayoral, MMC, coalition, speaker, caucus, by-election, ANC, DA, EFF, ActionSA, Patriotic Alliance, PA, IFP, MK, budget, tariff, tariffs, municipal, metro, City of Johannesburg, City of Joburg, Joburg Water, Johannesburg Water, City Power, Mashaba, Gauteng";
export const DEFAULTS = {
  on: true,
  area: "Table View",
  // City of Cape Town alert "area" names (upper case in the feed) that count as ours
  suburbs: ["TABLE VIEW", "FLAMINGO VLEI", "BLOUBERG RISE", "PARKLANDS", "SUNNINGDALE", "BAYSIDE"],
  lat: -33.824,
  lon: 18.494,
  warnArea: "Cape Town",  // SAWS warning areas must mention this
  news: [
    "https://www.capetownetc.com/feed/",
    // City of Cape Town media releases (the City has no feed of its own)
    "https://news.google.com/rss/search?q=site%3Acapetown.gov.za%2Fmedia-and-news%20when%3A3d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
  ],
  newsWords: "",          // optional: only headlines containing one of these words (comma-separated)
  // The do's and don'ts the trustees keep up to date (City of Cape Town Level 1, from 1 Dec 2026)
  waterRules: {
    level: "Level 1",
    days: [2, 6],          // garden watering days (0 Sunday … 6 Saturday)
    can: [
      "Water the garden on Tuesdays and Saturdays only, before 09:00 or after 18:00, for up to one hour",
      "Wash cars with a bucket, or a high-pressure, low-volume spray",
      "Keep to about 85 litres per person per day, and cut your use by at least 10%",
    ],
    cant: [
      "No garden watering with municipal water between 09:00 and 18:00, or on other days",
      "No hosing down driveways, paving or pavements",
      "No leaving the pool uncovered when it is not in use",
    ],
  },
  localFeeds: [
    "https://news.google.com/rss/search?q=%22Table%20View%22%20OR%20Tableview%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://news.google.com/rss/search?q=Blouberg%20OR%20Bloubergstrand%20OR%20Parklands%20OR%20%22Big%20Bay%22%20OR%20Melkbosstrand%20OR%20Milnerton%20%22Cape%20Town%22%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://www.bing.com/news/search?q=%22Table+View%22+Cape+Town&format=rss",
    "https://www.bing.com/news/search?q=Blouberg+Cape+Town&format=rss",
    // NovaNews: TygerBurger and Table Talk stories (its Table View tag, and everything else filtered by our words)
    "https://novanews.co.za/tag/table-view/feed/",
    "https://novanews.co.za/feed/",
    // SAPS statements about our area
    "https://news.google.com/rss/search?q=site%3Asaps.gov.za%20(%22Table%20View%22%20OR%20Dunoon%20OR%20%22Du%20Noon%22%20OR%20Milnerton%20OR%20Blouberg%20OR%20Parklands%20OR%20Melkbosstrand)%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    // City of Cape Town media releases naming our area
    "https://news.google.com/rss/search?q=site%3Acapetown.gov.za%2Fmedia-and-news%20(%22Table%20View%22%20OR%20Blouberg%20OR%20Bloubergstrand%20OR%20Parklands%20OR%20Milnerton%20OR%20Dunoon%20OR%20Sunningdale%20OR%20Melkbosstrand)%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    // Iliso Labantu News, the free Xhosa/English community paper for Dunoon, Joe Slovo Park, Milnerton and Table View
    "https://www.isolabantunews.co.za/feed/",
    "https://news.google.com/rss/search?q=site%3Aisolabantunews.co.za%20when%3A14d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
  ],
  localWords: "Table View, Tableview, Blouberg, Bloubergstrand, Bloubergrant, Parklands, Sunningdale, Big Bay, Melkbosstrand, Milnerton, Bayside, Flamingo Vlei, West Beach, Sandown, Marine Drive, Otto du Plessis",
  dunoonFeeds: [
    "https://news.google.com/rss/search?q=(Dunoon%20OR%20%22Du%20Noon%22)%20(%22Cape%20Town%22%20OR%20%22Table%20View%22%20OR%20Milnerton%20OR%20MyCiTi%20OR%20%22Western%20Cape%22%20OR%20SAPS%20OR%20Blouberg)%20-Argyll%20-Scotland%20when%3A14d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://www.bing.com/news/search?q=Dunoon+%22Cape+Town%22&format=rss",
    "https://novanews.co.za/tag/dunoon/feed/",
    // Iliso Labantu News (community paper for Dunoon and around): its own feed, and Google's copy in case the site blocks us
    "https://www.isolabantunews.co.za/feed/",
    "https://news.google.com/rss/search?q=site%3Aisolabantunews.co.za%20(Dunoon%20OR%20%22Du%20Noon%22)%20when%3A14d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
  ],
  dunoonWords: "Dunoon, Du Noon",
  // Stories naming one of these are about Dunoon in Scotland, not ours
  dunoonNot: "Argyll, Bute, Scotland, Scottish, Cowal, Oban, Holy Loch, Helensburgh, Clyde, Glasgow, Highland, Burgh Hall, Scottish News, Dunoon Observer",
  // AfriForum and Solidarity (Solidariteit), the civic movement and trade union they belong to.
  // AfriForum's own English site feed has not been updated since 2024, so these are news searches.
  afriforumFeeds: [
    "https://news.google.com/rss/search?q=AfriForum%20when%3A14d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://news.google.com/rss/search?q=AfriForum%20OR%20Solidariteit%20when%3A14d&hl=af&gl=ZA&ceid=ZA%3Aaf",
    "https://news.google.com/rss/search?q=(%22Solidarity%20trade%20union%22%20OR%20%22Solidarity%20union%22%20OR%20%22Solidarity%20Movement%22%20OR%20%22Solidarity%20Fund%22%20OR%20%22Dirk%20Hermann%22%20OR%20%22Flip%20Buys%22%20OR%20Solidariteit%20OR%20%22trade%20union%20Solidarity%22)%20when%3A14d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://www.bing.com/news/search?q=AfriForum&format=rss",
    "https://www.bing.com/news/search?q=%22Solidarity+trade+union%22+OR+Solidariteit&format=rss",
  ],
  // Tshwane (Pretoria): city politics and council, and current service problems
  tshwaneFeeds: [
    "https://news.google.com/rss/search?q=(%22City%20of%20Tshwane%22%20OR%20%22Tshwane%20council%22%20OR%20%22Tshwane%20mayor%22%20OR%20%22Tshwane%20mayoral%22%20OR%20%22Tshwane%20coalition%22)%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://news.google.com/rss/search?q=(Tshwane%20OR%20Pretoria%20OR%20Centurion%20OR%20Mamelodi%20OR%20Soshanguve%20OR%20Hammanskraal)%20(outage%20OR%20outages%20OR%20%22power%20cut%22%20OR%20blackout%20OR%20%22no%20water%22%20OR%20%22water%20supply%22%20OR%20%22burst%20pipe%22%20OR%20sewage%20OR%20potholes%20OR%20%22service%20delivery%22%20OR%20strike)%20when%3A3d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
  ],
  // Gqeberha (Port Elizabeth, Nelson Mandela Bay metro): the same
  gqeberhaFeeds: [
    "https://news.google.com/rss/search?q=(%22Nelson%20Mandela%20Bay%22%20OR%20Gqeberha%20OR%20%22Port%20Elizabeth%22)%20(council%20OR%20councillor%20OR%20mayor%20OR%20coalition%20OR%20municipality%20OR%20metro)%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://news.google.com/rss/search?q=(%22Nelson%20Mandela%20Bay%22%20OR%20Gqeberha%20OR%20%22Port%20Elizabeth%22%20OR%20Kariega%20OR%20Uitenhage)%20(outage%20OR%20outages%20OR%20%22power%20cut%22%20OR%20blackout%20OR%20%22no%20water%22%20OR%20%22water%20supply%22%20OR%20%22burst%20pipe%22%20OR%20sewage%20OR%20potholes%20OR%20%22service%20delivery%22%20OR%20strike)%20when%3A3d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
  ],
  // headline words for the Tshwane and Gqeberha lists (on top of the Joburg ones: council, outage and so on)
  cityExtraWords: "Tshwane, Rooiwal, Hammanskraal, cholera, Nelson Mandela Bay, NMB, NMBM, Samwu, strike, sewage, drought, dam levels, water shedding, metro police",
  joburgFeeds: [
    "https://news.google.com/rss/search?q=(%22City%20of%20Johannesburg%22%20OR%20%22Joburg%20council%22%20OR%20%22Johannesburg%20council%22%20OR%20%22Joburg%20mayor%22%20OR%20%22Johannesburg%20mayor%22%20OR%20%22Joburg%20mayoral%22)%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://news.google.com/rss/search?q=(Joburg%20OR%20Johannesburg)%20(council%20OR%20councillor%20OR%20coalition%20OR%20MMC%20OR%20ActionSA%20OR%20ANC%20OR%20DA%20OR%20EFF%20OR%20%22by-election%22%20OR%20budget)%20when%3A7d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    // current problems: power and water outages, roads, refuse (City Power, Johannesburg Water, Rand Water, Eskom, JRA, Pikitup)
    "https://news.google.com/rss/search?q=(Joburg%20OR%20Johannesburg%20OR%20Soweto%20OR%20Midrand%20OR%20Randburg%20OR%20Sandton)%20(outage%20OR%20outages%20OR%20%22power%20cut%22%20OR%20blackout%20OR%20%22no%20water%22%20OR%20%22water%20supply%22%20OR%20%22burst%20pipe%22%20OR%20%22load%20reduction%22%20OR%20sinkhole%20OR%20potholes%20OR%20%22traffic%20lights%22%20OR%20%22service%20delivery%22)%20when%3A3d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
    "https://news.google.com/rss/search?q=(%22City%20Power%22%20OR%20%22Johannesburg%20Water%22%20OR%20%22Joburg%20Water%22%20OR%20%22Rand%20Water%22%20OR%20Pikitup%20OR%20%22Johannesburg%20Roads%20Agency%22)%20when%3A3d&hl=en-ZA&gl=ZA&ceid=ZA%3Aen",
  ],
  joburgWords: "council, councillor, councillors, mayor, mayoral, MMC, coalition, speaker, caucus, by-election, ANC, DA, EFF, ActionSA, Patriotic Alliance, PA, IFP, MK, budget, tariff, tariffs, municipal, metro, City of Johannesburg, City of Joburg, Joburg Water, Johannesburg Water, City Power, Mashaba, Gauteng, outage, outages, power cut, power cuts, power outage, blackout, blackouts, no power, no electricity, electricity, substation, cable theft, load reduction, load shedding, Eskom, water, no water, water outage, water outages, water supply, water cut, water cuts, burst pipe, pipe burst, reservoir, Rand Water, sewage, sinkhole, pothole, potholes, traffic lights, JRA, Pikitup, refuse, service delivery, protest, protests, flood, flooding, fire, crisis",
  show: { outages: true, warnings: true, weather: true, water: true, localNews: true, dunoonNews: true, news: true, joburgNews: true, tshwaneNews: true, gqeberhaNews: true, afriforumNews: true },
};

// How long each copy is kept before it is fetched again. The scheduled refresh runs every 5 minutes
// and fetches a little early, so news and outages are never more than about 5 minutes old.
export const SOURCES = {
  outages: { ttl: 5 * 60e3 },
  warnings: { ttl: 15 * 60e3 },
  weather: { ttl: 30 * 60e3 },
  water: { ttl: 3 * 3600e3 },
  localNews: { ttl: 5 * 60e3 },
  dunoonNews: { ttl: 5 * 60e3 },
  joburgNews: { ttl: 5 * 60e3 },
  afriforumNews: { ttl: 5 * 60e3 },
  tshwaneNews: { ttl: 5 * 60e3 },
  gqeberhaNews: { ttl: 5 * 60e3 },
  news: { ttl: 5 * 60e3 },
};

export const URLS = {
  outagesUnplanned: "https://service-alerts.cct-datascience.xyz/v1/coct-service_alerts-current-unplanned.json",
  outagesPlanned: "https://service-alerts.cct-datascience.xyz/v1/coct-service_alerts-current-planned.json",
  sawsRss: "http://caps.weathersa.co.za/Home/RssFeed",
  damLevels: "https://www.capetown.gov.za/Family%20and%20home/residential-utility-services/residential-water-and-sanitation-services/this-weeks-dam-levels",
  restrictions: "https://www.capetown.gov.za/family-and-home/greener-living/water-wise-in-the-home/water-restrictions-explained/",
  openMeteo: "https://api.open-meteo.com/v1/forecast",
};

const str = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").replace(/\s+/g, " ").trim().slice(0, n);
const num = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : d; };
const httpUrl = (u) => { try { const x = new URL(String(u).trim()); return /^https?:$/.test(x.protocol) ? x.href : ""; } catch { return ""; } };
export const normName = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]+/g, " ").trim();

function cleanWater(w) {
  const D = DEFAULTS.waterRules;
  if (!w || typeof w !== "object") return JSON.parse(JSON.stringify(D));
  const lines = (x) => (Array.isArray(x) ? x : String(x || "").split("\n")).map((l) => str(l, 160)).filter(Boolean).slice(0, 10);
  const days = (Array.isArray(w.days) ? w.days : []).map(Number).filter((d) => d >= 0 && d <= 6);
  return { level: str(w.level, 30), days: [...new Set(days)].sort(), can: lines(w.can), cant: lines(w.cant) };
}

// A saved list that is just the earlier default gets the current default (which adds the direct sources).
const sameList = (a, b) => a.length === b.length && a.every((x, i) => x === httpUrl(b[i]));
// The trustees' saved settings ("local_feeds"), made safe and filled in with defaults.
export function cleanSettings(v) {
  v = v && typeof v === "object" ? v : {};
  const list = (x, n, f) => (Array.isArray(x) ? x : String(x || "").split(/[,\n]/)).map(f).filter(Boolean).slice(0, n);
  const show = Object.assign({}, DEFAULTS.show);
  if (v.show && typeof v.show === "object") for (const k of Object.keys(show)) if (k in v.show) show[k] = v.show[k] !== false;
  const suburbs = list(v.suburbs, 20, (s) => normName(s).slice(0, 40));
  // A saved list that is exactly the old default (Cape Town ETC only) gets the City media releases added too.
  let news = "news" in v ? list(v.news, 5, httpUrl) : DEFAULTS.news.slice();
  if (news.length === 1 && news[0] === DEFAULTS.news[0]) news = DEFAULTS.news.slice();
  return {
    on: v.on !== false,
    area: str(v.area, 40) || DEFAULTS.area,
    suburbs: suburbs.length ? suburbs : DEFAULTS.suburbs.slice(),
    lat: num(v.lat, -35, -22, DEFAULTS.lat),
    lon: num(v.lon, 16, 33, DEFAULTS.lon),
    warnArea: str(v.warnArea, 40) || DEFAULTS.warnArea,
    news,
    newsWords: str(v.newsWords, 200),
    waterRules: cleanWater(v.waterRules),
    localFeeds: "localFeeds" in v && ![4, 8].some((n) => sameList(list(v.localFeeds, 10, httpUrl), DEFAULTS.localFeeds.slice(0, n))) ? list(v.localFeeds, 10, httpUrl) : DEFAULTS.localFeeds.slice(),
    localWords: str(v.localWords, 400) || DEFAULTS.localWords,
    dunoonFeeds: "dunoonFeeds" in v && ![2, 3].some((n) => sameList(list(v.dunoonFeeds, 6, httpUrl), DEFAULTS.dunoonFeeds.slice(0, n))) ? list(v.dunoonFeeds, 6, httpUrl) : DEFAULTS.dunoonFeeds.slice(),
    dunoonWords: str(v.dunoonWords, 200) || DEFAULTS.dunoonWords,
    dunoonNot: DEFAULTS.dunoonNot,
    joburgFeeds: "joburgFeeds" in v && !sameList(list(v.joburgFeeds, 6, httpUrl), DEFAULTS.joburgFeeds.slice(0, 2)) ? list(v.joburgFeeds, 6, httpUrl) : DEFAULTS.joburgFeeds.slice(),
    tshwaneFeeds: "tshwaneFeeds" in v ? list(v.tshwaneFeeds, 6, httpUrl) : DEFAULTS.tshwaneFeeds.slice(),
    gqeberhaFeeds: "gqeberhaFeeds" in v ? list(v.gqeberhaFeeds, 6, httpUrl) : DEFAULTS.gqeberhaFeeds.slice(),
    afriforumFeeds: "afriforumFeeds" in v ? list(v.afriforumFeeds, 8, httpUrl) : DEFAULTS.afriforumFeeds.slice(),
    joburgWords: (str(v.joburgWords, 1200) && str(v.joburgWords, 1200) !== OLD_JOBURG_WORDS) ? str(v.joburgWords, 1200) : DEFAULTS.joburgWords,
    cityExtraWords: DEFAULTS.cityExtraWords,
    // sea, beaches, traffic, MyCiTi, refuse and fuel (see the end of this file)
    beachCodes: list(v.beachCodes, 8, (c) => (/^[A-Z0-9]{2,12}$/.test(str(c, 12).toUpperCase()) ? str(c, 12).toUpperCase() : "")).length ? list(v.beachCodes, 8, (c) => (/^[A-Z0-9]{2,12}$/.test(str(c, 12).toUpperCase()) ? str(c, 12).toUpperCase() : "")) : DEFAULTS.beachCodes.slice(),
    trafficSuburbs: list(v.trafficSuburbs, 50, (x) => normName(x).slice(0, 40)).length ? list(v.trafficSuburbs, 50, (x) => normName(x).slice(0, 40)) : DEFAULTS.trafficSuburbs.slice(),
    sharkFeeds: DEFAULTS.sharkFeeds.slice(), trafficFeeds: DEFAULTS.trafficFeeds.slice(), mycitiFeeds: DEFAULTS.mycitiFeeds.slice(),
    refuseFeeds: DEFAULTS.refuseFeeds.slice(), fuelFeeds: DEFAULTS.fuelFeeds.slice(),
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

// Outlet names as people know them: "Dunoon Archives | NovaNews" → "NovaNews", "https://novanews.co.za/" → "NovaNews".
const KNOWN = { "novanews.co.za": "NovaNews", "capetownetc.com": "Cape Town ETC", "capetown.gov.za": "City of Cape Town", "saps.gov.za": "SAPS", "isolabantunews.co.za": "Iliso Labantu", "Iliso Labantu News": "Iliso Labantu", "South African Police Service": "SAPS" };
export function niceSource(s) {
  s = String(s || "").trim();
  if (/\|/.test(s)) s = s.split("|").pop().trim();
  const host = s.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/.*$/, "");
  return KNOWN[s] || KNOWN[host] || (/^[\w-]+(\.[\w-]+)+$/.test(host) && !/\s/.test(s) ? host : s);
}
export function parseFeed(xml, source = "") {
  xml = String(xml || "");
  const items = [];
  const isAtom = !/<item[\s>]/i.test(xml) && /<entry[\s>]/i.test(xml);
  const channelTitle = niceSource(str(decode(tag(xml.replace(/<(item|entry)[\s>][\s\S]*$/i, ""), "title")), 60) || source);
  for (const raw of tags(xml, isAtom ? "entry" : "item")) {
    let link = decode(tag(raw, "link")).trim();
    if (!link) { const m = /<link[^>]*href="([^"]+)"/i.exec(raw); if (m) link = decode(m[1]); }
    const when = Date.parse(decode(tag(raw, "pubDate") || tag(raw, "published") || tag(raw, "updated") || tag(raw, "date")).trim()) || 0;
    let title = str(decode(tag(raw, "title")), 200);
    const src = str(decode(tag(raw, "source")), 60);                                      // Google News <source>, Bing <News:Source>
    if (src && title.endsWith(" - " + src)) title = title.slice(0, -(src.length + 3)).trim();
    title = title.replace(/\s+Date Published\s+\d{4}\/\d{2}\/\d{2}\s+Details$/i, "").replace(/\s+-\s+SAPS$/, "").trim();   // SAPS page titles
    if (!title || !httpUrl(link)) continue;
    const desc = decode(tag(raw, "description") || tag(raw, "summary")).replace(/\s*The post .{0,300}? appeared first on .{0,80}?\.?\s*$/i, "");   // WordPress footer
    const text = /news\.google\./i.test(link) ? "" : str(desc, 220);   // Google's description is only the headline again
    items.push({ title, link: httpUrl(link), at: when ? new Date(when).toISOString() : "", source: niceSource(src) || channelTitle, text });
  }
  return items;
}
export function pickNews(lists, words, now = Date.now()) {
  const ws = String(words || "").split(",").map((w) => w.trim().toLowerCase()).filter(Boolean);
  const all = [].concat(...lists).filter((n) => n.at && now - Date.parse(n.at) < 3 * 86400e3)
    .filter((n) => !ws.length || ws.some((w) => (n.title + " " + n.text).toLowerCase().includes(w)));
  return newestFirstUnique(all, 12);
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

// ── Our own area's news ─────────────────────────────────────────────────────
export function localWordsRe(words) {
  const ws = String(words || "").split(",").map((w) => w.trim()).filter(Boolean)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "[\\s-]*"));
  return ws.length ? new RegExp("(^|[^a-z])(" + ws.join("|") + ")($|[^a-z])", "i") : null;
}
// ── The same story from several outlets, shown once ─────────────────────────
// Headlines are compared by their meaningful words: two stories are the same when most of the
// words of the shorter headline are in the other one too. The newest copy is kept and the others
// are listed under it as also: [{ source, link }].
const STOP = new Set(("A AN THE AND OR OF IN ON AT TO FOR FROM WITH BY AS IS ARE WAS WERE BE BEEN AFTER OVER INTO ITS IT THIS THAT NEW NEWS SAYS SAID HAS HAVE HAD WILL CAN NOT NO BUT ABOUT UP OUT " +
  "CAPE TOWN CITY TABLE VIEW DUNOON NOON JOBURG JOHANNESBURG WESTERN SOUTH AFRICA AFRICAN COUNCIL POLICE SAPS").split(" "));   // words every story in a list shares
const STEM = (w) => w.replace(/(ING|ED|ES|S)$/, "");
export function titleWords(title) {
  return new Set(normName(title).split(" ").filter((w) => w.length > 2 && !STOP.has(w)).map(STEM));
}
export function sameStory(a, b) {
  const A = a instanceof Set ? a : titleWords(a), B = b instanceof Set ? b : titleWords(b);
  if (!A.size || !B.size) return false;
  let both = 0; for (const w of A) if (B.has(w)) both++;
  const small = Math.min(A.size, B.size);
  return (both >= 3 && both / small >= 0.6) || (small <= 3 && both === small && small >= 2);
}
export function groupSame(items) {
  const out = [];
  for (const x of items) {
    const w = titleWords(x.title);
    const g = out.find((o) => o.link === x.link || ((!o.at || !x.at || Math.abs(Date.parse(o.at) - Date.parse(x.at)) < 3 * 86400e3) && sameStory(o._w, w)));
    if (!g) { out.push(Object.assign({}, x, { _w: w })); continue; }
    if (g.link === x.link || (g.also || []).some((y) => y.link === x.link)) continue;
    if (!g.text && x.text) g.text = x.text;                               // keep a snippet if any copy has one
    if (normName(x.source) === normName(g.source) || (g.also || []).some((y) => normName(y.source) === normName(x.source))) continue;
    (g.also = g.also || []).push({ source: x.source, link: x.link });
  }
  return out.map((o) => { delete o._w; if (o.also) o.also = o.also.slice(0, 5); return o; });
}
const newestFirstUnique = (items, n) =>
  groupSame(items.slice().sort((a, b) => String(b.at).localeCompare(String(a.at)))).slice(0, n);

// ── Urgent local stories (shown in red at the top of their list) ────────────
export const URGENT_WORDS = "fire, fires, blaze, shack fire, shooting, shootings, shot, gunfire, gunman, murder, murdered, killed, stabbed, stabbing, protest, protests, protesters, unrest, riot, violence, looting, flood, flooding, floods, evacuate, evacuated, evacuation, gas leak, explosion, hijack, hijacking, hijacked, armed robbery, hostage, missing child, drowned, drowning, road closed, road closure, shutdown, taxi strike, taxi violence, manhunt, wanted, warning";
export function isUrgent(n, now = Date.now(), hours = 36) {
  if (n.at && now - Date.parse(n.at) > hours * 3600e3) return false;
  const re = localWordsRe(URGENT_WORDS);
  return !!(re && re.test(n.title));
}
// How far back the two local lists go. Stories without a date are left out of every news list,
// since they could be years old (Franco saw old stories, 2026-12-15).
export const LOCAL_DAYS = 7, DUNOON_DAYS = 14;
// notWords: stories naming one of these are left out (Dunoon stories, which have their own list)
export function pickLocal(lists, words, now = Date.now(), notWords = "") {
  const re = localWordsRe(words); if (!re) return [];
  const not = localWordsRe(notWords);
  return newestFirstUnique([].concat(...lists)
    .filter((n) => n.at && now - Date.parse(n.at) < LOCAL_DAYS * 86400e3 && re.test(n.title + " " + n.text) && !(not && not.test(n.title + " " + n.text)) && !/\btable view (?:for|in|of|mode|option|layout)\b|etherscan|spreadsheet|database/i.test(n.title)), 15);
}
// Dunoon: everything its own searches find (they already ask for Dunoon with a Cape Town word), and from
// the other feeds only stories that name Dunoon. Scottish Dunoon stories are dropped either way.
export function pickDunoon(ownLists, otherLists, words, notWords, now = Date.now()) {
  const re = localWordsRe(words); if (!re) return [];
  const not = localWordsRe(notWords);
  const recent = (n) => n.at && now - Date.parse(n.at) < DUNOON_DAYS * 86400e3;
  const ours = (n) => !(not && not.test(n.title + " " + n.text + " " + n.source));
  const own = [].concat(...ownLists).filter((n) => recent(n) && ours(n) && (re.test(n.title + " " + n.text) || /news\.google\./i.test(n.link)));
  const other = [].concat(...otherLists).filter((n) => recent(n) && ours(n) && re.test(n.title + " " + n.text));
  return newestFirstUnique(own.concat(other), 10);
}

// AfriForum and Solidarity: stories from the last 14 days whose headline or snippet names AfriForum,
// Solidariteit, or Solidarity (capital S, as the union's name; "in solidarity with" stays out) together
// with a word tying it to the movement or to South Africa.
const AF_RE = /afri\s?forum|solidariteit|kallie kriel|dirk hermann|flip buys/i;
const SOL_RE = /\bSolidarity\b/;
const SOL_CTX = /trade union|Hermann|Buys|AfriForum|Afrikaans|Afrikaner|South Africa|Eskom|Transnet|Sasol|Orania|employment equity|\bBEE\b|Solidarity union/i;
export function pickAfriforum(lists, now = Date.now()) {
  return newestFirstUnique([].concat(...lists).filter((n) => {
    if (!n.at || now - Date.parse(n.at) > 14 * 86400e3) return false;
    const t = n.title + " " + n.text;
    return AF_RE.test(t) || (SOL_RE.test(t) && !/in solidarity|solidarity with/i.test(n.title) && !/Poland|Polish|Wa[lł][eę]sa|Gda[nń]sk|Nigeria|Cuba|Palestin|Gaza|Venezuela/i.test(t) && SOL_CTX.test(t));
  }), 15);
}

// Joburg: stories from the last 7 days whose headline names a council or politics word.
export function pickJoburg(lists, words, now = Date.now()) {
  const re = localWordsRe(words); if (!re) return [];
  return newestFirstUnique([].concat(...lists).filter((n) => n.at && now - Date.parse(n.at) < 7 * 86400e3 && re.test(n.title)), 15);
}

// ── Water: dam levels and the restriction level, read off the City's own pages ───────
const pageText = (html) => decode(String(html || "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<\/(td|th|tr|p|div|h\d|li)>/gi, " | ")).replace(/\s+/g, " ");
export function parseDams(html) {
  const t = pageText(html);
  const m = /%\s*Storage[\s|]*([\d]{1,3}(?:[.,]\d)?)/i.exec(t);
  if (!m) return null;
  const pct = parseFloat(m[1].replace(",", "."));
  if (!(pct >= 0 && pct <= 110)) return null;
  const d = /Current Dam Water Levels\s*-\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i.exec(t);
  const wk = /Weekly levels[\s\S]{0,400}?Total Stored Ml[\s|]*([\d ]{3,12}?)\s*\|[\s|]*([\d ]{3,12}?)\s*\|/i.exec(t);
  const num = (x) => parseInt(String(x).replace(/\D/g, ""), 10) || 0;
  return {
    pct, date: d ? d[3] + "-" + d[2].padStart(2, "0") + "-" + d[1].padStart(2, "0") : "",
    trend: wk && num(wk[1]) && num(wk[2]) ? (num(wk[1]) < num(wk[2]) ? "down" : num(wk[1]) > num(wk[2]) ? "up" : "same") : "",
  };
}
export function parseRestrictionLevel(html) {
  const t = pageText(html);
  const m = /Level\s*([0-9]{1,2}[A-Ba-b]?)\s+water restrictions[^.|]{0,80}?(?:in place|apply|applies|effect|from)/i.exec(t) || /(?:currently|now) on Level\s*([0-9]{1,2}[A-Ba-b]?)/i.exec(t);
  return m ? "Level " + m[1].toUpperCase() : "";
}

// ── Around the house: sea and beach, traffic, MyCiTi, refuse and the fuel price (Dec 2026) ─────────
// All free and keyless:
//   sea      Open-Meteo marine (waves, swell, sea temperature, sea level incl. tides) for the sea off the
//            complex, and Open-Meteo forecast for the wind and UV. The tide times come from the modelled
//            sea level, so they are approximate (to within about half an hour).
//   beaches  The City's Cape Town Beach Alerts site (beachalerts.capetown.gov.za): the latest water-quality
//            sample and the 365-day rating for our nearest beaches, and its coastal alerts (red tide, wrecks,
//            closures). Shark Spotters only work on the False Bay and Peninsula beaches and publish no open
//            feed, so for sharks there is a news search for shark sightings on our side of the coast.
//   traffic  City service alerts for roads (roadworks, closures) in and around our suburbs, plus news
//            searches for crashes and closures on our roads (N1, N7, R27, Marine Drive, Otto du Plessis…).
//   myciti   MyCiTi's own website: the service alerts in its header and its media releases, plus a news search.
//   refuse   City media releases and news about refuse collection (festive season, public holidays, drop-offs).
//            The collection days themselves are the trustees' weekly reminders on the page.
//   fuel     News searches for the monthly petrol and diesel price change.
URLS.marine = "https://marine-api.open-meteo.com/v1/marine";
URLS.beaches = "https://beachalerts.capetown.gov.za/api/beaches";
URLS.beachAlerts = "https://beachalerts.capetown.gov.za/api/alerts";
URLS.myciti = "https://www.myciti.org.za/en/contact/media-releases/";
const GN = (q) => "https://news.google.com/rss/search?q=" + encodeURIComponent(q) + "&hl=en-ZA&gl=ZA&ceid=ZA%3Aen";
Object.assign(DEFAULTS, {
  // Beach Alerts codes, nearest first: Table View, Big Bay, Small Bay, Milnerton Lighthouse, Melkbosstrand
  beachCodes: ["XCN06", "XCN12", "CN37", "XCN04", "XCN07"],
  sharkFeeds: [GN('shark (Blouberg OR Bloubergstrand OR "Table View" OR "Big Bay" OR Melkbosstrand OR Milnerton OR "West Coast" OR "Cape Town") when:14d')],
  // City road alerts in these suburbs count as "our roads" (wider than the outage suburbs: where people drive)
  trafficSuburbs: ["TABLE VIEW", "FLAMINGO VLEI", "BLOUBERG RISE", "PARKLANDS", "SUNNINGDALE", "BAYSIDE", "BLOUBERGRANT", "BLOUBERGSTRAND", "BIG BAY", "WEST BEACH", "SANDDRIFT", "MILNERTON", "MILNERTON RIDGE", "MONTAGUE GARDENS", "MARCONI BEAM", "JOE SLOVO PARK", "DUNOON", "KILLARNEY GARDENS", "MELKBOSSTRAND", "SUMMER GREENS", "RUGBY", "BROOKLYN", "YSTERPLAAT", "CENTURY CITY", "RIVERGATE", "POTSDAM", "SUNSET BEACH", "VAN RIEBEECKSTRAND", "WOODBRIDGE ISLAND", "TYGERHOF", "PHOENIX", "SANDOWN", "PAARDEN EILAND", "MAITLAND"],
  trafficFeeds: [
    GN('(N1 OR N7 OR R27 OR M5 OR "Marine Drive" OR "Otto du Plessis" OR "Koeberg Road" OR "Blaauwberg Road" OR "Potsdam Road" OR "Racecourse Road") "Cape Town" (crash OR collision OR accident OR "road closed" OR "road closure" OR "lane closure" OR overturned OR traffic OR congestion OR "traffic lights") when:2d'),
    GN('("Table View" OR Milnerton OR Parklands OR Blouberg OR Bloubergstrand OR "Montague Gardens" OR Dunoon OR Melkbosstrand OR "Century City") (crash OR collision OR accident OR "road closed" OR "road closure" OR overturned OR traffic OR roadworks) when:3d'),
  ],
  mycitiFeeds: [GN("MyCiTi when:7d")],
  refuseFeeds: [
    GN('site:capetown.gov.za/media-and-news (refuse OR waste OR "drop-off" OR landfill OR "Christmas boxes") when:45d'),
    GN('"refuse collection" "Cape Town" when:21d'),
  ],
  fuelFeeds: [
    GN('(petrol OR diesel OR "fuel price" OR "fuel prices") ("South Africa" OR "South African" OR "South Africans" OR Wandayi OR "Central Energy Fund" OR "Automobile Association" OR motorists) when:10d'),
    GN('("petrol price" OR "diesel price" OR "fuel price") (rand OR "cents a litre" OR "c/l" OR Gauteng OR inland OR coastal) when:10d'),
  ],
});
Object.assign(DEFAULTS.show, { sea: true, beaches: true, traffic: true, myciti: true, refuse: true, fuel: true });
Object.assign(SOURCES, { sea: { ttl: 30 * 60e3 }, beaches: { ttl: 60 * 60e3 }, traffic: { ttl: 5 * 60e3 }, myciti: { ttl: 10 * 60e3 }, refuse: { ttl: 60 * 60e3 }, fuel: { ttl: 60 * 60e3 } });
// ── Sea: waves, sea temperature, tides, wind and UV ──
export function marineUrl(s) {
  const q = new URLSearchParams({
    latitude: String(s.lat), longitude: String(s.lon), timezone: "Africa/Johannesburg", forecast_days: "3", cell_selection: "sea",
    current: "wave_height,wave_direction,wave_period,swell_wave_height,swell_wave_period,swell_wave_direction,sea_surface_temperature",
    hourly: "sea_level_height_msl",
  });
  return URLS.marine + "?" + q;
}
export function windUrl(s) {
  const q = new URLSearchParams({
    latitude: String(s.lat), longitude: String(s.lon), timezone: "Africa/Johannesburg", forecast_days: "2", wind_speed_unit: "kmh",
    current: "wind_speed_10m,wind_direction_10m,wind_gusts_10m,uv_index,is_day",
    hourly: "wind_speed_10m,wind_direction_10m,wind_gusts_10m",
    daily: "uv_index_max,wind_speed_10m_max,wind_gusts_10m_max,wind_direction_10m_dominant",
  });
  return URLS.openMeteo + "?" + q;
}
const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
export const compass = (deg) => (Number.isFinite(Number(deg)) && deg !== null ? POINTS[Math.round(((Number(deg) % 360) + 360) % 360 / 22.5) % 16] : "");
// High and low tides from the hourly sea level: each turning point, its time refined between the hours.
export function tideTurns(times, levels, fromLocal = "") {
  const out = [];
  for (let i = 1; i < (levels || []).length - 1; i++) {
    const a = levels[i - 1], b = levels[i], c = levels[i + 1];
    if (![a, b, c].every((x) => typeof x === "number")) continue;
    const high = b > a && b >= c, low = b < a && b <= c;
    if (!high && !low) continue;
    const den = a - 2 * b + c, off = den ? Math.max(-0.5, Math.min(0.5, (a - c) / (2 * den))) : 0;
    const t = Date.parse(times[i] + ":00Z") + off * 3600e3;                     // local time handled as if UTC
    const at = new Date(t).toISOString().slice(0, 16);
    if (fromLocal && at < fromLocal) continue;
    if (out.length && out[out.length - 1].type === (high ? "high" : "low")) continue;
    out.push({ type: high ? "high" : "low", at, h: Math.round((b - (off * (a - c)) / 4) * 100) / 100 });
  }
  return out.slice(0, 4);
}
export function parseSea(marine, wind) {
  const out = {};
  if (marine && marine.current) {
    const m = marine.current;
    Object.assign(out, { waves: m.wave_height, wavePeriod: m.wave_period, waveDir: compass(m.wave_direction), swell: m.swell_wave_height, swellPeriod: m.swell_wave_period, swellDir: compass(m.swell_wave_direction), seaTemp: m.sea_surface_temperature });
    const h = marine.hourly || {};
    out.tides = tideTurns(h.time || [], h.sea_level_height_msl || [], String(m.time || "").slice(0, 16));
  }
  if (wind && wind.current) {
    const w = wind.current, d = wind.daily || {}, h = wind.hourly || {};
    // this afternoon (12:00–18:00), when the wind usually picks up
    const today = String(w.time || "").slice(0, 10), pm = [];
    (h.time || []).forEach((t, i) => { if (t.slice(0, 10) === today && t.slice(11, 13) >= "12" && t.slice(11, 13) <= "18") pm.push(i); });
    const max = (arr) => pm.reduce((m, i) => (typeof arr?.[i] === "number" && arr[i] > m ? arr[i] : m), 0);
    const pmPeak = pm.reduce((best, i) => (best < 0 || (h.wind_speed_10m?.[i] || 0) > (h.wind_speed_10m?.[best] || 0) ? i : best), -1);
    Object.assign(out, {
      wind: w.wind_speed_10m, windDir: compass(w.wind_direction_10m), gusts: w.wind_gusts_10m, uv: w.uv_index, uvMax: d.uv_index_max?.[0],
      pmWind: pm.length ? max(h.wind_speed_10m) : null, pmGusts: pm.length ? max(h.wind_gusts_10m) : null, pmDir: pmPeak >= 0 ? compass(h.wind_direction_10m?.[pmPeak]) : "",
      tomorrowWind: d.wind_speed_10m_max?.[1], tomorrowDir: compass(d.wind_direction_10m_dominant?.[1]), tomorrowUv: d.uv_index_max?.[1],
    });
  }
  if (!Object.keys(out).length) throw new Error("sea: unexpected reply");
  return out;
}

// ── Beaches: the City's water-quality samples and coastal alerts for our beaches ──
export function parseBeaches(list, alerts, codes, now = Date.now()) {
  const all = Array.isArray(list) ? list : (list && Array.isArray(list.beaches) ? list.beaches : []);
  if (!all.length) throw new Error("beaches: unexpected reply");
  const want = codes.map((c) => String(c).toUpperCase());
  const beaches = all.filter((b) => b && want.includes(String(b.code).toUpperCase()))
    .sort((a, b) => want.indexOf(String(a.code).toUpperCase()) - want.indexOf(String(b.code).toUpperCase()))
    .map((b) => ({
      name: str(b.name, 60).replace(/^Tableview$/i, "Table View"), code: str(b.code, 12), flag: str(b.shortTermFlag || b.currentStatus, 12).toLowerCase(),
      rating: str(b.longTermFlag, 20), sampled: str(b.lastSampleDate, 10), cfu: typeof b.enterococci === "number" ? b.enterococci : null,
      link: "https://beachalerts.capetown.gov.za" + (/^\/[\w-]+$/.test(String(b.detailUrl || "")) ? b.detailUrl : ""),
    }));
  const al = (Array.isArray(alerts) ? alerts : []).filter((a) => a && (a.affectedBeachCodes || []).some((c) => want.includes(String(c).toUpperCase())))
    .filter((a) => !a.activeUntil || Date.parse(a.activeUntil) > now)
    .map((a) => ({
      title: str(a.title, 160), text: str(a.message, 400), kind: str(a.subtype, 40), from: str(a.activeFrom, 40),
      water: /affected/i.test(String(a.seawaterState)) && !/unaffected/i.test(String(a.seawaterState)),
      beaches: (a.affectedBeachCodes || []).map((c) => { const b = beaches.find((x) => x.code.toUpperCase() === String(c).toUpperCase()); return b ? b.name : ""; }).filter(Boolean),
    })).slice(0, 6);
  return { beaches, alerts: al };
}
const SEA_RE = /sight|spotted|seen|beach|swimm|surf|bather|kayak|diver|ocean|sea\b|NSRI|bite|attack|great white|white shark|bronze whaler|sevengill|cow shark|warning|flag|whale/i;
const SA_COAST_RE = /Cape Town|Western Cape|South Africa|Blouberg|Table View|Big Bay|Melkbos|Milnerton|Muizenberg|False Bay|Fish Hoek|Clifton|Camps Bay|Llandudno|Hout Bay|Kommetjie|Noordhoek|Simon'?s Town|Gansbaai|Mossel Bay|Plett|Hermanus|Langebaan|Yzerfontein|Strand|Gordon'?s Bay|NSRI|Shark Spotters|IOL|News24|Cape Argus|Cape Times|Tabletalk|NovaNews|Daily Maverick|TimesLIVE|SABC|EWN|The South African/i;
export function pickSharks(lists, now = Date.now()) {
  return newestFirstUnique([].concat(...lists).filter((n) => (!n.at || now - Date.parse(n.at) < 14 * 86400e3) && /shark/i.test(n.title) && SEA_RE.test(n.title + " " + n.text) && SA_COAST_RE.test(n.title + " " + n.text + " " + n.source) && !/loan shark|card shark|shark tank|rugby|currie cup|urc\b|challenge cup|bulls|stormers|lions|sharks (?:beat|win|lose|thrash|edge|fall|claim|sign|coach|player|squad|match|clash|game)|vs\.? sharks|sharks vs|durban/i.test(n.title)), 5);
}

// ── Traffic: City road alerts around us and news of crashes and closures ──
const ROAD_SERVICE = /road|traffic|transport|myciti|stormwater/i;
export function parseRoadAlerts(records, suburbs, now = Date.now()) {
  const roads = (Array.isArray(records) ? records : []).filter((r) => r && ROAD_SERVICE.test(String(r.service_area || "")) && !/water\s*&|sanitation/i.test(String(r.service_area || "")));
  return parseOutages(roads, suburbs, now).map((o) => Object.assign(o, { service: o.service.replace(/\s*(&|and)\s*Stormwater$/i, "") }));
}
const TRAFFIC_RE = /crash|collision|accident|overturn|road closed|road closure|closures?\b|lane|traffic|congestion|gridlock|roadworks|road works|detour|delays?|pile-?up|pedestrian (?:killed|knocked)|truck|bus (?:crash|accident)|knocked down|hit-and-run|signals? out|traffic lights/i;
export function pickTraffic(lists, now = Date.now()) {
  return newestFirstUnique([].concat(...lists).filter((n) => (!n.at || now - Date.parse(n.at) < 3 * 86400e3) && TRAFFIC_RE.test(n.title)), 10);
}

// ── MyCiTi: the alerts in its site header and its media releases ──
function lines(html) {
  return decode(String(html || "").replace(/<(script|style)[\s\S]*?<\/\1>/gi, " ").replace(/<(br|\/p|\/h\d|\/li|\/div|\/a|\/span)\b[^>]*>/gi, "\n").replace(/<[^>]+>/g, "\n"))
    .split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
}
export function parseMyCiti(html, now = Date.now()) {
  html = String(html || "");
  // Header "Service Alerts": text, then date (dd/mm/yyyy) and time (hh:mm). Read from the alerts panel when it can be found.
  const at = html.search(/id=["']nav-alerts["']/i), end = at >= 0 ? html.slice(at + 10).search(/id=["']nav-(announcements|search|journey)["']/i) : -1;
  const alertHtml = at >= 0 ? html.slice(at, end > 0 ? at + 10 + end : at + 30000) : "";
  const alerts = [];
  const L = lines(alertHtml);
  for (let i = 0; i + 1 < L.length; i++) {
    const d = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(L[i + 1]);
    if (!d || L[i].length < 12 || /^\d/.test(L[i]) && /^\d{1,2}:\d{2}$/.test(L[i])) continue;
    const t = /^(\d{1,2}):(\d{2})$/.exec(L[i + 2] || "");
    const iso = d[3] + "-" + d[2].padStart(2, "0") + "-" + d[1].padStart(2, "0") + "T" + (t ? t[1].padStart(2, "0") + ":" + t[2] : "12:00") + ":00+02:00";
    if (now - Date.parse(iso) > 21 * 86400e3) continue;
    alerts.push({ title: str(L[i], 300), at: new Date(Date.parse(iso)).toISOString(), link: URLS.myciti, source: "MyCiTi", text: "", alert: true });
  }
  // Media releases: links to /en/contact/media-releases/<slug>/ holding a heading, a date (yyyy-mm-dd) and a summary.
  const rel = [], seen = new Set();
  const re = /<a\b[^>]*href=["']((?:https?:\/\/(?:www\.)?myciti\.org\.za)?\/en\/contact\/media-releases\/[\w-]+\/?)["'][^>]*>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = re.exec(html))) {
    const link = new URL(m[1], "https://www.myciti.org.za").href;
    if (seen.has(link)) continue;
    const L2 = lines(m[2]);
    const di = L2.findIndex((x) => /^\d{4}-\d{2}-\d{2}$/.test(x));
    if (di < 1) continue;
    seen.add(link);
    const when = Date.parse(L2[di] + "T12:00:00+02:00");
    if (now - when > 30 * 86400e3) continue;
    rel.push({ title: str(L2.slice(0, di).join(" "), 200), link, at: new Date(when).toISOString(), source: "MyCiTi", text: str(L2.slice(di + 1).join(" "), 220) });
  }
  return { alerts: alerts.slice(0, 6), releases: rel.slice(0, 8), diag: { bytes: html.length, alertPanel: at >= 0, links: (html.match(/media-releases\/[\w-]+/g) || []).length } };
}
export function pickMyCiti(site, lists, now = Date.now()) {
  const news = [].concat(...lists).filter((n) => (!n.at || now - Date.parse(n.at) < 7 * 86400e3) && /myciti/i.test(n.title));
  return { alerts: site.alerts || [], news: newestFirstUnique((site.releases || []).concat(news), 10), site: site.diag || null };
}

// ── Refuse collection notices ──
export function pickRefuse(lists, now = Date.now()) {
  return newestFirstUnique([].concat(...lists).filter((n) => (!n.at || now - Date.parse(n.at) < 45 * 86400e3) && /refuse|waste|\bbins?\b|collection|drop-?off|landfill|recycl|christmas box/i.test(n.title) && !/waste\s?water|court|dispute|tender/i.test(n.title)), 6);
}

// ── Fuel price news ──
const SA_FUEL_RE = /South Africa|\bSA\b|Mzansi|Wandayi|Mantashe|Central Energy Fund|\bCEF\b|\bR\d|\d+c\b|c\/l|cents a litre|rand\b|Gauteng|inland|coastal|Eskom|taxi fares|January|February|March|April|May|June|July|August|September|October|November|December|month-end|slate/i;
const SA_OUTLETS = /^(IOL|News24|MyBroadband|BusinessTech|The Citizen|TimesLIVE|Sowetan|Daily Maverick|EWN|eNCA|SABC News|Moneyweb|Fin24|Stuff South Africa|Cars\.co\.za|TopAuto|CAR magazine|CarMag|Daily Investor|BusinessLIVE|Business Day|The South African|Briefly|Cape Times|Cape Argus|Polity|Engineering News|Food For Mzansi|Howl\.Link|Kormorant News|HeraldLIVE|Netwerk24|Maroela Media|Rapport|Die Burger|SAnews|South African Government|Gov\.za|Wheels24|Arrive Alive|AA South Africa)\b/i;
export function pickFuel(lists, now = Date.now()) {
  return newestFirstUnique([].concat(...lists).filter((n) => (!n.at || now - Date.parse(n.at) < 10 * 86400e3) && /petrol|diesel|fuel price|fuel prices|fuel levy|paraffin|pump price/i.test(n.title) && !/\b(Kenya|Nigeria|India|Pakistan|UK|Britain|British|Australia|Zimbabwe|Zambia|Namibia|Botswana|Malawi|Ghana|Cairo|Egypt|Barbados|Dutch|Netherlands|Taiwan|Taipei|Philippines|Malaysia|Ireland|Irish|US|America|Canada|Jamaica|Trinidad|New Zealand|NZ)\b/.test(n.title) && (SA_FUEL_RE.test(n.title) || SA_OUTLETS.test(n.source || "")) && !/\d+p\b|pence|\bUK\b|Britain|CMA|Jamaica|Starcom|Express|ODT/i.test(n.title + " " + (n.source || ""))), 8);
}
// The new prices take effect on the first Wednesday of each month (announced a few days before).
export function nextFuelChange(now = Date.now()) {
  const d = new Date(now + 2 * 3600e3);                      // South African date
  for (let k = 0; k < 2; k++) {
    const y = d.getUTCFullYear(), mo = d.getUTCMonth() + k;
    const first = new Date(Date.UTC(y, mo, 1)), wd = first.getUTCDay();
    const wed = new Date(Date.UTC(y, mo, 1 + ((3 - wd + 7) % 7)));
    const iso = wed.toISOString().slice(0, 10);
    if (iso >= d.toISOString().slice(0, 10)) return iso;
  }
  return "";
}
