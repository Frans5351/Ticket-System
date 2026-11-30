// functions/status-report.js
// The status report on the Reports screen: where every open ticket stands, what it is waiting for and
// what moved in the period — previewed on screen, then emailed to the people ticked.
//
//   POST /api/status-report  { prefix, action:"preview"|"send", days | since, quiet, actions, note, to:[key,…], token }
//     preview → { ok, subject, summary, html, text, people:[{key,name,group,role}], last }
//     send    → { ok, sent, to:[names], last }
//
// Like the other mail functions, nothing in the report comes from the request: the tickets, the
// residents' updates and the quotes are read from the database here, so the preview and the email
// are the same thing and neither can be made to say something the tracker does not. Recipients are
// chosen by key from two saved lists only — the managing agent's people (Settings → agent_routing)
// and this scheme's trustees and admins who have an email address — so this cannot be used to send
// mail anywhere else. Email addresses are never sent to the browser.

import { jsonResponse, errorResponse, getConfig, verifySessionJwt } from "./_passkey-shared.js";
import { sendEmail, emailConfigError, looksLikeEmail, bareAddress } from "./_email-shared.js";
import { routingFor, ROLE_LABEL } from "./_route-shared.js";
import { srBuild, srHtml, srText, srSubject, srSummary } from "./_status-report-shared.js";

export const config = { path: "/api/status-report" };

const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InNwYWdjbXpobG5ndHF2cnlkenZpIiwicm9sZSI6ImFub24iLCJpYXQiOjE3Nzg1MTA1OTgsImV4cCI6MjA5NDA4NjU5OH0.TfRrz2iUPFm7AUL55BRNJtyhNl--s8yBbtejcD9yjPU";
const APP_URL = (process.env.APP_BASE_URL || "https://park-manor-bc.netlify.app").replace(/\/$/, "");
const DAY = 86400000, MAX_DAYS = 92, NEED = 3;
const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").trim().slice(0, n);
const inScheme = (id, prefix) => (prefix ? String(id).startsWith(prefix) : !String(id).includes(":"));

async function supa(cfg, path, init) {
  const key = cfg.supaServiceKey || ANON_KEY;
  const r = await fetch((cfg.supaUrl || "https://spagcmzhlngtqvrydzvi.supabase.co") + path, Object.assign({}, init, { headers: Object.assign({ apikey: key, Authorization: "Bearer " + key, Accept: "application/json", "Content-Type": "application/json" }, (init && init.headers) || {}) }));
  if (!r.ok) throw new Error("Supabase " + r.status);
  return r.status === 204 ? null : r.json().catch(() => null);
}
const setting = async (cfg, key) => { const rows = await supa(cfg, "/rest/v1/settings?key=eq." + encodeURIComponent(key) + "&select=value&limit=1"); return rows && rows[0] ? rows[0].value : undefined; };

// Everyone the report may go to, keyed so the browser never needs an address.
export function recipients(routing, users, prefix) {
  const out = [], seen = {};
  const add = (key, name, group, role, email, esc) => { const e = bareAddress(String(email || "")).toLowerCase(); if (!looksLikeEmail(e) || seen[e]) return; seen[e] = 1; out.push({ key, name: clean(name, 80) || "(no name)", group, role, email: e, esc: !!esc }); };
  ((routing && routing.people) || []).forEach((p) => add("a:" + String(p.email).toLowerCase(), p.name, "agent", p.title || ROLE_LABEL[p.role] || "", p.email, p.role === "escalation"));
  (users || []).filter((r) => r && r.data && inScheme(r.id, prefix)).forEach((r) => { const u = r.data; if (u.role === "trustee" || u.role === "admin") add("t:" + String(r.id).slice(prefix.length), u.name || u.username, "trustee", u.role === "admin" ? "Admin" : "Trustee", u.email); else if (u.role === "management") add("t:" + String(r.id).slice(prefix.length), u.name || u.username, "agent", "Managing agent login", u.email); });
  return out;
}

export default async function handler(req) {
  if (req.method !== "POST") return errorResponse(405, "POST only");
  let b; try { b = await req.json(); } catch (e) { return errorResponse(400, "bad request"); }
  b = b || {};
  const prefix = String(b.prefix || ""), action = b.action === "send" ? "send" : "preview";
  if (!/^([\w-]{1,40}:)?$/.test(prefix)) return errorResponse(400, "bad request");
  const cfg = getConfig();
  let who = "";
  if (cfg.jwtSecret) {                                   // a signed-in trustee, admin or managing agent (a site with no server sessions is as open as the rest of the app)
    const s = verifySessionJwt(cfg, String(b.token || ""));
    if (!s || !["trustee", "admin", "management"].includes(String(s.role || ""))) return errorResponse(401, "Please sign out and sign in again, then retry.");
    if (action === "send" && s.role === "management") return errorResponse(403, "Only a trustee or an admin sends the report.");
    who = clean(s.name || s.username || "", 60);
  }
  const now = Date.now();
  let since = Number(b.since) || 0;
  if (!since) since = now - Math.max(1, Math.min(MAX_DAYS, Math.round(Number(b.days) || 7))) * DAY;
  since = Math.max(now - MAX_DAYS * DAY, Math.min(now - 3600000, since));
  const note = clean(String(b.note || "").replace(/\r/g, ""), 1500);

  let tickets, pubRows, routingSaved, users, registry, last;
  try {
    [tickets, pubRows, routingSaved, users, registry, last] = await Promise.all([
      supa(cfg, "/rest/v1/tickets?select=id,data"),
      supa(cfg, "/rest/v1/settings?key=like." + encodeURIComponent("tpub:*") + "&select=key,value"),
      setting(cfg, prefix + "agent_routing"),
      supa(cfg, "/rest/v1/users?select=id,data"),
      setting(cfg, "schemes_registry"),
      setting(cfg, prefix + "status_report_last"),
    ]);
  } catch (e) { return errorResponse(502, "Could not load the tickets: " + e.message); }
  const rows = (tickets || []).filter((r) => r && r.data && inScheme(String(r.id), prefix));
  const pubs = {}; (pubRows || []).forEach((r) => { const id = String(r.key || "").slice(5); if (inScheme(id, prefix)) pubs[id] = r.value || {}; });
  // quote names and amounts for the tickets that are still deciding
  const want = []; rows.forEach((r) => { const st = String(r.data.status || ""); if (st === "awaiting_trustee_approval" || st === "awaiting_quote") (Array.isArray(r.data.linkedDocIds) ? r.data.linkedDocIds : []).forEach((d) => { if (/^[\w.-]{3,120}$/.test(String(d)) && want.length < 240) want.push(String(d)); }); });
  const invoices = {};
  try {
    for (let i = 0; i < want.length; i += 60) {
      const inv = await supa(cfg, "/rest/v1/invoices?id=in.(" + want.slice(i, i + 60).map((x) => '"' + prefix + x + '"').map(encodeURIComponent).join(",") + ")&select=id,docType:data->>docType,company:data->>invCompany,name:data->>name,amount:data->amount");
      (inv || []).forEach((v) => { invoices[String(v.id).slice(prefix.length)] = v; });
    }
  } catch (e) { /* the report still goes out; quotes are then described by count only */ }

  const sid = prefix ? prefix.slice(0, -1) : "pm";
  const entry = (Array.isArray(registry) ? registry : []).find((x) => x && x.id === sid) || null;
  const scheme = clean((entry && entry.name) || (prefix ? sid : "Park Manor"), 80);
  const report = srBuild({ tickets: rows, pubs, invoices, since, now, need: NEED, opts: { quiet: b.quiet !== false, actions: b.actions === true } });
  const html = srHtml(report, scheme, note, APP_URL), text = srText(report, scheme, note), subject = srSubject(report, scheme);
  const routing = routingFor(routingSaved, prefix);
  const people = recipients(routing, users, prefix);
  const lastOut = last && typeof last === "object" ? { ts: Number(last.ts) || 0, by: clean(last.by, 60), to: (Array.isArray(last.to) ? last.to : []).map((x) => clean(x, 80)).slice(0, 40) } : null;

  if (action === "preview") return jsonResponse(200, { ok: true, subject, summary: srSummary(report), html, text, since, now, listed: report.listed, people: people.map((p) => ({ key: p.key, name: p.name, group: p.group, role: p.role, esc: p.esc })), last: lastOut });

  const keys = (Array.isArray(b.to) ? b.to : []).map(String), chosen = people.filter((p) => keys.includes(p.key));
  if (!chosen.length) return errorResponse(400, "Tick at least one person to send the report to.");
  const cfgErr = emailConfigError(); if (cfgErr) return errorResponse(503, cfgErr);
  const inbox = bareAddress(String((entry && (entry.notifyEmail || entry.email)) || "")).toLowerCase(), to = chosen.map((p) => p.email);
  const res = await sendEmail({ to, cc: looksLikeEmail(inbox) && !to.includes(inbox) ? [inbox] : undefined, subject, text, html, replyTo: looksLikeEmail(inbox) ? inbox : undefined, fromName: scheme });
  if (!res.ok) return errorResponse(502, "The email could not be sent: " + String(res.msg || "failed").slice(0, 160));
  const rec = { ts: now, by: who, to: chosen.map((p) => p.name), since, totals: report.totals };
  try { await supa(cfg, "/rest/v1/settings?on_conflict=key", { method: "POST", headers: { Prefer: "resolution=merge-duplicates,return=minimal" }, body: JSON.stringify({ key: prefix + "status_report_last", value: rec }) }); } catch (e) { /* sent; the "last sent" line is a convenience */ }
  return jsonResponse(200, { ok: true, sent: true, to: rec.to, last: { ts: rec.ts, by: rec.by, to: rec.to } });
}
