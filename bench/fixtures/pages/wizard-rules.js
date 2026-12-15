// Pure validation rules for the wizard. Loaded by the browser (ES module) and by the Node selftest.

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const PHONE_RE = /^0\d{1,4}-?\d{1,4}-?\d{3,4}$/;
const MIN_DOB = "1900-01-01";
const MAX_DOB = "2008-12-14"; // 18 years before 2026-12-14

// values: the plain object the page collects (see collect() in wizard.js).
// Returns [{ field, message }] in display order; empty means the step is valid.
export function validateStep(step, v) {
  const errors = [];
  const req = (field, ok, message) => {
    if (!ok) errors.push({ field, message });
  };
  if (step === 1) {
    req("fullName", v.fullName.trim() !== "", "Enter your full name.");
    if (v.email.trim() === "") req("email", false, "Enter your email address.");
    else req("email", EMAIL_RE.test(v.email.trim()), "Enter a valid email address, like name@example.com.");
    const phone = v.phone.trim();
    const digits = phone.replace(/\D/g, "");
    if (phone === "") req("phone", false, "Enter your phone number.");
    else req("phone", PHONE_RE.test(phone) && digits.length >= 10 && digits.length <= 11, "Enter a valid domestic phone number, like 03-1234-5678.");
    if (v.dateOfBirth === "") req("dateOfBirth", false, "Enter your date of birth.");
    else if (v.dateOfBirth < MIN_DOB) req("dateOfBirth", false, "Enter a real date of birth.");
    else req("dateOfBirth", v.dateOfBirth <= MAX_DOB, "You must be at least 18 years old to apply.");
    req("prefecture", v.prefecture !== "", "Select your prefecture.");
    req("plan", v.plan !== "", "Choose a plan.");
  }
  if (step === 2) {
    req("industry", v.industry !== "", "Select your industry.");
    const n = Number(v.teamSize);
    if (v.teamSize === null || v.teamSize === "") req("teamSize", false, "Enter your team size.");
    else req("teamSize", Number.isInteger(n) && n >= 1 && n <= 100000, "Team size must be a whole number between 1 and 100000.");
    if (v.onBehalfOfCompany) {
      req("companyName", v.companyName.trim() !== "", "Enter your company name.");
      req("department", v.department.trim() !== "", "Enter your department.");
    }
    req("interests", v.interests.length > 0, "Select at least one area of interest.");
    if (v.goals.trim() === "") req("goals", false, "Tell us what you want to achieve.");
    else req("goals", v.goals.trim().length >= 20, "Please tell us a bit more (at least 20 characters).");
  }
  if (step === 3) {
    req("agreeTerms", v.agreeTerms === true, "You must agree to the Terms of Service to continue.");
  }
  return errors;
}
