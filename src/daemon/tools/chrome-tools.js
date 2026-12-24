// @ts-check
// Native Chrome tools: storage (cookies), downloads (specs/tools/*.md).
import path from "node:path";
import { Daemon } from "../app.js";
import { Browsers } from "../browsers.js";
import { BctlError } from "../errors.js";
import { tab, target, urlMatcher } from "./common.js";
import { dispositionFileName, DOWNLOAD_MAX_BYTES, safeFileName, saveUniqueFile, withExtension } from "./save-utils.js";

// ---------- storage (cookies) ----------

/** @param {any} c */
function cookieUrl(c) {
  const host = String(c.domain ?? "").replace(/^\./, "");
  return `${c.secure ? "https" : "http"}://${host}${c.path ?? "/"}`;
}

/**
 * Resolves the browser link, optional URL, and optional cookieStoreId (for Incognito tabs).
 * When `tab` is omitted and `url` is given (or `action` is `get`/`clear` with no current tab),
 * operates without requiring an owned tab.
 * @param {any} p @param {{daemon: import("../app.js").Daemon, session: import("../sessions.js").Session}} ctx
 */
async function resolveCookieContext(p, { daemon, session }) {
  if (p.tab === undefined && (p.url !== undefined || (!session.current && (p.action === "get" || p.action === "clear")))) {
    const browser = session.current ? daemon.browserOf(session.current) : daemon.browsers.pick();
    return { link: Browsers.usable(browser), targetUrl: p.url, tabId: undefined, storeId: undefined };
  }
  const ref = await daemon.tab(session, p.tab);
  const link = daemon.linkOf(ref);
  const meta = await link.request("tabs.get", { tabId: ref.tabId });
  return { link, targetUrl: p.url ?? meta.url, tabId: ref.tabId, storeId: meta.cookieStoreId ?? (meta.incognito ? "1" : undefined) };
}

/** @type {Record<string, (p: any, c: {link: any, targetUrl?: string, tabId?: number, storeId?: string}) => Promise<any>>} */
const COOKIE_ACTIONS = {
  async get(p, { link, targetUrl, tabId, storeId }) {
    const query = {
      ...(tabId !== undefined && { tabId }),
      ...(targetUrl && { url: targetUrl }),
      ...(p.key && { name: p.key }),
      ...(storeId && { storeId }),
    };
    const { cookies: raw } = await link.request("cookies.getAll", query);
    const cookies = raw ?? [];
    return { lane: "dom", cookies, count: cookies.length };
  },
  async set(p, { link, targetUrl, tabId, storeId }) {
    if (!p.key) throw new BctlError("INVALID_PARAMS", "storage set requires key");
    if (!targetUrl) throw new BctlError("INVALID_PARAMS", "storage set requires url or a tab");
    const opts = typeof p.value === "object" && p.value !== null && !Array.isArray(p.value) ? p.value : { value: String(p.value ?? "") };
    const details = { ...(tabId !== undefined && { tabId }), ...(storeId && { storeId }), url: targetUrl, name: p.key, ...opts };
    if (details.value !== undefined) details.value = String(details.value);
    const { cookie } = await link.request("cookies.set", details);
    return { lane: "dom", cookie };
  },
  async delete(p, { link, targetUrl, tabId, storeId }) {
    if (!p.key) throw new BctlError("INVALID_PARAMS", "storage delete requires key");
    if (!targetUrl) throw new BctlError("INVALID_PARAMS", "storage delete requires url or a tab");
    const { removed } = await link.request("cookies.remove", {
      url: targetUrl,
      name: p.key,
      ...(tabId !== undefined && { tabId }),
      ...(storeId && { storeId }),
    });
    return { lane: "dom", removed };
  },
  async clear(_p, { link, targetUrl, tabId, storeId }) {
    const query = { ...(tabId !== undefined && { tabId }), ...(targetUrl && { url: targetUrl }), ...(storeId && { storeId }) };
    const { cookies: raw } = await link.request("cookies.getAll", query);
    let cleared = 0;
    for (const c of raw ?? []) {
      const res = await link.request("cookies.remove", {
        url: cookieUrl(c),
        name: c.name,
        ...(tabId !== undefined && { tabId }),
        ...((c.storeId ?? storeId) && { storeId: c.storeId ?? storeId }),
        ...(c.partitionKey && { partitionKey: c.partitionKey }),
      });
      if (res.removed) cleared++;
    }
    return { lane: "dom", cleared };
  },
};

/** @type {import("../registry.js").Tool} */
export const storage = {
  name: "storage",
  description: "Read, set, delete, or clear Chrome cookies (including HttpOnly, Incognito, and partitioned CHIPS) without the debugger.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["get", "set", "delete", "clear"], default: "get" },
      key: { type: "string", minLength: 1 },
      value: {},
      url: { type: "string", minLength: 1 },
      tab,
    },
  },
  async handler(p, ctx) {
    const cookieCtx = await resolveCookieContext(p, ctx);
    return COOKIE_ACTIONS[p.action](p, cookieCtx);
  },
};

// ---------- downloads ----------

const RECENT_DOWNLOAD_MS = 10_000;

/**
 * Waits for a download to reach `"complete"` or `"interrupted"`, ignoring historical completed
 * downloads from earlier in Chrome's download history so `wait` never resolves on stale files.
 * @param {any} p @param {{daemon: any, browser: any, link: any, matchesItem: (d: any) => boolean}} ctx
 */
async function waitForDownload(p, { daemon, browser, link, matchesItem }) {
  const startedAt = Date.now();
  const isFinished = (/** @type {any} */ d) => d && (d.state === "complete" || d.state === "interrupted");
  const fetchAll = async () => ((await link.request("downloads.list", {})).downloads ?? []).filter(matchesItem);

  const initial = await fetchAll();
  const hasInProgress = initial.some((/** @type {any} */ d) => d.state === "in_progress");
  const hasExplicitTarget = p.id !== undefined || p.filter !== undefined;
  /** @type {Set<number>} */
  const ignoredIds = new Set();
  for (const d of initial) {
    if (!isFinished(d)) continue;
    const stamp = Date.parse(d.endTime ?? d.startTime ?? "");
    const stale = Number.isFinite(stamp) ? startedAt - stamp > RECENT_DOWNLOAD_MS : !hasExplicitTarget;
    if (hasInProgress || !hasExplicitTarget || stale) ignoredIds.add(d.id);
  }

  const readyNow = initial.find((/** @type {any} */ d) => isFinished(d) && !ignoredIds.has(d.id));
  if (readyNow) return { lane: "dom", download: readyNow };

  const deadline = startedAt + p.timeout * 1000;
  /** @type {(() => void) | null} */
  let wake = null;
  const stop = daemon.onDownloadEvent(browser.instanceId, (/** @type {any} */ e) => {
    if (e.name !== "downloads.created" && e.name !== "downloads.changed") return;
    const fn = wake;
    wake = null;
    fn?.();
  });
  try {
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      await new Promise((resolve) => {
        const timer = setTimeout(() => {
          wake = null;
          resolve(undefined);
        }, Math.min(250, remaining));
        wake = () => {
          clearTimeout(timer);
          resolve(undefined);
        };
      });
      const current = await fetchAll();
      const hit = current.find((/** @type {any} */ d) => isFinished(d) && !ignoredIds.has(d.id));
      if (hit) return { lane: "dom", download: hit };
    }
  } finally {
    stop();
  }
  throw new BctlError("TIMEOUT", `download did not finish in ${p.timeout} s`, {
    hint: "No matching download finished within the timeout.",
  });
}

/**
 * Infers a safe default filename for `downloads({action: "fetch"})` from `Content-Disposition`,
 * an element's `download` attribute, or the URL path segment, adding a MIME extension when missing.
 * @param {{disposition?: string | null, downloadAttr?: string, url?: string, type?: string}} fetched
 */
function pickFetchedName(fetched) {
  let raw = dispositionFileName(fetched.disposition) || fetched.downloadAttr || "";
  if (!raw && fetched.url) {
    try {
      const seg = new URL(fetched.url).pathname.split("/").filter(Boolean).pop() ?? "";
      raw = decodeURIComponent(seg);
    } catch {
      raw = "";
    }
  }
  const safe = safeFileName(raw, "download");
  return withExtension(safe, fetched.type);
}

/** @type {Record<string, (p: any, ctx: any) => Promise<any>>} */
const DOWNLOAD_ACTIONS = {
  async list(p, { link, matchesItem }) {
    const { downloads: raw } = await link.request("downloads.list", p.id !== undefined ? { id: p.id } : {});
    const matched = (raw ?? []).filter(matchesItem);
    const limit = p.limit ?? 50;
    const items = limit > 0 ? matched.slice(0, limit) : matched;
    return { lane: "dom", downloads: items, total: matched.length };
  },
  wait: waitForDownload,
  async cancel(p, { link, matchesItem }) {
    let targetId = p.id;
    if (targetId === undefined) {
      const { downloads: raw } = await link.request("downloads.list", {});
      const active = (raw ?? []).find((/** @type {any} */ d) => d.state === "in_progress" && matchesItem(d));
      if (!active) throw new BctlError("INVALID_PARAMS", "downloads cancel requires id or a matching in-progress download");
      targetId = active.id;
    }
    await link.request("downloads.cancel", { id: targetId });
    return { lane: "dom", canceled: true, id: targetId };
  },
  async fetch(p, { daemon, session }) {
    if ((p.url === undefined) === (p.target === undefined)) {
      throw new BctlError("INVALID_PARAMS", "downloads fetch requires exactly one of url or target");
    }
    if (p.path && !path.isAbsolute(p.path)) throw new BctlError("INVALID_PARAMS", "path must be absolute");
    const ref = await daemon.tab(session, p.tab);
    const frameId = p.target ? Daemon.frameOf(p.target) : 0;
    const fetched = await daemon.dom(
      ref,
      "fetchResource",
      { ...(p.url !== undefined && { url: p.url }), ...(p.target !== undefined && { target: p.target }), maxBytes: DOWNLOAD_MAX_BYTES },
      { frameId, timeoutMs: Math.max(30_000, (p.timeout ?? 30) * 1000) },
    );
    const data = Buffer.from(fetched.base64 ?? "", "base64");
    if (data.length > DOWNLOAD_MAX_BYTES) {
      throw new BctlError("INVALID_PARAMS", `resource exceeds maximum size of ${DOWNLOAD_MAX_BYTES} bytes`);
    }
    const outDir = path.join(daemon.home, "out");
    const saved = saveUniqueFile(outDir, pickFetchedName(fetched), data, p.path);
    const mimeType = String(fetched.type ?? "").split(";")[0].trim();
    return { lane: "dom", path: saved, bytes: data.length, mimeType, url: fetched.url };
  },
};

/** @type {import("../registry.js").Tool} */
export const downloads = {
  name: "downloads",
  description: "List, wait for, cancel Chrome downloads, or fetch a URL/target in the page context without the debugger.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "wait", "cancel", "fetch"], default: "list" },
      id: { type: "integer", minimum: 0 },
      filter: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 0, default: 50, description: "Max items for list (0 = unlimited)." },
      timeout: { type: "number", minimum: 1, maximum: 300, default: 30 },
      url: { type: "string", minLength: 1, description: "For fetch: absolute or relative URL to fetch in page." },
      target,
      path: { type: "string", minLength: 1, description: "For fetch: absolute destination file path." },
      tab,
      browser: { type: "string", minLength: 1 },
    },
  },
  async handler(p, { daemon, session }) {
    if (p.action === "fetch") return DOWNLOAD_ACTIONS.fetch(p, { daemon, session });
    const match = p.filter ? urlMatcher(p.filter, "filter") : () => true;
    const browser = p.browser ? daemon.browsers.pick(p.browser) : session.current ? daemon.browserOf(session.current) : daemon.browsers.pick();
    const link = Browsers.usable(browser);
    const matchesItem = (/** @type {any} */ d) =>
      (p.id === undefined || d.id === p.id) &&
      (match(String(d.filename ?? "")) || match(String(d.url ?? "")) || (d.finalUrl ? match(String(d.finalUrl)) : false));
    return DOWNLOAD_ACTIONS[p.action](p, { daemon, browser, link, matchesItem });
  },
};
