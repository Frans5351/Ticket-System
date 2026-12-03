// meetings.js: talking to the Google Apps Script (docs/water-readings-drive.gs).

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
