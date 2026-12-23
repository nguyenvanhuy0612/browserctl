// @ts-check
// Unified MCP output limits and text truncation helpers (specs/interface.md).

/** Default per-response character cap (~25K tokens at ~3 chars/token). */
export const RESPONSE_CAP = 80_000;

/** Maximum image blocks returned in one MCP tool response. */
export const MAX_IMAGES = 3;

/**
 * Cuts `text` to at most `max` characters, preferring a newline boundary within the last 20% of
 * `max`, and appends a concise notice with `hint`.
 * @param {string} text @param {number} max @param {string} [hint]
 */
export function cap(text, max, hint = "narrow the target/range or pass maxChars: 0 for unlimited output") {
  if (text.length <= max) return text;
  const budget = Math.max(0, max);
  let cut = text.lastIndexOf("\n", budget);
  if (cut < budget * 0.8) cut = budget;
  return `${text.slice(0, cut)}\n… cut at ${cut} of ${text.length} characters: ${hint}`;
}

/**
 * Keeps the newest tail of a log-style string within `max` characters, starting on a line boundary.
 * @param {string} text @param {number} max @param {string} [hint]
 */
export function capTail(text, max, hint = "add a filter or pass limit: 0 for unlimited output") {
  if (text.length <= max) return text;
  const budget = Math.max(0, max);
  let start = text.indexOf("\n", text.length - budget);
  if (start < 0) start = text.length - budget;
  return `… ${start} earlier characters cut: ${hint}\n${text.slice(start + 1)}`;
}
