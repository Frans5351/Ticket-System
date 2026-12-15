// functions/reading-alert.js
// Emails the Park Manor body corporate inbox when a resident's water or
// electricity meter reading upload goes wrong on the report page (photo the
// phone can't open, reading not sent, photo not filed in Drive…), so someone
// can look at it straight away.
//
//   POST /api/reading-alert  { kind, stage, unit, error, file, photo:{name,type,sizeMB,heic,tried}, typed, ua, page, test, signedIn }
//
// The recipient is fixed here (never taken from the request), so this can't be
// used to send mail anywhere else. At most 20 alerts an hour are sent.
//
// SETUP: uses the same Brevo settings as the other emails (BREVO_API_KEY,
// BREVO_FROM_EMAIL). Optional: READING_ALERT_TO to send to another address.

import { getStore } from "@netlify/blobs";
import { jsonResponse, errorResponse } from "./_passkey-shared.js";
import { sendEmail, emailConfigError, looksLikeEmail } from "./_email-shared.js";

export const config = { path: "/api/reading-alert" };

const DEFAULT_TO = "parkmanorbc@gmail.com";
const MAX_PER_HOUR = 20;

const STAGES = {
  photo: "The resident's phone could not open the meter photo, so the reading was NOT sent.",
  "photo-original": "The phone could not convert the meter photo. The original file was sent instead, so the reading did go through, but check the photo in Drive.",
  submit: "Sending the reading failed, so it was NOT received.",
  save: "The reading was emailed but could not be saved on the readings list in the app.",
  filing: "The reading was received, but its photo could not be filed in Google Drive (or read automatically).",
};

const clip = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").slice(0, n);

async function underLimit() {
  try {
    const store = getStore("reading-alerts");
    const key = "hour-" + new Date().toISOString().slice(0, 13);
    const n = Number((await store.get(key)) || 0);
    if (n >= MAX_PER_HOUR) return false;
    await store.set(key, String(n + 1));
  } catch (e) { /* no Blobs (local dev) — send anyway */ }
  return true;
}

export default async function handler(req) {
  if (req.method !== "POST") return errorResponse(405, "POST only");
  let b; try { b = await req.json(); } catch (e) { return errorResponse(400, "Invalid JSON"); }
  const kind = b.kind === "electricity" ? "Electricity" : "Water";
  const stage = Object.prototype.hasOwnProperty.call(STAGES, b.stage) ? b.stage : "submit";
  const cfgErr = emailConfigError();
  if (cfgErr) return jsonResponse(200, { ok: false, error: cfgErr });
  if (!(await underLimit())) return jsonResponse(200, { ok: false, error: "Too many alerts this hour" });

  const to = looksLikeEmail(process.env.READING_ALERT_TO || "") ? process.env.READING_ALERT_TO.trim() : DEFAULT_TO;
  const unit = clip(b.unit, 20) || "?";
  const p = b.photo && typeof b.photo === "object" ? b.photo : null;
  const when = new Date().toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", dateStyle: "medium", timeStyle: "short" });
  const lines = [
    `There's an issue with a ${kind.toLowerCase()} meter reading upload on the Park Manor app that should be looked at.`,
    "",
    STAGES[stage],
    "",
    `Unit: ${unit}`,
    `When: ${when}`,
    b.typed ? `Reading typed by resident: ${clip(b.typed, 30)}` : "",
    b.file ? `File: ${clip(b.file, 120)}` : "",
    p ? `Photo: ${clip(p.name, 120)} · type ${clip(p.type, 40)} · ${clip(p.sizeMB, 8)} MB${p.heic ? " · iPhone HEIC/HEIF format" : ""}` : "",
    b.error ? `Error: ${clip(b.error, 300)}` : "",
    p && p.tried ? `Tried: ${clip(p.tried, 400)}` : "",
    `Phone/browser: ${clip(b.ua, 300)}`,
    b.test ? "(This was a TEST submission — the managing agent was not emailed.)" : "",
    b.signedIn ? "(Sent by a signed-in admin/trustee.)" : "",
    "",
    stage === "photo" || stage === "submit"
      ? `What to do: contact unit ${unit} for the reading (photo by email or WhatsApp), and check the report page still works.`
      : "What to do: check the Water/Electricity readings list in the app for this unit.",
  ].filter((l, i, a) => l !== "" || (a[i - 1] !== "" && i > 0));

  const r = await sendEmail({ to: [to], subject: `⚠️ Meter reading upload problem — ${kind}, Unit ${unit}`, text: lines.join("\n"), fromName: "Park Manor app" });
  if (!r.ok) console.warn("reading-alert: send failed", r.status, r.msg);
  return jsonResponse(200, { ok: !!r.ok });
}
