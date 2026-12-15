// functions/public-tickets.js
// The "current issues" list on the public report page (?report), and what a
// resident may do there without logging in.
//
//   GET  /api/public-tickets?prefix=          → the public tickets, sanitised
//   GET  /api/public-tickets?prefix=&all=1    → signed-in staff only: every issue, any status, each with onList
//   POST /api/public-tickets {action, id, …}  → add an update / report it fixed
//   GET  /api/public-tickets?prefix=&photo=<ticket>&p=<photo>&size=thumb|full
//                                             → one photo a trustee has approved
//
// A ticket is on the list when it is PUBLIC — it was logged through the report
// form, or a trustee ticked "Visible to everyone" on it — and it is not closed.
// "Done" is a status of its own: the work is finished and residents see that
// (step 5 of 5) until a trustee closes the ticket, which takes it off the list.
//
// What leaves this function: number, title, category, unit, status, dates, the
// description, the public updates, the "expected by" date a trustee set, and
// the photos a trustee has ticked for the report page (ticket.publicPhotos —
// nothing is shown until a trustee ticks it; ticket.afterPhotos marks the ones
// of the finished job). NEVER the reporter's name, phone or email, the internal
// log, quotes, documents, or any photo that was not ticked.
//
// Public updates are kept apart from the ticket itself, in settings rows keyed
// "tpub:<ticket row id>" = { updates:[{ts,text,by,role}], fixed:{at,by,text}|null },
// so a trustee saving the ticket in the tracker can never overwrite a
// resident's update (and the other way round).
//
// Residents can: add an update, and say "this has been fixed" — which flags the
// ticket for a trustee to confirm by closing it. They cannot close it.
// Trustees / admin / managing agent (signed in) can: reply publicly ("reply")
// and clear a wrong "fixed" flag ("notfixed").
//
// "Me too": a resident taps once to say they have the same problem, instead of
// logging it again ("metoo"; "unmetoo" takes it back). Kept in the same tpub
// row as metoo:[{d,ts,unit}] — d is a random id the page keeps on that phone so
// one phone counts once. Everyone sees only the COUNT; the units (when the
// phone remembers one from a meter reading) go to signed-in trustees only.

import { jsonResponse, errorResponse, getConfig, verifySessionJwt } from "./_passkey-shared.js";
import { sendEmail, emailConfigError } from "./_email-shared.js";

export const config = { path: "/api/public-tickets" };

const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNwYWdjbXpobG5ndHF2cnlkenZpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg1MTA1OTgsImV4cCI6MjA5NDA4NjU5OH0.TfRrz2iUPFm7AUL55BRNJtyhNl--s8yBbtejcD9yjPU";
const KEEP_CLOSED_DAYS = 0;        // closed tickets leave the list at once ("Done" is what residents see first)
const MAX_UPDATES = 40;          // per ticket
const MIN_GAP_MS = 15 * 1000;    // between public updates on one ticket
const MAX_METOO = 60;            // per ticket
const MAX_PHOTOS = 6;            // per ticket, on the public list
const PHOTO_ID = /^[\w.-]{3,80}$/;
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/gif"];   // never SVG or HTML
const STATUS_LABEL = { open: "Open", awaiting_quote: "Obtaining quotes", awaiting_trustee_approval: "Awaiting trustee approval", work_in_progress: "Work in progress", done: "Done", on_hold: "On hold", closed: "Closed" };
const HIDDEN_CATEGORIES = ["Water Reading", "Electricity Reading"];

async function supa(cfg, path, init = {}) {
  const key = cfg.supaServiceKey || ANON_KEY;
  const r = await fetch(cfg.supaUrl + path, { ...init, headers: { apikey: key, Authorization: "Bearer " + key, "Content-Type": "application/json", ...(init.headers || {}) } });
  if (!r.ok) throw new Error("Supabase " + r.status + ": " + (await r.text()).slice(0, 200));
  const t = await r.text();
  return t ? JSON.parse(t) : null;
}
const normStatus = (s) => (s === "resolved" ? "closed" : s === "in_progress" || !STATUS_LABEL[s] ? "open" : s);
const validPrefix = (p) => /^([\w-]{1,40}:)?$/.test(p);
const inScheme = (id, prefix) => (prefix ? id.startsWith(prefix) : !id.includes(":"));
const clean = (s, max) => String(s == null ? "" : s).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, "").trim().slice(0, max);
const looksLikeEmail = (s) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || "").trim());

function isPublic(d) {
  if (!d || (d.type && d.type !== "maintenance") || d.parentId) return false;       // not action items / sub-tickets
  if (d.deleted || d.archived || HIDDEN_CATEGORIES.includes(d.category)) return false;
  return d.public === true || (d.public !== false && d.createdViaPublicForm === true);
}
function closedAt(d) { return (d.dateClosed ? Date.parse(d.dateClosed) : 0) || Number(d.updated) || Number(d.added) || 0; }
function onList(d, now) {
  if (!isPublic(d)) return false;
  if (normStatus(d.status) === "on_hold") return false;                               // parked by the trustees: off the list until it is picked up again
  return normStatus(d.status) !== "closed" || (KEEP_CLOSED_DAYS > 0 && now - closedAt(d) <= KEEP_CLOSED_DAYS * 86400000);
}
// The photos a trustee ticked, limited to ones still attached to the ticket.
function publicPhotoIds(d) {
  const linked = Array.isArray(d.linkedDocIds) ? d.linkedDocIds.map(String) : [];
  return [...new Set((Array.isArray(d.publicPhotos) ? d.publicPhotos : []).map(String))].filter((x) => PHOTO_ID.test(x) && linked.includes(x)).slice(0, MAX_PHOTOS);
}
const validDay = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(String(v || "")) && !isNaN(Date.parse(v + "T00:00:00Z")) ? String(v) : "");
// What residents may see of the quotes and proposals on a ticket that is awaiting trustee approval — only when a
// trustee has switched it on for that ticket (publicQuotes). Supplier, amount and how many trustees have approved;
// never the document, never who approved or declined, never a decline reason.
function publicItems(d, invBy) {
  const votes = (id) => (Array.isArray(d.approvals) ? d.approvals : []).filter((a) => a && a.quoteId === id).length;
  const num = (v) => (typeof v === "number" && isFinite(v) ? v : (typeof v === "string" && v.trim() !== "" && isFinite(Number(v)) ? Number(v) : null));
  const out = [];
  (Array.isArray(d.linkedDocIds) ? d.linkedDocIds : []).map(String).forEach((id) => { const v = invBy[id]; if (v && v.docType === "Quote") out.push({ kind: "Quote", name: clean(v.company || v.name || "Quote", 120), amount: num(v.amount), approvals: votes(id) }); });
  if (d.quotes && typeof d.quotes === "object") Object.keys(d.quotes).forEach((k) => { const q = d.quotes[k]; if (q && q.status === "submitted") out.push({ kind: "Quote", name: clean(q.byName || "Supplier", 120), amount: num(q.amount), approvals: votes("supquote_" + k) }); });
  (Array.isArray(d.criteria) ? d.criteria : []).forEach((c) => { if (c && c.id && String(c.text || "").trim()) out.push({ kind: "Proposal", name: clean(c.text, 300), amount: null, approvals: votes(c.id) }); });
  return out.slice(0, 12);
}
const showsItems = (d) => d && d.publicQuotes === true && normStatus(d.status) === "awaiting_trustee_approval";
function shape(id, prefix, d, pub, staffView, invBy) {
  const status = normStatus(d.status), p = pub || {}, finished = status === "closed" || status === "done";
  const metoo = (Array.isArray(p.metoo) ? p.metoo : []).filter((m) => m && m.d);
  const out = {
    id: prefix ? id.slice(prefix.length) : id,
    number: d.ticketNumber == null ? null : d.ticketNumber,
    title: clean(d.title, 200), category: clean(d.category, 60), unit: clean(d.unit, 30),
    status, statusLabel: STATUS_LABEL[status], urgent: d.priority === "urgent" && !finished,
    logged: Number(d.added) || (d.dateOpen ? Date.parse(d.dateOpen) : 0) || 0,
    closed: status === "closed" ? closedAt(d) : 0,
    desc: clean(d.desc, 1200),
    fixed: !finished && p.fixed ? { at: Number(p.fixed.at) || 0, by: clean(p.fixed.by, 60) } : null,
    // An update a trustee has hidden is kept (it is part of the ticket's history) but only signed-in staff get it back.
    updates: (Array.isArray(p.updates) ? p.updates : []).filter((u) => u && (staffView || !u.hidden)).slice(-MAX_UPDATES).map((u) => {
      const o = { ts: Number(u.ts) || 0, text: clean(u.text, 600), by: clean(u.by, 60), role: u.role === "trustee" ? "trustee" : "resident", kind: u.kind === "fixed" || u.kind === "notfixed" ? u.kind : "" };
      if (staffView) { if (u.hidden) o.hidden = true; if (u.ref) o.ref = clean(u.ref, 40); }
      return o;
    }),
    metoo: metoo.length,
    expected: finished ? "" : validDay(d.expectedBy),
    photos: (() => { const after = (Array.isArray(d.afterPhotos) ? d.afterPhotos : []).map(String); return publicPhotoIds(d).map((x) => ({ id: x, after: after.includes(x) })); })(),
  };
  if (showsItems(d)) { const items = publicItems(d, invBy || {}); if (items.length) { out.items = items; out.need = 3; } }
  if (staffView) out.metooUnits = [...new Set(metoo.map((m) => cleanUnit(m.unit)).filter(Boolean))];
  return out;
}
const cleanUnit = (u) => { const s = clean(u, 12); return /^[\w ]{1,12}$/.test(s) ? s : ""; };
// Signed-in trustee / admin / managing agent, proven by a real session token (never "open" just because the site has no sessions).
function isStaffView(cfg, token) {
  if (!cfg.jwtSecret || !token) return false;
  const s = verifySessionJwt(cfg, String(token));
  return !!s && ["admin", "trustee", "management"].includes(String(s.role || ""));
}
async function loadPub(cfg, rowId) {
  const rows = await supa(cfg, "/rest/v1/settings?key=eq." + encodeURIComponent("tpub:" + rowId) + "&select=value&limit=1");
  let v = rows && rows[0] ? rows[0].value : null;
  if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { v = null; } }
  return v && typeof v === "object" ? v : { updates: [], fixed: null };
}
async function savePub(cfg, rowId, value) {
  await supa(cfg, "/rest/v1/settings?on_conflict=key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ key: "tpub:" + rowId, value }) });
}
function staff(cfg, token) {
  if (!cfg.jwtSecret) return { ok: true, name: "" };                 // site has no server sessions — same openness as the rest of the app
  const s = verifySessionJwt(cfg, String(token || ""));
  if (!s) return { ok: false, error: "Please sign out and sign in again, then retry." };
  if (!["admin", "trustee", "management"].includes(String(s.role || ""))) return { ok: false, error: "Not allowed for this user." };
  return { ok: true, name: clean(s.name || s.username, 60) };
}

// Every issue in the scheme, whatever its status and whether or not residents see it — for signed-in
// trustees / admin / managing agent, who see them on the report page grouped by status (Franco, Dec 2026).
// Same tickets as the main app's maintenance list: not action items, sub-tickets, deleted/archived ones or meter readings.
function onStaffList(d) {
  if (!d || (d.type && d.type !== "maintenance") || d.parentId) return false;
  return !(d.deleted || d.archived || HIDDEN_CATEGORIES.includes(d.category));
}
async function list(cfg, prefix, staffView, all) {
  const [tickets, pubs] = await Promise.all([
    supa(cfg, "/rest/v1/tickets?select=id,data"),
    supa(cfg, "/rest/v1/settings?key=like." + encodeURIComponent("tpub:*") + "&select=key,value"),
  ]);
  const pubBy = {};
  (pubs || []).forEach((r) => { let v = r.value; if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { v = null; } } if (v) pubBy[String(r.key).slice(5)] = v; });
  const now = Date.now();
  const rows = (tickets || []).filter((r) => r && r.data && inScheme(String(r.id), prefix) && (all ? onStaffList(r.data) : onList(r.data, now)));
  // Quote documents are only looked up for tickets whose trustees chose to show them, and only the few fields shown.
  const invBy = {}, want = [];
  rows.forEach((r) => { if (showsItems(r.data)) (Array.isArray(r.data.linkedDocIds) ? r.data.linkedDocIds : []).map(String).forEach((x) => { if (/^[\w.-]{3,80}$/.test(x) && want.length < 60) want.push(x); }); });
  if (want.length) {
    try {
      const inv = await supa(cfg, "/rest/v1/invoices?id=in.(" + want.map((x) => '"' + prefix + x + '"').map(encodeURIComponent).join(",") + ")&select=id,docType:data->>docType,company:data->>invCompany,name:data->>name,amount:data->amount");
      (inv || []).forEach((v) => { if (v && v.id) invBy[String(v.id).slice(prefix.length)] = v; });
    } catch (e) { /* the list still shows; the quotes are simply left out */ }
  }
  // Signed-in staff (all=1) see every image attached to every ticket, not only the ones ticked for residents.
  const imgBy = {};
  if (all && staffView) {
    const ids = [...new Set(rows.flatMap((r) => (Array.isArray(r.data.linkedDocIds) ? r.data.linkedDocIds : []).map(String)).filter((x) => PHOTO_ID.test(x)))];
    for (let i = 0; i < ids.length; i += 40) {
      try {
        const chunk = ids.slice(i, i + 40);
        const meta = await supa(cfg, "/rest/v1/invoices?id=in.(" + chunk.map((x) => '"' + prefix + x + '"').map(encodeURIComponent).join(",") + ")&select=id,type:data->>type");
        (meta || []).forEach((m) => { if (m && m.id && IMAGE_TYPES.includes(String(m.type || "").toLowerCase())) imgBy[String(m.id).slice(prefix.length)] = true; });
      } catch (e) { /* the list still shows; those pictures are simply left out */ }
    }
  }
  const out = rows.map((r) => {
    const t = shape(String(r.id), prefix, r.data, pubBy[r.id], staffView, invBy);
    if (all) {
      t.onList = onList(r.data, now);
      if (staffView) {
        const have = new Set(t.photos.map((p) => p.id)), after = (Array.isArray(r.data.afterPhotos) ? r.data.afterPhotos : []).map(String);
        (Array.isArray(r.data.linkedDocIds) ? r.data.linkedDocIds : []).map(String).forEach((x) => { if (imgBy[x] && !have.has(x)) { have.add(x); t.photos.push({ id: x, after: after.includes(x), staff: true }); } });
        t.photos = t.photos.slice(0, 40);
      } else if (!t.onList) t.photos = [];
    }
    return t;
  });
  const fin = (t) => (t.status === "closed" || t.status === "done" ? 1 : 0);
  out.sort((a, b) => fin(a) - fin(b) || (b.urgent - a.urgent) || b.logged - a.logged);
  return jsonResponse(200, { ok: true, keepClosedDays: KEEP_CLOSED_DAYS, tickets: out });
}

// One approved photo. The ticket must be on the public list and the photo ticked by a trustee;
// only real image types are served (decoded from the stored copy, or handed over to the
// project's own public storage bucket).
function fromDataUrl(v) {
  const m = /^data:([\w/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(v || ""));
  if (!m || !IMAGE_TYPES.includes(m[1].toLowerCase())) return null;
  return { type: m[1].toLowerCase(), bytes: Buffer.from(m[2], "base64") };
}
const imageResponse = (img, priv) => new Response(img.bytes, { status: 200, headers: { "Content-Type": img.type, "Cache-Control": priv ? "private, no-store" : "public, max-age=86400", "X-Content-Type-Options": "nosniff", "Content-Disposition": "inline" } });
const noPhoto = () => new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
async function servePhoto(cfg, prefix, ticketId, photoId, size, staffView) {
  if (!/^[\w.-]{3,80}$/.test(ticketId) || !PHOTO_ID.test(photoId)) return noPhoto();
  const rowId = prefix + ticketId;
  const rows = await supa(cfg, "/rest/v1/tickets?id=eq." + encodeURIComponent(rowId) + "&select=id,data&limit=1");
  const d = rows && rows[0] && rows[0].data;
  const linked = d && Array.isArray(d.linkedDocIds) ? d.linkedDocIds.map(String) : [];
  const allowed = d && (staffView ? linked.includes(photoId) : (onList(d, Date.now()) && publicPhotoIds(d).includes(photoId)));
  if (!allowed) return noPhoto();
  const invRow = encodeURIComponent(prefix + photoId);
  // the small fields first — the full picture can be megabytes
  const meta = await supa(cfg, "/rest/v1/invoices?id=eq." + invRow + "&select=id,thumb:data->>thumb,type:data->>type,url:data->>url&limit=1");
  const m = meta && meta[0];
  if (!m) return noPhoto();
  if (size === "thumb") { const t = fromDataUrl(m.thumb); if (t) return imageResponse(t, staffView); }
  const type = String(m.type || "").toLowerCase();
  if (m.url && IMAGE_TYPES.includes(type) && String(m.url).startsWith(String(cfg.supaUrl).replace(/\/+$/, "") + "/storage/v1/object/public/")) {
    if (staffView) {      // fetched here and handed over, so a private ticket's picture is never behind a public link
      try { const f = await fetch(m.url); if (f.ok) return imageResponse({ type: type, bytes: Buffer.from(await f.arrayBuffer()) }, true); } catch (e) { /* fall through to the stored copy */ }
    } else return new Response(null, { status: 302, headers: { Location: m.url, "Cache-Control": "public, max-age=3600" } });
  }
  const full = await supa(cfg, "/rest/v1/invoices?id=eq." + invRow + "&select=d:data->>data&limit=1");
  let img = fromDataUrl(full && full[0] && full[0].d);
  if (!img) {                                                     // oldest uploads: the file sits in its own table
    try { const old = await supa(cfg, "/rest/v1/invoice_files?id=eq." + invRow + "&select=file_data&limit=1"); img = fromDataUrl(old && old[0] && old[0].file_data); } catch (e) { img = null; }
  }
  if (!img) { const t = fromDataUrl(m.thumb); if (t) return imageResponse(t, staffView); }     // better small than nothing
  return img ? imageResponse(img, staffView) : noPhoto();
}

export default async function handler(req) {
  const cfg = getConfig();
  if (req.method === "GET") {
    const q = new URL(req.url).searchParams;
    const prefix = q.get("prefix") || "";
    if (!validPrefix(prefix)) return errorResponse(400, "bad prefix");
    // One ticket's public side for the editor and the timeline — any status, public or not. Staff only.
    if (q.has("one")) {
      const one = q.get("one") || "";
      if (!/^[\w.-]{3,80}$/.test(one)) return errorResponse(400, "ticket missing");
      if (!staff(cfg, req.headers.get("x-pm-session") || "").ok) return errorResponse(401, "Please sign out and sign in again, then retry.");
      try {
        const rows = await supa(cfg, "/rest/v1/tickets?id=eq." + encodeURIComponent(prefix + one) + "&select=id,data&limit=1");
        const d1 = rows && rows[0] && rows[0].data; if (!d1) return errorResponse(404, "No such ticket.");
        return jsonResponse(200, { ok: true, ticket: shape(prefix + one, prefix, d1, await loadPub(cfg, prefix + one), true) });
      } catch (e) { return errorResponse(502, "Could not load the updates: " + e.message); }
    }
    if (q.has("photo")) { try { return await servePhoto(cfg, prefix, q.get("photo") || "", q.get("p") || "", q.get("size") === "thumb" ? "thumb" : "full", isStaffView(cfg, req.headers.get("x-pm-session") || "")); } catch (e) { return noPhoto(); } }
    const staffView = isStaffView(cfg, req.headers.get("x-pm-session") || "");
    if (q.get("all") === "1" && !staffView) return errorResponse(401, "Please sign out and sign in again, then retry.");
    try { return await list(cfg, prefix, staffView, q.get("all") === "1"); } catch (e) { return errorResponse(502, "Could not load the issues: " + e.message); }
  }
  if (req.method !== "POST") return errorResponse(405, "GET or POST only");
  let body; try { body = await req.json(); } catch (e) { return errorResponse(400, "Invalid JSON"); }
  if (body.website) return jsonResponse(200, { ok: true });                         // honeypot: pretend it worked
  const prefix = String(body.prefix || ""), id = String(body.id || ""), action = String(body.action || "");
  if (!validPrefix(prefix) || !/^[\w.-]{3,80}$/.test(id)) return errorResponse(400, "ticket missing");
  // publish / unpublish: a trustee ticks an activity-log entry to show (or stop showing) on the report page.
  // hide / unhide: a trustee takes an update that came through the report page off it, or puts it back.
  const isCurate = ["publish", "unpublish", "hide", "unhide"].includes(action);
  if (!isCurate && !["comment", "fixed", "reply", "notfixed", "metoo", "unmetoo"].includes(action)) return errorResponse(400, "unknown action");
  const isStaffAction = isCurate || action === "reply" || action === "notfixed";
  let who = { name: "" };
  if (isStaffAction) { who = staff(cfg, body.token); if (!who.ok) return errorResponse(401, who.error); }
  const text = clean(body.text, 600), name = clean(body.name, 60);
  if ((action === "comment" || action === "reply") && text.length < 2) return errorResponse(400, "Please type your update.");

  const rowId = prefix + id;
  let d;
  try {
    const rows = await supa(cfg, "/rest/v1/tickets?id=eq." + encodeURIComponent(rowId) + "&select=id,data&limit=1");
    d = rows && rows[0] && rows[0].data;
  } catch (e) { return errorResponse(502, "Could not load the issue: " + e.message); }
  if (isCurate) {
    if (!d) return errorResponse(404, "No such ticket.");
    let cp; try { cp = await loadPub(cfg, rowId); } catch (e) { return errorResponse(502, "Could not load the updates: " + e.message); }
    cp.updates = (Array.isArray(cp.updates) ? cp.updates : []).filter(Boolean);
    const ref = String(body.ref || ""), ts = Number(body.ts) || 0;
    if (action === "publish") {
      if (!/^[\w-]{4,40}$/.test(ref) || text.length < 1) return errorResponse(400, "Nothing to show.");
      const at = ts > 0 && ts <= Date.now() + 60000 ? ts : Date.now(), ex = cp.updates.find((u) => u.ref === ref);
      if (ex) { ex.text = text; ex.ts = at; delete ex.hidden; }
      else {
        if (cp.updates.length >= MAX_UPDATES) return errorResponse(429, "This issue already has the most updates the report page shows — take one off first.");
        cp.updates.push({ ts: at, text, by: who.name || name || "Trustees", role: "trustee", ref });
      }
      cp.updates.sort((a, b) => (Number(a.ts) || 0) - (Number(b.ts) || 0));
    } else if (action === "unpublish") {
      if (!/^[\w-]{4,40}$/.test(ref)) return errorResponse(400, "Nothing to take off.");
      cp.updates = cp.updates.filter((u) => u.ref !== ref);
    } else {
      const u = cp.updates.find((x) => Number(x.ts) === ts && !x.ref);
      if (!u) return errorResponse(404, "That update is no longer there.");
      if (action === "hide") u.hidden = true; else delete u.hidden;
    }
    try { await savePub(cfg, rowId, cp); } catch (e) { return errorResponse(502, "Could not save: " + e.message); }
    return jsonResponse(200, { ok: true, ticket: shape(rowId, prefix, d, cp, true) });
  }
  if (!d || !isPublic(d)) return errorResponse(404, "That issue is not on the public list.");
  if (normStatus(d.status) === "closed") return errorResponse(409, "This issue is closed. If the problem is back, please log a new report.");
  if (normStatus(d.status) === "on_hold") return errorResponse(409, "This issue is on hold for now, so it is not on the list. Please contact a trustee if you need to add to it.");
  if (normStatus(d.status) === "done" && (action === "metoo" || action === "fixed")) return errorResponse(409, "The trustees have already marked this one as done. If it is not right, add an update to say so.");

  let pub;
  try { pub = await loadPub(cfg, rowId); } catch (e) { return errorResponse(502, "Could not load the updates: " + e.message); }
  pub.updates = Array.isArray(pub.updates) ? pub.updates : [];
  const now = Date.now(), last = pub.updates[pub.updates.length - 1];
  if (action === "metoo" || action === "unmetoo") {
    const device = String(body.device || "");
    if (!/^[\w-]{8,40}$/.test(device)) return errorResponse(400, "Please reload the page and try again.");
    pub.metoo = (Array.isArray(pub.metoo) ? pub.metoo : []).filter((m) => m && m.d);
    const has = pub.metoo.some((m) => m.d === device);
    if (action === "metoo" && !has) {
      if (pub.metoo.length >= MAX_METOO) return errorResponse(429, "A lot of residents have already added themselves — the trustees know it affects many units.");
      pub.metoo.push({ d: device, ts: now, unit: cleanUnit(body.unit) });
    } else if (action === "unmetoo" && has) pub.metoo = pub.metoo.filter((m) => m.d !== device);
    if (has !== (action === "metoo")) { try { await savePub(cfg, rowId, pub); } catch (e) { return errorResponse(502, "Could not save: " + e.message); } }
    return jsonResponse(200, { ok: true, mine: action === "metoo", ticket: shape(rowId, prefix, d, pub) });
  }
  if (!isStaffAction) {
    if (pub.updates.length >= MAX_UPDATES) return errorResponse(429, "This issue already has a lot of updates — please contact a trustee directly.");
    if (last && now - Number(last.ts) < MIN_GAP_MS) return errorResponse(429, "An update was added a moment ago — please wait a few seconds and try again.");
  }
  if (action === "comment") pub.updates.push({ ts: now, text, by: name || "A resident", role: "resident" });
  else if (action === "reply") pub.updates.push({ ts: now, text, by: who.name || name || "Trustees", role: "trustee" });
  else if (action === "fixed") {
    if (pub.fixed) return jsonResponse(200, { ok: true, already: true, ticket: shape(rowId, prefix, d, pub) });
    pub.fixed = { at: now, by: name || "A resident", text };
    pub.updates.push({ ts: now, text: text || "Reported as fixed.", by: name || "A resident", role: "resident", kind: "fixed" });
  } else if (action === "notfixed") {
    pub.fixed = null;
    pub.updates.push({ ts: now, text: text || "Not fixed yet — still being attended to.", by: who.name || name || "Trustees", role: "trustee", kind: "notfixed" });
  }
  try { await savePub(cfg, rowId, pub); } catch (e) { return errorResponse(502, "Could not save: " + e.message); }

  // Tell the Park Manor inbox what a resident did (best effort — never blocks the save).
  if (!isStaffAction && looksLikeEmail(body.bcInbox) && !emailConfigError()) {
    const ref = d.ticketNumber != null ? "#" + d.ticketNumber + " " : "";
    const what = action === "fixed" ? "reported this issue as FIXED" : "added an update";
    try {
      await sendEmail({
        to: [String(body.bcInbox).trim()],
        subject: (action === "fixed" ? "✅ Reported fixed: " : "💬 Update on ") + ref + clean(d.title, 120),
        text: [
          `${name || "A resident"} ${what} on the Park Manor report page.`, "",
          `Issue:  ${ref}${clean(d.title, 200)}`, d.unit ? `Unit:   ${clean(d.unit, 30)}` : null, "",
          text ? `"${text}"` : null, text ? "" : null,
          action === "fixed" ? "If it really is fixed, mark the ticket Done in the tracker (residents then see it as done), and close it when you are satisfied. If not, open the ticket and choose \"Not fixed yet\"." : "Open the ticket in the tracker to reply.",
          "", "— Park Manor (automated notification)",
        ].filter((l) => l !== null).join("\n"),
      });
    } catch (e) { console.warn("public-tickets: notify failed", e.message); }
  }
  return jsonResponse(200, { ok: true, ticket: shape(rowId, prefix, d, pub, isStaffAction) });
}
