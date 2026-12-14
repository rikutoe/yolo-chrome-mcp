// Small comparison helpers for scenario oracles. Each returns a human-readable mismatch or null.

export function firstMismatch(actual, expected, path = "$") {
  if (Array.isArray(expected)) {
    if (!Array.isArray(actual)) return `${path}: expected an array, got ${JSON.stringify(actual)}`;
    if (actual.length !== expected.length) return `${path}: expected ${expected.length} items, got ${actual.length} (${JSON.stringify(actual)})`;
    for (let i = 0; i < expected.length; i++) {
      const m = firstMismatch(actual[i], expected[i], `${path}[${i}]`);
      if (m) return m;
    }
    return null;
  }
  if (expected && typeof expected === "object") {
    if (!actual || typeof actual !== "object" || Array.isArray(actual)) return `${path}: expected an object, got ${JSON.stringify(actual)}`;
    for (const k of Object.keys(expected)) {
      const m = firstMismatch(actual[k], expected[k], `${path}.${k}`);
      if (m) return m;
    }
    const extra = Object.keys(actual).filter((k) => !(k in expected));
    return extra.length ? `${path}: unexpected keys ${extra.join(", ")}` : null;
  }
  return Object.is(actual, expected) ? null : `${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// True when `token` appears in `answer` as a whole token (not inside a longer word or code).
export function answerHasToken(answer, token) {
  return new RegExp(`(?<![A-Za-z0-9])${escapeRe(String(token))}(?![A-Za-z0-9])`, "i").test(answer ?? "");
}

// True when integer `n` appears in `answer`, ignoring thousands separators and currency marks.
export function answerHasNumber(answer, n) {
  const flat = String(answer ?? "").replace(/(\d),(?=\d{3}(?!\d))/g, "$1");
  return new RegExp(`(?<![\\d.])${n}(?![\\d]|\\.\\d)`).test(flat);
}

export const result = (ok, detail) => ({ ok, detail });
