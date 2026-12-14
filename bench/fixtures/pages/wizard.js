// Client for /wizard: step navigation, the custom industry combobox, validation and submit.
import { validateStep } from "/static/wizard-rules.js";

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const escHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const form = $("#app-form");
const summary = $("#error-summary");
const busyEl = $("#busy");
const buttons = { back: $("#back"), next: $("#next"), submit: $("#submit") };
const LAST_STEP = 3;
let step = 1;

// ---------- custom industry combobox ----------
const industries = JSON.parse($("#industries-data").textContent);
const combo = {
  root: $("#industry-combo"),
  trigger: $("#industry-trigger"),
  pop: $("#industry-combo .combo-pop"),
  filter: $("#industry-combo .combo-filter"),
  list: $("#industry-listbox"),
  empty: $("#industry-combo .combo-empty"),
  input: $("#industry"),
  label: $("#industry-trigger .combo-value"),
  visible: [],
  active: -1,
};

function renderOptions() {
  const q = combo.filter.value.trim().toLowerCase();
  combo.visible = industries.filter((name) => name.toLowerCase().includes(q));
  if (combo.active >= combo.visible.length) combo.active = combo.visible.length - 1;
  combo.list.innerHTML = combo.visible
    .map(
      (name, i) =>
        `<li role="option" id="industry-opt-${i}" data-value="${escHtml(name)}" aria-selected="${name === combo.input.value}"` +
        `${i === combo.active ? ' class="active"' : ""}>${escHtml(name)}</li>`,
    )
    .join("");
  combo.empty.hidden = combo.visible.length > 0;
  if (combo.active >= 0) {
    combo.filter.setAttribute("aria-activedescendant", `industry-opt-${combo.active}`);
    $(`#industry-opt-${combo.active}`)?.scrollIntoView({ block: "nearest" });
  } else combo.filter.removeAttribute("aria-activedescendant");
}

function openCombo() {
  combo.pop.hidden = false;
  combo.trigger.setAttribute("aria-expanded", "true");
  combo.filter.value = "";
  combo.active = -1;
  renderOptions();
  combo.filter.focus();
}

function closeCombo() {
  combo.pop.hidden = true;
  combo.trigger.setAttribute("aria-expanded", "false");
}

function chooseIndustry(name) {
  combo.input.value = name;
  combo.label.textContent = name;
  combo.label.classList.remove("placeholder");
  closeCombo();
  setFieldError("industry", "");
  combo.trigger.focus();
}

combo.trigger.addEventListener("click", () => (combo.pop.hidden ? openCombo() : closeCombo()));
combo.trigger.addEventListener("keydown", (e) => {
  if (["Enter", " ", "ArrowDown"].includes(e.key)) {
    e.preventDefault();
    openCombo();
  }
});
combo.filter.addEventListener("input", () => {
  combo.active = combo.filter.value.trim() ? 0 : -1;
  renderOptions();
});
combo.filter.addEventListener("keydown", (e) => {
  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
    e.preventDefault();
    const delta = e.key === "ArrowDown" ? 1 : -1;
    combo.active = Math.max(0, Math.min(combo.visible.length - 1, combo.active + delta));
    renderOptions();
  } else if (e.key === "Enter") {
    e.preventDefault();
    if (combo.visible[combo.active]) chooseIndustry(combo.visible[combo.active]);
  } else if (e.key === "Escape") {
    closeCombo();
    combo.trigger.focus();
  }
});
combo.list.addEventListener("click", (e) => {
  const li = e.target.closest("li[role=option]");
  if (li) chooseIndustry(li.dataset.value);
});
document.addEventListener("click", (e) => {
  if (!combo.pop.hidden && !combo.root.contains(e.target)) closeCombo();
});

// ---------- company fields reveal ----------
const companyBox = $("#onBehalfOfCompany");
companyBox.addEventListener("change", () => {
  $("#company-fields").hidden = !companyBox.checked;
});

// ---------- values, errors, steps ----------
function collect() {
  const val = (id) => $(`#${id}`).value;
  const teamSize = val("teamSize").trim();
  const onBehalf = companyBox.checked;
  return {
    fullName: val("fullName"),
    email: val("email"),
    phone: val("phone"),
    dateOfBirth: val("dateOfBirth"),
    prefecture: val("prefecture"),
    plan: $("input[name=plan]:checked")?.value ?? "",
    industry: combo.input.value,
    teamSize: teamSize === "" ? null : Number(teamSize),
    onBehalfOfCompany: onBehalf,
    companyName: onBehalf ? val("companyName") : "",
    department: onBehalf ? val("department") : "",
    interests: $$("input[name=interests]:checked").map((el) => el.value),
    referralCode: val("ref"),
    goals: val("goals"),
    agreeTerms: $("#agreeTerms").checked,
  };
}

function fieldControl(field) {
  if (field === "industry") return combo.trigger;
  if (field === "plan") return $("input[name=plan]");
  if (field === "interests") return $("input[name=interests]");
  return $(`#${field}`);
}

function setFieldError(field, message) {
  const el = $(`#${field}-error`);
  if (el) el.textContent = message;
  const control = fieldControl(field);
  if (control) control.setAttribute("aria-invalid", message ? "true" : "false");
}

function clearErrors() {
  $$(".error").forEach((el) => (el.textContent = ""));
  $$("[aria-invalid=true]").forEach((el) => el.setAttribute("aria-invalid", "false"));
  summary.hidden = true;
  summary.innerHTML = "";
}

function showErrors(errors) {
  clearErrors();
  for (const { field, message } of errors) setFieldError(field, message);
  const noun = errors.length === 1 ? "error" : "errors";
  summary.innerHTML =
    `<strong>Please correct ${errors.length} ${noun} before continuing:</strong><ul>` +
    errors.map((e) => `<li>${escHtml(e.message)}</li>`).join("") +
    "</ul>";
  summary.hidden = false;
  summary.focus();
}

function showServerError(message) {
  clearErrors();
  summary.innerHTML = `<strong>${escHtml(message)}</strong>`;
  summary.hidden = false;
  summary.focus();
}

function renderStep() {
  $$("section.step").forEach((s) => (s.hidden = Number(s.dataset.step) !== step));
  $$(".steps li").forEach((li) => {
    const n = Number(li.dataset.step);
    li.className = n === step ? "current" : n < step ? "done" : "";
    if (n === step) li.setAttribute("aria-current", "step");
    else li.removeAttribute("aria-current");
  });
  buttons.back.hidden = step === 1;
  buttons.next.hidden = step === LAST_STEP;
  buttons.submit.hidden = step !== LAST_STEP;
  if (step === LAST_STEP) renderReview();
  window.scrollTo(0, 0);
}

function renderReview() {
  const v = collect();
  const pref = $("#prefecture").selectedOptions[0]?.textContent ?? "";
  const plan = $("input[name=plan]:checked")?.parentElement.textContent.trim() ?? "";
  const interests = $$("input[name=interests]:checked").map((el) => el.parentElement.textContent.trim());
  const rows = [
    ["Full name", v.fullName],
    ["Email address", v.email],
    ["Phone number", v.phone],
    ["Date of birth", v.dateOfBirth],
    ["Prefecture", pref],
    ["Plan", plan],
    ["Industry", v.industry],
    ["Team size", v.teamSize ?? ""],
    ["Applying for a company", v.onBehalfOfCompany ? "Yes" : "No"],
    ...(v.onBehalfOfCompany ? [["Company name", v.companyName], ["Department", v.department]] : []),
    ["Areas of interest", interests.join(", ")],
    ["Goals", v.goals],
    ["Referral code", v.referralCode || "None"],
  ];
  $("#review").innerHTML = rows.map(([k, val]) => `<dt>${escHtml(k)}</dt><dd>${escHtml(val)}</dd>`).join("");
}

async function withBusy(ms, fn) {
  busyEl.hidden = false;
  Object.values(buttons).forEach((b) => (b.disabled = true));
  try {
    await sleep(ms);
    return await fn();
  } finally {
    busyEl.hidden = true;
    Object.values(buttons).forEach((b) => (b.disabled = false));
  }
}

async function goNext() {
  const errors = validateStep(step, collect());
  if (errors.length) return showErrors(errors);
  clearErrors();
  await withBusy(400, () => {
    step += 1;
    renderStep();
  });
}

async function submit() {
  const values = collect();
  for (let s = 1; s <= LAST_STEP; s++) {
    const errors = validateStep(s, values);
    if (errors.length) {
      step = s;
      renderStep();
      return showErrors(errors);
    }
  }
  clearErrors();
  await withBusy(400, async () => {
    let body;
    try {
      const res = await fetch("/api/wizard", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      });
      body = await res.json();
    } catch {
      body = { ok: false, error: "We could not reach the server. Please try again." };
    }
    if (!body.ok) return showServerError(body.error || "Something went wrong.");
    form.hidden = true;
    $(".steps").hidden = true;
    $("#confirmation-code").textContent = body.confirmationCode;
    $("#success").hidden = false;
  });
}

buttons.next.addEventListener("click", goNext);
buttons.back.addEventListener("click", () => {
  clearErrors();
  step -= 1;
  renderStep();
});
form.addEventListener("submit", (e) => {
  e.preventDefault();
  if (step < LAST_STEP) goNext();
  else submit();
});

renderStep();
