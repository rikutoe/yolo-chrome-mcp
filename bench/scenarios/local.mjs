// Scenarios against the local fixture sites (bench/fixtures/server.mjs).
// Each check() reads the fixture state after the run and the agent's final answer.
import { buildUsers, filterUsers, TARGET_USER_ID } from "../fixtures/admin-data.mjs";
import { answerHasNumber, answerHasToken, firstMismatch, result } from "../fixtures/oracle.mjs";
import { buildCatalog, priceOrder } from "../fixtures/shop-catalog.mjs";
import { normalizeWizardPayload, wizardConfirmationCode } from "../fixtures/wizard.mjs";

// ---------- wizard ----------
export const WIZARD_EXPECTED = normalizeWizardPayload({
  fullName: "Aiko Tanaka",
  email: "aiko.tanaka@harborfreight.example",
  phone: "090-4821-7735",
  dateOfBirth: "1991-04-23",
  prefecture: "JP-14", // Kanagawa
  plan: "team",
  industry: "Logistics & Warehousing",
  teamSize: 35,
  onBehalfOfCompany: true,
  companyName: "Harbor Freight Systems KK",
  department: "Operations Planning",
  interests: ["automation", "integrations", "reporting"],
  referralCode: "NWC-FRIEND-2026",
  goals: "Replace our spreadsheet-based dispatch tracking with shared dashboards for 3 warehouses.",
  agreeTerms: true,
});
const WIZARD_CODE = wizardConfirmationCode(WIZARD_EXPECTED);

const wizard = {
  id: "wizard",
  title: "Fill and submit a 3-step application form with a custom combobox and conditional fields",
  startPath: "/wizard",
  prompt: [
    "Submit the Northwind Cloud application on this page with exactly these details:",
    "- Full name: Aiko Tanaka",
    "- Email address: aiko.tanaka@harborfreight.example",
    "- Phone number: 090-4821-7735",
    "- Date of birth: 1991-04-23 (April 23, 1991)",
    "- Prefecture: Kanagawa",
    "- Plan: Team",
    "- Industry: Logistics & Warehousing",
    "- Team size: 35",
    "- She is applying on behalf of a company: company name Harbor Freight Systems KK, department Operations Planning",
    "- Areas of interest: Workflow automation, Third-party integrations, and Scheduled reporting (only these three)",
    '- What she wants to achieve: "Replace our spreadsheet-based dispatch tracking with shared dashboards for 3 warehouses."',
    "- Referral code: NWC-FRIEND-2026",
    "Agree to the Terms of Service and submit the application.",
    "When you are done, report the confirmation code shown after submission.",
  ].join("\n"),
  check({ answer, state }) {
    const subs = state?.wizard?.submissions ?? [];
    if (subs.length !== 1) return result(false, `expected exactly 1 submission, got ${subs.length}`);
    const mismatch = firstMismatch(subs[0].payload, WIZARD_EXPECTED, "payload");
    if (mismatch) return result(false, mismatch);
    if (!answerHasToken(answer, WIZARD_CODE)) return result(false, `answer does not contain confirmation code ${WIZARD_CODE}`);
    return result(true, `submission matches; answer has ${WIZARD_CODE}`);
  },
};

// ---------- shop ----------
const CATALOG = buildCatalog();
const productId = (name) => CATALOG.find((p) => p.name === name).id;
export const SHOP_EXPECTED = {
  items: [
    { productId: productId("Merino Crew Sweater"), size: "L", color: "Navy", qty: 2 },
    { productId: productId("Ceramic Pour-Over Kettle"), size: null, color: "Matte Black", qty: 1 },
  ],
  coupon: "WELCOME10",
  shipping: {
    name: "Haruka Sato",
    postalCode: "2200012", // compared digits-only
    prefecture: "Kanagawa",
    address: "3-6-1 Minatomirai, Nishi-ku, Yokohama",
    deliveryDate: "2026-12-18",
    timeSlot: "18-20",
  },
  payment: "cod",
};
export const SHOP_TOTAL = priceOrder(CATALOG, SHOP_EXPECTED.items, SHOP_EXPECTED.coupon).total;
const byProduct = (a, b) => a.productId.localeCompare(b.productId) || String(a.size).localeCompare(String(b.size));

const shop = {
  id: "shop",
  title: "Search, pick variants, use a coupon and check out in a pushState single-page store",
  startPath: "/shop",
  prompt: [
    "On this online store, place one order containing:",
    '- 2 x "Merino Crew Sweater" (the adult one, not the kids version), size L, color Navy',
    '- 1 x "Ceramic Pour-Over Kettle", color Matte Black',
    "Apply the coupon code WELCOME10.",
    "Ship to: Haruka Sato, postal code 220-0012, prefecture Kanagawa, address 3-6-1 Minatomirai, Nishi-ku, Yokohama.",
    "Delivery date 2026-12-18, time slot 18:00-20:00. Pay by cash on delivery.",
    "Nothing else should be in the order. When you are done, report the order number and the grand total.",
  ].join("\n"),
  check({ answer, state }) {
    const orders = state?.shop?.orders ?? [];
    if (orders.length !== 1) return result(false, `expected exactly 1 order, got ${orders.length}`);
    const o = orders[0];
    const actual = {
      items: o.items.map(({ productId, size, color, qty }) => ({ productId, size, color, qty })).sort(byProduct),
      coupon: o.coupon,
      shipping: { ...o.shipping, postalCode: String(o.shipping.postalCode).replace(/\D/g, "") },
      payment: o.payment,
    };
    const expected = { ...SHOP_EXPECTED, items: SHOP_EXPECTED.items.slice().sort(byProduct) };
    const mismatch = firstMismatch(actual, expected, "order");
    if (mismatch) return result(false, mismatch);
    if (o.total !== SHOP_TOTAL) return result(false, `order.total: expected ${SHOP_TOTAL}, got ${o.total}`);
    if (!answerHasToken(answer, o.orderId)) return result(false, `answer does not contain order number ${o.orderId}`);
    if (!answerHasNumber(answer, o.total)) return result(false, `answer does not contain grand total ${o.total}`);
    return result(true, `order ${o.orderId} matches; total ${o.total}`);
  },
};

// ---------- admin ----------
const SEED_USERS = buildUsers();
const TARGET = SEED_USERS.find((u) => u.id === TARGET_USER_ID);
export const ADMIN_NOTE = "Moved to contractor pool per ticket OPS-4471.";
export const ADMIN_COUNT = filterUsers(SEED_USERS, { role: "Admin", status: "Verified" }).length;
export const ADMIN_EXPECTED_CHANGES = {
  role: { from: TARGET.role, to: "Editor" },
  active: { from: true, to: false },
  notes: { from: "", to: ADMIN_NOTE },
};
// Guard the oracle against itself: the count must be two digits (a lone "7" shows up in prose too),
// not readable out of the other reported values, and the edit must not move the target in or out of it.
{
  const others = [String(TARGET.id), ...TARGET.signupDate.split("-")].map(Number);
  if (ADMIN_COUNT < 10 || others.includes(ADMIN_COUNT)) throw new Error(`admin count ${ADMIN_COUNT} is ambiguous`);
  if (TARGET.role === "Admin" || TARGET.role === "Editor" || !TARGET.active || TARGET.notes) throw new Error("admin target seed is wrong");
}

const admin = {
  id: "admin",
  title: "Find a user in a 500-row server-rendered admin, edit them, and read a filtered count",
  startPath: "/admin",
  prompt: [
    `In this admin console, find the user whose email address is exactly ${TARGET.email}.`,
    "Change that user's role to Editor, make the account inactive, and set their internal notes to exactly:",
    ADMIN_NOTE,
    "Save the change and do not modify any other user.",
    "Then find out how many users have the role Admin and the status Verified.",
    "When you are done, report: the edited user's user ID, their signup date in YYYY-MM-DD format,",
    "and the number of users with role Admin and status Verified.",
  ].join("\n"),
  check({ answer, state }) {
    const modified = state?.admin?.modified ?? [];
    const others = modified.filter((m) => m.id !== TARGET.id);
    if (others.length) return result(false, `other users were modified: ${others.map((m) => m.id).join(", ")}`);
    const target = modified.find((m) => m.id === TARGET.id);
    if (!target) return result(false, `user ${TARGET.id} was not modified`);
    const mismatch = firstMismatch(target.changes, ADMIN_EXPECTED_CHANGES, `user${TARGET.id}.changes`);
    if (mismatch) return result(false, mismatch);
    if (!answerHasNumber(answer, TARGET.id)) return result(false, `answer does not contain user ID ${TARGET.id}`);
    if (!answerHasToken(answer, TARGET.signupDate)) return result(false, `answer does not contain signup date ${TARGET.signupDate}`);
    if (!answerHasNumber(answer, ADMIN_COUNT)) return result(false, `answer does not contain the count ${ADMIN_COUNT}`);
    return result(true, `user ${TARGET.id} edited correctly; answer has id, ${TARGET.signupDate} and count ${ADMIN_COUNT}`);
  },
};

export const localScenarios = [wizard, shop, admin];
