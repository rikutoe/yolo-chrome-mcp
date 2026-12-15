// "wizard" fixture: a 3-step application form at /wizard that POSTs JSON to /api/wizard.
import { readFile } from "node:fs/promises";
import { PREFECTURES, esc, readJson, send, sendJson, shortHash } from "./lib.mjs";

export const PLANS = [
  { value: "free", label: "Free" },
  { value: "team", label: "Team" },
  { value: "enterprise", label: "Enterprise" },
];

export const INDUSTRIES = [
  "Accounting & Tax", "Advertising & Marketing", "Aerospace & Defense", "Agriculture", "Architecture & Planning",
  "Automotive", "Banking", "Biotechnology", "Chemicals", "Civil Engineering",
  "Construction", "Consumer Electronics", "E-commerce", "Education (Higher)", "Education (K-12)",
  "Energy & Utilities", "Environmental Services", "Fashion & Apparel", "Financial Services", "Food & Beverage",
  "Gaming", "Government & Public Sector", "Healthcare Providers", "Hospitality", "Insurance",
  "Legal Services", "Logistics", "Logistics & Warehousing", "Manufacturing", "Media & Publishing",
  "Medical Devices", "Mining & Metals", "Non-profit", "Pharmaceuticals", "Real Estate",
  "Retail", "Semiconductors", "Software & SaaS", "Telecommunications", "Travel & Tourism",
  "Other",
];

export const INTERESTS = [
  { value: "analytics", label: "Analytics dashboards" },
  { value: "automation", label: "Workflow automation" },
  { value: "integrations", label: "Third-party integrations" },
  { value: "security", label: "Security & compliance" },
  { value: "reporting", label: "Scheduled reporting" },
  { value: "mobile", label: "Mobile access" },
];

const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();

// The server-side normal form of a submission. The confirmation code and the oracle both use it,
// so cosmetic differences (phone dashes, email case, interest order) never change the outcome.
export function normalizeWizardPayload(raw) {
  const onBehalf = raw.onBehalfOfCompany === true || raw.onBehalfOfCompany === "true";
  const team = str(raw.teamSize) === "" ? null : Number(str(raw.teamSize));
  return {
    fullName: str(raw.fullName).replace(/\s+/g, " "),
    email: str(raw.email).toLowerCase(),
    phone: str(raw.phone).replace(/\D/g, ""),
    dateOfBirth: str(raw.dateOfBirth),
    prefecture: str(raw.prefecture),
    plan: str(raw.plan),
    industry: str(raw.industry),
    teamSize: Number.isFinite(team) ? team : null,
    onBehalfOfCompany: onBehalf,
    companyName: onBehalf ? str(raw.companyName) : "",
    department: onBehalf ? str(raw.department) : "",
    interests: [...new Set((Array.isArray(raw.interests) ? raw.interests : []).map(str))].sort(),
    referralCode: str(raw.referralCode),
    goals: str(raw.goals).replace(/\r\n/g, "\n"),
    agreeTerms: raw.agreeTerms === true,
  };
}

export const wizardConfirmationCode = (normalized) => `NW-${shortHash(normalized, 7)}`;

function renderTemplate(html) {
  const prefOptions = PREFECTURES.map((p) => `<option value="${p.code}">${esc(p.name)}</option>`).join("\n");
  const planRadios = PLANS.map(
    (p) =>
      `<label class="radio"><input type="radio" name="plan" value="${p.value}"> ${esc(p.label)}</label>`,
  ).join("\n");
  const interestBoxes = INTERESTS.map(
    (i) =>
      `<label class="check"><input type="checkbox" name="interests" value="${i.value}"> ${esc(i.label)}</label>`,
  ).join("\n");
  return html
    .replace("<!--PREFECTURE_OPTIONS-->", prefOptions)
    .replace("<!--PLAN_RADIOS-->", planRadios)
    .replace("<!--INTEREST_CHECKBOXES-->", interestBoxes)
    .replace("<!--INDUSTRIES_JSON-->", JSON.stringify(INDUSTRIES).replace(/</g, "\\u003c"));
}

export function createWizardSite({ pagesDir }) {
  let submissions = [];
  return {
    reset() {
      submissions = [];
    },
    state() {
      return { submissions };
    },
    async handle(req, res, url) {
      if (req.method === "GET" && (url.pathname === "/wizard" || url.pathname === "/wizard/")) {
        const html = await readFile(new URL("wizard.html", pagesDir), "utf8");
        send(res, 200, renderTemplate(html));
        return true;
      }
      if (url.pathname === "/api/wizard" && req.method === "POST") {
        const raw = await readJson(req);
        if (!raw || typeof raw !== "object") {
          sendJson(res, 400, { ok: false, error: "Malformed request body." });
          return true;
        }
        const payload = normalizeWizardPayload(raw);
        if (!payload.agreeTerms) {
          sendJson(res, 422, { ok: false, error: "You must agree to the terms." });
          return true;
        }
        const confirmationCode = wizardConfirmationCode(payload);
        submissions.push({ payload, confirmationCode });
        sendJson(res, 201, { ok: true, confirmationCode });
        return true;
      }
      return false;
    },
  };
}
