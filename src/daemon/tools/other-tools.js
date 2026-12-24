// @ts-check
// evaluate, take_screenshot, network_requests, run (specs/tools/*.md).
import fs from "node:fs";
import path from "node:path";
import { Daemon } from "../app.js";
import { BctlError, toBctlError } from "../errors.js";
import { tabKey } from "../sessions.js";
import { cdp, checkWait, lane, shouldFallbackToCdp, statusMatcher, tab, target, urlMatcher, waitCondition } from "./common.js";
import { afterWait } from "./read-tools.js";
import { countPdfPages, safeFileName, saveUniqueFile } from "./save-utils.js";

const CHUNK_THRESHOLD = 16 * 1024 * 1024;
const NETWORK_TYPES = ["document", "xhr", "script", "stylesheet", "image", "media", "font", "websocket", "other"];

/**
 * Shared serializer source used by both DOM lane and CDP lane (specs/tools/evaluate.md).
 */
export function describeSource() {
  return `(() => {
  const collectEntries = (entries) => {
    const out = {};
    for (const [k, x] of entries) {
      if (Object.prototype.hasOwnProperty.call(out, k)) {
        out[k] = Array.isArray(out[k]) ? [...out[k], x] : [out[k], x];
      } else {
        out[k] = x;
      }
    }
    return out;
  };
  const describe = (v, stack, memo) => {
    if (!memo) memo = new Map();
    if (v === undefined) return { __type: "undefined" };
    if (v === null || typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
    if (typeof v === "bigint") return v.toString();
    if (typeof v === "function") return "[function " + (v.name || "anonymous") + "]";
    if (typeof v === "symbol") return v.toString();
    if (typeof Node !== "undefined" && v instanceof Node) {
      const html = v.nodeType === 1 ? v.outerHTML : String(v.textContent);
      return { __type: "node", preview: html };
    }
    if (v instanceof Date) return v.toISOString();
    if (v instanceof RegExp) return v.toString();
    if (typeof URL !== "undefined" && v instanceof URL) return v.href;
    if (typeof Headers !== "undefined" && v instanceof Headers) return collectEntries(v.entries());
    if (typeof URLSearchParams !== "undefined" && v instanceof URLSearchParams) return collectEntries(v.entries());
    if (typeof FormData !== "undefined" && v instanceof FormData) {
      return collectEntries([...v.entries()].map(([k, x]) => [k, typeof x === "string" ? x : { __type: "file", name: x.name, size: x.size, type: x.type }]));
    }
    if (typeof Blob !== "undefined" && v instanceof Blob) {
      return { __type: "blob", size: v.size, type: v.type || "" };
    }
    if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
      const bytes = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
      let bin = "";
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return { __type: "bytes", base64: btoa(bin), byteLength: bytes.byteLength };
    }
    if (stack.has(v)) return "[circular]";
    if (memo.has(v)) return memo.get(v);
    stack.add(v);
    let out;
    try {
      if (v instanceof Error) {
        out = { __type: "error", name: v.name, message: v.message, stack: String(v.stack || "").split("\\n").slice(0, 8).join("\\n") };
        if (v.cause !== undefined) out.cause = describe(v.cause, stack, memo);
      } else if (Array.isArray(v)) {
        out = v.map((x) => describe(x, stack, memo));
      } else if (v instanceof Map) {
        out = Object.fromEntries([...v].map(([k, x]) => [String(k), describe(x, stack, memo)]));
      } else if (v instanceof Set) {
        out = [...v].map((x) => describe(x, stack, memo));
      } else {
        out = {};
        for (const key of Object.keys(v)) { try { out[key] = describe(v[key], stack, memo); } catch { out[key] = "[unreadable]"; } }
      }
      memo.set(v, out);
      return out;
    } finally {
      stack.delete(v);
    }
  };
  return describe;
})()`;
}

/**
 * Shared async runner used by BOTH DOM lane and CDP lane: invokes `input()` with `(element, arg)`,
 * unwraps top-level `Blob` to binary bytes, and serializes with `describeSource`.
 */
export function evalRunnerSource() {
  return `((__bctlDescribe) => async (input, element, hasElement, arg, hasArg) => {
  const typeOf = (r) => {
    if (r === null) return "null";
    if (typeof Node !== "undefined" && r instanceof Node) return "node";
    if (r instanceof ArrayBuffer || ArrayBuffer.isView(r)) return "bytes";
    return typeof r;
  };
  const value = input();
  let result = typeof value === "function"
    ? (hasElement ? await value(element, arg) : (hasArg ? await value(arg) : await value(null)))
    : await value;
  let blobMime = null;
  if (typeof Blob !== "undefined" && result instanceof Blob) {
    blobMime = result.type || "";
    result = await result.arrayBuffer();
  }
  const serialized = __bctlDescribe(result, new Set(), new Map());
  if (blobMime !== null && serialized && typeof serialized === "object") serialized.mimeType = blobMime;
  return { value: serialized, type: typeOf(result) };
})(${describeSource()})`;
}

/**
 * Builds the MAIN-world script for DOM-lane `evaluate`: the agent's code is placed at the top level
 * of the source text so no runtime `eval` or `new Function` runs under page CSP, and wrapper names
 * are never in scope (specs/tools/evaluate.md).
 * @param {string} fn
 * @param {string | null} nonce
 * @param {{arg?: unknown, hasArg?: boolean, chunkThreshold?: number}} [options]
 */
export function evaluateSource(fn, nonce, options = {}) {
  const { arg = undefined, hasArg = false, chunkThreshold = CHUNK_THRESHOLD } = options;
  const argLiteral = hasArg ? JSON.stringify(arg) : "undefined";
  return `(async (input) => {
  const mark = ${JSON.stringify(nonce)};
  const __bctlArg = ${argLiteral};
  const __bctlHasArg = ${Boolean(hasArg)};
  const __bctlChunkThreshold = ${Number(chunkThreshold) || 0};
  const find = (root) => {
    const hit = root.querySelector('[data-bctl-target="' + mark + '"]');
    if (hit) return hit;
    for (const e of root.querySelectorAll("*")) {
      const sr = e.shadowRoot;
      if (sr) { const inner = find(sr); if (inner) return inner; }
    }
    return null;
  };
  let element = null;
  if (mark) {
    element = find(document);
    if (!element) return { ok: false, notFoundMark: true };
    element.removeAttribute("data-bctl-target");
  }
  const __bctlRun = ${evalRunnerSource()};
  try {
    const { value: serialized, type } = await __bctlRun(input, element, Boolean(mark), __bctlArg, __bctlHasArg);
    const payload = { ok: true, type, value: serialized };
    if (__bctlChunkThreshold > 0) {
      const maybeLarge =
        (typeof serialized === "string" && serialized.length > __bctlChunkThreshold - 128) ||
        (serialized !== null && typeof serialized === "object");
      if (maybeLarge) {
        const json = JSON.stringify(payload);
        if (json.length > __bctlChunkThreshold) {
          const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
          (globalThis.__bctlChunks ||= Object.create(null))[id] = json;
          if (typeof setTimeout === "function") { const t = setTimeout(() => { if (globalThis.__bctlChunks) delete globalThis.__bctlChunks[id]; }, 60000); if (t && typeof t.unref === "function") t.unref(); }
          return { __bctlChunked: true, id, length: json.length };
        }
      }
    }
    return payload;
  } catch (error) {
    return { ok: false, message: String(error && error.message || error), stack: String(error && error.stack || "").split("\\n")[1] || "" };
  }
})(() => (
${fn}
))`;
}

/**
 * Resolves `frame` (integer, `"f2"` prefix, or URL substring) to a numeric DOM `frameId`.
 * @param {import("../app.js").Daemon} daemon @param {import("../sessions.js").TabRef} ref
 * @param {{frame?: number | string, target?: string}} p
 */
async function resolveFrameId(daemon, ref, p) {
  if (p.frame === undefined) return Daemon.frameOf(p.target);
  if (typeof p.frame === "number") return p.frame;
  const prefix = /^f(\d+)$/.exec(p.frame);
  if (prefix) return Number(prefix[1]);
  const { frames } = await daemon.linkOf(ref).request("dom.frames", { tabId: ref.tabId });
  const hit = (frames ?? []).find((/** @type {any} */ f) => typeof f.url === "string" && f.url.includes(p.frame));
  if (!hit) {
    throw new BctlError("TARGET_NOT_FOUND", `no frame with URL matching "${p.frame}"`, {
      hint: 'Use frame: "all" to inspect all frames in this tab.',
    });
  }
  return hit.frameId;
}

/**
 * Runs DOM-lane `evaluate` in a single frame with guaranteed target mark cleanup.
 * @param {import("../app.js").Daemon} daemon @param {import("../sessions.js").TabRef} ref
 * @param {number} frameId @param {any} p
 */
async function evalDomFrame(daemon, ref, frameId, p) {
  const nonce = p.target ? (await daemon.dom(ref, "mark", { target: p.target }, { frameId })).nonce : null;
  let cleanedInPage = false;
  try {
    const hasArg = Object.prototype.hasOwnProperty.call(p, "arg");
    const code = evaluateSource(p.function, nonce, { arg: p.arg, hasArg });
    const answer = await daemon.linkOf(ref).request("eval.user", { tabId: ref.tabId, frameId, code }, p.timeout * 1000);
    if (!answer.ok) throw new BctlError("EVAL_ERROR", answer.message ?? "evaluation failed");
    const result = answer.value;
    if (!result || typeof result !== "object") throw new BctlError("EVAL_ERROR", "the code did not produce a result");
    if (result.notFoundMark) {
      throw Object.assign(
        new BctlError("EVAL_ERROR", "marked target element was not found in the page world (it may be inside a closed shadow root)", {
          hint: 'Elements inside closed shadow roots need lane: "cdp" (or default "auto" with CDP), or use get / click / type.',
        }),
        { closedShadowTarget: true },
      );
    }
    cleanedInPage = true;
    if (!result.ok) throw new BctlError("EVAL_ERROR", `${result.message}${result.stack ? ` (${result.stack.trim()})` : ""}`);
    const value = result.value && typeof result.value === "object" && result.value.__type === "undefined" ? null : result.value;
    return { value, type: result.type };
  } finally {
    if (nonce && !cleanedInPage) await daemon.dom(ref, "unmark", { nonce }, { frameId }).catch(() => {});
  }
}

/**
 * Runs `evaluate` across one or all frames in the DOM lane.
 * @param {import("../app.js").Daemon} daemon @param {import("../sessions.js").TabRef} ref @param {any} p
 */
async function evalDomOnce(daemon, ref, p) {
  if (p.frame === "all") {
    const { frames: list } = await daemon.linkOf(ref).request("dom.frames", { tabId: ref.tabId });
    /** @type {{frameId: number, url: string, value: any, truncated: false, type: string}[]} */
    const frames = [];
    for (const f of list ?? []) {
      try {
        const one = await evalDomFrame(daemon, ref, f.frameId, p);
        frames.push({ frameId: f.frameId, url: f.url ?? "", value: one.value, truncated: false, type: one.type });
      } catch (error) {
        const e = toBctlError(error);
        if (e.code === "PAGE_UNSCRIPTABLE" || e.code === "REF_NOT_FOUND") continue;
        throw error;
      }
    }
    return { lane: "dom", frames };
  }
  const frameId = await resolveFrameId(daemon, ref, p);
  const one = await evalDomFrame(daemon, ref, frameId, p);
  return { lane: "dom", value: one.value, truncated: false, type: one.type };
}

/**
 * Runs `evaluate` in the CDP lane (real debugger session; pierces closed shadow roots).
 * @param {import("../app.js").Daemon} daemon @param {import("../sessions.js").TabRef} ref @param {any} p
 */
async function evalCdpOnce(daemon, ref, p) {
  const hasArg = Object.prototype.hasOwnProperty.call(p, "arg");
  const r = await cdp(daemon).evaluate(ref, p.function, p.target, {
    timeoutMs: p.timeout * 1000,
    arg: p.arg,
    hasArg,
    frame: p.target && p.frame !== undefined ? await resolveFrameId(daemon, ref, p) : p.frame,
  });
  if (p.frame === "all") return { lane: "cdp", frames: r.frames };
  return { lane: "cdp", value: r.value, truncated: false, type: r.type };
}

/**
 * Dispatches `evaluate` according to `p.lane` (`"auto"` tries DOM first and falls back to CDP on
 * `USER_SCRIPTS_OFF`, `PAGE_UNSCRIPTABLE`, or closed-shadow-root targets).
 * @param {import("../app.js").Daemon} daemon @param {import("../sessions.js").TabRef} ref @param {any} p
 */
async function evaluateOnce(daemon, ref, p) {
  try {
    if (p.lane === "cdp") return await evalCdpOnce(daemon, ref, p);
    try {
      return await evalDomOnce(daemon, ref, p);
    } catch (error) {
      const closedShadow = Boolean(/** @type {any} */ (error)?.closedShadowTarget);
      if (closedShadow && (p.lane ?? "auto") === "auto" && daemon.cdp) return await evalCdpOnce(daemon, ref, p);
      if (shouldFallbackToCdp(daemon, p.lane, toBctlError(error))) return await evalCdpOnce(daemon, ref, p);
      throw error;
    }
  } catch (error) {
    const e = toBctlError(error);
    if (e.code !== "TIMEOUT") throw e;
    const answering = await daemon.dom(ref, "info", {}, { timeoutMs: 2000 }).then(
      () => true,
      () => false,
    );
    if (!answering) throw e;
    throw new BctlError("TIMEOUT", `evaluate did not finish in ${p.timeout} s`, {
      hint: "The page still answers, so the code is waiting on something. Raise timeout, or return without awaiting what never settles.",
    });
  }
}

/** @type {import("../registry.js").Tool} */
export const evaluate = {
  name: "evaluate",
  description:
    'Run JS in the page: "() => ...", "(arg) => ...", or "(el, arg) => ..." with target. Supports frame (id, "f2", URL substring, "all"), init (document_start), action (settle outcome), wait, and lane ("auto" falls back to CDP when userScripts is off or target is in a closed shadow root).',
  inputSchema: {
    type: "object",
    properties: {
      function: { type: "string", minLength: 1 },
      arg: {},
      target,
      frame: { anyOf: [{ type: "integer", minimum: 0 }, { type: "string", minLength: 1 }] },
      init: { type: "boolean", default: false, description: "Run at document_start on future loads of this tab." },
      action: { type: "boolean", default: false, description: "Wait for the page to settle and return outcome." },
      wait: waitCondition,
      timeout: { type: "number", minimum: 1, maximum: 300, default: 30 },
      lane,
      tab,
    },
    required: ["function"],
  },
  async handler(p, { daemon, session }) {
    checkWait(p.wait);
    if (p.frame === "all" && p.target) throw new BctlError("INVALID_PARAMS", "evaluate: frame 'all' cannot be combined with target");
    if (p.init && (p.target || p.frame !== undefined)) throw new BctlError("INVALID_PARAMS", "evaluate: init cannot be combined with target or frame");
    if (p.init && p.lane === "dom") throw new BctlError("INVALID_PARAMS", 'evaluate: init requires lane "auto" or "cdp" so the script is scoped to this tab');
    const ref = await daemon.tab(session, p.tab);
    if (p.init) {
      const hasArg = Object.prototype.hasOwnProperty.call(p, "arg");
      await cdp(daemon).addInitScript(ref, p.function, { arg: p.arg, hasArg });
      const w = await afterWait(daemon, ref, p.wait);
      return { lane: "cdp", registered: true, ...(p.wait ? { waited: w.waited, hint: w.hint } : {}) };
    }
    if (p.action) {
      const { result, outcome, netBaseline } = await daemon.act(ref, () => evaluateOnce(daemon, ref, p));
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { ...result, outcome, ...(p.wait ? { waited: w.waited, hint: w.hint } : {}) };
    }
    const netBaseline = p.wait ? (daemon.requestSeq.get(tabKey(ref.instanceId, ref.tabId)) ?? 0) : 0;
    const result = await evaluateOnce(daemon, ref, p);
    if (!p.wait) return result;
    const w = await afterWait(daemon, ref, p.wait, { netBaseline });
    return { ...result, waited: w.waited, hint: w.hint };
  },
};

const EXTENSION_FORMATS = /** @type {Record<string, "png" | "jpeg">} */ ({ ".png": "png", ".jpg": "jpeg", ".jpeg": "jpeg" });

/**
 * The image format: given, else from the path's extension, else jpeg (specs/tools/take_screenshot.md).
 * @param {"png" | "jpeg" | undefined} format @param {string | undefined} file
 */
function screenshotFormat(format, file) {
  const fromPath = file ? EXTENSION_FORMATS[path.extname(file).toLowerCase()] : undefined;
  if (format && fromPath && format !== fromPath) throw new BctlError("INVALID_PARAMS", `format ${format} does not match the extension of ${file}`);
  return format ?? fromPath ?? "jpeg";
}

/** @type {import("../registry.js").Tool} */
export const take_screenshot = {
  name: "take_screenshot",
  description:
    "Screenshot the viewport, the full page (fullPage: true) or one element (target). Saved to a file; the path is returned. Background tabs and full pages use Chrome's debugging bar briefly.",
  inputSchema: {
    type: "object",
    properties: {
      target,
      fullPage: { type: "boolean", default: false },
      format: { type: "string", enum: ["jpeg", "png"], description: "Default: from path's extension, else jpeg." },
      path: { type: "string", minLength: 1, description: "Absolute path to save to." },
      lane,
      tab,
    },
  },
  async handler(p, { daemon, session }) {
    if (p.fullPage && p.target) throw new BctlError("INVALID_PARAMS", "fullPage and target cannot be combined");
    if (p.path && !path.isAbsolute(p.path)) throw new BctlError("INVALID_PARAMS", "path must be absolute");
    if (p.lane === "dom" && p.fullPage) {
      throw new BctlError("INVALID_PARAMS", 'fullPage screenshots require lane: "auto" or "cdp"');
    }
    const format = screenshotFormat(p.format, p.path);
    const ref = await daemon.tab(session, p.tab);
    const link = daemon.linkOf(ref);
    let shot;
    let usedLane;
    if (p.lane === "cdp") {
      shot = await cdp(daemon).screenshot(ref, { fullPage: p.fullPage, target: p.target, format });
      usedLane = "cdp";
    } else {
      const meta = await link.request("tabs.get", { tabId: ref.tabId });
      const info = await daemon.dom(ref, "info").catch(() => null);
      const rendered = meta.active && info?.visibility === "visible" && meta.windowState !== "minimized";
      if (rendered && !p.fullPage) {
        try {
          const crop = p.target ? await daemon.dom(ref, "box", { target: p.target }, { frameId: Daemon.frameOf(p.target) }) : undefined;
          shot = await link.request("dom.capture", { windowId: meta.windowId, format, quality: 80, crop }, 15_000);
          usedLane = "dom";
        } catch (error) {
          if (p.lane === "dom" || !daemon.cdp) throw error;
          shot = await cdp(daemon).screenshot(ref, { fullPage: p.fullPage, target: p.target, format });
          usedLane = "cdp";
        }
      } else {
        if (p.lane === "dom") {
          throw new BctlError("INVALID_PARAMS", 'DOM-lane screenshot requires an active visible tab; use lane: "auto" or "cdp"');
        }
        shot = await cdp(daemon).screenshot(ref, { fullPage: p.fullPage, target: p.target, format });
        usedLane = "cdp";
      }
    }
    const file = p.path ?? path.join(daemon.home, "out", `${ref.tabId}-${Date.now()}.${format === "png" ? "png" : "jpg"}`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const bytes = Buffer.from(shot.base64, "base64");
    fs.writeFileSync(file, bytes);
    return { lane: usedLane, path: file, width: shot.width, height: shot.height, bytes: bytes.length, mimeType: format === "png" ? "image/png" : "image/jpeg" };
  },
};

/** Normalizes Chrome webRequest resource types to the public network_requests enum. @param {string} t */
const normalizeRequestType = (t) => (t === "main_frame" || t === "sub_frame" ? "document" : t === "xmlhttprequest" ? "xhr" : t === "ping" || t === "csp_report" ? "other" : t);

/** @param {any} p @param {{ref: any, cdpLane: any, list: any[], capturing: boolean}} ctx */
async function inspectRequest(p, { ref, cdpLane, list, capturing }) {
  const entry = list.find((r) => r.id === p.id);
  if (!entry) throw new BctlError("INVALID_PARAMS", `no request ${p.id} in this tab`);
  const rec = cdpLane?.capturedRecord ? cdpLane.capturedRecord(ref, entry, list) : null;
  /** @type {any} */
  const request = {
    id: entry.id,
    method: entry.method,
    url: entry.url,
    type: normalizeRequestType(entry.type),
    status: entry.status,
    ...(entry.frameId !== undefined && { frameId: entry.frameId }),
    requestHeaders: entry.requestHeaders ?? {},
    responseHeaders: entry.responseHeaders ?? {},
    timing: { ms: entry.ms },
    ...(entry.requestBody !== undefined ? { requestBody: entry.requestBody } : rec?.postData !== undefined ? { requestBody: rec.postData } : {}),
    ...(entry.requestBodyBase64 !== undefined && { requestBodyBase64: entry.requestBodyBase64 }),
    error: entry.error,
  };
  if (p.body) {
    const body = cdpLane ? await cdpLane.responseBody(ref, entry, { requests: list }) : null;
    if (!body) throw new BctlError("BODY_UNAVAILABLE", `no captured body for request ${p.id}`);
    Object.assign(request, body);
  }
  return { lane: capturing ? "cdp" : "dom", request, capturingBodies: capturing };
}

/**
 * Filters requests in a single O(N) pass: correlates CDP bodies once upfront and reuses cached
 * decoded UTF-8 text per body.
 * @param {any} p @param {{ref: any, cdpLane: any, list: any[]}} ctx
 */
function filterRequests(p, { ref, cdpLane, list }) {
  const match = p.filter ? urlMatcher(p.filter, "filter") : null;
  const statusMatch = p.status !== undefined ? statusMatcher(p.status, "status") : null;
  const typeSet = p.types ? new Set(p.types) : null;
  const since = p.since;
  const correlated = match && cdpLane?.correlateBodies ? cdpLane.correlateBodies(ref, list) : null;
  return list.filter((r) => {
    if (since !== undefined && r.id <= since) return false;
    const normType = normalizeRequestType(r.type);
    if (typeSet && !typeSet.has(normType)) return false;
    if (statusMatch && !statusMatch(r)) return false;
    if (!match) return true;
    if (match(r.url) || match(String(r.method ?? "")) || match(normType) || (typeof r.requestBody === "string" && match(r.requestBody))) return true;
    for (const headers of [r.requestHeaders, r.responseHeaders]) {
      for (const [k, v] of Object.entries(headers ?? {})) if (match(`${k}: ${v}`)) return true;
    }
    const rec = correlated?.get(r.id) ?? null;
    if (!rec) return false;
    if (rec.postData && match(rec.postData)) return true;
    const text = cdpLane?.decodedBodyText ? cdpLane.decodedBodyText(ref, rec) : null;
    return typeof text === "string" && match(text);
  });
}

/** @type {import("../registry.js").Tool} */
export const network_requests = {
  name: "network_requests",
  description:
    "List/filter network requests (filter matches URL, method, type, headers, or body; types, status, since, limit, clear) or inspect one (id, body). Request bodies need no debugger; response bodies need captureBodies: true.",
  inputSchema: {
    type: "object",
    properties: {
      filter: { type: "string", minLength: 1 },
      types: { type: "array", items: { type: "string", enum: NETWORK_TYPES }, description: "xhr covers fetch too." },
      status: { anyOf: [{ type: "integer", minimum: 100, maximum: 599 }, { type: "string", minLength: 1 }] },
      since: { type: "integer", minimum: 0 },
      limit: { type: "integer", minimum: 0, default: 100, description: "Max items (0 = unlimited), newest first." },
      id: { type: "integer", minimum: 1 },
      body: { type: "boolean", default: false },
      clear: { type: "boolean", default: false },
      captureBodies: { type: "boolean" },
      tab,
    },
  },
  async handler(p, { daemon, session }) {
    const ref = await daemon.tab(session, p.tab);
    const cdpLane = daemon.cdp;
    if (p.captureBodies !== undefined) await daemon.inTurn(ref, () => cdp(daemon).captureBodies(ref, p.captureBodies));
    const capturing = Boolean(cdpLane?.isCapturing(ref));
    const key = tabKey(ref.instanceId, ref.tabId);
    if (p.clear) {
      daemon.requests.delete(key);
      cdpLane?.clearCapture?.(ref);
      if (p.id === undefined) return { lane: capturing ? "cdp" : "dom", requests: [], total: 0, cleared: true, capturingBodies: capturing };
    }
    const list = daemon.requests.get(key) ?? [];
    if (p.id !== undefined) return inspectRequest(p, { ref, cdpLane, list, capturing });
    const matched = filterRequests(p, { ref, cdpLane, list });
    const limit = p.limit ?? 100;
    const sliced = limit > 0 ? matched.slice(-limit) : matched;
    const requests = [...sliced].reverse().map((r) => ({ id: r.id, method: r.method, url: r.url, type: normalizeRequestType(r.type), status: r.status, ms: r.ms }));
    return { lane: capturing ? "cdp" : "dom", requests, total: matched.length, capturingBodies: capturing };
  },
};

/** @type {import("../registry.js").Tool} */
export const pdf = {
  name: "pdf",
  description: "Save the current page as a PDF file (CDP lane). Returns path, pages, and bytes.",
  inputSchema: {
    type: "object",
    properties: {
      path: { type: "string", minLength: 1, description: "Absolute destination file path (overwrites when given)." },
      landscape: { type: "boolean", default: false },
      printBackground: { type: "boolean", default: true },
      tab,
    },
  },
  async handler(p, { daemon, session }) {
    if (p.path && !path.isAbsolute(p.path)) throw new BctlError("INVALID_PARAMS", "path must be absolute");
    const ref = await daemon.tab(session, p.tab);
    const { buffer, title } = await cdp(daemon).pdf(ref, p);
    const defaultName = `${safeFileName(String(title || "").replace(/\s+/g, " "), "page")}.pdf`;
    const saved = saveUniqueFile(path.join(daemon.home, "out"), defaultName, buffer, p.path);
    return { lane: "cdp", path: saved, pages: Math.max(1, countPdfPages(buffer)), bytes: buffer.length };
  },
};

/** @type {import("../registry.js").Tool} */
export const run = {
  name: "run",
  description:
    'Run Playwright code for anything the other tools do not cover (drag, coordinates, routes/mocking, emulation, page.on("console" | "pageerror"), or raw CDP domains via await context.newCDPSession(page)). page, context and a persistent state object are in scope; return a value. Shows Chrome\'s debugging bar while running.',
  inputSchema: {
    type: "object",
    properties: { code: { type: "string", minLength: 1 }, timeout: { type: "number", minimum: 1, maximum: 600, default: 60 }, tab },
    required: ["code"],
  },
  async handler(p, { daemon, session }) {
    const ref = await daemon.tab(session, p.tab);
    const r = await cdp(daemon).run(session, ref, p.code, p.timeout);
    return { lane: "cdp", value: r.value, truncated: false, console: r.console };
  },
};
