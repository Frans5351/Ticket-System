/**
 * Park Manor — water meter photos → Google Drive (Google Apps Script web app)
 * ===========================================================================
 * The Park Manor app posts each water-meter photo here and this script files
 * it in Drive, mirroring the electricity readings:
 *
 *     Park Manor Water Meter Readings / November 2026 / Unit 3 - 16 Nov 2026 21h35.jpg
 *
 * The date and time are when the reading reached the app (South African time).
 * Two photos in the same minute become "… 21h35 (2).jpg".
 * The folder is created next to "Park Manor Electricity Meter Readings" if
 * that exists, otherwise at the top of My Drive.
 *
 * ── ONE-TIME SETUP (about 5 minutes) ──────────────────────────────────────
 * 1. Sign in to Google with the account whose Drive holds the electricity
 *    readings folder.
 * 2. Go to https://script.google.com → New project. Name it
 *    "Park Manor water readings".
 * 3. Delete the sample code, paste THIS whole file in.
 * 4. Change SECRET below to a long password you make up (letters and numbers,
 *    20+ characters). You will type the same password into Netlify.
 * 5. Save, choose the function  pmTest  in the toolbar and press Run.
 *    Google asks you to authorise access to Drive — approve it (it is your own
 *    account; you may have to click "Advanced" → "Go to … (unsafe)").
 *    The log should say "Folder ready: https://drive.google.com/…".
 * 6. Deploy ▸ New deployment ▸ type "Web app"
 *       Execute as:        Me
 *       Who has access:    Anyone
 *    Deploy, then copy the Web app URL (it ends in /exec).
 * 7. In Netlify → Site configuration → Environment variables add:
 *       WATER_DRIVE_URL     = the URL from step 6
 *       WATER_DRIVE_SECRET  = the password from step 4
 *    and trigger a redeploy (Deploys ▸ Trigger deploy).
 *
 * The app can also PICK UP photos you drop straight into a month folder
 * (name them "Unit 3.jpg"): Water readings in the app lists them and adds
 * them as readings. That uses the "list" and "get" actions below.
 *
 * ELECTRICITY readings use the same script: photos from the app's electricity
 * form go to "Park Manor Electricity Meter Readings / 15 November 2026 /
 * Unit 7.jpg" (main meter: "Main Meter.jpg") — into the month's existing dated
 * folder, or a new one named after the day of the first reading that month.
 *
 * MEETINGS: the same script also lists the "Meetings" folder (see MEETINGS_FOLDER_ID below) so
 * the report page can show each meeting's transcript and summary, read live from Drive.
 * After pasting a new version, run pmTest once more — Google asks to approve
 * Google Docs access (to read transcripts saved as Google Docs) and "connect to
 * an external service" (used only to read recordings from Drive piece by piece,
 * so trustees can play them in the app without their own Drive access).
 *
 * If you ever change this code, use Deploy ▸ Manage deployments ▸ edit ▸
 * "New version" — the URL stays the same.
 * To stop it: Deploy ▸ Manage deployments ▸ Archive.
 */

// ── CONFIG ──────────────────────────────────────────────────────────────────
var SECRET       = 'CHANGE-ME-to-a-long-password';
var ROOT_NAME    = 'Park Manor Water Meter Readings';
var SIBLING_NAME = 'Park Manor Electricity Meter Readings';   // create ours beside this one
var MAX_FILES    = 5;
var VERSION      = 7;            // 7 = meeting recordings in pieces (meeting_part); 6 = meetings (list + transcript text); 5 = newest electricity photo per meter ("last"); 4 = electricity; 3 = names + list/get
// The "Meetings" folder in Drive: one sub-folder per meeting ("Trustee Meeting PM 20261007") holding the
// recording, the transcript and the summary. The app lists it live and shows the transcripts (read only).
// The id is the part after /folders/ in the folder's Drive address; if it can't be opened the script
// looks for a folder called MEETINGS_NAME instead. If this script runs under a different Google account
// from the one that owns the folder, share the folder with that account (Viewer is enough).
var MEETINGS_FOLDER_ID = '1aRO0eX6i7XKRfRXF-Rug9zJNvzk86USx';
var MEETINGS_NAME      = 'Meetings';
var MAX_TEXT_CHARS     = 600000;
var MAX_PART_BYTES     = 3 * 1024 * 1024;   // one piece of a recording per answer (the app asks for the next piece as it plays)   // a transcript longer than this is cut (about 3 hours of talking)
var ELEC_ROOT_NAME = 'Park Manor Electricity Meter Readings';   // dated folders inside: "15 November 2026" / Unit 7.jpg, Main Meter.jpg
var PART_CHARS   = 3000000;      // base64 characters per "get" answer (keeps each answer small)
var MAX_GET_BYTES = 15 * 1024 * 1024;

function doPost(e) {
  var lock = LockService.getScriptLock();
  try {
    var body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    if (!SECRET || SECRET.indexOf('CHANGE-ME') === 0) return out_({ ok: false, error: 'SECRET has not been set in the script' });
    if (body.secret !== SECRET) return out_({ ok: false, error: 'unauthorised' });
    if (body.action === 'list') return out_(list_(body));
    if (body.action === 'get')  return out_(get_(body));
    if (body.action === 'last') return out_(lastElec_(body));
    if (body.action === 'meetings') return out_(meetings_());
    if (body.action === 'meeting_text') return out_(meetingText_(body));
    if (body.action === 'meeting_part') return out_(meetingPart_(body));
    lock.waitLock(20000);                        // one upload at a time so names never clash
    var isElec = body.kind === 'electricity';
    var monthName = clean_(body.month, 40) || 'Unsorted';
    var month  = isElec ? elecFolder_(elecRoot_(), monthName, body.day) : getOrCreate_(getRoot_(), monthName);
    var unit   = clean_(body.unit, 12) || 'Unknown';
    var base   = isElec && /^main/i.test(unit) ? 'Main Meter' : 'Unit ' + unit;
    var saved  = [];
    ((isElec ? body.photos : body.files) || []).slice(0, MAX_FILES).forEach(function (f) {
      if (!f || !f.data) return;
      var mime = String(f.mime || 'image/jpeg');
      var ext  = /png/i.test(mime) ? 'png' : (/webp/i.test(mime) ? 'webp' : 'jpg');
      var name = nextName_(month, base + (clean_(body.stamp, 40) ? ' - ' + clean_(body.stamp, 40) : ''), ext);
      var file = month.createFile(Utilities.newBlob(Utilities.base64Decode(f.data), mime, name));
      if (body.description) file.setDescription(String(body.description).slice(0, 500));
      saved.push({ name: name, id: file.getId(), url: file.getUrl() });
    });
    return out_({ ok: true, v: VERSION, folder: month.getUrl(), files: saved });
  } catch (err) {
    return out_({ ok: false, error: String(err) });
  } finally {
    try { lock.releaseLock(); } catch (x) {}
  }
}

// Opening the web-app URL in a browser shows this — a quick "is it deployed?" check.
function doGet() { return out_({ ok: true, v: VERSION, service: 'Park Manor water readings → Drive', ready: SECRET.indexOf('CHANGE-ME') !== 0 }); }

// What is in a month folder (photos only) — so the app can pick up ones added by hand.
function list_(body) {
  if (body.kind === 'electricity') return listElec_(body);
  var root = getRoot_(), name = clean_(body.month, 40), it = root.getFoldersByName(name), folder = null;
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) { folder = f; break; } }
  if (!folder) return { ok: true, v: VERSION, listed: true, folder: '', files: [] };
  var out = [], files = folder.getFiles();
  while (files.hasNext() && out.length < 200) {
    var x = files.next(); if (x.isTrashed()) continue;
    var mime = String(x.getMimeType() || '');
    if (!/^image\//i.test(mime) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(x.getName())) continue;
    out.push({ id: x.getId(), name: x.getName(), url: x.getUrl(), mime: mime, size: x.getSize(), created: x.getDateCreated().getTime() });
  }
  return { ok: true, v: VERSION, listed: true, folder: folder.getUrl(), files: out };
}

// One photo, as base64 text in parts. Only files inside the water readings folder are served.
function get_(body) {
  var file;
  try { file = DriveApp.getFileById(String(body.id || '')); } catch (e) { return { ok: false, error: 'file not found' }; }
  if (file.isTrashed() || !inRoot_(file)) return { ok: false, error: 'file is not in the water readings folder' };
  if (body.only === 'electricity' && !inElecRoot_(file)) return { ok: false, error: 'file is not an electricity meter photo' };
  if (file.getSize() > MAX_GET_BYTES) return { ok: false, error: 'file is too large' };
  var b64 = Utilities.base64Encode(file.getBlob().getBytes());
  var parts = Math.max(1, Math.ceil(b64.length / PART_CHARS)), part = Math.min(parts - 1, Math.max(0, Number(body.part) || 0));
  return { ok: true, v: VERSION, got: true, id: file.getId(), name: file.getName(), mime: String(file.getMimeType() || ''), parts: parts, part: part,
           data: b64.substring(part * PART_CHARS, (part + 1) * PART_CHARS) };
}
function inRoot_(file) {
  var ok = {}; ok[getRoot_().getId()] = 1;
  var er = DriveApp.getFoldersByName(ELEC_ROOT_NAME); while (er.hasNext()) { var x = er.next(); if (!x.isTrashed()) ok[x.getId()] = 1; }
  var ps = file.getParents();
  while (ps.hasNext()) {
    var p = ps.next(); if (ok[p.getId()]) return true;
    var gp = p.getParents(); while (gp.hasNext()) { if (ok[gp.next().getId()]) return true; }
  }
  return false;
}

// The newest photo on file for one meter ("7" or "main"), looking through the dated folders from
// the most recent backwards. Used by the form to show "last photo on file" when this month's
// reading hasn't been logged in the app yet.
var MONTHS_ = ['january','february','march','april','may','june','july','august','september','october','november','december'];
function lastElec_(body) {
  var unit = clean_(body.unit, 12), isMain = /^main/i.test(unit), n = isMain ? 0 : Number(unit);
  if (!isMain && !(n >= 1 && n <= 999)) return { ok: false, error: 'unit missing' };
  var dated = [], it = elecRoot_().getFolders();
  while (it.hasNext()) {
    var f = it.next(); if (f.isTrashed()) continue;
    var m = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(String(f.getName()).replace(/\s+/g, ' ').trim()); if (!m) continue;
    var mi = MONTHS_.indexOf(m[2].toLowerCase()); if (mi < 0) continue;
    dated.push({ f: f, key: Number(m[3]) * 10000 + (mi + 1) * 100 + Number(m[1]), date: m[3] + '-' + (mi < 9 ? '0' : '') + (mi + 1) + '-' + (Number(m[1]) < 10 ? '0' : '') + Number(m[1]) });
  }
  dated.sort(function (a, b) { return b.key - a.key; });
  var want = isMain ? /^main\s*meter/i : new RegExp('^unit\\s*0*' + n + '(?!\\d)', 'i');
  for (var i = 0; i < dated.length && i < 36; i++) {
    var files = dated[i].f.getFiles(), hit = null;
    while (files.hasNext()) {
      var x = files.next(); if (x.isTrashed() || !want.test(x.getName())) continue;
      if (!/^image\//i.test(String(x.getMimeType() || '')) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(x.getName())) continue;
      if (!hit || x.getDateCreated().getTime() > hit.getDateCreated().getTime()) hit = x;
    }
    if (hit) return { ok: true, v: VERSION, last: true, found: true, id: hit.getId(), name: hit.getName(), date: dated[i].date, folderName: String(dated[i].f.getName()).trim(), size: hit.getSize() };
  }
  return { ok: true, v: VERSION, last: true, found: false };
}
function inElecRoot_(file) {
  var ok = {}, er = DriveApp.getFoldersByName(ELEC_ROOT_NAME); while (er.hasNext()) { var x = er.next(); if (!x.isTrashed()) ok[x.getId()] = 1; }
  var ps = file.getParents();
  while (ps.hasNext()) { var p = ps.next(); if (ok[p.getId()]) return true; var gp = p.getParents(); while (gp.hasNext()) { if (ok[gp.next().getId()]) return true; } }
  return false;
}

// ── Electricity: "Park Manor Electricity Meter Readings / 15 November 2026 / Unit 7.jpg" ──
function elecRoot_() {
  var it = DriveApp.getFoldersByName(ELEC_ROOT_NAME);
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) return f; }
  return DriveApp.createFolder(ELEC_ROOT_NAME);
}
// Every dated folder of one month ("14 September 2026", "15 September 2026"), newest day first.
function elecFolders_(root, monthName) {
  var out = [], want = String(monthName).replace(/\s+/g, ' ').trim().toLowerCase(), it = root.getFolders();
  while (it.hasNext()) {
    var f = it.next(); if (f.isTrashed()) continue;
    var m = /^(\d{1,2})\s+(.+)$/.exec(String(f.getName()).replace(/\s+/g, ' ').trim());
    if (m && m[2].toLowerCase() === want) out.push({ f: f, day: Number(m[1]) });
  }
  out.sort(function (a, b) { return b.day - a.day; });
  return out;
}
// The month's folder: the one already there, else a new one named after the day of this reading.
function elecFolder_(root, monthName, day) {
  var fs = elecFolders_(root, monthName);
  if (fs.length) return fs[0].f;
  var d = Number(day) || Number(Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'd'));
  return root.createFolder(d + ' ' + monthName);
}
function listElec_(body) {
  var fs = elecFolders_(elecRoot_(), clean_(body.month, 40)), ym = /^\d{4}-\d\d$/.test(String(body.ym || '')) ? String(body.ym) : '', out = [];
  fs.forEach(function (x) {
    var files = x.f.getFiles();
    while (files.hasNext() && out.length < 300) {
      var f = files.next(); if (f.isTrashed()) continue;
      var mime = String(f.getMimeType() || '');
      if (!/^image\//i.test(mime) && !/\.(jpe?g|png|webp|gif|heic|heif)$/i.test(f.getName())) continue;
      out.push({ id: f.getId(), name: f.getName(), url: f.getUrl(), mime: mime, size: f.getSize(), created: f.getDateCreated().getTime(),
                 folderName: String(x.f.getName()).trim(), date: ym ? ym + '-' + (x.day < 10 ? '0' : '') + x.day : '' });
    }
  });
  return { ok: true, v: VERSION, listed: true, folder: fs.length ? fs[0].f.getUrl() : '', files: out };
}

// ── Meetings ───────────────────────────────────────────────────────────────
function meetingsRoot_() {
  try { var f = DriveApp.getFolderById(MEETINGS_FOLDER_ID); if (f && !f.isTrashed()) return f; } catch (e) {}
  var it = DriveApp.getFoldersByName(MEETINGS_NAME);
  while (it.hasNext()) { var x = it.next(); if (!x.isTrashed()) return x; }
  return null;
}
function fileInfo_(x) {
  return { id: x.getId(), name: x.getName(), mime: String(x.getMimeType() || ''), size: x.getSize(), url: x.getUrl(), modified: x.getLastUpdated().getTime() };
}
// Every meeting folder with its files, plus any file sitting loose in the Meetings folder.
function meetings_() {
  var root = meetingsRoot_();
  if (!root) return { ok: true, v: VERSION, meetings: [], error: 'Meetings folder not found' };
  var out = [], loose = [], fs = root.getFolders();
  while (fs.hasNext() && out.length < 200) {
    var f = fs.next(); if (f.isTrashed()) continue;
    var files = [], it = f.getFiles();
    while (it.hasNext() && files.length < 50) { var x = it.next(); if (!x.isTrashed()) files.push(fileInfo_(x)); }
    out.push({ id: f.getId(), name: f.getName(), url: f.getUrl(), created: f.getDateCreated().getTime(), files: files });
  }
  var lf = root.getFiles();
  while (lf.hasNext() && loose.length < 100) { var y = lf.next(); if (!y.isTrashed()) loose.push(fileInfo_(y)); }
  return { ok: true, v: VERSION, meetingsListed: true, folder: root.getUrl(), meetings: out, loose: loose };
}
function inMeetings_(file) {
  var root = meetingsRoot_(); if (!root) return false;
  var id = root.getId(), ps = file.getParents();
  while (ps.hasNext()) {
    var p = ps.next(); if (p.getId() === id) return true;
    var gp = p.getParents(); while (gp.hasNext()) { if (gp.next().getId() === id) return true; }
  }
  return false;
}
// The words of one transcript or summary (a .txt file or a Google Doc) inside the Meetings folder.
function meetingText_(body) {
  var file;
  try { file = DriveApp.getFileById(String(body.id || '')); } catch (e) { return { ok: false, error: 'file not found' }; }
  if (file.isTrashed() || !inMeetings_(file)) return { ok: false, error: 'file is not in the Meetings folder' };
  var mime = String(file.getMimeType() || ''), text;
  if (mime === 'application/vnd.google-apps.document') text = DocumentApp.openById(file.getId()).getBody().getText();
  else if (/^text\//i.test(mime) || /\.(txt|md|vtt|srt)$/i.test(file.getName())) text = file.getBlob().getDataAsString('UTF-8');
  else return { ok: false, error: 'only text files and Google Docs can be shown' };
  var cut = text.length > MAX_TEXT_CHARS;
  return { ok: true, v: VERSION, gotText: true, id: file.getId(), name: file.getName(), url: file.getUrl(), cut: cut, text: cut ? text.slice(0, MAX_TEXT_CHARS) : text };
}

// One piece of a recording (or any other file) in the Meetings folder, as base64: bytes start..start+length-1.
// Drive is asked for just that range, so a 70 MB recording never has to fit in memory at once.
function meetingPart_(body) {
  var file;
  try { file = DriveApp.getFileById(String(body.id || '')); } catch (e) { return { ok: false, error: 'file not found' }; }
  if (file.isTrashed() || !inMeetings_(file)) return { ok: false, error: 'file is not in the Meetings folder' };
  var size = file.getSize(), start = Math.max(0, Math.floor(Number(body.start) || 0));
  var len = Math.min(MAX_PART_BYTES, Math.max(1, Math.floor(Number(body.length) || MAX_PART_BYTES)));
  if (size && start >= size) return { ok: true, v: VERSION, gotPart: true, size: size, start: start, end: start - 1, mime: String(file.getMimeType() || ''), data: '' };
  var end = size ? Math.min(size - 1, start + len - 1) : start + len - 1;
  var r = UrlFetchApp.fetch('https://www.googleapis.com/drive/v3/files/' + encodeURIComponent(file.getId()) + '?alt=media', {
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken(), Range: 'bytes=' + start + '-' + end },
    muteHttpExceptions: true,
  });
  var code = r.getResponseCode();
  if (code !== 206 && code !== 200) return { ok: false, error: 'Drive answered ' + code };
  var bytes = r.getContent();
  if (code === 200 && (start > 0 || bytes.length > len)) bytes = bytes.slice(start, end + 1);   // Drive ignored the range
  return { ok: true, v: VERSION, gotPart: true, size: size, start: start, end: start + bytes.length - 1, mime: String(file.getMimeType() || ''), name: file.getName(), data: Utilities.base64Encode(bytes) };
}

// Run once from the editor: authorises Drive access and creates the folder.
function pmTest() {
  var root = getRoot_();
  Logger.log('Folder ready: ' + root.getUrl());
  var m = meetingsRoot_(); Logger.log(m ? 'Meetings folder: ' + m.getUrl() : '⚠ Meetings folder not found — check MEETINGS_FOLDER_ID');
  if (SECRET.indexOf('CHANGE-ME') === 0) Logger.log('⚠ Remember to change SECRET at the top of the script.');
}

function getRoot_() {
  var it = DriveApp.getFoldersByName(ROOT_NAME);
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) return f; }
  var sib = DriveApp.getFoldersByName(SIBLING_NAME);
  while (sib.hasNext()) {
    var s = sib.next(); if (s.isTrashed()) continue;
    var parents = s.getParents();
    if (parents.hasNext()) return parents.next().createFolder(ROOT_NAME);
  }
  return DriveApp.createFolder(ROOT_NAME);
}
function getOrCreate_(parent, name) {
  var it = parent.getFoldersByName(name);
  while (it.hasNext()) { var f = it.next(); if (!f.isTrashed()) return f; }
  return parent.createFolder(name);
}
function nextName_(folder, base, ext) {
  var name = base + '.' + ext, n = 1;
  while (hasFile_(folder, name)) { n++; name = base + ' (' + n + ').' + ext; }
  return name;
}
function hasFile_(folder, name) { var it = folder.getFilesByName(name); while (it.hasNext()) { if (!it.next().isTrashed()) return true; } return false; }
function clean_(s, max) { return String(s == null ? '' : s).replace(/[^\w \-]/g, '').replace(/\s+/g, ' ').trim().slice(0, max); }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }
