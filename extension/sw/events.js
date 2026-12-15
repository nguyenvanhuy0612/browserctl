// @ts-check
// Browser events forwarded to the daemon. Tab and navigation events cover every tab (a tab the
// daemon does not own yet can join a session); network events only the tabs the daemon watches,
// none until it first says which (specs/interface.md).
import { connectionState, emit, onDaemonEvent, onPhaseChange } from "./connection.js";
import { guarded, note } from "./diag.js";

const WATCHED_KEY = "bctl.watched";
/** @type {Set<number>} */
let watched = new Set();
let watchEpoch = 0;

onDaemonEvent("watch", (/** @type {{tabIds: number[]}} */ data) => {
  watchEpoch += 1;
  watched = new Set(data.tabIds);
  const persist = data.tabIds.length
    ? chrome.storage.session.set({ [WATCHED_KEY]: data.tabIds })
    : chrome.storage.session.remove(WATCHED_KEY);
  persist.catch((error) => note("events.persistWatched", error));
});

onPhaseChange((phase) => {
  if (phase !== "down") return;
  watchEpoch += 1;
  watched.clear();
  chrome.storage.session.remove(WATCHED_KEY).catch((error) => note("events.clearWatched", error));
});

/** @param {number} tabId */
const isWatched = (tabId) => tabId >= 0 && watched.has(tabId);

/** @param {{tabId: number, frameId: number, url: string, timeStamp: number}} d */
const nav = (d) => ({ tabId: d.tabId, frameId: d.frameId, url: d.url, at: d.timeStamp });

/** @param {chrome.webRequest.HttpHeader[] | undefined} headers */
const headerMap = (headers) => Object.fromEntries((headers ?? []).map((h) => [h.name, h.value ?? ""]));

const DOM_BODY_LIMIT = 256 * 1024;
const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

/**
 * Extracts a request body from chrome.webRequest.onBeforeRequest (DOM lane, capped at 256 KB).
 * @param {chrome.webRequest.OnBeforeRequestDetails["requestBody"]} body
 * @returns {{requestBody?: string, requestBodyBase64?: string}}
 */
function extractRequestBody(body) {
  if (!body) return {};
  if (body.formData) {
    const params = new URLSearchParams();
    for (const [key, values] of Object.entries(body.formData)) {
      for (const v of values) params.append(key, typeof v === "string" ? v : "[binary]");
    }
    const text = params.toString();
    return { requestBody: text.length > DOM_BODY_LIMIT ? text.slice(0, DOM_BODY_LIMIT) : text };
  }
  if (!body.raw?.length) return {};
  /** @type {Uint8Array[]} */
  const chunks = [];
  let total = 0;
  for (const part of body.raw) {
    if (!part.bytes || total >= DOM_BODY_LIMIT) continue;
    const view = new Uint8Array(part.bytes);
    const take = Math.min(view.byteLength, DOM_BODY_LIMIT - total);
    chunks.push(take === view.byteLength ? view : view.subarray(0, take));
    total += take;
  }
  if (!total) return {};
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    merged.set(c, offset);
    offset += c.byteLength;
  }
  try {
    const text = utf8Decoder.decode(merged);
    if (!text.includes("\0")) return { requestBody: text };
  } catch {
    // binary payload
  }
  let bin = "";
  for (let i = 0; i < merged.length; i += 0x8000) bin += String.fromCharCode(...merged.subarray(i, i + 0x8000));
  return { requestBodyBase64: btoa(bin) };
}

export function listen() {
  const epoch = watchEpoch;
  chrome.storage.session
    .get(WATCHED_KEY)
    .then((stored) => {
      if (epoch === watchEpoch && connectionState().phase !== "down" && Array.isArray(stored[WATCHED_KEY])) {
        watched = new Set(stored[WATCHED_KEY]);
      }
    })
    .catch((error) => note("events.loadWatched", error));

  chrome.tabs.onCreated.addListener(
    guarded("tabs.onCreated", (tab) =>
      emit("tabs.created", { tabId: tab.id, openerTabId: tab.openerTabId, windowId: tab.windowId, url: tab.pendingUrl ?? tab.url ?? "" }),
    ),
  );
  chrome.tabs.onRemoved.addListener(guarded("tabs.onRemoved", (tabId) => emit("tabs.removed", { tabId })));
  chrome.tabs.onUpdated.addListener(
    guarded("tabs.onUpdated", (tabId, change) => {
      if (change.url !== undefined || change.title !== undefined || change.status !== undefined) {
        emit("tabs.updated", { tabId, url: change.url, title: change.title, status: change.status });
      }
    }),
  );

  const navigation = chrome.webNavigation;
  navigation.onBeforeNavigate.addListener(guarded("nav.before", (d) => emit("nav.beforeNavigate", nav(d))));
  navigation.onCommitted.addListener(guarded("nav.committed", (d) => emit("nav.committed", nav(d))));
  navigation.onDOMContentLoaded.addListener(guarded("nav.dcl", (d) => emit("nav.domContentLoaded", nav(d))));
  navigation.onHistoryStateUpdated.addListener(guarded("nav.history", (d) => emit("nav.historyStateUpdated", nav(d))));
  navigation.onReferenceFragmentUpdated.addListener(guarded("nav.fragment", (d) => emit("nav.historyStateUpdated", nav(d))));
  navigation.onCompleted.addListener(guarded("nav.completed", (d) => emit("nav.completed", nav(d))));
  // Tabs opened by a page (target=_blank, window.open), with their source even under noopener.
  navigation.onCreatedNavigationTarget.addListener(
    guarded("nav.created", (d) => emit("nav.createdTarget", { tabId: d.tabId, sourceTabId: d.sourceTabId, sourceFrameId: d.sourceFrameId, url: d.url })),
  );
  navigation.onErrorOccurred.addListener(guarded("nav.error", (d) => emit("nav.error", { ...nav(d), error: d.error })));

  const filter = { urls: ["<all_urls>"] };
  const onBefore = guarded("net.before", (/** @type {chrome.webRequest.OnBeforeRequestDetails} */ d) => {
    if (!isWatched(d.tabId)) return;
    const body = extractRequestBody(d.requestBody);
    emit("net.request", {
      phase: "before",
      tabId: d.tabId,
      requestId: d.requestId,
      method: d.method,
      url: d.url,
      type: d.type,
      frameId: d.frameId,
      at: d.timeStamp,
      ...body,
    });
  });
  chrome.webRequest.onBeforeRequest.addListener(
    (d) => {
      onBefore(d);
      return undefined;
    },
    filter,
    ["requestBody"],
  );
  chrome.webRequest.onSendHeaders.addListener(
    guarded("net.send", (d) => {
      if (!isWatched(d.tabId)) return;
      emit("net.request", {
        phase: "send",
        tabId: d.tabId,
        requestId: d.requestId,
        method: d.method,
        url: d.url,
        type: d.type,
        frameId: d.frameId,
        at: d.timeStamp,
        requestHeaders: headerMap(d.requestHeaders),
      });
    }),
    filter,
    ["requestHeaders", "extraHeaders"],
  );
  chrome.webRequest.onCompleted.addListener(
    guarded("net.done", (d) => {
      if (!isWatched(d.tabId)) return;
      emit("net.request", {
        phase: "done",
        tabId: d.tabId,
        requestId: d.requestId,
        status: d.statusCode,
        at: d.timeStamp,
        fromCache: d.fromCache,
        responseHeaders: headerMap(d.responseHeaders),
      });
    }),
    filter,
    ["responseHeaders", "extraHeaders"],
  );
  chrome.webRequest.onErrorOccurred.addListener(
    guarded("net.error", (d) => {
      if (!isWatched(d.tabId)) return;
      emit("net.request", { phase: "error", tabId: d.tabId, requestId: d.requestId, error: d.error, at: d.timeStamp });
    }),
    filter,
  );
}
