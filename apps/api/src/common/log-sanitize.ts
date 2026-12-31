const MAX_LOGGED_LENGTH = 200;
const FIRST_PRINTABLE = 0x20;

/**
 * Characters that can forge or disguise a log line: C0 controls (newlines,
 * terminal escapes), DEL and the C1 controls, plus invisible Unicode format
 * characters that some log viewers render as line breaks or reversed text, or
 * that hide text: line and paragraph separators, the bidi marks, embeddings,
 * overrides and isolates, zero-width spaces, invisible operators, the BOM and
 * interlinear annotations (#2971). The zero-width joiner (U+200D) is kept: it
 * can't reorder or break a line, and blanking it would break joined emoji.
 */
function isLogUnsafe(code: number): boolean {
  return (
    code < FIRST_PRINTABLE ||
    (code >= 0x7f && code <= 0x9f) || // DEL + C1 controls
    code === 0x061c || // arabic letter mark (bidi)
    code === 0x200b || // zero-width space
    code === 0x200c || // zero-width non-joiner
    code === 0x200e || // left-to-right mark
    code === 0x200f || // right-to-left mark
    code === 0x2028 || // line separator
    code === 0x2029 || // paragraph separator
    (code >= 0x202a && code <= 0x202e) || // bidi embeddings and overrides
    (code >= 0x2060 && code <= 0x2064) || // word joiner, invisible operators
    (code >= 0x2066 && code <= 0x2069) || // bidi isolates
    code === 0xfeff || // zero-width no-break space / BOM
    (code >= 0xfff9 && code <= 0xfffb) // interlinear annotations
  );
}

/**
 * Sanitizes a value for safe interpolation into a log line. Replaces control
 * and Unicode format characters — newlines, terminal escapes, line separators,
 * bidi overrides (see isLogUnsafe) — that could otherwise forge or disguise log
 * entries (log injection, CWE-117), and bounds the length so an oversized value
 * cannot flood the logs.
 *
 * Use this for any user-influenced value (e.g. a submission's formId) before
 * including it in a log message.
 */
export function sanitizeForLog(value: unknown): string {
  const str = typeof value === "string" ? value : String(value);

  const cleaned = Array.from(str, (char) => {
    const code = char.codePointAt(0) ?? 0;
    return isLogUnsafe(code) ? " " : char;
  })
    .join("")
    .trim();

  return cleaned.length > MAX_LOGGED_LENGTH
    ? `${cleaned.slice(0, MAX_LOGGED_LENGTH)}…`
    : cleaned;
}

const REDACTED = "[hidden]";

/**
 * Masks a value known to be personal data before it is written to a log line.
 *
 * An email is reduced to its first character plus its domain
 * (`jane@gmail.com` → `j***@gmail.com`) — enough for an operator to recognise an
 * address during support/debugging without recording it in full. The masked
 * middle is always a fixed `***`, so the local-part length doesn't leak either.
 *
 * Any other value — a name, a phone number, or a malformed/empty address that
 * can't be partially masked safely — is fully redacted to `[hidden]`.
 *
 * Logs are more widely accessible and longer retained than the submissions
 * database, so personal data must never be written there in the clear
 * (issue #1640). The caller decides what is PII; use the submission ID (already
 * safe) for correlation and look the real value up in the database when a
 * support/debugging case genuinely needs it.
 */
export function redactPii(value: unknown): string {
  if (typeof value !== "string") return REDACTED;

  // An email needs a non-empty local part and a non-empty domain. `at <= 0`
  // covers both "no @ at all" (indexOf → -1) and an empty local part ("@x").
  const at = value.indexOf("@");
  if (at <= 0) return REDACTED;

  const domain = value.slice(at + 1);
  if (!domain) return REDACTED;

  // The local part is masked, but the domain is caller-supplied (the citizen's
  // submitted address), so the masked result is still run through
  // sanitizeForLog — stripping control characters (log injection, CWE-117) and
  // bounding length, exactly as every other user-influenced log value is.
  return sanitizeForLog(`${value[0]}***@${domain}`);
}

// An email-shaped run: no whitespace, brackets, double quotes or list
// separators on either side of the "@", so "…check: jane@x.com, bob@y.org"
// yields two. Apostrophes are allowed: "mary.o'connor@x.com" is a valid
// address and must be masked whole. (RFC-quoted local parts with spaces, like
// "jane doe"@x.com, are not matched; they're vanishingly rare.)
const EMAIL_IN_TEXT = /[^\s@<>()[\]",;:]+@[^\s@<>()[\]",;:]+/g;

/**
 * Makes free text — typically a delivery error message — safe to log when it
 * may name a person's email address: every email-shaped substring is masked
 * with {@link redactPii} (`j***@example.com`), or replaced outright with
 * `replacement` when one is given, then the whole text goes through
 * {@link sanitizeForLog}. Use it where the text comes from a third party (an
 * SES rejection can name the address it rejected), not just for a value you
 * already know is an email (#2971). Pass a `replacement` when the line already
 * identifies the person another way (e.g. a subscriber ID), so not even the
 * masked domain is logged.
 */
export function redactEmailsIn(text: unknown, replacement?: string): string {
  const str = typeof text === "string" ? text : String(text);
  // Cap before matching: the pattern is quadratic on a long run ending in "@"
  // with no domain (ReDoS on third-party text). Only MAX_LOGGED_LENGTH
  // characters are logged anyway; keeping twice that means an address
  // straddling the cut is still matched (and masked) whole.
  const bounded = str.slice(0, MAX_LOGGED_LENGTH * 2);
  return sanitizeForLog(
    bounded.replace(EMAIL_IN_TEXT, (m) => replacement ?? redactPii(m)),
  );
}

// The path segment after `/submissions/` (our status lookup) or `/status/` (the
// tracker's). Any case, because Express matches paths whatever their case.
const REFERENCE_IN_URL = /(\/(?:submissions|status)\/+)[^/?#\s]+/gi;

// The shape generateReferenceCode issues, `MOH-TRL-2610-47E4AE6`, and the first
// one, `PRM-20260604-130732-9JZRZC`. The month is checked so that an address
// ending in a year and a word (`-2026-january`) is left alone.
const ISSUED_REFERENCE =
  /\b(?:[A-Z0-9]{1,20}-){1,4}(?:\d{2}(?:0[1-9]|1[0-2])-[A-Z0-9]{7}|\d{8}-\d{6}-[A-Z0-9]{6})\b/gi;

// Express's message for a path parameter with a stray `%`. It quotes the value
// without saying which route it came from, so it is hidden for every route.
const UNDECODABLE_PARAM = /(Failed to decode param ').*'/g;

/**
 * Replaces an application reference in a URL, or in text that quotes one, with
 * `:reference`. Knowing a reference is all it takes to look an application up,
 * so it must not reach the logs or traces (#3594). It goes by the address first,
 * which hides a mistyped reference, then by shape, which hides a real one in a
 * mistyped address: no lookup is served there, but the reference still works.
 */
export function redactReferences(text: string): string {
  return text
    .replace(REFERENCE_IN_URL, "$1:reference")
    .replace(ISSUED_REFERENCE, ":reference")
    .replace(UNDECODABLE_PARAM, "$1:reference'");
}
