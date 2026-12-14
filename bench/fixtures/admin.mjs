// "admin" fixture: a server-rendered multi-page app under /admin with real navigations and form POSTs.
import { buildUsers, CSRF_TOKEN, filterUsers, PLANS, ROLES, STATUSES, USER_FIELDS } from "./admin-data.mjs";
import { dashboardPage, notFoundPage, userActivityPage, userDetailPage, userEditPage, usersListPage } from "./admin-views.mjs";
import { readForm, redirect, send } from "./lib.mjs";

const PAGE_SIZE = 25;
const SEED_USERS = buildUsers();

// Field-level diff of every user against the seed: [{ id, changes: { field: { from, to } } }].
export function diffUsers(users) {
  const out = [];
  users.forEach((u, i) => {
    const seed = SEED_USERS[i];
    const changes = {};
    for (const f of USER_FIELDS) if (u[f] !== seed[f]) changes[f] = { from: seed[f], to: u[f] };
    if (Object.keys(changes).length) out.push({ id: u.id, changes });
  });
  return out;
}

export function createAdminSite() {
  let users;
  let saves;
  const reset = () => {
    users = SEED_USERS.map((u) => ({ ...u }));
    saves = [];
  };
  reset();
  const findUser = (id) => users.find((u) => String(u.id) === id);

  return {
    reset,
    state() {
      return { modified: diffUsers(users), saves };
    },
    async handle(req, res, url) {
      const path = url.pathname.replace(/\/$/, "") || "/";
      if (path !== "/admin" && !path.startsWith("/admin/")) return false;

      if (req.method === "GET" && path === "/admin") {
        send(res, 200, dashboardPage(users));
        return true;
      }
      if (req.method === "GET" && path === "/admin/users") {
        const query = {
          q: (url.searchParams.get("q") ?? "").trim(),
          role: ROLES.includes(url.searchParams.get("role")) ? url.searchParams.get("role") : "",
          status: STATUSES.includes(url.searchParams.get("status")) ? url.searchParams.get("status") : "",
        };
        const matched = filterUsers(users, query);
        const pages = Math.max(1, Math.ceil(matched.length / PAGE_SIZE));
        const page = Math.min(pages, Math.max(1, Number.parseInt(url.searchParams.get("page") ?? "1", 10) || 1));
        const rows = matched.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
        send(res, 200, usersListPage({ rows, total: matched.length, page, pages, pageSize: PAGE_SIZE, query }));
        return true;
      }
      const m = /^\/admin\/users\/(\d+)(?:\/(activity|edit))?$/.exec(path);
      const user = m && findUser(m[1]);
      if (!user) {
        send(res, 404, notFoundPage());
        return true;
      }
      const sub = m[2] ?? "overview";
      if (req.method === "GET" && sub === "overview") {
        const flash = url.searchParams.get("saved") === "1" ? `Changes to ${user.name} were saved.` : "";
        send(res, 200, userDetailPage(user, { flash }));
        return true;
      }
      if (req.method === "GET" && sub === "activity") {
        send(res, 200, userActivityPage(user));
        return true;
      }
      if (req.method === "GET" && sub === "edit") {
        send(res, 200, userEditPage(user));
        return true;
      }
      if (req.method === "POST" && sub === "edit") {
        const form = await readForm(req);
        if (form._csrf !== CSRF_TOKEN) {
          send(res, 403, userEditPage(user, { error: "Your session expired. Reload the page and try again." }));
          return true;
        }
        if (!ROLES.includes(form.role) || !PLANS.includes(form.plan)) {
          send(res, 422, userEditPage(user, { error: "Choose a valid role and plan." }));
          return true;
        }
        user.role = form.role;
        user.plan = form.plan;
        user.active = form.active === "on";
        user.notes = (form.notes ?? "").replace(/\r\n/g, "\n").trim();
        saves.push(user.id);
        redirect(res, `/admin/users/${user.id}?saved=1`);
        return true;
      }
      send(res, 405, notFoundPage());
      return true;
    },
  };
}
