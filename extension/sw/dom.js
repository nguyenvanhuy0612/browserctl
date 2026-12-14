// @ts-check
// DOM lane plumbing in the service worker: injects the runtime into frames and calls its
// operations; runs evaluate through chrome.userScripts; captures the visible tab. Nothing here
// touches chrome.debugger (specs/dom-lane.md).
import { guarded, note } from "./diag.js";

const RUNTIME_FILES = ["generated/pw-injected.js", "runtime/runtime.js"];
const CAPTURE_SPACING_MS = 550;
const REF_HIGH_KEY = "bctl.refHigh";
const CHUNK_SIZE = 16 * 1024 * 1024;

/**
 * Each tab's highest ref number, so a new document numbers its refs after the last one's
 * (specs/targets.md). Kept in session storage: a service-worker restart must not reset it.
 * @type {Promise<Record<string, number>> | null}
 */
let refHighs = null;

/** @returns {Promise<Record<string, number>>} */
function loadRefHighs() {
  refHighs ??= chrome.storage.session.get(REF_HIGH_KEY).then(
    (stored) => /** @type {Record<string, number>} */ (stored[REF_HIGH_KEY] ?? {}),
    (error) => {
      note("dom.loadRefHighs", error);
      return {};
    },
  );
  return refHighs;
}

/** @param {number} tabId @param {number | undefined} high */
async function recordRefHigh(tabId, high) {
  const highs = await loadRefHighs();
  if (typeof high !== "number" || high <= (highs[tabId] ?? 0)) return;
  highs[tabId] = high;
  await chrome.storage.session.set({ [REF_HIGH_KEY]: highs }).catch((error) => note("dom.saveRefHighs", error));
}

/** Forgets the numbering of closed tabs. */
export function listen() {
  chrome.tabs.onRemoved.addListener(
    guarded("dom.tabRemoved", async (tabId) => {
      const highs = await loadRefHighs();
      if (!(tabId in highs)) return;
      delete highs[tabId];
      await chrome.storage.session.set({ [REF_HIGH_KEY]: highs });
    }),
  );
}

/** @param {unknown} error */
function scriptingError(error) {
  const message = String(/** @type {any} */ (error)?.message ?? error);
  let code = "SCRIPTING_ERROR";
  if (/no tab with/i.test(message)) code = "TAB_CLOSED";
  else if (/no frame with/i.test(message)) code = "FRAME_GONE";
  else if (/frame with id \d+ was removed/i.test(message)) code = "DOCUMENT_REPLACED";
  else if (/cannot access|cannot be scripted|chrome:\/\/|error page|extensions gallery|devtools:/i.test(message)) code = "PAGE_UNSCRIPTABLE";
  return Object.assign(new Error(message), { code });
}

/** @param {number} tabId @param {number} frameId */
async function initFrame(tabId, frameId) {
  const target = { tabId, frameIds: [frameId] };
  const refBase = (await loadRefHighs())[tabId] ?? 0;
  await chrome.scripting.executeScript({ target, world: "ISOLATED", files: RUNTIME_FILES });
  await chrome.scripting.executeScript({
    target,
    world: "ISOLATED",
    func: (id, base) => /** @type {any} */ (globalThis).__bctlRuntime.init(id, base),
    args: [frameId, refBase],
  });
}

/**
 * Runs an operation; records the tab's ref counter that each answer carries and strips it.
 * @param {number} tabId
 * @param {{frameIds?: number[], allFrames?: boolean}} where
 * @param {string} op
 * @param {unknown[]} args
 */
async function run(tabId, where, op, args) {
  const target = where.allFrames ? { tabId, allFrames: true } : { tabId, frameIds: where.frameIds ?? [0] };
  const results = await chrome.scripting.executeScript({
    target,
    world: "ISOLATED",
    func: (name, params) => {
      const runtime = /** @type {any} */ (globalThis).__bctlRuntime;
      if (!runtime || !runtime.ready) return { ok: false, code: "RUNTIME_MISSING" };
      return runtime.call(name, params);
    },
    args: [op, args],
  });
  const answers = results.map((r) => ({ frameId: r.frameId, result: /** @type {any} */ (r.result) }));
  await recordRefHigh(tabId, Math.max(0, ...answers.map((a) => a.result?.refHigh ?? 0)));
  for (const answer of answers) delete answer.result?.refHigh;
  return answers;
}

/**
 * Runs a runtime operation in one frame (default the main frame) or in every frame. Frames
 * without the runtime get it injected and the call is repeated there.
 * @param {{tabId: number, frameId?: number, allFrames?: boolean, op: string, args?: unknown[]}} params
 */
export async function call({ tabId, frameId, allFrames, op, args = [] }) {
  try {
    const where = allFrames ? { allFrames: true } : { frameIds: [frameId ?? 0] };
    let results = await run(tabId, where, op, args);
    const missing = results.filter((r) => r.result?.code === "RUNTIME_MISSING").map((r) => r.frameId);
    if (missing.length) {
      for (const id of missing) {
        try {
          await initFrame(tabId, id);
        } catch (error) {
          if (!allFrames) throw error;
          note("dom.initFrame", error);
        }
      }
      const again = await run(tabId, { frameIds: missing }, op, args);
      results = results.filter((r) => !missing.includes(r.frameId)).concat(again);
    }
    if (allFrames) return { frames: results.filter((r) => r.result?.code !== "RUNTIME_MISSING") };
    return results[0]?.result ?? { ok: false, code: "RUNTIME_MISSING" };
  } catch (error) {
    throw scriptingError(error);
  }
}

/** @param {{tabId: number}} params */
export async function frames({ tabId }) {
  const list = (await chrome.webNavigation.getAllFrames({ tabId })) ?? [];
  return { frames: list.map((f) => ({ frameId: f.frameId, parentFrameId: f.parentFrameId, url: f.url, errorOccurred: f.errorOccurred })) };
}

export function userScriptsAvailable() {
  try {
    return typeof chrome.userScripts?.execute === "function";
  } catch {
    return false;
  }
}

/**
 * Runs a code string in the page's `"MAIN"` world via `chrome.userScripts.execute`
 * (bypasses page CSP, never throws into the extension Errors page).
 * @param {number} tabId @param {number} frameId @param {string} code
 * @returns {Promise<{ok: true, value: any} | {ok: false, code: string, message: string}>}
 */
async function execInMain(tabId, frameId, code) {
  if (!userScriptsAvailable()) {
    throw Object.assign(new Error("chrome.userScripts is unavailable: turn on 'Allow User Scripts' in the extension's details"), {
      code: "USER_SCRIPTS_OFF",
    });
  }
  const [result] = await /** @type {any} */ (chrome.userScripts).execute({
    target: { tabId, frameIds: [frameId] },
    world: "MAIN",
    injectImmediately: true,
    js: [{ code }],
  });
  if (result?.error) return { ok: false, code: "EVAL_ERROR", message: String(result.error) };
  return { ok: true, value: result?.result };
}

/** @param {{tabId: number, frameId?: number, code: string}} params */
export async function evaluate({ tabId, frameId = 0, code }) {
  try {
    const answer = await execInMain(tabId, frameId, code);
    if (!answer.ok) return { ok: false, code: answer.code, message: answer.message };
    const raw = answer.value;
    if (raw && typeof raw === "object" && raw.__bctlChunked === true && typeof raw.id === "string" && typeof raw.length === "number") {
      /** @type {string[]} */
      const parts = [];
      try {
        for (let offset = 0; offset < raw.length; offset += CHUNK_SIZE) {
          const readCode = `((id, s, e) => (globalThis.__bctlChunks && globalThis.__bctlChunks[id] || "").slice(s, e))(${JSON.stringify(raw.id)}, ${offset}, ${offset + CHUNK_SIZE})`;
          const slice = await execInMain(tabId, frameId, readCode);
          if (!slice.ok) return { ok: false, code: slice.code, message: slice.message };
          parts.push(String(slice.value ?? ""));
        }
      } finally {
        const cleanCode = `((id) => { if (globalThis.__bctlChunks) delete globalThis.__bctlChunks[id]; })(${JSON.stringify(raw.id)})`;
        await execInMain(tabId, frameId, cleanCode).catch(() => {});
      }
      return { ok: true, value: JSON.parse(parts.join("")) };
    }
    return { ok: true, value: answer.value };
  } catch (error) {
    if (/** @type {any} */ (error)?.code === "USER_SCRIPTS_OFF") throw error;
    throw scriptingError(error);
  }
}

let lastCapture = 0;

/** @param {Blob} blob */
async function toBase64(blob) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

/**
 * Screenshot of a window's visible tab, optionally cropped (CSS pixels times devicePixelRatio).
 * @param {{windowId: number, format?: "png" | "jpeg", quality?: number, crop?: {x: number, y: number, width: number, height: number, scale: number}}} params
 */
export async function capture({ windowId, format = "jpeg", quality = 80, crop }) {
  // Reserve the next slot before waiting, so calls that arrive together are spaced too.
  const slot = Math.max(Date.now(), lastCapture + CAPTURE_SPACING_MS);
  lastCapture = slot;
  if (slot > Date.now()) await new Promise((r) => setTimeout(r, slot - Date.now()));
  const dataUrl = await chrome.tabs.captureVisibleTab(windowId, { format, quality });
  const image = await createImageBitmap(await (await fetch(dataUrl)).blob());
  const box = crop
    ? {
        x: Math.max(0, Math.round(crop.x * crop.scale)),
        y: Math.max(0, Math.round(crop.y * crop.scale)),
        width: Math.round(crop.width * crop.scale),
        height: Math.round(crop.height * crop.scale),
      }
    : { x: 0, y: 0, width: image.width, height: image.height };
  box.width = Math.max(1, Math.min(box.width, image.width - box.x));
  box.height = Math.max(1, Math.min(box.height, image.height - box.y));
  const canvas = new OffscreenCanvas(box.width, box.height);
  const context = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext("2d"));
  context.drawImage(image, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
  const blob = await canvas.convertToBlob({ type: format === "png" ? "image/png" : "image/jpeg", quality: quality / 100 });
  return { base64: await toBase64(blob), width: box.width, height: box.height, format };
}
