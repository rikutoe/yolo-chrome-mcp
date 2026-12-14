// Server-rendered HTML for the "admin" fixture. Every function returns a full HTML string.
import { CSRF_TOKEN, PLANS, ROLES, STATUSES } from "./admin-data.mjs";
import { esc, formatLongDate, mulberry32, pick, randInt, addDays } from "./lib.mjs";

const STYLE = `
  .shell { display: grid; grid-template-columns: 220px 1fr; min-height: calc(100vh - 53px); }
  .side { background: #1f2430; padding: 16px 0; }
  .side a { display: block; padding: 8px 20px; color: #c9cfdb; text-decoration: none; }
  .side a[aria-current=page] { background: #2c3342; color: #fff; font-weight: 600; }
  .content { padding: 8px 28px 40px; overflow-x: auto; }
  .stats { display: grid; grid-template-columns: repeat(4, 1fr); gap: 16px; margin: 16px 0 24px; }
  .stat .num { font-size: 28px; font-weight: 700; }
  .filters { display: grid; grid-template-columns: 2fr 1fr 1fr auto auto; gap: 12px; align-items: end; margin: 12px 0; }
  table.data { border-collapse: collapse; background: #fff; border: 1px solid #dfe2e8; font-size: 14px; min-width: 1280px; }
  table.data th, table.data td { padding: 8px 10px; border-bottom: 1px solid #eceef2; text-align: left; white-space: nowrap; }
  table.data th { background: #f8f9fb; font-weight: 600; position: sticky; top: 0; }
  .avatar { display: inline-flex; width: 26px; height: 26px; border-radius: 50%; align-items: center; justify-content: center; font-size: 11px; font-weight: 700; color: #fff; margin-right: 8px; vertical-align: middle; }
  details.row-menu { position: relative; }
  details.row-menu summary { list-style: none; cursor: pointer; padding: 2px 8px; border-radius: 4px; }
  details.row-menu ul { position: absolute; right: 0; z-index: 5; background: #fff; border: 1px solid #dfe2e8; border-radius: 6px; list-style: none; margin: 4px 0 0; padding: 6px 0; min-width: 160px; box-shadow: 0 6px 16px rgba(0,0,0,.1); }
  details.row-menu li a { display: block; padding: 6px 12px; text-decoration: none; }
  .pager { display: flex; gap: 4px; flex-wrap: wrap; margin: 16px 0; }
  .pager a, .pager span { padding: 4px 10px; border: 1px solid #dfe2e8; border-radius: 4px; background: #fff; text-decoration: none; }
  .pager [aria-current=page] { background: #2457c5; color: #fff; border-color: #2457c5; }
  .tabs { display: flex; gap: 4px; border-bottom: 1px solid #dfe2e8; margin: 12px 0 20px; }
  .tabs a { padding: 8px 14px; text-decoration: none; color: #4a5262; border-bottom: 2px solid transparent; }
  .tabs a[aria-current=page] { color: #1f2430; border-color: #2457c5; font-weight: 600; }
  dl.props { display: grid; grid-template-columns: 180px 1fr; gap: 8px 16px; }
  dl.props dt { color: #6b7280; } dl.props dd { margin: 0; white-space: pre-wrap; }
  .switch { display: inline-flex; align-items: center; gap: 10px; cursor: pointer; }
  .switch input { appearance: none; width: 42px; height: 24px; border-radius: 12px; background: #c4c9d4; position: relative; margin: 0; cursor: pointer; transition: background .15s; }
  .switch input::after { content: ""; position: absolute; top: 3px; left: 3px; width: 18px; height: 18px; border-radius: 50%; background: #fff; transition: left .15s; }
  .switch input:checked { background: #1d7a3e; } .switch input:checked::after { left: 21px; }
  .edit-form { max-width: 640px; }
`;

const ROLE_BADGE = { Admin: "red", Editor: "blue", Viewer: "", Billing: "amber", Support: "green" };
const STATUS_BADGE = { Verified: "green", Invited: "amber", Suspended: "red" };
const roleBadge = (r) => `<span class="badge ${ROLE_BADGE[r]}">${esc(r)}</span>`;
const statusBadge = (s) => `<span class="badge ${STATUS_BADGE[s]}">${esc(s)}</span>`;
const initials = (name) => name.split(" ").map((w) => w[0]).join("").slice(0, 2).toUpperCase();
const avatar = (u) => `<span class="avatar" style="background:hsl(${(u.id * 37) % 360} 45% 45%)" aria-hidden="true">${esc(initials(u.name))}</span>`;
const options = (values, selected, blankLabel) =>
  (blankLabel !== undefined ? `<option value="">${esc(blankLabel)}</option>` : "") +
  values.map((v) => `<option value="${esc(v)}"${v === selected ? " selected" : ""}>${esc(v)}</option>`).join("");

export function layout({ title, nav, body }) {
  const link = (href, label, key) => `<a href="${href}"${nav === key ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)} · Acme Console</title><link rel="stylesheet" href="/static/base.css"><style>${STYLE}</style></head>
<body><header class="topbar"><a href="/admin" class="brand">Acme Console</a><nav><span class="muted">Signed in as ops@acme.example</span><a href="#signout">Sign out</a></nav></header>
<div class="shell"><nav class="side" aria-label="Sections">${link("/admin", "Dashboard", "dashboard")}${link("/admin/users", "Users", "users")}${link("#billing", "Billing", "billing")}${link("#audit", "Audit log", "audit")}${link("#settings", "Settings", "settings")}</nav>
<main class="content">${body}</main></div></body></html>`;
}

export function dashboardPage(users) {
  const count = (fn) => users.filter(fn).length;
  const recent = users.slice().sort((a, b) => b.signupDate.localeCompare(a.signupDate) || b.id - a.id).slice(0, 8);
  const stat = (label, n) => `<div class="card stat"><div class="muted">${label}</div><div class="num">${n}</div></div>`;
  return layout({
    title: "Dashboard",
    nav: "dashboard",
    body: `<h1>Dashboard</h1>
      <div class="stats">${stat("Total users", users.length)}${stat("Verified", count((u) => u.status === "Verified"))}${stat("Suspended", count((u) => u.status === "Suspended"))}${stat("Signups this month", count((u) => u.signupDate >= "2026-12-01"))}</div>
      <h2>Recent signups</h2>
      <table class="data" style="min-width:0"><thead><tr><th>ID</th><th>Name</th><th>Email</th><th>Signup date</th></tr></thead><tbody>
      ${recent.map((u) => `<tr><td>${u.id}</td><td><a href="/admin/users/${u.id}">${esc(u.name)}</a></td><td>${esc(u.email)}</td><td>${u.signupDate}</td></tr>`).join("")}
      </tbody></table><p><a href="/admin/users">View all users →</a></p>`,
  });
}

function pagerHtml(page, pages, query) {
  const href = (p) => {
    const qs = new URLSearchParams(query);
    qs.set("page", String(p));
    return `/admin/users?${qs}`;
  };
  const nums = [];
  for (let p = 1; p <= pages; p++) {
    if (p === 1 || p === pages || Math.abs(p - page) <= 2) nums.push(p);
    else if (nums[nums.length - 1] !== "…") nums.push("…");
  }
  return `<nav class="pager" aria-label="Pagination">
    ${page > 1 ? `<a href="${href(page - 1)}" rel="prev">« Previous</a>` : `<span class="muted">« Previous</span>`}
    ${nums.map((p) => (p === "…" ? `<span class="muted">…</span>` : p === page ? `<a href="${href(p)}" aria-current="page">${p}</a>` : `<a href="${href(p)}">${p}</a>`)).join("")}
    ${page < pages ? `<a href="${href(page + 1)}" rel="next">Next »</a>` : `<span class="muted">Next »</span>`}
  </nav>`;
}

export function usersListPage({ rows, total, page, pages, pageSize, query }) {
  const from = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const to = Math.min(total, page * pageSize);
  const filterQuery = Object.fromEntries(Object.entries(query).filter(([, v]) => v));
  const row = (u) => `<tr>
    <td><input type="checkbox" aria-label="Select ${esc(u.name)}"></td>
    <td>${u.id}</td>
    <td>${avatar(u)}<a href="/admin/users/${u.id}">${esc(u.name)}</a></td>
    <td>${esc(u.email)}</td><td>${roleBadge(u.role)}</td><td>${statusBadge(u.status)}</td>
    <td>${u.active ? "Yes" : "No"}</td><td>${esc(u.plan)}</td><td>${u.signupDate}</td><td>${u.lastLogin ?? "Never"}</td>
    <td><details class="row-menu"><summary aria-label="Actions for ${esc(u.name)}">⋯</summary><ul>
      <li><a href="/admin/users/${u.id}">View profile</a></li><li><a href="/admin/users/${u.id}/edit">Edit user</a></li>
      <li><a href="/admin/users/${u.id}/activity">Activity</a></li><li><a href="#" aria-disabled="true" class="muted">Reset password</a></li>
      <li><a href="#" aria-disabled="true" class="muted">Impersonate</a></li></ul></details></td></tr>`;
  return layout({
    title: "Users",
    nav: "users",
    body: `<h1>Users</h1>
      <form method="get" action="/admin/users" class="filters" role="search">
        <div><label for="q">Search users</label><input type="search" id="q" name="q" value="${esc(query.q)}" placeholder="Name or email"></div>
        <div><label for="role">Role</label><select id="role" name="role">${options(ROLES, query.role, "All roles")}</select></div>
        <div><label for="status">Status</label><select id="status" name="status">${options(STATUSES, query.status, "All statuses")}</select></div>
        <button type="submit" class="btn primary">Apply filters</button>
        <a href="/admin/users" class="btn secondary">Clear</a>
      </form>
      <p class="result-count" aria-live="polite"><strong>${total}</strong> ${total === 1 ? "user" : "users"} found${total ? ` · showing ${from}–${to}` : ""}</p>
      <table class="data"><thead><tr><th><span class="sr-only">Select</span></th><th>ID</th><th>Name</th><th>Email</th><th>Role</th><th>Status</th><th>Active</th><th>Plan</th><th>Signup date</th><th>Last login</th><th><span class="sr-only">Actions</span></th></tr></thead>
      <tbody>${rows.length ? rows.map(row).join("") : `<tr><td colspan="11" class="muted">No users match these filters.</td></tr>`}</tbody></table>
      ${pages > 1 ? pagerHtml(page, pages, filterQuery) : ""}`,
  });
}

function userHeader(u, tab) {
  const tabLink = (href, label, key) => `<a href="${href}"${tab === key ? ' aria-current="page"' : ""}>${label}</a>`;
  return `<p class="muted"><a href="/admin/users">Users</a> › ${esc(u.name)}</p>
    <h1>${avatar(u)}${esc(u.name)} ${roleBadge(u.role)} ${statusBadge(u.status)}</h1>
    <nav class="tabs" aria-label="User sections">${tabLink(`/admin/users/${u.id}`, "Overview", "overview")}${tabLink(`/admin/users/${u.id}/activity`, "Activity", "activity")}${tabLink(`/admin/users/${u.id}/edit`, "Edit user", "edit")}</nav>`;
}

export function userDetailPage(u, { flash }) {
  return layout({
    title: u.name,
    nav: "users",
    body: `${flash ? `<div class="flash" role="status">${esc(flash)}</div>` : ""}${userHeader(u, "overview")}
      <div class="card"><dl class="props">
        <dt>User ID</dt><dd>${u.id}</dd><dt>Email</dt><dd>${esc(u.email)}</dd><dt>Role</dt><dd>${esc(u.role)}</dd>
        <dt>Status</dt><dd>${esc(u.status)}</dd><dt>Account active</dt><dd>${u.active ? "Yes" : "No"}</dd><dt>Plan</dt><dd>${esc(u.plan)}</dd>
        <dt>Signed up</dt><dd>${formatLongDate(u.signupDate)}</dd><dt>Last login</dt><dd>${u.lastLogin ?? "Never"}</dd>
        <dt>Notes</dt><dd>${u.notes ? esc(u.notes) : '<span class="muted">No notes</span>'}</dd></dl></div>`,
  });
}

export function userActivityPage(u) {
  const rng = mulberry32(u.id);
  const kinds = ["Signed in", "Updated profile", "Exported report", "Invited a teammate", "Changed password", "Viewed billing", "Created API key"];
  const events = Array.from({ length: 10 }, (_, i) => ({
    when: `${addDays("2026-12-13", -i * 3 - randInt(rng, 0, 2))} ${String(randInt(rng, 7, 22)).padStart(2, "0")}:${String(randInt(rng, 0, 59)).padStart(2, "0")}`,
    what: pick(rng, kinds),
    ip: `10.${randInt(rng, 0, 255)}.${randInt(rng, 0, 255)}.${randInt(rng, 1, 254)}`,
  }));
  return layout({
    title: `${u.name} activity`,
    nav: "users",
    body: `${userHeader(u, "activity")}<table class="data" style="min-width:0"><thead><tr><th>When</th><th>Event</th><th>IP address</th></tr></thead><tbody>
      ${u.status === "Invited" ? `<tr><td colspan="3" class="muted">No activity yet.</td></tr>` : events.map((e) => `<tr><td>${e.when}</td><td>${e.what}</td><td>${e.ip}</td></tr>`).join("")}</tbody></table>`,
  });
}

export function userEditPage(u, { error } = {}) {
  return layout({
    title: `Edit ${u.name}`,
    nav: "users",
    body: `${userHeader(u, "edit")}${error ? `<div class="error-summary" role="alert">${esc(error)}</div>` : ""}
      <form method="post" action="/admin/users/${u.id}/edit" class="card edit-form">
        <input type="hidden" name="_csrf" value="${CSRF_TOKEN}">
        <div class="field"><label for="name">Name</label><input type="text" id="name" value="${esc(u.name)}" readonly></div>
        <div class="field"><label for="email">Email</label><input type="email" id="email" value="${esc(u.email)}" disabled><p class="hint">Email changes go through the support queue.</p></div>
        <div class="field"><label for="role">Role</label><select id="role" name="role">${options(ROLES, u.role)}</select></div>
        <div class="field"><label class="switch"><input type="checkbox" role="switch" id="active" name="active" value="on"${u.active ? " checked" : ""}> Account active</label>
          <p class="hint">Inactive users cannot sign in. Their data is kept.</p></div>
        <div class="field"><label for="plan">Plan</label><select id="plan" name="plan">${options(PLANS, u.plan)}</select></div>
        <div class="field"><label for="notes">Internal notes</label><textarea id="notes" name="notes" rows="4">${esc(u.notes)}</textarea></div>
        <div class="actions"><a href="/admin/users/${u.id}" class="btn secondary">Cancel</a><button type="submit" class="btn primary">Save changes</button></div>
      </form>`,
  });
}

export const notFoundPage = () => layout({ title: "Not found", nav: "", body: `<h1>Not found</h1><p><a href="/admin">Back to the dashboard</a></p>` });
