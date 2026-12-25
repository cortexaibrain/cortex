// Safety filter: refuses writes that look like passwords, API keys/tokens,
// payment card numbers (Luhn-checked), bank account numbers or SSNs.
// It never echoes the matched value back.

export interface GuardHit {
  readonly field: string;
  readonly kind: string;
}

interface Rule {
  readonly kind: string;
  readonly test: (text: string) => boolean;
}

const luhnValid = (digits: string): boolean => {
  let sum = 0;
  for (let i = 0; i < digits.length; i += 1) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
};

const CARD_SHAPES: readonly RegExp[] = [
  /\b\d{4}([ -]?)\d{4}\1\d{4}\1\d{1,7}\b/g, // 4-4-4-x (Visa, Mastercard, Discover)
  /\b\d{4}([ -]?)\d{6}\1\d{5}\b/g, // 4-6-5 (Amex)
  /\b\d{13,19}\b/g, // plain run of digits
];

const looksLikeCard = (text: string): boolean =>
  CARD_SHAPES.some((shape) =>
    [...text.matchAll(shape)].some((m) => {
      const digits = m[0].replace(/[ -]/g, "");
      return digits.length >= 13 && digits.length <= 19 && luhnValid(digits);
    }),
  );

/** Long random-looking strings with lower, upper and digits: typical of keys and tokens. */
const hasMixedLongToken = (text: string): boolean =>
  (text.match(/[A-Za-z0-9_\-+/=]{32,}/g) ?? []).some(
    (t) => /[a-z]/.test(t) && /[A-Z]/.test(t) && /\d/.test(t) && !/^https?:/i.test(t),
  );

const KEY_PATTERNS: readonly RegExp[] = [
  /\bsk-(proj-|ant-)?[A-Za-z0-9_-]{20,}/, // OpenAI / Anthropic
  /\b(sk|pk|rk)_(live|test)_[A-Za-z0-9]{12,}/, // Stripe
  /\bAKIA[0-9A-Z]{16}\b/, // AWS
  /\bgh[pousr]_[A-Za-z0-9]{30,}/, // GitHub
  /\bgithub_pat_[A-Za-z0-9_]{30,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/, // Slack
  /\bAIza[0-9A-Za-z_-]{30,}/, // Google
  /\bglpat-[A-Za-z0-9_-]{20,}/, // GitLab
  /\bkey_[a-f0-9]{24,}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i,
  /\b(api[_ -]?key|secret|password|passwd|pwd|pass ?code|token|pin)\s*(is\s*)?[:=]\s*\S{4,}/i,
  /\b(password|passcode|passwd|pin)\s+(is|was)\s+\S{4,}/i,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/, // JWT
];

const RULES: readonly Rule[] = [
  {
    kind: "a password, API key or token",
    test: (t) => KEY_PATTERNS.some((p) => p.test(t)) || hasMixedLongToken(t),
  },
  { kind: "a payment card number", test: looksLikeCard },
  {
    kind: "a bank account number",
    test: (t) =>
      /\b(account|acct|routing|aba|iban|a\/c)\b\s*(no\.?|number|num|#)?\s*[:#]?\s*\d[\d -]{4,}\d/i.test(t) ||
      /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/.test(t),
  },
  {
    kind: "a Social Security number",
    test: (t) =>
      /\b(?!000|666|9\d\d)\d{3}-(?!00)\d{2}-(?!0000)\d{4}\b/.test(t) ||
      /\b(ssn|social security)\b[^\n]{0,20}\b\d{9}\b/i.test(t),
  },
];

const collectStrings = (value: unknown, path: string): ReadonlyArray<readonly [string, string]> => {
  if (typeof value === "string") return [[path, value]];
  if (Array.isArray(value)) return value.flatMap((v, i) => collectStrings(v, `${path}[${i}]`));
  if (value && typeof value === "object") {
    return Object.entries(value).flatMap(([k, v]) => collectStrings(v, path ? `${path}.${k}` : k));
  }
  return [];
};

/**
 * Returns the first field that looks sensitive, or null.
 * `brainSecret` (the server's own lock) is always refused too, so an AI can't
 * write the brain link into the brain.
 */
export const scan = (input: unknown, brainSecret?: string): GuardHit | null => {
  for (const [field, text] of collectStrings(input, "")) {
    if (brainSecret && brainSecret.length >= 8 && text.includes(brainSecret)) {
      return { field, kind: "this brain's own secret lock" };
    }
    const rule = RULES.find((r) => r.test(text));
    if (rule) return { field, kind: rule.kind };
  }
  return null;
};

export const guardMessage = (hit: GuardHit): string =>
  `Not saved: field "${hit.field}" looks like ${hit.kind}. ` +
  "Cortex never stores passwords, API keys or tokens, card numbers, bank account numbers or SSNs. " +
  "Remove it (describe it without the actual value, e.g. \"key is in my password manager\") and try again.";
