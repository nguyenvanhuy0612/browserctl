// @ts-check
// network_requests (specs/tools/network_requests.md) and wait_for network (specs/tools/wait_for.md).
import assert from "node:assert/strict";
import fs from "node:fs";
import { afterEach, test } from "node:test";
import { CdpLane } from "../../src/daemon/cdp/lane.js";
import { NetworkCapture } from "../../src/daemon/cdp/network-capture.js";
import { connectFakeBrowser, sleep, startDaemon, until } from "./fake-browser.js";

/** @type {(() => Promise<void> | void)[]} */
const cleanups = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()?.();
});

/**
 * Starts a daemon with real CdpLane and a fake browser that answers CDP attach/send.
 * @param {(method: string, params: any, sessionId?: string, emit?: (event: string, data: any) => void, tabId?: number) => unknown} [cdpHandler]
 */
async function setupWithCdp(cdpHandler = () => ({})) {
  const d = await startDaemon({ cdp: (daemon) => new CdpLane(daemon, { idleMs: 0 }) });
  cleanups.push(async () => {
    await d.close();
    fs.rmSync(d.home, { recursive: true, force: true });
  });
  /** @type {{method: string, params: any, sessionId?: string}[]} */
  const cdpCalls = [];
  /** @type {Awaited<ReturnType<typeof connectFakeBrowser>>} */
  let b;
  b = await connectFakeBrowser(d.port, {
    handlers: {
      "debugger.attach": ({ tabId }) => ({
        targetInfo: { targetId: `T${tabId}`, type: "page", title: "", url: "about:blank", attached: true, browserContextId: "C", canAccessOpener: false },
      }),
      "debugger.send": ({ tabId, sessionId, method, params }) => {
        cdpCalls.push({ method, params, sessionId });
        if (method === "Page.getFrameTree") {
          return {
            frameTree: {
              frame: {
                id: `T${tabId}`,
                loaderId: "L1",
                url: "about:blank",
                domainAndRegistry: "",
                securityOrigin: "://",
                mimeType: "text/html",
                secureContextType: "InsecureScheme",
                crossOriginIsolatedContextType: "NotIsolated",
                gatedAPIFeatures: [],
              },
            },
          };
        }
        if (method === "Page.addScriptToEvaluateOnNewDocument") return { identifier: "1" };
        if (method === "Page.createIsolatedWorld") return { executionContextId: 9 };
        return cdpHandler(method, params, sessionId, (ev, data) => b.emit(ev, data), tabId);
      },
    },
  });
  cleanups.push(() => b.close());
  await until(() => d.daemon.browsers.connected().length === 1);
  const created = await d.call("tabs", { action: "new" });
  assert.equal(created.ok, true);
  return { d, b, tabId: created.tab.tab, cdpCalls };
}

test("NET-U01 phase before requestBody (formData, UTF-8, binary base64) merges with send and done by requestId", async () => {
  const { d, b, tabId } = await setupWithCdp();
  const baseAt = Date.now();
  b.emit("net.request", { phase: "before", tabId, requestId: "r1", method: "POST", url: "https://app.test/api/json", type: "xmlhttprequest", frameId: 0, at: baseAt, requestBody: '{"a":1}' });
  b.emit("net.request", { phase: "send", tabId, requestId: "r1", method: "POST", url: "https://app.test/api/json", type: "xmlhttprequest", frameId: 0, at: baseAt + 2, requestHeaders: { "content-type": "application/json" } });
  b.emit("net.request", { phase: "done", tabId, requestId: "r1", status: 200, at: baseAt + 25, responseHeaders: { "content-type": "application/json" } });

  b.emit("net.request", { phase: "before", tabId, requestId: "r2", method: "POST", url: "https://app.test/api/bin", type: "xmlhttprequest", frameId: 7, at: baseAt + 30, requestBodyBase64: "AAECAw==" });
  b.emit("net.request", { phase: "send", tabId, requestId: "r2", method: "POST", url: "https://app.test/api/bin", type: "xmlhttprequest", frameId: 7, at: baseAt + 31, requestHeaders: { "content-type": "application/octet-stream" } });
  b.emit("net.request", { phase: "done", tabId, requestId: "r2", status: 201, at: baseAt + 40, responseHeaders: {} });

  b.emit("net.request", { phase: "before", tabId, requestId: "r3", method: "POST", url: "https://app.test/api/form", type: "xmlhttprequest", frameId: 0, at: baseAt + 50, requestBody: "k=v&x=1" });
  b.emit("net.request", { phase: "done", tabId, requestId: "r3", status: 204, at: baseAt + 60, responseHeaders: {} });

  await until(() => (d.daemon.requests.get(`fake-1:${tabId}`)?.length ?? 0) === 3);

  const list = await d.call("network_requests", {});
  assert.equal(list.ok, true);
  assert.equal(list.requests.length, 3);
  assert.equal(list.total, 3);

  const d1 = await d.call("network_requests", { id: 1 });
  assert.equal(d1.request.requestBody, '{"a":1}');
  assert.equal(d1.request.frameId, 0);
  assert.equal(d1.request.requestHeaders["content-type"], "application/json");
  assert.equal(d1.request.status, 200);

  const d2 = await d.call("network_requests", { id: 2 });
  assert.equal(d2.request.requestBodyBase64, "AAECAw==");
  assert.equal(d2.request.frameId, 7);

  const d3 = await d.call("network_requests", { id: 3 });
  assert.equal(d3.request.requestBody, "k=v&x=1");
});

test("NET-U02 filter (substring, stateless /gi, URL paths), types, status, since, limit, and clear", async () => {
  const { d, b, tabId } = await setupWithCdp((method, params) => {
    if (method === "Network.getResponseBody" && params.requestId === "c2") {
      return { body: '{"secret":"needle-in-resp"}', base64Encoded: false };
    }
    return {};
  });
  const cap = await d.call("network_requests", { captureBodies: true });
  assert.equal(cap.ok, true);

  const t0 = Date.now();
  const emitReq = (/** @type {string} */ rid, /** @type {string} */ method, /** @type {string} */ url, /** @type {any} */ opts = {}) => {
    const type = opts.type ?? "xmlhttprequest";
    b.emit("net.request", { phase: "before", tabId, requestId: rid, method, url, type, frameId: 0, at: t0, ...(opts.body && { requestBody: opts.body }) });
    b.emit("net.request", { phase: "send", tabId, requestId: rid, method, url, type, frameId: 0, at: t0 + 1, requestHeaders: opts.reqH ?? {} });
    if (opts.error) {
      b.emit("net.request", { phase: "error", tabId, requestId: rid, error: opts.error, at: t0 + 10 });
    } else {
      b.emit("net.request", { phase: "done", tabId, requestId: rid, status: opts.status ?? 200, at: t0 + 10, responseHeaders: opts.resH ?? {} });
    }
  };

  emitReq("r1", "GET", "https://app.test/api/v1/items/id", { status: 200, type: "main_frame", reqH: { "x-token": "alpha", "content-security-policy": "script-src 'self'" } });
  emitReq("r2", "POST", "https://app.test/api/v1/rpc", { status: 401, type: "xmlhttprequest", body: '{"op":"login"}' });
  emitReq("r3", "PUT", "https://app.test/api/v1/items/9", { status: 503, type: "xmlhttprequest", resH: { "x-err": "overloaded" } });
  emitReq("r4", "DELETE", "https://app.test/files/my", { type: "script", status: 200 });

  b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: "c2", request: { url: "https://app.test/api/v1/rpc", method: "POST" } } });
  b.emit("debugger.event", { tabId, method: "Network.responseReceived", params: { requestId: "c2", type: "XHR", response: { url: "https://app.test/api/v1/rpc", status: 401, mimeType: "application/json" } } });
  b.emit("debugger.event", { tabId, method: "Network.loadingFinished", params: { requestId: "c2" } });

  await until(() => (d.daemon.requests.get(`fake-1:${tabId}`)?.length ?? 0) === 4);
  await sleep(40);

  // status: exact int, 4xx, 5xx
  assert.equal((await d.call("network_requests", { status: 401 })).requests.length, 1);
  assert.equal((await d.call("network_requests", { status: "4xx" })).requests[0].status, 401);
  assert.equal((await d.call("network_requests", { status: "5xx" })).requests[0].status, 503);

  // types + filter intersection (unlike raw filter="script", types: ["script"] ignores r1's CSP script-src header)
  const scriptsOnly = await d.call("network_requests", { types: ["script"] });
  assert.deepEqual(scriptsOnly.requests.map((/** @type {any} */ r) => r.id), [4]);
  const xhrV1 = await d.call("network_requests", { types: ["xhr"], filter: "/api/v1/" });
  assert.deepEqual(xhrV1.requests.map((/** @type {any} */ r) => r.id), [3, 2]);

  // URL paths starting and ending with "/" or "/id" or "/my" are matched as plain substrings, not regex flags!
  assert.equal((await d.call("network_requests", { filter: "/items/id" })).requests[0].id, 1);
  assert.equal((await d.call("network_requests", { filter: "/files/my" })).requests[0].id, 4);

  // Stateless /.../gi matches all 3 consecutive /api/v1/ requests without lastIndex corruption
  assert.equal((await d.call("network_requests", { filter: "/API\\/V1/gi" })).requests.length, 3);

  // filter across headers, requestBody, responseBody
  assert.equal((await d.call("network_requests", { filter: "alpha" })).requests[0].id, 1);
  assert.equal((await d.call("network_requests", { filter: '"op":"login"' })).requests[0].id, 2);
  assert.equal((await d.call("network_requests", { filter: "needle-in-resp" })).requests[0].id, 2);

  // since and limit (positive and 0 = unlimited)
  const sinceRes = await d.call("network_requests", { since: 2 });
  assert.deepEqual(sinceRes.requests.map((/** @type {any} */ r) => r.id), [4, 3]);
  const limited = await d.call("network_requests", { limit: 2 });
  assert.equal(limited.total, 4);
  assert.deepEqual(limited.requests.map((/** @type {any} */ r) => r.id), [4, 3]);
  assert.equal((await d.call("network_requests", { limit: 0 })).requests.length, 4);

  // clear empties requests and captures
  const cleared = await d.call("network_requests", { clear: true });
  assert.equal(cleared.ok, true);
  assert.equal(cleared.cleared, true);
  assert.equal((await d.call("network_requests", {})).requests.length, 0);
});

test("NET-U03 CDP deterministic correlation, pre-existing OOPIF child session, 4xx/5xx body, unlimited text + intact binary bodyBase64", async () => {
  const longBody = "A".repeat(60_000);
  const binBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x01]);
  const bodies = /** @type {Record<string, {body: string, base64Encoded: boolean}>} */ ({
    p1: { body: '{"seq":1}', base64Encoded: false },
    p2: { body: '{"seq":2}', base64Encoded: false },
    redir: { body: longBody, base64Encoded: false },
    oopif: { body: '{"err":"unauthorized"}', base64Encoded: false },
    bin: { body: binBytes.toString("base64"), base64Encoded: true },
    fast: { body: '{"winner":"completed"}', base64Encoded: false },
  });
  const { d, b, tabId, cdpCalls } = await setupWithCdp((method, params, _sessionId, emit, attachedTabId) => {
    // Emit Target.attachedToTarget DURING Target.setAutoAttach (simulating a pre-existing cross-origin iframe when captureBodies attaches!)
    if (method === "Target.setAutoAttach" && emit && attachedTabId) {
      setImmediate(() => emit("debugger.event", { tabId: attachedTabId, method: "Target.attachedToTarget", params: { sessionId: "child-pre", targetInfo: { targetId: "F2", type: "iframe" } } }));
    }
    if (method === "Network.getResponseBody") return bodies[params.requestId] ?? { body: "", base64Encoded: false };
    if (method === "Network.getRequestPostData") return { postData: '{"fetchedPost":true}' };
    return {};
  });
  await d.call("network_requests", { captureBodies: true });
  await until(() => cdpCalls.some((c) => c.method === "Network.enable" && c.sessionId === "child-pre"));

  const t0 = Date.now();
  // Concurrent POSTs to the exact same URL (p2 finishes BEFORE p1!)
  b.emit("net.request", { phase: "before", tabId, requestId: "w1", method: "POST", url: "https://app.test/rpc", type: "xmlhttprequest", frameId: 0, at: t0, requestBody: '{"n":1}' });
  b.emit("net.request", { phase: "done", tabId, requestId: "w1", status: 200, at: t0 + 20, responseHeaders: { "content-type": "application/json" } });
  b.emit("net.request", { phase: "before", tabId, requestId: "w2", method: "POST", url: "https://app.test/rpc", type: "xmlhttprequest", frameId: 0, at: t0, requestBody: '{"n":2}' });
  b.emit("net.request", { phase: "done", tabId, requestId: "w2", status: 200, at: t0 + 10, responseHeaders: { "content-type": "application/json" } });

  b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: "p1", request: { url: "https://app.test/rpc", method: "POST", hasPostData: true } } });
  b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: "p2", request: { url: "https://app.test/rpc", method: "POST", postData: '{"n":2}' } } });
  b.emit("debugger.event", { tabId, method: "Network.responseReceived", params: { requestId: "p2", type: "XHR", response: { url: "https://app.test/rpc", status: 200, mimeType: "application/json" } } });
  b.emit("debugger.event", { tabId, method: "Network.loadingFinished", params: { requestId: "p2" } });
  b.emit("debugger.event", { tabId, method: "Network.responseReceived", params: { requestId: "p1", type: "XHR", response: { url: "https://app.test/rpc", status: 200, mimeType: "application/json" } } });
  b.emit("debugger.event", { tabId, method: "Network.loadingFinished", params: { requestId: "p1" } });

  // Redirect chain + >50KB body
  b.emit("net.request", { phase: "before", tabId, requestId: "w3", method: "GET", url: "https://app.test/old", type: "xmlhttprequest", frameId: 0, at: t0 + 30 });
  b.emit("net.request", { phase: "before", tabId, requestId: "w3", method: "GET", url: "https://app.test/new", type: "xmlhttprequest", frameId: 0, at: t0 + 31 });
  b.emit("net.request", { phase: "done", tabId, requestId: "w3", status: 200, at: t0 + 40, responseHeaders: { "content-type": "text/plain" } });
  b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: "redir", request: { url: "https://app.test/old", method: "GET" } } });
  b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: "redir", redirectResponse: { status: 302 }, request: { url: "https://app.test/new", method: "GET" } } });
  b.emit("debugger.event", { tabId, method: "Network.responseReceived", params: { requestId: "redir", type: "XHR", response: { url: "https://app.test/new", status: 200, mimeType: "text/plain" } } });
  b.emit("debugger.event", { tabId, method: "Network.loadingFinished", params: { requestId: "redir" } });

  // Pre-existing OOPIF child session 403 error body
  b.emit("net.request", { phase: "send", tabId, requestId: "w4", method: "GET", url: "https://sso.other/me", type: "xmlhttprequest", frameId: 5, at: t0 + 50, requestHeaders: {} });
  b.emit("net.request", { phase: "done", tabId, requestId: "w4", status: 403, at: t0 + 60, responseHeaders: { "content-type": "application/json" } });
  b.emit("debugger.event", { tabId, sessionId: "child-pre", method: "Network.requestWillBeSent", params: { requestId: "oopif", request: { url: "https://sso.other/me", method: "GET" } } });
  b.emit("debugger.event", { tabId, sessionId: "child-pre", method: "Network.responseReceived", params: { requestId: "oopif", type: "XHR", response: { url: "https://sso.other/me", status: 403, mimeType: "application/json" } } });
  b.emit("debugger.event", { tabId, sessionId: "child-pre", method: "Network.loadingFinished", params: { requestId: "oopif" } });

  // Binary body: must preserve exact base64 bytes without UTF-8 replacement corruption!
  b.emit("net.request", { phase: "send", tabId, requestId: "w5", method: "GET", url: "https://app.test/file.bin", type: "other", frameId: 0, at: t0 + 70, requestHeaders: {} });
  b.emit("net.request", { phase: "done", tabId, requestId: "w5", status: 200, at: t0 + 80, responseHeaders: { "content-type": "application/octet-stream" } });
  b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: "bin", request: { url: "https://app.test/file.bin", method: "GET" } } });
  b.emit("debugger.event", { tabId, method: "Network.responseReceived", params: { requestId: "bin", type: "Other", response: { url: "https://app.test/file.bin", status: 200, mimeType: "application/octet-stream" } } });
  b.emit("debugger.event", { tabId, method: "Network.loadingFinished", params: { requestId: "bin" } });

  await until(() => (d.daemon.requests.get(`fake-1:${tabId}`)?.length ?? 0) === 5);
  await sleep(60);

  const r2 = await d.call("network_requests", { id: 2, body: true });
  assert.equal(r2.request.body, '{"seq":2}');
  const r1 = await d.call("network_requests", { id: 1, body: true });
  assert.equal(r1.request.body, '{"seq":1}');

  const r3Full = await d.call("network_requests", { id: 3, body: true });
  assert.equal(r3Full.request.body.length, 60_000);
  assert.equal(r3Full.request.bodyTruncated, false);
  assert.equal(r3Full.request.totalChars, 60_000);

  const r4 = await d.call("network_requests", { id: 4, body: true });
  assert.equal(r4.request.body, '{"err":"unauthorized"}');

  const r5 = await d.call("network_requests", { id: 5, body: true });
  assert.equal(r5.request.base64Encoded, true);
  assert.equal(r5.request.bodyBase64, binBytes.toString("base64"));
  assert.equal(r5.request.byteLength, binBytes.byteLength);
  assert.equal(r5.request.body, undefined);

  // In-flight request (status: null) must not steal completed request's body
  b.emit("net.request", { phase: "before", tabId, requestId: "w6", method: "GET", url: "https://app.test/race", type: "xmlhttprequest", frameId: 0, at: t0 + 90 });
  b.emit("net.request", { phase: "before", tabId, requestId: "w7", method: "GET", url: "https://app.test/race", type: "xmlhttprequest", frameId: 0, at: t0 + 91 });
  b.emit("net.request", { phase: "done", tabId, requestId: "w7", status: 200, at: t0 + 95, responseHeaders: { "content-type": "application/json" } });
  b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: "fast", request: { url: "https://app.test/race", method: "GET" } } });
  b.emit("debugger.event", { tabId, method: "Network.responseReceived", params: { requestId: "fast", type: "XHR", response: { url: "https://app.test/race", status: 200, mimeType: "application/json" } } });
  b.emit("debugger.event", { tabId, method: "Network.loadingFinished", params: { requestId: "fast" } });
  await until(() => (d.daemon.requests.get(`fake-1:${tabId}`)?.length ?? 0) === 7);
  await sleep(40);
  const inflight = await d.call("network_requests", { id: 6, body: true });
  assert.equal(inflight.ok, false);
  assert.equal(inflight.error.code, "BODY_UNAVAILABLE");
  const completed = await d.call("network_requests", { id: 7, body: true });
  assert.equal(completed.ok, true);
  assert.equal(completed.request.body, '{"winner":"completed"}');
});

test("NET-U04 partial same-endpoint batch is unavailable until both bodies arrive", async () => {
  const { d, b, tabId, cdpCalls } = await setupWithCdp((method, p) => method === "Network.getResponseBody" ? { body: p.requestId } : {});
  await d.call("network_requests", { captureBodies: true });
  const url = "https://app.test/repeated";
  for (const id of ["first", "second"]) {
    b.emit("net.request", { phase: "before", tabId, requestId: id, method: "GET", url, type: "xmlhttprequest", at: Date.now() });
    b.emit("debugger.event", { tabId, method: "Network.requestWillBeSent", params: { requestId: id, request: { url, method: "GET" } } });
    b.emit("net.request", { phase: "done", tabId, requestId: id, status: 200, at: Date.now() });
  }
  const finish = (/** @type {string} */ requestId) => b.emit("debugger.event", { tabId, method: "Network.loadingFinished", params: { requestId } });
  finish("second");
  await until(() => cdpCalls.some(c => c.method === "Network.getResponseBody"));
  const get = (/** @type {number} */ id) => d.call("network_requests", { id, body: true });
  assert.equal((await get(1)).error?.code, "BODY_UNAVAILABLE");
  finish("first");
  await until(() => cdpCalls.filter(c => c.method === "Network.getResponseBody").length === 2);
  assert.equal((await get(2)).request.body, "second");
  assert.equal((await get(1)).request.body, "first");
});

test("NET-U05 overlapping capture enables do not report success for a failed start", async () => {
  let enables = 0;
  const failure = new AbortController();
  let armed = false;
  const { d } = await setupWithCdp((method) => {
    if (armed && method === "Network.enable" && ++enables === 1) {
      return new Promise((_, reject) => failure.signal.addEventListener("abort", () => reject(new Error("capture setup failed")), { once: true }));
    }
    return {};
  });
  await d.call("network_requests", { captureBodies: true });
  await d.call("network_requests", { captureBodies: false });
  armed = true;
  const first = d.call("network_requests", { captureBodies: true });
  await until(() => enables === 1);
  const second = d.daemon.call("network_requests", { captureBodies: true }, { sessionId: "unit", client: "unit" });
  failure.abort();
  assert.equal((await first).ok, false);
  assert.equal((await second).ok, true);
  assert.equal((await d.call("network_requests")).capturingBodies, true);
  assert.equal(enables, 2);
});

test("NET-U06 eviction, redirects and later in-flight work do not hide retained bodies", async () => {
  const capture = new NetworkCapture({
    pin() {},
    unpin() {},
    async send(_tab, _session, method, params) {
      assert.equal(method, "Network.getResponseBody");
      assert.ok(params && "requestId" in params);
      return { body: String(params.requestId) };
    },
  }, 8);
  capture.prepare(1);
  const a = "https://app.test/a", b = "https://app.test/b";
  const start = (/** @type {string} */ id, /** @type {string} */ url, redirect = false) =>
    capture.onEvent({ tabId: 1, method: "Network.requestWillBeSent", params: { requestId: id, request: { url, method: "GET" }, ...(redirect && { redirectResponse: {} }) } });
  const finish = (/** @type {string} */ id) => capture.onEvent({ tabId: 1, method: "Network.loadingFinished", params: { requestId: id } });
  start("old1", a); finish("old1");
  start("new2", a); finish("new2");
  start("new3", a); start("new3", b, true); finish("new3");
  start("poll", b);
  await new Promise(resolve => setImmediate(resolve));
  const requests = [a, a, b, b].map((url, i) => ({ id: i + 1, method: "GET", url, startedAt: Date.now(), status: i === 3 ? null : 200 }));
  const results = requests.map(entry => capture.responseBody(1, entry, { requests })?.body ?? null);
  assert.deepEqual(results, [null, "new2", "new3", null]);
});

test("WAIT-U01 wait_for network (string and {url, method, status}) ignores pre-existing and preflight requests, resolves on new match", async () => {
  const { d, b, tabId } = await setupWithCdp();
  const t0 = Date.now();
  // Pre-existing matching request (must be ignored)
  b.emit("net.request", { phase: "send", tabId, requestId: "old1", method: "POST", url: "https://app.test/api/save", type: "xmlhttprequest", frameId: 0, at: t0, requestHeaders: {} });
  b.emit("net.request", { phase: "done", tabId, requestId: "old1", status: 201, at: t0 + 5, responseHeaders: {} });
  await until(() => (d.daemon.requests.get(`fake-1:${tabId}`)?.length ?? 0) === 1);

  // Wait specifically for POST 2xx (must ignore OPTIONS 204 preflight and GET 200 to the same URL!)
  const waiting = d.call("wait_for", { network: { url: "/api/save", method: "POST", status: "2xx" }, timeout: 2 });
  await sleep(60);
  b.emit("net.request", { phase: "send", tabId, requestId: "preflight", method: "OPTIONS", url: "https://app.test/api/save", type: "xmlhttprequest", frameId: 0, at: t0 + 65, requestHeaders: {} });
  b.emit("net.request", { phase: "done", tabId, requestId: "preflight", status: 204, at: t0 + 68, responseHeaders: {} });
  b.emit("net.request", { phase: "send", tabId, requestId: "get1", method: "GET", url: "https://app.test/api/save", type: "xmlhttprequest", frameId: 0, at: t0 + 70, requestHeaders: {} });
  b.emit("net.request", { phase: "done", tabId, requestId: "get1", status: 200, at: t0 + 75, responseHeaders: {} });
  b.emit("net.request", { phase: "send", tabId, requestId: "new1", method: "POST", url: "https://app.test/api/save?x=1", type: "xmlhttprequest", frameId: 0, at: t0 + 80, requestHeaders: {} });
  b.emit("net.request", { phase: "done", tabId, requestId: "new1", status: 201, at: t0 + 95, responseHeaders: {} });

  const res = await waiting;
  assert.equal(res.ok, true);
  assert.equal(res.waited, "network");
  assert.equal(res.request.id, 4);
  assert.equal(res.request.method, "POST");
  assert.equal(res.request.status, 201);

  const timedOut = await d.call("wait_for", { network: "/never-happens", timeout: 0.2 });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.error.code, "TIMEOUT");
});
