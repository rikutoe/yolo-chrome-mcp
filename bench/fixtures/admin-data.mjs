// Seeded users for the "admin" fixture. Pure: same seed, same 500 users, every time.
import { addDays, mulberry32, pick, randInt } from "./lib.mjs";

export const ROLES = ["Admin", "Editor", "Viewer", "Billing", "Support"];
export const STATUSES = ["Verified", "Invited", "Suspended"];
export const PLANS = ["Free", "Starter", "Business", "Enterprise"];
export const CSRF_TOKEN = "csrf-7f3a91c2";

const FIRST = [
  "Aiko", "Haruto", "Yui", "Sota", "Hina", "Ren", "Mio", "Yuto", "Sakura", "Kaito", "Riko", "Daiki", "Emi", "Kenji",
  "Naomi", "Takeshi", "Yuki", "Shota", "Mai", "Ryo", "Akira", "Nana", "Kazuki", "Ayaka", "Hiroshi", "Miku", "Tomoya",
  "Saki", "Yusuke", "Chihiro", "Olivia", "Liam", "Emma", "Noah", "Sofia", "Lucas", "Mia", "Ethan", "Chloe", "Daniel",
];
const LAST = [
  "Sato", "Suzuki", "Takahashi", "Tanaka", "Watanabe", "Ito", "Yamamoto", "Nakamura", "Kobayashi", "Kato", "Yoshida",
  "Yamada", "Sasaki", "Yamaguchi", "Matsumoto", "Inoue", "Kimura", "Hayashi", "Shimizu", "Mori", "Smith", "Garcia",
  "Chen", "Kim", "Nguyen", "Patel", "Muller", "Rossi", "Silva", "Johnson",
];
const DOMAINS = [
  "meridian-logistics.example", "northwind.example", "harborview.example", "kumo-labs.example", "bluepeak.example",
  "sakura-trading.example", "orbitly.example", "fernwood.example",
];

function weighted(rng, pairs) {
  let r = rng() * pairs.reduce((s, [, w]) => s + w, 0);
  for (const [v, w] of pairs) if ((r -= w) < 0) return v;
  return pairs[pairs.length - 1][0];
}

const two = (n) => String(n).padStart(2, "0");

// The scenario's target user and two look-alikes that also match a search for the target's email.
export const TARGET_USER_ID = 1347;
const PINNED = {
  1347: { name: "Kenji Watanabe", email: "kenji.watanabe@meridian-logistics.example", role: "Viewer", status: "Verified", active: true, plan: "Business", signupDate: "2023-08-29", lastLogin: "2026-12-11 09:42" },
  1062: { name: "Kenji Watanabe", email: "kenji.watanabe@meridian-logistics.example.jp", role: "Editor", status: "Verified", active: true, plan: "Starter", signupDate: "2022-02-14", lastLogin: "2026-12-02 17:05" },
  1419: { name: "Kenji Watanabe", email: "k.watanabe@meridian-logistics.example", role: "Viewer", status: "Invited", active: true, plan: "Business", signupDate: "2026-11-30", lastLogin: null },
};

export function buildUsers(seed = 1214) {
  const rng = mulberry32(seed);
  const emails = new Set(Object.values(PINNED).map((u) => u.email));
  const users = [];
  for (let i = 0; i < 500; i++) {
    const id = 1001 + i;
    const first = pick(rng, FIRST);
    const last = pick(rng, LAST);
    const domain = pick(rng, DOMAINS);
    let email = `${first}.${last}@${domain}`.toLowerCase();
    for (let n = 2; emails.has(email); n++) email = `${first}.${last}${n}@${domain}`.toLowerCase();
    const status = weighted(rng, [["Verified", 75], ["Invited", 12], ["Suspended", 13]]);
    const signupDate = addDays("2021-01-04", randInt(rng, 0, 2150));
    const lastLoginDate = addDays(signupDate, randInt(rng, 0, 2000));
    const generated = {
      id,
      name: `${first} ${last}`,
      email,
      role: weighted(rng, [["Admin", 10], ["Editor", 25], ["Viewer", 45], ["Billing", 10], ["Support", 10]]),
      status,
      active: status === "Suspended" ? rng() < 0.3 : rng() < 0.93,
      plan: weighted(rng, [["Free", 30], ["Starter", 30], ["Business", 28], ["Enterprise", 12]]),
      signupDate,
      lastLogin:
        status === "Invited" ? null : `${lastLoginDate < "2026-12-13" ? lastLoginDate : "2026-12-13"} ${two(randInt(rng, 7, 22))}:${two(randInt(rng, 0, 59))}`,
      notes: "",
    };
    if (PINNED[id]) {
      users.push({ ...generated, ...PINNED[id], id, notes: "" });
      continue;
    }
    emails.add(email);
    users.push(generated);
  }
  return users;
}

// Users that match the list page's filters. Shared by the server and the oracle.
export function filterUsers(users, { q = "", role = "", status = "" } = {}) {
  const needle = q.trim().toLowerCase();
  return users.filter(
    (u) =>
      (!role || u.role === role) &&
      (!status || u.status === status) &&
      (!needle || u.name.toLowerCase().includes(needle) || u.email.toLowerCase().includes(needle)),
  );
}

export const USER_FIELDS = ["name", "email", "role", "status", "active", "plan", "signupDate", "lastLogin", "notes"];
