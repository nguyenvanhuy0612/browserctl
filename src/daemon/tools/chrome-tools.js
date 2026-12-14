// @ts-check
// Native Chrome tools: console, storage (cookies), downloads (specs/tools/*.md).
import { Browsers } from "../browsers.js";
import { BctlError, toBctlError } from "../errors.js";
import { tabKey } from "../sessions.js";
import { cdp, lane, shouldFallbackToCdp, tab, urlMatcher } from "./common.js";

const CONSOLE_LEVELS = ["error", "warn", "info", "log", "debug", "exception", "csp"];

// ---------- console ----------

/**
 * Collects DOM-lane console entries across all frames of `ref`.
 * @param {import("../app.js").Daemon} daemon @param {import("../sessions.js").TabRef} ref
 */
async function readDomConsole(daemon, ref) {
  const frames = await daemon.domAll(ref, "consoleLog", { since: 0 });
  /** @type {any[]} */
  const out = [];
  for (const f of frames) {
    if (!f?.result?.ok || !Array.isArray(f.result.messages)) continue;
    for (const m of f.result.messages) out.push({ ...m, __frameId: f.frameId ?? 0 });
  }
  return out;
}

/**
 * Merges DOM-lane console entries with CDP Runtime/Log entries (deduplicating identical
 * `(level, text)` pairs recorded within 500 ms) and assigns a stable monotonic `seq` per tab.
 * Uses `docId` from `console-shim.js` so `seq` keys never collide across navigations.
 * @param {import("../app.js").Daemon} daemon @param {string} key
 * @param {any[]} domMessages @param {any[]} cdpMessages
 */
function mergeConsole(daemon, key, domMessages, cdpMessages) {
  const merged = [...domMessages];
  for (const c of cdpMessages) {
    const dup = domMessages.some((d) => d.level === c.level && d.text === c.text && Math.abs((d.at ?? 0) - (c.at ?? 0)) <= 500);
    if (!dup) merged.push(c);
  }
  merged.sort((a, b) => (a.at ?? 0) - (b.at ?? 0) || (a.seq ?? 0) - (b.seq ?? 0));
  let bucket = daemon.consoleSeq.get(key);
  if (!bucket) daemon.consoleSeq.set(key, (bucket = { next: 0, map: new Map() }));
  const activeKeys = new Set();
  const assigned = merged.map((m) => {
    const { __frameId, docId, ...rest } = m;
    const entryKey = `${m.source ?? "console"}:${__frameId ?? m.frameId ?? 0}:${docId ?? ""}:${m.seq ?? 0}`;
    activeKeys.add(entryKey);
    let seq = bucket.map.get(entryKey);
    if (seq === undefined) {
      seq = ++bucket.next;
      bucket.map.set(entryKey, seq);
    }
    return { ...rest, seq };
  });
  if (bucket.map.size > 2000) {
    for (const k of [...bucket.map.keys()]) if (!activeKeys.has(k)) bucket.map.delete(k);
  }
  assigned.sort((a, b) => a.seq - b.seq);
  return assigned;
}

/** @type {import("../registry.js").Tool} */
export const consoleTool = {
  name: "console",
  description:
    'Read or clear console logs, exceptions, resource load errors, and CSP violations from a tab. Default lane "auto" runs without the debugger (merging CDP Log/Runtime if attached) and falls back to CDP on unscriptable pages.',
  inputSchema: {
    type: "object",
    properties: {
      levels: { type: "array", items: { type: "string", enum: CONSOLE_LEVELS } },
      filter: { type: "string", minLength: 1 },
      clear: { type: "boolean", default: false },
      lane,
      tab,
    },
  },
  async handler(p, { daemon, session }) {
    const match = p.filter ? urlMatcher(p.filter, "filter") : () => true;
    const ref = await daemon.tab(session, p.tab);
    const key = tabKey(ref.instanceId, ref.tabId);
    if (p.lane === "cdp") await cdp(daemon).ensureConsole?.(ref);
    let useCdp = p.lane === "cdp" || (p.lane !== "dom" && Boolean(daemon.cdp?.isAttached?.(ref)));

    if (p.clear) {
      try {
        await daemon.domAll(ref, "consoleClear");
      } catch (error) {
        const e = toBctlError(error);
        if (!useCdp && !shouldFallbackToCdp(daemon, p.lane, e)) throw e;
        if (shouldFallbackToCdp(daemon, p.lane, e)) {
          await cdp(daemon).ensureConsole?.(ref);
          useCdp = true;
        }
      }
      if (p.lane !== "dom") daemon.cdp?.clearConsole?.(ref);
      daemon.consoleSeq.delete(key);
      return { lane: useCdp ? "cdp" : "dom", messages: [], total: 0, cleared: true };
    }

    /** @type {any[]} */
    let domMessages = [];
    try {
      domMessages = await readDomConsole(daemon, ref);
    } catch (error) {
      const e = toBctlError(error);
      if (useCdp) domMessages = [];
      else if (shouldFallbackToCdp(daemon, p.lane, e)) {
        await cdp(daemon).ensureConsole?.(ref);
        useCdp = true;
      } else throw e;
    }
    const cdpMessages = useCdp && daemon.cdp?.consoleMessages ? daemon.cdp.consoleMessages(ref) : [];
    const levelSet = p.levels ? new Set(p.levels) : null;
    const messages = mergeConsole(daemon, key, domMessages, cdpMessages).filter(
      (m) => (!levelSet || levelSet.has(m.level)) && (match(String(m.text ?? "")) || (m.url ? match(String(m.url)) : false)),
    );
    return { lane: useCdp ? "cdp" : "dom", messages, total: messages.length };
  },
};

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
};

/** @type {import("../registry.js").Tool} */
export const downloads = {
  name: "downloads",
  description: "List, wait for, or cancel Chrome downloads without the debugger.",
  inputSchema: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "wait", "cancel"], default: "list" },
      id: { type: "integer", minimum: 0 },
      filter: { type: "string", minLength: 1 },
      limit: { type: "integer", minimum: 0, default: 50, description: "Max items for list (0 = unlimited)." },
      timeout: { type: "number", minimum: 1, maximum: 300, default: 30 },
      browser: { type: "string", minLength: 1 },
    },
  },
  async handler(p, { daemon, session }) {
    const match = p.filter ? urlMatcher(p.filter, "filter") : () => true;
    const browser = p.browser ? daemon.browsers.pick(p.browser) : session.current ? daemon.browserOf(session.current) : daemon.browsers.pick();
    const link = Browsers.usable(browser);
    const matchesItem = (/** @type {any} */ d) =>
      (p.id === undefined || d.id === p.id) &&
      (match(String(d.filename ?? "")) || match(String(d.url ?? "")) || (d.finalUrl ? match(String(d.finalUrl)) : false));
    return DOWNLOAD_ACTIONS[p.action](p, { daemon, browser, link, matchesItem });
  },
};
