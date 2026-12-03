// Shared by meetings.js and meeting-media.js: talking to the Google Apps Script
// (docs/water-readings-drive.gs) and signing short-lived links to recordings.
import crypto from "node:crypto";
import { getConfig } from "./_passkey-shared.js";

export const OLD_SCRIPT = "The Google script is an older version. Paste in the new docs/water-readings-drive.gs, run pmTest once, and deploy a New version (Deploy ▸ Manage deployments ▸ edit ▸ New version).";

export async function driveScript(payload, ms) {
  const url = process.env.MEETINGS_DRIVE_URL || process.env.WATER_DRIVE_URL;
  const secret = process.env.MEETINGS_DRIVE_SECRET || process.env.WATER_DRIVE_SECRET;
  if (!url || !secret) return { ok: false, notSetUp: true, error: "Google Drive is not connected yet (WATER_DRIVE_URL / WATER_DRIVE_SECRET)." };
  const c = new AbortController();
  const t = setTimeout(() => c.abort(), ms || 22000);
  try {
    const r = await fetch(url, { method: "POST", redirect: "follow", signal: c.signal, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret, ...payload }) });
    const text = await r.text();
    let j = null; try { j = JSON.parse(text); } catch (e) {}
    if (!j) return { ok: false, error: "Drive script did not return JSON (status " + r.status + "). Check the web app is deployed with access 'Anyone'." };
    if (!j.ok) return { ok: false, error: "Drive script: " + (j.error || "failed") };
    return j;
  } catch (e) {
    return { ok: false, error: e.name === "AbortError" ? "Google Drive took too long to answer — try again." : String(e.message || e) };
  } finally { clearTimeout(t); }
}

// A recording link carries its own permission, because an <audio>/<video> tag
// can't send the sign-in header: "<expires>.<signature>" for this file id only.
const MEDIA_TTL_SEC = 6 * 60 * 60;
function mediaSig(secret, id, exp) {
  return crypto.createHmac("sha256", secret).update("meeting-media:" + id + ":" + exp).digest("base64url");
}
export function signMediaToken(id) {
  const cfg = getConfig();
  if (!cfg.jwtSecret) return "";
  const exp = Math.floor(Date.now() / 1000) + MEDIA_TTL_SEC;
  return exp + "." + mediaSig(cfg.jwtSecret, id, exp);
}
export function checkMediaToken(id, token) {
  const cfg = getConfig();
  const m = /^(\d{9,12})\.([\w-]{20,100})$/.exec(String(token || ""));
  if (!cfg.jwtSecret || !m) return false;
  if (Number(m[1]) < Date.now() / 1000) return false;
  const want = Buffer.from(mediaSig(cfg.jwtSecret, id, m[1])), got = Buffer.from(m[2]);
  return want.length === got.length && crypto.timingSafeEqual(want, got);
}
