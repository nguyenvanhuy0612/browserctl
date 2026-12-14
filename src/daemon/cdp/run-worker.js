// @ts-check
// Separate process for `run`: user code runs here, so a runaway script can be killed with SIGKILL
// without touching the daemon (specs/tools/run.md). Connects its own Playwright to the daemon's
// per-worker CDP relay; holds `state` across calls of one session.
import vm from "node:vm";
import { chromium } from "playwright-core";

const endpoint = process.env.BROWSERCTL_CDP_ENDPOINT;
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;

/** @type {Record<string, unknown>} */
const state = {};
const connection = endpoint ? chromium.connectOverCDP(endpoint) : null;

/** Console lines from callbacks that fired between `run` calls, flushed with the next call. @type {string[]} */
const between = [];
const pushIdle = (/** @type {unknown[]} */ ...a) => between.push(a.map(String).join(" "));
const idleConsole = { log: pushIdle, info: pushIdle, warn: pushIdle, error: pushIdle };

// A listener user code left on `page` or `context` (for example `page.on("request", ...)`) runs on
// a later CDP event; an uncaught throw or rejection there must not bring the worker down and lose
// `state`. It is recorded as a console line so the next call sees it.
/** @param {unknown} error */
const strayError = (error) => between.push(`[uncaught] ${/** @type {any} */ (error)?.message ?? error}`);
process.on("uncaughtException", strayError);
process.on("unhandledRejection", strayError);

/**
 * Finds the Playwright Page for a tab by its CDP target id.
 * @param {import("playwright-core").BrowserContext} context
 * @param {string} targetId
 */
async function pageOf(context, targetId) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    for (const page of context.pages()) {
      try {
        const cdp = await context.newCDPSession(page);
        const { targetInfo } = /** @type {any} */ (await cdp.send("Target.getTargetInfo"));
        await cdp.detach().catch(() => {});
        if (targetInfo.targetId === targetId) return page;
      } catch {
        // page closed while checking
      }
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error("the tab did not come up in the worker");
}

/** @param {Uint8Array} bytes */
function toBase64(bytes) {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString("base64");
}

/**
 * Serializes return values from `run` consistently with `evaluate`: preserves binary buffers as
 * base64, Web/JS collections (`Map`, `Set`, `Headers`, `URLSearchParams`, `Date`, `RegExp`, `URL`,
 * `Error` with stack), cycles as `"[circular]"`, and memoizes shared DAG nodes.
 * @param {unknown} v
 * @param {Set<unknown>} [stack]
 * @param {Map<unknown, unknown>} [memo]
 * @returns {unknown}
 */
export function serializeValue(v, stack = new Set(), memo = new Map()) {
  if (v === undefined) return null;
  if (v === null || typeof v === "number" || typeof v === "string" || typeof v === "boolean") return v;
  if (typeof v === "bigint") return String(v);
  if (typeof v === "function") return `[function ${v.name || "anonymous"}]`;
  if (typeof v === "symbol") return String(v);
  if (v instanceof Date) return v.toISOString();
  if (v instanceof RegExp) return String(v);
  if (typeof URL !== "undefined" && v instanceof URL) return v.href;
  if (typeof Headers !== "undefined" && v instanceof Headers) return Object.fromEntries(v.entries());
  if (typeof URLSearchParams !== "undefined" && v instanceof URLSearchParams) return Object.fromEntries(v.entries());
  if (Buffer.isBuffer(v)) return { __type: "bytes", base64: v.toString("base64"), byteLength: v.byteLength };
  if (v instanceof ArrayBuffer || ArrayBuffer.isView(v)) {
    const view = v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    return { __type: "bytes", base64: toBase64(view), byteLength: view.byteLength };
  }
  if (stack.has(v)) return "[circular]";
  if (memo.has(v)) return memo.get(v);
  stack.add(v);
  try {
    /** @type {unknown} */
    let out;
    if (v instanceof Error) {
      const errObj = /** @type {Record<string, unknown>} */ ({
        __type: "error",
        name: v.name,
        message: v.message,
        stack: String(v.stack ?? "").split("\n").slice(0, 8).join("\n"),
      });
      if (v.cause !== undefined) errObj.cause = serializeValue(v.cause, stack, memo);
      out = errObj;
    } else if (Array.isArray(v)) {
      out = v.map((x) => serializeValue(x, stack, memo));
    } else if (v instanceof Map) {
      out = Object.fromEntries([...v].map(([k, x]) => [String(k), serializeValue(x, stack, memo)]));
    } else if (v instanceof Set) {
      out = [...v].map((x) => serializeValue(x, stack, memo));
    } else {
      /** @type {Record<string, unknown>} */
      const obj = {};
      for (const [k, x] of Object.entries(v)) obj[k] = serializeValue(x, stack, memo);
      out = obj;
    }
    memo.set(v, out);
    return out;
  } finally {
    stack.delete(v);
  }
}

if (connection) {
  process.on("message", async (/** @type {any} */ message) => {
    const lines = between.splice(0);
    const capture = {
      log: (/** @type {unknown[]} */ ...a) => lines.push(a.map(String).join(" ")),
      info: (/** @type {unknown[]} */ ...a) => lines.push(a.map(String).join(" ")),
      warn: (/** @type {unknown[]} */ ...a) => lines.push(a.map(String).join(" ")),
      error: (/** @type {unknown[]} */ ...a) => lines.push(a.map(String).join(" ")),
    };
    try {
      const browser = await connection;
      const context = browser.contexts()[0];
      const page = await pageOf(context, message.targetId);
      const fn = new AsyncFunction("page", "context", "state", "console", `"use strict";\n${message.code}`);
      let active = capture;
      const proxy = new Proxy(capture, { get: (_, k) => (/** @type {any} */ (active))[k] });
      const value = await vm.runInNewContext("fn(page, context, state, console)", { fn, page, context, state, console: proxy, setTimeout, clearTimeout, URL, Buffer });
      active = idleConsole;
      process.send?.({ id: message.id, ok: true, value: serializeValue(value), console: lines });
    } catch (error) {
      const e = /** @type {any} */ (error);
      process.send?.({ id: message.id, ok: false, error: `${e?.name ?? "Error"}: ${e?.message ?? e}`, console: lines });
    }
  });
}
