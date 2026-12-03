// functions/meeting-media.js
// Plays a meeting recording (or opens another file) from the Drive "Meetings"
// folder inside the app, so signed-in trustees need no Google Drive access.
//
//   GET /api/meetings/media/<fileId>?t=<signed token from /api/meetings>
//
// The browser's <audio>/<video> player asks for byte ranges as it plays and
// seeks; each answer is one piece of at most PART bytes (HTTP 206), fetched
// from Drive by the Apps Script (action "meeting_part", script version 7+).
// The token is signed by /api/meetings for a signed-in person, is only good
// for this one file, and expires after 6 hours.

import { driveScript, checkMediaToken, OLD_SCRIPT } from "./_meetings-shared.js";

export const config = { path: "/api/meetings/media/:id" };

const PART = 3 * 1024 * 1024;      // keeps each answer under Netlify's 6 MB response limit once encoded

function plain(status, msg) {
  return new Response(msg, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });
}

export default async function handler(req, context) {
  if (req.method !== "GET" && req.method !== "HEAD") return plain(405, "Use GET");
  const id = String((context && context.params && context.params.id) || "");
  if (!/^[\w-]{10,100}$/.test(id)) return plain(400, "File id missing");
  const url = new URL(req.url);
  if (!checkMediaToken(id, url.searchParams.get("t"))) return plain(403, "This link has expired — close the meeting and open it again.");

  // "bytes=START-END", "bytes=START-" or none. Suffix ranges ("bytes=-500") read the start instead.
  const m = /^bytes=(\d+)-(\d*)$/.exec(String(req.headers.get("range") || "").trim());
  const start = m ? Number(m[1]) : 0;
  const wantEnd = m && m[2] !== "" ? Number(m[2]) : start + PART - 1;
  const length = Math.max(1, Math.min(PART, wantEnd - start + 1));

  const j = await driveScript({ action: "meeting_part", id, start, length }, 25000);
  if (!j.ok) return plain(502, j.error || "Could not read the file from Google Drive");
  if (!j.gotPart) return plain(502, OLD_SCRIPT);

  const size = Number(j.size) || 0;
  if (size && start >= size) return new Response(null, { status: 416, headers: { "Content-Range": "bytes */" + size } });
  const bytes = Buffer.from(String(j.data || ""), "base64");
  const end = start + bytes.length - 1;

  // Play audio, video, PDFs and photos in the page; anything else downloads, so nothing can run as this site.
  const mime = String(j.mime || "").toLowerCase();
  const inline = /^(audio\/[\w.+-]+|video\/[\w.+-]+|image\/(jpeg|png|webp|gif)|application\/pdf)$/.test(mime);
  const name = String(j.name || "meeting").replace(/[^\w .()-]/g, "_").slice(0, 150);
  const headers = {
    "Content-Type": inline ? mime : "application/octet-stream",
    "Content-Disposition": (inline ? "inline" : "attachment") + '; filename="' + name + '"',
    "Accept-Ranges": "bytes",
    "Cache-Control": "private, max-age=3600",
    "X-Content-Type-Options": "nosniff",
  };
  const whole = !m && size && bytes.length >= size;
  if (whole) return new Response(req.method === "HEAD" ? null : bytes, { status: 200, headers: { ...headers, "Content-Length": String(bytes.length) } });
  return new Response(req.method === "HEAD" ? null : bytes, {
    status: 206,
    headers: { ...headers, "Content-Range": "bytes " + start + "-" + end + "/" + (size || "*"), "Content-Length": String(bytes.length) },
  });
}
