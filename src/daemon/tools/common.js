// @ts-check
// Parameter schemas and helpers shared by the tools.
import { BctlError } from "../errors.js";
import { REF } from "../targets.js";

export { REF };

export const tab = { type: "integer", minimum: 0, description: "Tab id from tabs list. Default: your current tab." };
export const target = { type: "string", minLength: 1, description: 'A ref (e5) or a locator (#id, label=Email, role=button[name="Save"], ...).' };
export const lane = {
  type: "string",
  enum: ["auto", "dom", "cdp"],
  default: "auto",
};

// Common action parameters (specs/actions.md).
export const timeout = { type: "number", minimum: 0, maximum: 60, default: 5, description: "Seconds to wait for the target." };
export const scrollMode = {
  type: "string",
  enum: ["auto", "center", "none"],
  default: "auto",
};
export const networkCondition = {
  anyOf: [{ type: "string", minLength: 1 }, { type: "object", minProperties: 1 }],
};
export const waitCondition = {
  type: "object",
  description: "Then wait for one wait_for condition.",
  properties: {
    text: { type: "string", minLength: 1 },
    textGone: { type: "string", minLength: 1 },
    target: { type: "string", minLength: 1 },
    state: { enum: ["visible", "hidden", "attached", "detached"], default: "visible" },
    url: { type: "string", minLength: 1 },
    network: networkCondition,
    time: { type: "number", minimum: 0.1, maximum: 60 },
    timeout: { type: "number", minimum: 0.1, maximum: 60, default: 10 },
  },
  additionalProperties: false,
};

/**
 * Matches a request's status against an integer (`401`) or class (`"4xx"`).
 * @param {number | string} spec @param {string} [name]
 * @returns {(entry: {status: number | null, error?: string}) => boolean}
 */
export function statusMatcher(spec, name = "status") {
  if (typeof spec === "number") return (e) => e.status === spec;
  const s = spec.trim();
  if (/^\d{3}$/.test(s)) {
    const code = Number(s);
    return (e) => e.status === code;
  }
  const cls = /^([1-5])xx$/i.exec(s);
  if (cls) {
    const digit = Number(cls[1]);
    return (e) => typeof e.status === "number" && Math.floor(e.status / 100) === digit;
  }
  throw new BctlError("INVALID_PARAMS", `${name}: invalid status filter "${spec}"`, {
    hint: 'Use a status code (401) or class ("4xx").',
  });
}

/**
 * Compiles a `network` wait filter (URL string/regex, or `{url?, method?, status?}`).
 * @param {string | {url?: string, method?: string, status?: number | string}} spec
 * @param {string} [name]
 * @returns {(entry: {url: string, method?: string, status: number | null, error?: string}) => boolean}
 */
export function networkMatcher(spec, name = "network") {
  if (typeof spec === "string") {
    const matchUrl = urlMatcher(spec, name);
    return (e) => matchUrl(e.url);
  }
  if (!spec || typeof spec !== "object" || Array.isArray(spec)) {
    throw new BctlError("INVALID_PARAMS", `${name}: expected a URL pattern or {url?, method?, status?}`);
  }
  for (const k of Object.keys(spec)) {
    if (k !== "url" && k !== "method" && k !== "status") {
      throw new BctlError("INVALID_PARAMS", `${name}: unknown property '${k}' (allowed: url, method, status)`);
    }
  }
  if (spec.url !== undefined && (typeof spec.url !== "string" || !spec.url.length)) {
    throw new BctlError("INVALID_PARAMS", `${name}.url: expected a non-empty string`);
  }
  if (spec.method !== undefined && (typeof spec.method !== "string" || !spec.method.trim().length)) {
    throw new BctlError("INVALID_PARAMS", `${name}.method: expected a non-empty string`);
  }
  const matchUrl = spec.url !== undefined ? urlMatcher(spec.url, `${name}.url`) : null;
  const wantMethod = spec.method !== undefined ? spec.method.trim().toUpperCase() : null;
  const matchStatus = spec.status !== undefined ? statusMatcher(spec.status, `${name}.status`) : null;
  if (!matchUrl && !wantMethod && !matchStatus) {
    throw new BctlError("INVALID_PARAMS", `${name}: pass at least one of url, method, status`);
  }
  return (e) =>
    (!matchUrl || matchUrl(e.url)) &&
    (!wantMethod || String(e.method ?? "").toUpperCase() === wantMethod) &&
    (!matchStatus || matchStatus(e));
}

/** @param {any} wait */
export function checkWait(wait) {
  if (!wait) return;
  const conditions = ["text", "textGone", "target", "url", "network", "time"].filter((k) => wait[k] !== undefined);
  if (conditions.length !== 1) throw new BctlError("INVALID_PARAMS", "wait: pass exactly one of text, textGone, target, url, network, time");
  if (wait.network !== undefined) networkMatcher(wait.network, "network");
}

/** @param {string} t */
export const by = (t) => (REF.test(t) ? "ref" : "selector");

/**
 * Checks whether `body` contains an unescaped `/` outside a `[...]` character class, which cannot
 * occur in a JavaScript `/regex/flags` literal and indicates a plain URL or file path.
 * @param {string} body
 */
function hasUnescapedSlash(body) {
  let inClass = false;
  for (let i = 0; i < body.length; i++) {
    const ch = body[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (ch === "[") inClass = true;
    else if (ch === "]") inClass = false;
    else if (ch === "/" && !inClass) return true;
  }
  return false;
}

/**
 * Stateless string matcher from a parameter: `/regex/flags`, or else a substring. Strips stateful
 * `g` and `y` flags so repeated `.test()` calls across `.filter()` never corrupt `lastIndex`, and
 * treats multi-segment paths (`/api/v1/`, `/users/id`) as plain substrings.
 * @param {string} pattern @param {string} name the parameter, for the error
 * @returns {(value: string) => boolean}
 */
export function urlMatcher(pattern, name) {
  if (!pattern.startsWith("/") || pattern.length < 3) return (value) => value.includes(pattern);
  const lastSlash = pattern.lastIndexOf("/");
  if (lastSlash <= 0) return (value) => value.includes(pattern);
  const rawFlags = pattern.slice(lastSlash + 1);
  if (!/^[dgimsuvy]*$/.test(rawFlags)) return (value) => value.includes(pattern);
  const body = pattern.slice(1, lastSlash);
  if (hasUnescapedSlash(body)) return (value) => value.includes(pattern);
  // Two-slash strings with letter-only tails like "/files/my" or "/items/id" are paths unless flags
  // are standard stateless regex flags without duplicate/path combinations.
  if (rawFlags.length > 0 && new Set(rawFlags).size !== rawFlags.length) return (value) => value.includes(pattern);
  if (/^(?:id|my|is|us|ms|ui|vi|vm|vs)$/i.test(rawFlags)) return (value) => value.includes(pattern);
  try {
    // Validate full flag syntax first, then strip stateful g/y flags for boolean matching.
    new RegExp(body, rawFlags);
    const stateless = new RegExp(body, rawFlags.replace(/[gy]/g, ""));
    return (value) => stateless.test(value);
  } catch (error) {
    throw new BctlError("INVALID_PARAMS", `${name}: ${/** @type {Error} */ (error).message}`, { hint: "Pass a substring, or a valid /regex/." });
  }
}

/**
 * The CDP lane, used when `lane: "cdp"` is requested or `"auto"` falls back to the debugger.
 * @param {import("../app.js").Daemon} daemon
 */
export function cdp(daemon) {
  if (!daemon.cdp) throw new BctlError("INTERNAL_ERROR", "the CDP lane is not available in this daemon");
  return daemon.cdp;
}

const CDP_FALLBACK_CODES = new Set(["PAGE_UNSCRIPTABLE", "USER_SCRIPTS_OFF"]);

/**
 * Whether an `"auto"` lane call should fall back to the CDP lane after a DOM-lane failure.
 * @param {import("../app.js").Daemon} daemon @param {string | undefined} laneChoice @param {unknown} error
 */
export function shouldFallbackToCdp(daemon, laneChoice, error) {
  if ((laneChoice ?? "auto") !== "auto" || !daemon.cdp) return false;
  return CDP_FALLBACK_CODES.has(/** @type {any} */ (error)?.code);
}

/** Hint for a DOM-lane action that changed nothing visible. @param {any} outcome @param {string} what */
export function noEffectHint(outcome, what) {
  if (outcome.urlChanged || outcome.domChanged || outcome.newTabs.length || outcome.dialogs.length) return null;
  return `The ${what} changed nothing on the page. If the site ignores synthetic events (or opens a popup with window.open), retry with lane: "cdp".`;
}
