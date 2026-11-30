// functions/_status-report-shared.js
// The weekly status report, worked out from the tickets themselves. No I/O in this file: the function
// (status-report.js) loads the rows and sends the mail; this turns rows into the report, as data,
// as plain text and as the HTML of the email. The preview on the Reports screen is this same HTML.
//
// For every ticket that is still open (and every one finished in the period) the report says:
//   • where it stands now, in the report page's words, and since when
//   • what it is waiting for — approvals (how many, on what), quotes, the work itself, a decision
//   • what moved in the period: status changes, approvals, emails, documents
//   • what was said in the period: trustees' notes and residents' updates
//   • or, if nothing moved, when it last did

export const SR_LABEL = { open: "Reported", awaiting_quote: "Obtaining quotes", awaiting_trustee_approval: "Awaiting approval", work_in_progress: "In progress", done: "Done", on_hold: "On hold", closed: "Closed" };
export const SR_GROUPS = [
  ["awaiting_trustee_approval", "Waiting for the trustees to approve", "#5b4bc4"],
  ["awaiting_quote", "Waiting for quotes", "#a86f12"],
  ["work_in_progress", "Work in progress", "#1f8f80"],
  ["open", "Reported — not started yet", "#3b6ea8"],
  ["on_hold", "On hold", "#5d6b82"],
  ["finished", "Finished in this period", "#1e7d52"],
];
const DAY = 86400000;
const TZ = "Africa/Johannesburg";
const clean = (v, n) => String(v == null ? "" : v).replace(/[\u0000-\u0008\u000b-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const srNorm = (s) => (s === "resolved" ? "closed" : s === "in_progress" || !s ? "open" : String(s));
export const srDay = (ts) => { try { return new Date(ts).toLocaleDateString("en-ZA", { day: "numeric", month: "short", timeZone: TZ }); } catch (e) { return ""; } };
export const srDayY = (ts) => { try { return new Date(ts).toLocaleDateString("en-ZA", { day: "numeric", month: "short", year: "numeric", timeZone: TZ }); } catch (e) { return ""; } };
const isoDay = (ts) => { try { return new Date(ts).toLocaleDateString("en-CA", { timeZone: TZ }); } catch (e) { return ""; } };
const money = (v) => (typeof v === "number" && isFinite(v) && v ? "R " + v.toLocaleString("en-ZA", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "");
const days = (n) => (n <= 0 ? "today" : n === 1 ? "1 day" : n + " days");
const plural = (n, w) => n + " " + w + (n === 1 ? "" : "s");

// A log line that changes where the ticket stands (as opposed to an approval, an email, a document).
const STATUS_LINE = /^(Status changed to|Status reverted to|▶ Set to In Progress|✓ Marked done|✓ Closed by|\+ Submitted)/;
// Log lines that are housekeeping, not movement anyone needs in a status report.
const NOISE = /^(🔗 Public share link|✕ Public share link|Quotes & approval requirement turned)/;

// The quotes and proposals on a ticket, with their votes.
function approvables(t, inv) {
  const out = [], votes = Array.isArray(t.approvals) ? t.approvals.filter((a) => a && a.quoteId) : [], n = (id) => votes.filter((a) => a.quoteId === id).length;
  (Array.isArray(t.linkedDocIds) ? t.linkedDocIds : []).map(String).forEach((id) => { const v = inv[id]; if (v && v.docType === "Quote") out.push({ id, kind: "quote", name: clean(v.company || v.name || "Quote", 120), amount: money(Number(v.amount)), votes: n(id) }); });
  if (t.quotes && typeof t.quotes === "object") Object.keys(t.quotes).forEach((k) => { const q = t.quotes[k]; if (q && q.status === "submitted") out.push({ id: "supquote_" + k, kind: "quote", name: clean(q.byName || "Supplier", 120), amount: money(Number(q.amount)), votes: n("supquote_" + k) }); });
  (Array.isArray(t.criteria) ? t.criteria : []).forEach((c) => { if (c && c.id && clean(c.text, 10)) out.push({ id: String(c.id), kind: "proposal", name: clean(c.text, 160), amount: "", votes: n(String(c.id)) }); });
  return out;
}

function waitingFor(t, st, items, need, now) {
  if (st === "awaiting_trustee_approval") {
    if (!items.length) return "A quote or proposal to be added — there is nothing on the ticket for the trustees to approve yet.";
    const best = items.slice().sort((a, b) => b.votes - a.votes)[0], declines = (Array.isArray(t.declines) ? t.declines : []).filter((d) => d && d.quoteId).length;
    const what = best.name + (best.amount ? " (" + best.amount + ")" : "");
    const lead = best.votes >= need ? "Approved by " + need + " trustees — ready to be moved to In progress: " + what
      : best.votes ? "Trustee approval — " + best.votes + " of " + need + " so far on " + what
      : "Trustee approval — no trustee has approved yet (" + plural(items.filter((i) => i.kind === "quote").length, "quote") + ", " + plural(items.filter((i) => i.kind === "proposal").length, "proposal") + " to choose from)";
    return lead + (declines ? ". " + plural(declines, "decline") + " recorded." : ".");
  }
  if (st === "awaiting_quote") { const q = items.filter((i) => i.kind === "quote").length; return q ? "More quotes, or a decision to put it to the trustees — " + plural(q, "quote") + " received so far." : "Quotes — none received yet."; }
  if (st === "work_in_progress") {
    const exp = /^\d{4}-\d{2}-\d{2}$/.test(String(t.expectedBy || "")) ? String(t.expectedBy) : "";
    if (!exp) return "The work to be completed — no expected date has been set.";
    const late = exp < isoDay(now), d = Math.round((Date.parse(isoDay(now)) - Date.parse(exp)) / DAY);
    return late ? "The work to be completed — it was expected by " + srDay(exp + "T12:00:00Z") + " and is " + days(d) + " late." : "The work to be completed — expected by " + srDay(exp + "T12:00:00Z") + ".";
  }
  if (st === "on_hold") return "Nothing at the moment — it is on hold" + (t.heldFrom && SR_LABEL[srNorm(t.heldFrom)] ? " (it was at “" + SR_LABEL[srNorm(t.heldFrom)] + "”)" : "") + ".";
  if (st === "open") return "Someone to pick it up — it has been reported but nothing has been started.";
  if (st === "done") return "Nothing — the work is done. To be confirmed and closed.";
  return "";
}

// input: { tickets:[{id,data}], pubs:{ticketId:{updates:[…]}}, invoices:{docId:{docType,company,name,amount}}, since, now, need, opts:{quiet, actions} }
export function srBuild(input) {
  const now = Number(input.now) || Date.now(), since = Number(input.since) || now - 7 * DAY, need = Number(input.need) || 3;
  const opts = input.opts || {}, pubs = input.pubs || {}, inv = input.invoices || {};
  const groups = {}; SR_GROUPS.forEach((g) => { groups[g[0]] = []; });
  const totals = { open: 0, isNew: 0, moved: 0, finished: 0, approval: 0, late: 0, quiet: 0 };
  (input.tickets || []).forEach((row) => {
    const t = row && row.data; if (!t || typeof t !== "object") return;
    const type = t.type || "maintenance"; if (type !== "maintenance" && !(type === "action" && opts.actions)) return;
    const st = srNorm(t.status), log = (Array.isArray(t.log) ? t.log : []).filter((e) => e && Number(e.ts) && clean(e.text, 5)).sort((a, b) => a.ts - b.ts);
    const created = Number(t.added) || (t.dateOpen ? Date.parse(t.dateOpen) : 0) || (log[0] ? log[0].ts : 0);
    const stLine = log.filter((e) => e.type === "status" && STATUS_LINE.test(String(e.text))).pop(), statusSince = (stLine && stLine.ts) || created || 0;
    const finished = st === "done" || st === "closed";
    if (finished && statusSince < since) return;                                          // finished before this period: not part of this report
    const inP = (ts) => ts >= since && ts <= now;
    const ups = ((pubs[row.id] && Array.isArray(pubs[row.id].updates)) ? pubs[row.id].updates : []).filter((u) => u && Number(u.ts) && clean(u.text, 3));
    const moves = log.filter((e) => e.type !== "note" && inP(e.ts) && !NOISE.test(String(e.text))).map((e) => ({ ts: e.ts, text: clean(e.text, 280) }));
    const comments = log.filter((e) => e.type === "note" && inP(e.ts)).map((e) => ({ ts: e.ts, who: "Trustees", text: clean(e.text, 400) }))
      .concat(ups.filter((u) => u.role !== "trustee" && inP(u.ts)).map((u) => ({ ts: u.ts, who: clean(u.by, 60) || "A resident", text: clean(u.text, 400) })))
      .sort((a, b) => a.ts - b.ts);
    const lastMove = Math.max(created || 0, log.length ? log[log.length - 1].ts : 0, ups.length ? Math.max.apply(null, ups.map((u) => u.ts)) : 0);
    const quiet = !moves.length && !comments.length;
    if (quiet && opts.quiet === false && !finished) { totals.open++; totals.quiet++; return; }      // "only what moved": still counted, not listed
    const items = approvables(t, inv);
    const exp = /^\d{4}-\d{2}-\d{2}$/.test(String(t.expectedBy || "")) ? String(t.expectedBy) : "";
    const it = {
      id: String(row.id), number: t.ticketNumber == null ? null : t.ticketNumber, title: clean(t.title, 200) || "(no title)", category: clean(t.category, 60), unit: clean(t.unit, 30),
      action: type === "action", status: st, statusLabel: SR_LABEL[st] || st, since: statusSince, sinceDays: Math.max(0, Math.floor((now - statusSince) / DAY)),
      isNew: created >= since, urgent: t.priority === "urgent" && !finished, waiting: waitingFor(t, st, items, need, now),
      expected: exp && !finished && st !== "on_hold" ? exp : "", late: !!exp && !finished && st !== "on_hold" && exp < isoDay(now),
      moves: moves.slice(-8), comments: comments.slice(-5), more: Math.max(0, moves.length - 8) + Math.max(0, comments.length - 5), quiet, lastMove,
    };
    if (finished) { totals.finished++; groups.finished.push(it); }
    else { totals.open++; if (quiet) totals.quiet++; if (st === "awaiting_trustee_approval") totals.approval++; if (it.late) totals.late++; (groups[st] || groups.open).push(it); }
    if (it.isNew) totals.isNew++; if (!quiet) totals.moved++;
  });
  const out = SR_GROUPS.map((g) => ({ key: g[0], title: g[1], color: g[2], items: groups[g[0]].sort((a, b) => (b.late - a.late) || (b.urgent - a.urgent) || (a.since - b.since)) })).filter((g) => g.items.length);
  return { since, now, need, totals, groups: out, listed: out.reduce((n, g) => n + g.items.length, 0) };
}

export function srPeriod(r) { return srDay(r.since) + " to " + srDayY(r.now); }
export function srSubject(r, scheme) { return scheme + " — status report, " + srPeriod(r); }
export function srSummary(r) {
  const t = r.totals, bits = [plural(t.open, "open ticket"), t.isNew ? t.isNew + " new" : "", t.finished ? t.finished + " finished" : "", t.approval ? t.approval + " awaiting trustee approval" : "", t.late ? t.late + " running late" : "", t.quiet ? t.quiet + " with no movement" : ""].filter(Boolean);
  return bits.join(" · ");
}
const ref = (it) => (it.number != null ? "#" + it.number + " " : "") + it.title;
const where = (it) => [it.action ? "Action item" : it.category, it.unit ? "Unit " + it.unit : "", it.statusLabel + " since " + srDay(it.since) + " (" + days(it.sinceDays) + ")"].filter(Boolean).join(" · ");

export function srText(r, scheme, note) {
  const L = [srSubject(r, scheme), srSummary(r), ""];
  if (note) L.push(note, "");
  if (!r.groups.length) L.push("There are no open tickets and nothing was finished in this period.");
  r.groups.forEach((g) => {
    L.push(g.title.toUpperCase() + " (" + g.items.length + ")", "");
    g.items.forEach((it) => {
      L.push(ref(it) + (it.isNew ? " [new]" : "") + (it.urgent ? " [urgent]" : ""), "  " + where(it));
      if (it.waiting) L.push("  Waiting for: " + it.waiting);
      it.moves.forEach((m) => L.push("  - " + srDay(m.ts) + ": " + m.text));
      it.comments.forEach((c) => L.push("  - " + srDay(c.ts) + ", " + c.who + ": “" + c.text + "”"));
      if (it.more) L.push("  - and " + it.more + " more in the tracker");
      if (it.quiet) L.push("  No movement in this period — last movement " + srDay(it.lastMove) + " (" + days(Math.max(0, Math.floor((r.now - it.lastMove) / DAY))) + " ago).");
      L.push("");
    });
  });
  return L.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n";
}

// The email body. Inline styles only (mail clients), and every value escaped.
export function srHtml(r, scheme, note, appUrl) {
  const t = r.totals, F = "Arial,Helvetica,sans-serif";
  const stat = (n, label, color) => `<td width="20%" style="width:20%;padding:10px 6px;text-align:center;border:1px solid #e4e9ef;border-radius:8px;background:#f7f9fb"><div style="font:bold 20px ${F};color:${color || "#2b3442"}">${n}</div><div style="font:11px ${F};color:#6b7686">${label}</div></td>`;
  let h = `<div class="sr" style="max-width:640px;margin:0 auto;padding:22px 20px;font-family:${F};color:#2b3442;background:#ffffff">`
    + `<div style="font:12px ${F};color:#1b6b45;text-transform:uppercase;letter-spacing:1px;margin-bottom:4px">Status report</div>`
    + `<div style="font:bold 20px ${F};margin-bottom:2px">${esc(scheme)}</div>`
    + `<div style="font:13px ${F};color:#6b7686;margin-bottom:14px">${esc(srPeriod(r))}</div>`
    + `<table role="presentation" cellpadding="0" cellspacing="6" style="width:100%;margin:0 -6px 12px;border-collapse:separate"><tr>${stat(t.open, "open")}${stat(t.isNew, "new")}${stat(t.finished, "finished", "#1e7d52")}${stat(t.approval, "awaiting approval", "#5b4bc4")}${stat(t.late, "running late", t.late ? "#c0392b" : "#2b3442")}</tr></table>`;
  if (note) h += `<div style="font:14px/1.6 ${F};margin:0 0 16px;padding:12px 14px;border-left:4px solid #1f8f80;background:#f2f8f7">${esc(note).replace(/\n/g, "<br>")}</div>`;
  if (!r.groups.length) h += `<p style="font:14px/1.6 ${F}">There are no open tickets and nothing was finished in this period.</p>`;
  r.groups.forEach((g) => {
    h += `<div style="margin:20px 0 8px;padding-bottom:6px;border-bottom:2px solid ${g.color};font:bold 15px ${F};color:${g.color}">${esc(g.title)} <span style="font-weight:normal;color:#6b7686">(${g.items.length})</span></div>`;
    g.items.forEach((it) => {
      const tags = (it.isNew ? ` <span style="font:bold 10.5px ${F};color:#1f6f9f;background:#e6f2fa;border-radius:99px;padding:2px 8px;white-space:nowrap">NEW</span>` : "") + (it.urgent ? ` <span style="font:bold 10.5px ${F};color:#c0392b;background:#fdecea;border-radius:99px;padding:2px 8px;white-space:nowrap">URGENT</span>` : "") + (it.late ? ` <span style="font:bold 10.5px ${F};color:#a86f12;background:#fbf1dc;border-radius:99px;padding:2px 8px;white-space:nowrap">LATE</span>` : "");
      h += `<div style="margin:0 0 12px;padding:12px 14px;border:1px solid #e4e9ef;border-left:4px solid ${g.color};border-radius:8px">`
        + `<div style="font:bold 14.5px/1.4 ${F};color:#1f2733">${esc(ref(it))}${tags}</div>`
        + `<div style="font:12px/1.5 ${F};color:#6b7686;margin-top:2px">${esc(where(it))}</div>`
        + (it.waiting ? `<div style="font:13px/1.55 ${F};margin-top:8px"><b>Waiting for:</b> ${esc(it.waiting)}</div>` : "");
      if (!it.quiet) {
        h += `<div style="font:bold 11px ${F};color:#6b7686;text-transform:uppercase;letter-spacing:.6px;margin:10px 0 2px">In this period</div><table role="presentation" cellpadding="0" cellspacing="0" style="width:100%">`
          + it.moves.map((m) => `<tr><td width="1%" style="width:1%;padding:3px 10px 3px 0;font:12px/1.5 ${F};color:#6b7686;white-space:nowrap;vertical-align:top">${esc(srDay(m.ts))}</td><td style="padding:3px 0;font:13px/1.5 ${F};color:#2b3442">${esc(m.text)}</td></tr>`).join("")
          + it.comments.map((c) => `<tr><td width="1%" style="width:1%;padding:3px 10px 3px 0;font:12px/1.5 ${F};color:#6b7686;white-space:nowrap;vertical-align:top">${esc(srDay(c.ts))}</td><td style="padding:3px 0;font:13px/1.5 ${F};color:#2b3442"><span style="color:#6b7686">${esc(c.who)}:</span> “${esc(c.text)}”</td></tr>`).join("")
          + (it.more ? `<tr><td></td><td style="padding:3px 0;font:12px ${F};color:#6b7686">and ${it.more} more in the tracker</td></tr>` : "") + `</table>`;
      } else h += `<div style="font:12.5px/1.5 ${F};color:#8b6a1e;margin-top:8px">No movement in this period — last movement ${esc(srDay(it.lastMove))} (${esc(days(Math.max(0, Math.floor((r.now - it.lastMove) / DAY))))} ago).</div>`;
      h += `</div>`;
    });
  });
  if (t.quiet && r.listed < t.open + t.finished) h += `<p style="font:12.5px/1.5 ${F};color:#6b7686">${t.open + t.finished - r.listed} open ticket${t.open + t.finished - r.listed === 1 ? "" : "s"} with no movement in this period ${t.open + t.finished - r.listed === 1 ? "is" : "are"} not listed.</p>`;
  h += (appUrl ? `<p style="font:13px/1.6 ${F};margin-top:18px"><a href="${esc(appUrl)}" style="color:#1b6b45">Open the tracker</a></p>` : "")
    + `<div style="font:11px ${F};color:#8b96a5;margin-top:10px">${esc(scheme)} — status report from the tracker.</div></div>`;
  return h;
}
