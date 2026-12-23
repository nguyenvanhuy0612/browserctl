// @ts-check
// click, hover, type, fill_form, press_key, scroll, file_upload, handle_dialog
// (specs/tools/*.md). `lane` defaults to `"auto"` (DOM first, CDP fallback); `"dom"` forces DOM
// without the debugger; `"cdp"` forces real input through the debugger.
import fs from "node:fs";
import path from "node:path";
import { Daemon } from "../app.js";
import { BctlError, toBctlError } from "../errors.js";
import { charsOf, parseChord } from "../keys.js";
import { afterWait } from "./read-tools.js";
import { by, cdp, checkWait, lane, noEffectHint, scrollMode, shouldFallbackToCdp, tab, target, timeout, waitCondition } from "./common.js";

/** @typedef {import("../sessions.js").TabRef} TabRef */

/** A wait hint wins over a no-effect hint: the wait says more. @param {string | null} hint @param {{hint: string | null}} w */
const hintOf = (hint, w) => w.hint ?? hint;

/** @type {import("../registry.js").Tool} */
export const click = {
  name: "click",
  description:
    'Click an element (target: ref or locator). Works in background tabs. lane: "cdp" sends real mouse input for sites that ignore synthetic clicks or open window.open popups. Returns the element hit and what changed (url, new tabs, dialogs, DOM).',
  inputSchema: {
    type: "object",
    properties: {
      target,
      button: { type: "string", enum: ["left", "middle", "right"], default: "left" },
      doubleClick: { type: "boolean", default: false },
      modifiers: { type: "array", items: { type: "string", enum: ["Alt", "Control", "Meta", "Shift"] }, uniqueItems: true, default: [] },
      timeout,
      scroll: scrollMode,
      wait: waitCondition,
      lane,
      tab,
    },
    required: ["target"],
  },
  async handler(p, { daemon, session }) {
    checkWait(p.wait);
    const ref = await daemon.tab(session, p.tab);
    const frameId = Daemon.frameOf(p.target);
    const runCdp = async () => {
      const { result, outcome, netBaseline } = await daemon.act(ref, () => cdp(daemon).click(ref, p));
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { lane: "cdp", resolved: { by: by(p.target), ...result.resolved }, outcome, waited: w.waited, hint: hintOf(null, w) };
    };
    if (p.lane === "cdp") return runCdp();
    try {
      const { result, outcome, netBaseline } = await daemon.act(ref, () =>
        daemon.retrying(
          (attempt) => daemon.dom(ref, "click", { target: p.target, button: p.button, doubleClick: p.doubleClick, modifiers: p.modifiers, scroll: p.scroll, attempt }, { frameId }),
          p.timeout * 1000,
        ),
      );
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { lane: "dom", resolved: { by: by(p.target), ...result.resolved }, outcome, waited: w.waited, hint: hintOf(w.waited?.ok ? null : noEffectHint(outcome, "click"), w) };
    } catch (error) {
      if (shouldFallbackToCdp(daemon, p.lane, toBctlError(error))) return runCdp();
      throw error;
    }
  },
};

/** @type {import("../registry.js").Tool} */
export const hover = {
  name: "hover",
  description:
    'Hover over an element to open its menu or tooltip. Menus that open only through CSS :hover need lane: "cdp" (real pointer; shows Chrome\'s debugging bar).',
  inputSchema: { type: "object", properties: { target, timeout, scroll: scrollMode, wait: waitCondition, lane, tab }, required: ["target"] },
  async handler(p, { daemon, session }) {
    checkWait(p.wait);
    const ref = await daemon.tab(session, p.tab);
    const runCdp = async () => {
      const { result, outcome, netBaseline } = await daemon.act(ref, () => cdp(daemon).hover(ref, p));
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { lane: "cdp", resolved: { by: by(p.target), ...result.resolved }, outcome, waited: w.waited, hint: hintOf(null, w) };
    };
    if (p.lane === "cdp") return runCdp();
    try {
      const { result, outcome, netBaseline } = await daemon.act(ref, () =>
        daemon.retrying((attempt) => daemon.dom(ref, "hover", { target: p.target, scroll: p.scroll, attempt }, { frameId: Daemon.frameOf(p.target) }), p.timeout * 1000),
      );
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      const hint = !w.waited?.ok && noEffectHint(outcome, "hover") ? 'Nothing opened. Menus shown by CSS :hover need lane: "cdp".' : null;
      return { lane: "dom", resolved: { by: by(p.target), ...result.resolved }, outcome, waited: w.waited, hint: hintOf(hint, w) };
    } catch (error) {
      if (shouldFallbackToCdp(daemon, p.lane, toBctlError(error))) return runCdp();
      throw error;
    }
  },
};

/**
 * The value of a field just typed into: contenteditable fields are read a second time, on the same
 * element, because editors such as Lexical render a microtask later (specs/tools/type.md, step 6).
 * @param {Daemon} daemon @param {TabRef} ref @param {{value: string, readBack?: string | null}} r @param {number} frameId
 */
async function typedValue(daemon, ref, r, frameId) {
  if (!r.readBack) return r.value;
  try {
    return (await daemon.dom(ref, "readBack", { token: r.readBack }, { frameId })).value;
  } catch (error) {
    // the editor replaced the field meanwhile: keep the first read
    if (toBctlError(error).code === "REF_NOT_FOUND") return r.value;
    throw error;
  }
}

/**
 * Presses one key on the requested lane (`useCdp`).
 * @param {Daemon} daemon
 * @param {TabRef} ref
 * @param {{key: string, target?: string, useCdp?: boolean, timeout?: number}} p
 */
async function pressKey(daemon, ref, p) {
  const { modifierKeys, key, chord } = parseChord(p.key);
  if (p.useCdp) return cdp(daemon).press(ref, { key: chord, target: p.target, timeout: p.timeout });
  return daemon.retrying(() => daemon.dom(ref, "press", { target: p.target, key, modifierKeys }, { frameId: Daemon.frameOf(p.target) }), (p.timeout ?? 5) * 1000);
}

/** @type {import("../registry.js").Tool} */
export const type = {
  name: "type",
  description:
    "Replace the text of an input, textarea or rich-text field. target: a ref or selector. submit: true presses Enter after. slowly: true types key by key for autocomplete fields. Returns the field's value afterwards.",
  inputSchema: {
    type: "object",
    properties: {
      target,
      text: { type: "string" },
      submit: { type: "boolean", default: false },
      slowly: { type: "boolean", default: false },
      timeout,
      scroll: scrollMode,
      wait: waitCondition,
      lane,
      tab,
    },
    required: ["target", "text"],
  },
  async handler(p, { daemon, session }) {
    checkWait(p.wait);
    const ref = await daemon.tab(session, p.tab);
    const frameId = Daemon.frameOf(p.target);
    const ms = p.timeout * 1000;
    /** @param {boolean} useCdp */
    const execute = async (useCdp) => {
      const { result, outcome, netBaseline } = await daemon.act(ref, async () => {
        let r;
        if (useCdp) r = await cdp(daemon).type(ref, p);
        else if (p.slowly) {
          await daemon.retrying((attempt) => daemon.dom(ref, "fill", { target: p.target, value: "", scroll: p.scroll, attempt }, { frameId }), ms);
          const chars = charsOf(p.text.replace(/\r\n?/g, "\n"));
          const budgetMs = 5_000 + 25 * chars.length;
          r = await daemon.dom(ref, "typeChars", { target: p.target, chars, deadline: Date.now() + budgetMs }, { frameId, timeoutMs: budgetMs + 5_000 });
        } else r = await daemon.retrying((attempt) => daemon.dom(ref, "fill", { target: p.target, value: p.text.replace(/\r\n?/g, "\n"), scroll: p.scroll, attempt }, { frameId }), ms);
        if (!useCdp) r = { ...r, value: await typedValue(daemon, ref, r, frameId) };
        if (p.submit) await pressKey(daemon, ref, { key: "Enter", target: p.target, useCdp, timeout: p.timeout });
        return r;
      });
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { lane: useCdp ? "cdp" : "dom", resolved: { by: by(p.target), ...result.resolved }, value: result.value, outcome, waited: w.waited, hint: w.hint };
    };
    if (p.lane === "cdp") return execute(true);
    try {
      return await execute(false);
    } catch (error) {
      if (shouldFallbackToCdp(daemon, p.lane, toBctlError(error))) return execute(true);
      throw error;
    }
  },
};

/** @type {import("../registry.js").Tool} */
export const fill_form = {
  name: "fill_form",
  description:
    "Set several form controls at once: fields: [{target, value}]. value is a string for text fields and selects (option value or label), true/false for checkboxes, radios and switches, a list for multi-selects. Stops at the first field that fails and says which.",
  inputSchema: {
    type: "object",
    properties: {
      fields: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            target,
            value: { anyOf: [{ type: "string" }, { type: "boolean" }, { type: "array", items: { type: "string" } }] },
          },
          required: ["target", "value"],
          additionalProperties: false,
        },
      },
      timeout,
      scroll: scrollMode,
      wait: waitCondition,
      lane,
      tab,
    },
    required: ["fields"],
  },
  async handler(p, { daemon, session }) {
    checkWait(p.wait);
    const ref = await daemon.tab(session, p.tab);
    const ms = p.timeout * 1000;
    const opts = { timeout: p.timeout, scroll: p.scroll };
    const useCdp = p.lane === "cdp";
    /** @type {any[]} */
    const done = [];
    /** @type {{index: number, error: object} | null} */
    let failed = null;
    const { outcome, netBaseline } = await daemon.act(ref, async () => {
      for (const [index, field] of p.fields.entries()) {
        const frameId = Daemon.frameOf(field.target);
        try {
          const { kind, multiple, nativeRadio, checked, viaControl } = await daemon.retrying(() => daemon.dom(ref, "kind", { target: field.target }, { frameId }), ms);
          const value = field.value;
          let r;
          if (kind === "checkable") {
            if (typeof value !== "boolean") throw new BctlError("INVALID_PARAMS", `field ${index}: ${field.target} is a checkbox, radio or switch; value must be true or false`);
            if (nativeRadio && checked && !value) throw new BctlError("INVALID_PARAMS", `field ${index}: ${field.target} is a radio button; it is unchecked by checking another one`);
            r = useCdp
              ? await cdp(daemon).check(ref, field.target, value, { ...opts, control: viaControl })
              : await daemon.retrying((attempt) => daemon.dom(ref, "check", { target: field.target, checked: value, scroll: p.scroll, attempt }, { frameId }), ms);
          } else if (kind === "select") {
            if (typeof value === "boolean" || (Array.isArray(value) && !multiple)) {
              throw new BctlError("INVALID_PARAMS", `field ${index}: ${field.target} is a ${multiple ? "multiple " : ""}select; value must be ${multiple ? "a string or a list" : "a string"}`);
            }
            const values = Array.isArray(value) ? value : [value];
            r = useCdp
              ? await cdp(daemon).select(ref, field.target, values, opts)
              : await daemon.retrying((attempt) => daemon.dom(ref, "select", { target: field.target, values, scroll: p.scroll, attempt }, { frameId }), ms);
          } else {
            if (typeof value === "boolean") throw new BctlError("INVALID_PARAMS", `field ${index}: ${field.target} is not a checkbox, radio or switch; true or false needs one`);
            if (typeof value !== "string") throw new BctlError("INVALID_PARAMS", `field ${index}: ${field.target} takes text; value must be a string`);
            if (useCdp) r = await cdp(daemon).type(ref, { target: field.target, text: value, ...opts });
            else {
              r = await daemon.retrying((attempt) => daemon.dom(ref, "fill", { target: field.target, value, scroll: p.scroll, attempt }, { frameId }), ms);
              r = { ...r, value: await typedValue(daemon, ref, r, frameId) };
            }
          }
          done.push({ target: field.target, ref: r.resolved?.ref ?? null, kind, value: r.value });
        } catch (error) {
          failed = { index, error: toBctlError(error).toJSON() };
          break;
        }
      }
    });
    const w = failed ? { waited: null, hint: null } : await afterWait(daemon, ref, p.wait, { netBaseline });
    return { lane: useCdp ? "cdp" : "dom", fields: done, failed, outcome, waited: w.waited, hint: w.hint };
  },
};

/** @type {import("../registry.js").Tool} */
export const press_key = {
  name: "press_key",
  description:
    'Press a key or chord (Enter, Escape, Tab, ArrowDown, Control+A) on target or on the focused element. Enter submits forms, Tab moves focus. lane: "cdp" for keys a site handles only from real keyboards.',
  inputSchema: {
    type: "object",
    properties: {
      key: { type: "string", minLength: 1 },
      target: { ...target, description: "Optional: element to press on; default the focused one." },
      timeout,
      wait: waitCondition,
      lane,
      tab,
    },
    required: ["key"],
  },
  async handler(p, { daemon, session }) {
    parseChord(p.key);
    checkWait(p.wait);
    const ref = await daemon.tab(session, p.tab);
    /** @param {boolean} useCdp */
    const execute = async (useCdp) => {
      const { result, outcome, netBaseline } = await daemon.act(ref, () => pressKey(daemon, ref, { ...p, useCdp }));
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { lane: useCdp ? "cdp" : "dom", focused: result.focused ?? null, defaultAction: result.defaultAction ?? null, outcome, waited: w.waited, hint: w.hint };
    };
    if (p.lane === "cdp") return execute(true);
    try {
      return await execute(false);
    } catch (error) {
      if (shouldFallbackToCdp(daemon, p.lane, toBctlError(error))) return execute(true);
      throw error;
    }
  },
};

/** @type {import("../registry.js").Tool} */
export const scroll = {
  name: "scroll",
  description:
    'Scroll the page or a container (target), by direction and amount, or to: top | bottom; or bring target into view. Reports whether the end was reached and whether more content loaded. lane: "cdp" uses real wheel input, needed for lazy loading in background tabs.',
  inputSchema: {
    type: "object",
    properties: {
      direction: { type: "string", enum: ["up", "down", "left", "right"] },
      amount: { type: "number", minimum: 1, maximum: 100000 },
      to: { type: "string", enum: ["top", "bottom"] },
      target: { ...target, description: "A scrollable container, or an element to bring into view." },
      timeout,
      wait: waitCondition,
      lane,
      tab,
    },
  },
  async handler(p, { daemon, session }) {
    if (p.to && (p.direction || p.amount !== undefined)) throw new BctlError("INVALID_PARAMS", "to cannot be combined with direction or amount");
    checkWait(p.wait);
    const ref = await daemon.tab(session, p.tab);
    const frameId = Daemon.frameOf(p.target);
    const runCdp = async () => {
      const { result, outcome, netBaseline } = await daemon.act(ref, () => cdp(daemon).wheel(ref, p));
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { lane: "cdp", ...result, outcome, waited: w.waited, hint: w.hint };
    };
    if (p.lane === "cdp") return runCdp();
    try {
      const scrollArgs = { target: p.target, direction: p.direction, amount: p.amount, to: p.to };
      const { result, outcome, netBaseline } = await daemon.act(ref, () =>
        p.target ? daemon.retrying(() => daemon.dom(ref, "scroll", scrollArgs, { frameId }), p.timeout * 1000) : daemon.dom(ref, "scroll", scrollArgs, { frameId }),
      );
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      if (result.intoView) return { lane: "dom", before: null, after: null, atEnd: false, contentGrew: false, intoView: result.intoView, outcome, waited: w.waited, hint: w.hint };
      const metrics = await daemon.dom(ref, "scrollMetrics", { target: p.target }, { frameId });
      const contentGrew = metrics.scrollHeight > result.scrollHeight;
      const info = await daemon.dom(ref, "info");
      const hint =
        info.visibility === "hidden" && result.atEnd && !contentGrew
          ? 'Background tabs do not render, so content that loads on scroll does not load here. Retry with lane: "cdp".'
          : null;
      return { lane: "dom", before: result.before, after: result.after, atEnd: result.atEnd && !contentGrew, contentGrew, outcome, waited: w.waited, hint: hintOf(hint, w) };
    } catch (error) {
      if (shouldFallbackToCdp(daemon, p.lane, toBctlError(error))) return runCdp();
      throw error;
    }
  },
};

const MIME = /** @type {Record<string, string>} */ ({
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
  ".pdf": "application/pdf", ".txt": "text/plain", ".csv": "text/csv", ".json": "application/json", ".html": "text/html",
  ".zip": "application/zip", ".doc": "application/msword", ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xls": "application/vnd.ms-excel", ".xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", ".mp4": "video/mp4", ".mp3": "audio/mpeg",
});
const DOM_LANE_UPLOAD_LIMIT = 25 * 1024 * 1024;

/** @type {import("../registry.js").Tool} */
export const file_upload = {
  name: "file_upload",
  description: "Attach local files (absolute paths) to a file input or to the upload button that opens a file chooser. paths: [] clears it. Returns the files as the page sees them.",
  inputSchema: {
    type: "object",
    properties: { target, paths: { type: "array", items: { type: "string", minLength: 1 } }, timeout, wait: waitCondition, lane, tab },
    required: ["target", "paths"],
  },
  async handler(p, { daemon, session }) {
    checkWait(p.wait);
    const files = [];
    let total = 0;
    for (const file of p.paths) {
      if (!path.isAbsolute(file)) throw new BctlError("FILE_NOT_FOUND", `${file} is not an absolute path`);
      let stat;
      try {
        stat = fs.statSync(file);
      } catch {
        throw new BctlError("FILE_NOT_FOUND", `${file} does not exist`);
      }
      if (!stat.isFile()) throw new BctlError("FILE_NOT_FOUND", `${file} is not a file`);
      total += stat.size;
      files.push({ file, stat });
    }
    const ref = await daemon.tab(session, p.tab);
    const frameId = Daemon.frameOf(p.target);
    const runCdp = async () => {
      const { result, outcome, netBaseline } = await daemon.act(ref, () => cdp(daemon).upload(ref, p.target, p.paths, { timeout: p.timeout }));
      const w = await afterWait(daemon, ref, p.wait, { netBaseline });
      return { lane: "cdp", files: result.files, outcome, waited: w.waited, hint: w.hint };
    };
    if (p.lane === "cdp") return runCdp();
    const probe = await daemon.retrying(() => daemon.dom(ref, "findFileInput", { target: p.target }, { frameId }), p.timeout * 1000);
    if (!probe.found || total > DOM_LANE_UPLOAD_LIMIT) {
      if (p.lane === "dom") {
        throw new BctlError(
          probe.found ? "INVALID_PARAMS" : "TARGET_NOT_EDITABLE",
          probe.found ? "files over 25 MB require the CDP lane" : "target is not a file input (custom file choosers require the CDP lane)",
          { hint: 'Use lane: "auto" or lane: "cdp".' },
        );
      }
      return runCdp();
    }
    const payloads = files.map(({ file, stat }) => ({
      name: path.basename(file),
      mimeType: MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream",
      buffer: fs.readFileSync(file).toString("base64"),
      lastModifiedMs: stat.mtimeMs,
    }));
    const { result, outcome, netBaseline } = await daemon.act(ref, () => daemon.dom(ref, "setFiles", { target: p.target, files: payloads }, { frameId, timeoutMs: 60_000 }));
    const w = await afterWait(daemon, ref, p.wait, { netBaseline });
    return { lane: "dom", files: result.files, outcome, waited: w.waited, hint: w.hint };
  },
};

/** @type {import("../registry.js").Tool} */
export const handle_dialog = {
  name: "handle_dialog",
  description:
    "Set how dialogs in your tab are answered: accept: true/false, promptText, scope: next | always. By default alert is accepted and confirm/prompt are dismissed; actions report each dialog and the answer given. To accept a dismissed confirm, call this and repeat the action.",
  inputSchema: {
    type: "object",
    properties: {
      accept: { type: "boolean" },
      promptText: { type: "string" },
      scope: { type: "string", enum: ["next", "always"], default: "next" },
      tab,
    },
    required: ["accept"],
  },
  async handler(p, { daemon, session }) {
    const ref = await daemon.tab(session, p.tab);
    const owner = daemon.sessions.ownerOf(ref.instanceId, ref.tabId);
    const answer = p.accept ? "accept" : "dismiss";
    const policy = { alert: "accept", confirm: answer, prompt: answer, ...(p.promptText !== undefined && { promptText: p.promptText }), scope: p.scope };
    if (owner) {
      owner.dialogPolicy = policy;
      daemon.sessions.persist();
    }
    await daemon.armDialogs(ref, policy).catch(() => {});
    return { policy };
  },
};

/** @type {import("../registry.js").Tool} */
export const drag = {
  name: "drag",
  description: "Drag source element onto target element with real mouse input (CDP lane). Supports pointer and HTML5 drag-and-drop.",
  inputSchema: {
    type: "object",
    properties: {
      source: { type: "string", minLength: 1, description: "Ref or locator of the element to drag." },
      target,
      timeout,
      wait: waitCondition,
      tab,
    },
    required: ["source", "target"],
  },
  async handler(p, { daemon, session }) {
    checkWait(p.wait);
    const ref = await daemon.tab(session, p.tab);
    const { result, outcome, netBaseline } = await daemon.act(ref, () => cdp(daemon).drag(ref, p));
    const w = await afterWait(daemon, ref, p.wait, { netBaseline });
    return {
      lane: "cdp",
      source: { by: by(p.source), ...result.source },
      target: { by: by(p.target), ...result.target },
      outcome,
      waited: w.waited,
      hint: w.hint,
    };
  },
};
