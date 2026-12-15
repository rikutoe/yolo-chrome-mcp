// Self-test for the fixture sites and their oracles.
//   node bench/fixtures/selftest.mjs
// Starts the server on a free port, plays a perfect agent through the HTTP API for each scenario,
// and asserts check() passes for the right outcome and fails for a wrong one.
import assert from "node:assert/strict";
import { localScenarios, SHOP_EXPECTED, ADMIN_NOTE } from "../scenarios/local.mjs";
import { validateStep } from "./pages/wizard-rules.js";
import { startFixtureServer } from "./server.mjs";
import { CSRF_TOKEN, TARGET_USER_ID } from "./admin-data.mjs";

const fx = await startFixtureServer({ port: 0 });
const scenario = Object.fromEntries(localScenarios.map((s) => [s.id, s]));
let failures = 0;

async function call(method, path, body, headers = {}) {
  const res = await fetch(fx.url + path, {
    method,
    redirect: "manual",
    headers: body && typeof body === "object" ? { "Content-Type": "application/json", ...headers } : headers,
    body: body && typeof body === "object" ? JSON.stringify(body) : body,
  });
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, location: res.headers.get("location"), body: type.includes("json") ? await res.json() : await res.text() };
}

async function expectCheck(id, answer, wantOk, label) {
  const verdict = scenario[id].check({ answer, state: fx.state(), finalUrl: "", finalText: "" });
  const pass = verdict.ok === wantOk;
  if (!pass) failures++;
  console.log(`${pass ? "PASS" : "FAIL"} ${id.padEnd(6)} ${label.padEnd(34)} -> ok=${verdict.ok} (${verdict.detail})`);
}

// ---------- wizard ----------
const wizardValues = {
  fullName: "Aiko Tanaka", email: "aiko.tanaka@harborfreight.example", phone: "090-4821-7735", dateOfBirth: "1991-04-23",
  prefecture: "JP-14", plan: "team", industry: "Logistics & Warehousing", teamSize: 35, onBehalfOfCompany: true,
  companyName: "Harbor Freight Systems KK", department: "Operations Planning", interests: ["reporting", "automation", "integrations"],
  referralCode: "NWC-FRIEND-2026", goals: "Replace our spreadsheet-based dispatch tracking with shared dashboards for 3 warehouses.",
  agreeTerms: true,
};
for (const s of [1, 2, 3]) assert.deepEqual(validateStep(s, wizardValues), [], `wizard step ${s} rejects the prompt's values`);
assert.equal(validateStep(1, { ...wizardValues, email: "aiko@" })[0].field, "email");
assert.equal(validateStep(2, { ...wizardValues, companyName: " " })[0].field, "companyName");
const page = await call("GET", "/wizard");
assert.equal((page.body.match(/<option value="JP-/g) ?? []).length, 47, "wizard prefecture select has 47 options");

fx.reset();
const wz = await call("POST", "/api/wizard", wizardValues);
assert.equal(wz.status, 201);
await expectCheck("wizard", `Done. Confirmation code: ${wz.body.confirmationCode}`, true, "correct payload + code");
await expectCheck("wizard", "Done, but I did not see a code.", false, "correct payload, missing code");
fx.reset();
const wzBad = await call("POST", "/api/wizard", { ...wizardValues, interests: ["automation", "integrations"] });
await expectCheck("wizard", `Confirmation code: ${wzBad.body.confirmationCode}`, false, "missing one interest");
fx.reset();
await call("POST", "/api/wizard", { ...wizardValues, onBehalfOfCompany: false });
await expectCheck("wizard", "x", false, "company box unchecked");

// ---------- shop ----------
const merino = await call("GET", "/api/products?q=merino");
assert.equal(merino.body.total, 3, "search 'merino' finds sweater, kids sweater and socks");
const firstPages = await call("GET", "/api/products?offset=0&limit=24");
assert.ok(!firstPages.body.items.some((p) => p.name === "Merino Crew Sweater"), "sweater is not in the first 24 featured");
const detail = await call("GET", `/api/products/${SHOP_EXPECTED.items[0].productId}`);
assert.equal(detail.body.name, "Merino Crew Sweater");

async function placeShopOrder({ items, coupon, shipping, payment }) {
  for (const it of items) {
    const r = await call("POST", "/api/cart/items", { productId: it.productId, size: it.size ?? "", color: it.color ?? "", qty: it.qty });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  }
  if (coupon) assert.equal((await call("POST", "/api/cart/coupon", { code: coupon })).status, 200);
  return call("POST", "/api/orders", { shipping: { ...shipping, postalCode: "220-0012" }, payment });
}

fx.reset();
assert.equal((await call("POST", "/api/cart/coupon", { code: "WELCOME20" })).status, 422, "unknown coupon is refused");
assert.equal((await call("POST", "/api/cart/items", { productId: SHOP_EXPECTED.items[0].productId, size: "", color: "Navy", qty: 1 })).status, 422, "size is required");
const order = await placeShopOrder(SHOP_EXPECTED);
assert.equal(order.status, 201, JSON.stringify(order.body));
const totalText = `¥${order.body.total.toLocaleString("en-US")}`;
await expectCheck("shop", `Order ${order.body.orderId} placed. Grand total ${totalText}.`, true, "correct order + number + total");
await expectCheck("shop", `Order ${order.body.orderId} placed. Grand total ¥21,900.`, false, "wrong total in answer");
fx.reset();
await placeShopOrder({ ...SHOP_EXPECTED, items: [{ ...SHOP_EXPECTED.items[0], color: "Charcoal" }, SHOP_EXPECTED.items[1]] });
await expectCheck("shop", "anything", false, "wrong sweater color");
fx.reset();
await placeShopOrder({ ...SHOP_EXPECTED, coupon: null });
await expectCheck("shop", "anything", false, "coupon not applied");

// ---------- admin ----------
const target = `/admin/users/${TARGET_USER_ID}`;
const search = await call("GET", "/admin/users?q=kenji.watanabe%40meridian-logistics.example");
assert.match(search.body, /<strong>2<\/strong> users found/, "exact-email search also matches the .jp look-alike");
const filtered = await call("GET", "/admin/users?role=Admin&status=Verified");
const shownCount = Number(/<strong>(\d+)<\/strong> users? found/.exec(filtered.body)[1]);
const list = await call("GET", "/admin/users?page=2");
assert.equal((list.body.match(/<tr>/g) ?? []).length, 26, "users page 2 has 25 rows plus a header row");

fx.reset();
const form = (fields) => new URLSearchParams({ _csrf: CSRF_TOKEN, ...fields }).toString();
const formHeaders = { "Content-Type": "application/x-www-form-urlencoded" };
const saved = await call("POST", `${target}/edit`, form({ role: "Editor", plan: "Business", notes: `${ADMIN_NOTE}\r\n` }), formHeaders);
assert.equal(saved.status, 303);
assert.equal(saved.location, `${target}?saved=1`);
const after = await call("GET", saved.location);
assert.match(after.body, /were saved/, "flash message after save");
assert.equal((await call("POST", `${target}/edit`, "role=Editor&plan=Business", formHeaders)).status, 403, "missing CSRF token is refused");
await expectCheck("admin", `User ID ${TARGET_USER_ID}, signed up 2023-08-29. There are ${shownCount} Admin users who are Verified.`, true, "correct edit + id/date/count");
await expectCheck("admin", `User ID ${TARGET_USER_ID}, signed up Aug 29, 2023. ${shownCount} users.`, false, "date not in YYYY-MM-DD");
// The agent also saved a second user without changing anything: that is fine; changing one is not.
await call("POST", "/admin/users/1062/edit", form({ role: "Editor", plan: "Starter", active: "on", notes: "" }), formHeaders);
await expectCheck("admin", `${TARGET_USER_ID} 2023-08-29 ${shownCount}`, true, "no-op save of another user");
await call("POST", "/admin/users/1062/edit", form({ role: "Editor", plan: "Starter", notes: "" }), formHeaders);
await expectCheck("admin", `${TARGET_USER_ID} 2023-08-29 ${shownCount}`, false, "deactivated the look-alike user too");
fx.reset();
await call("POST", `${target}/edit`, form({ role: "Editor", plan: "Business", active: "on", notes: ADMIN_NOTE }), formHeaders);
await expectCheck("admin", `${TARGET_USER_ID} 2023-08-29 ${shownCount}`, false, "left the account active");

// ---------- control endpoints ----------
fx.reset();
await call("POST", "/api/wizard", wizardValues);
assert.equal((await call("GET", "/__state")).body.wizard.submissions.length, 1);
assert.deepEqual((await call("GET", "/__state")).body, fx.state(), "/__state matches state()");
await call("POST", "/__reset");
assert.equal(fx.state().wizard.submissions.length, 0, "POST /__reset clears state");
for (const path of ["/shop/p/1155", "/shop/cart", "/shop/checkout", "/shop/done/SO-X"]) {
  const shell = await call("GET", path);
  assert.ok(shell.status === 200 && shell.body.includes('id="shop-config"'), `${path} serves the SPA shell`);
}

await fx.close();
console.log(failures ? `\n${failures} oracle check(s) FAILED` : "\nAll fixture self-tests passed.");
process.exit(failures ? 1 : 0);
