// functions/_route-shared.js
// Which people at the managing agent a new report is emailed to.
//
// Settings key "agent_routing" (scheme-scoped):
//   { on:true,
//     adminCats:["Admin"],                       // report categories that are admin / billing matters
//     people:[ { name, email, role, title, about }, … ] }   // role: "admin" | "maintenance" | "always" | "escalation"
//
//   admin        gets admin and billing reports (levies, statements, payments)
//   maintenance  gets everything else (repairs, security, common areas …)
//   always       is copied on every report
//   escalation   senior people a signed-in trustee may add to a report; never ticked by default and
//                never offered to, or accepted from, anyone who is not signed in as a trustee or admin
//   title/about  the person's job title and one line on what they handle, shown beside the tick-box
//
// The report form shows these people with the right ones ticked, and the resident may change the
// ticks. What the form sends back (body.agentPeople) is a list of addresses; an address is only
// used if it is in the saved list, so the form can never direct mail anywhere else.

export const ROLE_LABEL = { admin: "Admin and billing", maintenance: "Maintenance and repairs", always: "Copied on every report", escalation: "Escalation" };

export const ROUTE_DEFAULT = {
  v: 2,
  on: true,
  adminCats: ["Admin"],
  people: [
    { name: "Myolisi Msutu", email: "myolisi@daviesgroup.co.za", role: "admin", title: "Bookkeeper", about: "Levy billing and statements, water and electricity charges on your account, arrears and debit orders." },
    { name: "Ruaan Rossouw", email: "ruaan@daviesgroup.co.za", role: "admin", title: "Debtors & Creditors Clerk", about: "Payments to suppliers and refunds, general account queries, and the water meter readings." },
    { name: "Cheryl Woollands", email: "cheryl@daviesgroup.co.za", role: "maintenance", title: "Portfolio Administrator", about: "Maintenance and repairs, contractors and quotes, and insurance claims." },
    { name: "Tara Kellerman", email: "tara@daviesgroup.co.za", role: "always", title: "Portfolio Manager", about: "Park Manor’s main contact at Davies: meetings, rules and trustee decisions. Copied on every report." },
    { name: "Jason Smit", email: "jason@daviesgroup.co.za", role: "escalation", title: "Head of Accounts", about: "Oversees all accounts and salaries. For a billing or payment matter the accounts team has not resolved." },
    { name: "Alré Vister", email: "alre@daviesgroup.co.za", role: "escalation", title: "General Manager", about: "Runs the office day to day. For a service problem, or a matter that has stalled." },
    { name: "Anthony Vianello", email: "anthony@daviesgroup.co.za", role: "escalation", title: "Director & Principal", about: "Head of the firm. The last step, when nothing else has worked." },
  ],
};

const okEmail = (s) => /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(String(s || "").trim());
const txt = (s, n) => String(s == null ? "" : s).replace(/[\u0000-\u001f<>]/g, " ").trim().slice(0, n);

// Returns a tidy copy, or null when the value is not a routing object at all.
export function cleanRouting(v) {
  if (typeof v === "string") { try { v = JSON.parse(v); } catch (e) { return null; } }
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const seen = new Set();
  const people = (Array.isArray(v.people) ? v.people : []).slice(0, 16).map((p) => {
    if (!p || typeof p !== "object" || !okEmail(p.email)) return null;
    const email = String(p.email).trim().toLowerCase();
    if (seen.has(email)) return null;
    seen.add(email);
    return { name: txt(p.name, 60) || email, email, role: ["admin", "maintenance", "always", "escalation"].includes(p.role) ? p.role : "maintenance", title: txt(p.title, 80), about: txt(p.about, 220) };
  }).filter(Boolean);
  const adminCats = (Array.isArray(v.adminCats) ? v.adminCats : ["Admin"]).map((c) => txt(c, 60)).filter(Boolean).slice(0, 20);
  return { v: Number(v.v) || 1, on: v.on !== false, adminCats, people };
}

// The routing in force for a scheme: what was saved, else (for the original scheme only) the standard list.
// A list saved before titles and escalation existed (no "v":2) is brought up to date once: the standard
// people who are missing are added, and titles and descriptions are filled in where they are blank.
// Only a list that already has some of the standard people in it is touched.
export function routingFor(saved, prefix) {
  const none = saved === undefined || saved === null;
  if (none) return prefix ? null : cleanRouting(ROUTE_DEFAULT);
  const r = cleanRouting(saved);
  if (!r || prefix || r.v >= 2) return r;
  const def = cleanRouting(ROUTE_DEFAULT), by = {};
  r.people.forEach((p) => { by[p.email] = p; });
  if (!def.people.some((d) => by[d.email])) return r;      // a list of other people entirely: leave it exactly as saved
  def.people.forEach((d) => { const p = by[d.email]; if (p) { if (!p.title) p.title = d.title; if (!p.about) p.about = d.about; if (/^[^\s]+$/.test(p.name) && d.name.toLowerCase().startsWith(p.name.toLowerCase() + " ")) p.name = d.name; } else r.people.push(d); });
  r.people = r.people.slice(0, 16); r.v = 2;
  return r;
}

export function isAdminCategory(routing, category) {
  const cat = String(category || "").trim().toLowerCase();
  return !!cat && (routing.adminCats || []).some((c) => c.toLowerCase() === cat);
}

// The people ticked by default for a category.
export function defaultPeople(routing, category) {
  const kind = isAdminCategory(routing, category) ? "admin" : "maintenance";
  let main = routing.people.filter((p) => p.role === kind);
  if (!main.length) main = routing.people.filter((p) => p.role !== "always" && p.role !== "escalation");      // nobody has that job: whoever is there
  return main.concat(routing.people.filter((p) => p.role === "always"));
}

// → { to:[person], cc:[person], esc:[person], kind:"admin"|"maintenance", chosenBy:"resident"|"category" }
//   or null (= no routing: behave as before).
// opts.escalate: the sender is a signed-in trustee or admin, so the escalation people they ticked are honoured.
export function pickPeople(routing, category, wanted, opts) {
  const r = cleanRouting(routing);
  if (!r || !r.on || !r.people.length) return null;
  const kind = isAdminCategory(r, category) ? "admin" : "maintenance", mayEsc = !!(opts && opts.escalate);
  const want = new Set((Array.isArray(wanted) ? wanted : []).slice(0, 20).map((e) => String(e || "").trim().toLowerCase()));
  let chosen = r.people.filter((p) => want.has(p.email) && (p.role !== "escalation" || mayEsc)), chosenBy = "resident";
  if (!chosen.length) { chosen = defaultPeople(r, category); chosenBy = "category"; }
  if (!chosen.length) return null;
  let to = chosen.filter((p) => p.role !== "always"), cc = chosen.filter((p) => p.role === "always");
  if (!to.length) { to = cc; cc = []; }                 // only the "copied" people were ticked: it is addressed to them
  return { to, cc, esc: chosen.filter((p) => p.role === "escalation"), kind, chosenBy };
}

export const whoLine = (people) => people.map((p) => { const what = p.title || (p.role !== "always" ? ROLE_LABEL[p.role] : ""); return p.name + (what ? " (" + what + ")" : ""); }).join(", ");
