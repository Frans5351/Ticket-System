// functions/meetings.js
// Meetings under Documents on the report page — read live from the "Meetings"
// folder in Google Drive (nothing is copied into the site or the database).
//
//   POST /api/meetings  { action: "list" }            → every meeting folder and its files
//   POST /api/meetings  { action: "text", id }        → the words of one transcript / summary
//
// Signed-in people only (admin, trustee, management, viewer): the report page
// is public, and the transcripts name owners and talk about money.
//
// Drive is reached through the same Google Apps Script web app that files the
// water / electricity photos (docs/water-readings-drive.gs, version 6 or newer).
// SETUP (Netlify → Site configuration → Environment variables, then redeploy):
//   uses WATER_DRIVE_URL / WATER_DRIVE_SECRET, which are already set for the meter photos.
//   MEETINGS_DRIVE_URL / MEETINGS_DRIVE_SECRET  optional — only if the meetings are served by a
//   separate copy of the script (e.g. one running under another Google account).

import { jsonResponse, errorResponse, requireSession, STAFF_ROLES } from "./_passkey-shared.js";

export const config = { path: "/api/meetings" };

const OLD_SCRIPT = "The Google script is an older version without meetings. Paste in the new docs/water-readings-drive.gs, run pmTest once, and deploy a New version (Deploy ▸ Manage deployments ▸ edit ▸ New version).";

function withTimeout(ms) {
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms);
  return { signal: c.signal, done: () => clearTimeout(t) };
}

async function driveScript(payload, ms) {
  const url = process.env.MEETINGS_DRIVE_URL || process.env.WATER_DRIVE_URL;
  const secret = process.env.MEETINGS_DRIVE_SECRET || process.env.WATER_DRIVE_SECRET;
  if (!url || !secret) return { ok: false, notSetUp: true, error: "Google Drive is not connected yet (WATER_DRIVE_URL / WATER_DRIVE_SECRET)." };
  const to = withTimeout(ms || 22000);
  try {
    const r = await fetch(url, { method: "POST", redirect: "follow", signal: to.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret, ...payload }) });
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch (e) {}
    if (!j) return { ok: false, error: "Drive script did not return JSON (status " + r.status + "). Check the web app is deployed with access 'Anyone'." };
    if (!j.ok) return { ok: false, error: "Drive script: " + (j.error || "failed") };
    return j;
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "Google Drive took too long to answer — try again." : String(e.message || e) };
  } finally { to.done(); }
}

const str = (v, max) => String(v == null ? "" : v).slice(0, max);
const cleanFile = (f) => ({ id: str(f.id, 100), name: str(f.name, 200), mime: str(f.mime, 100), size: Number(f.size) || 0, url: /^https:\/\//.test(String(f.url || "")) ? str(f.url, 300) : "", modified: Number(f.modified) || 0 });

// "Trustee Meeting PM 20261007", "Davies Meeting 20261202", "… 2026-10-07" → "2026-10-07"
function dateFromName(name) {
  const m = /(20\d\d)[-_ ]?(\d\d)[-_ ]?(\d\d)(?!\d)/.exec(String(name || ""));
  if (!m) return "";
  const mo = Number(m[2]), d = Number(m[3]);
  return mo >= 1 && mo <= 12 && d >= 1 && d <= 31 ? `${m[1]}-${m[2]}-${m[3]}` : "";
}

// A short in-memory copy so opening the panel twice in a row doesn't wait for Drive again.
let cache = { at: 0, body: null };
const CACHE_MS = 60 * 1000;

async function list(fresh) {
  if (!fresh && cache.body && Date.now() - cache.at < CACHE_MS) return jsonResponse(200, cache.body);
  const j = await driveScript({ action: "meetings" });
  if (!j.ok) return jsonResponse(200, { ok: false, notSetUp: !!j.notSetUp, error: j.error });
  if (!j.meetingsListed) return jsonResponse(200, { ok: false, outdated: true, error: j.error || OLD_SCRIPT });
  const meetings = (Array.isArray(j.meetings) ? j.meetings : []).map((m) => ({
    id: str(m.id, 100), name: str(m.name, 200), url: /^https:\/\//.test(String(m.url || "")) ? str(m.url, 300) : "",
    date: dateFromName(m.name), created: Number(m.created) || 0,
    files: (Array.isArray(m.files) ? m.files : []).map(cleanFile),
  }));
  meetings.sort((a, b) => (b.date || "").localeCompare(a.date || "") || b.created - a.created);
  const body = { ok: true, folder: /^https:\/\//.test(String(j.folder || "")) ? str(j.folder, 300) : "", meetings, loose: (Array.isArray(j.loose) ? j.loose : []).map(cleanFile), at: Date.now() };
  cache = { at: Date.now(), body };
  return jsonResponse(200, body);
}

async function text(id) {
  if (!/^[\w-]{10,100}$/.test(id)) return errorResponse(400, "id missing");
  const j = await driveScript({ action: "meeting_text", id }, 25000);
  if (!j.ok) return jsonResponse(200, { ok: false, error: j.error });
  if (!j.gotText) return jsonResponse(200, { ok: false, outdated: true, error: OLD_SCRIPT });
  return jsonResponse(200, { ok: true, id: str(j.id, 100), name: str(j.name, 200), url: /^https:\/\//.test(String(j.url || "")) ? str(j.url, 300) : "", cut: !!j.cut, text: String(j.text || "") });
}

export default async function handler(req) {
  if (req.method !== "POST") return errorResponse(405, "Use POST");
  const who = requireSession(req, STAFF_ROLES);
  if (who.error) return who.error;
  let body = {};
  try { body = await req.json(); } catch (e) { return errorResponse(400, "Bad request"); }
  if (body.action === "list") return list(!!body.fresh);
  if (body.action === "text") return text(String(body.id || ""));
  return errorResponse(400, "Unknown action");
}
