// @ts-check
// CDP network capture per browser: response bodies (including 4xx/5xx, binary base64, and OOPIF
// child sessions), postData, and deterministic O(N) FIFO correlation.

const TAB_BODY_LIMIT = 100 * 1024 * 1024;
const SKIPPED_BODIES = new Set(["Image", "Media", "Font"]);
const SKIPPED_WEB_TYPES = new Set(["image", "media", "font"]);
const utf8Fatal = new TextDecoder("utf-8", { fatal: true });

/**
 * Decodes a CDP response body once: valid UTF-8 without NUL bytes is kept as text; true binary
 * payloads are preserved intact as base64 so binary bytes are never corrupted.
 * @param {string} raw @param {boolean} base64
 * @returns {{binary: false, text: string, byteLength: number} | {binary: true, text: null, bodyBase64: string, byteLength: number}}
 */
function decodeBody(raw, base64) {
  if (!base64) return { binary: false, text: raw, byteLength: Buffer.byteLength(raw, "utf8") };
  const buf = Buffer.from(raw, "base64");
  try {
    const text = utf8Fatal.decode(buf);
    if (!text.includes("\0")) return { binary: false, text, byteLength: buf.byteLength };
  } catch {
    // binary payload
  }
  return { binary: true, text: null, bodyBase64: raw, byteLength: buf.byteLength };
}

/**
 * @typedef {{
 *   seq: number,
 *   cdpRequestId: string,
 *   sessionId?: string,
 *   url: string,
 *   redirectChain: string[],
 *   method: string,
 *   at: number,
 *   body: string,
 *   base64: boolean,
 *   size: number,
 *   postData?: string,
 *   mimeType?: string,
 *   frameId?: string,
 *   initiator?: any,
 *   matchedId?: number,
 *   decoded?: ReturnType<typeof decodeBody>,
 * }} CapturedBody
 * @typedef {{
 *   seq: number,
 *   bodies: CapturedBody[],
 *   bytes: number,
 *   inflight: Map<string, {seq: number, url: string, redirectChain: string[], method: string, at: number, sessionId?: string, postData?: string, mimeType?: string, frameId?: string, initiator?: any}>,
 *   childSessions: Set<string>,
 * }} Capture
 */

export class NetworkCapture {
  #attachments;
  /** @type {Map<number, Capture>} */
  #captures = new Map();

  /** @param {import("./attachments.js").Attachments} attachments */
  constructor(attachments) {
    this.#attachments = attachments;
  }

  /**
   * Ensures the capture bucket exists before attaching Playwright so `Target.attachedToTarget`
   * events from pre-existing cross-origin iframes are never missed.
   * @param {number} tabId
   */
  prepare(tabId) {
    let capture = this.#captures.get(tabId);
    if (!capture) {
      capture = { seq: 0, bodies: [], bytes: 0, inflight: new Map(), childSessions: new Set() };
      this.#captures.set(tabId, capture);
    }
    return capture;
  }

  /** @param {number} tabId @param {boolean} on */
  async setCapture(tabId, on) {
    if (!on) {
      this.forget(tabId);
      return;
    }
    const capture = this.prepare(tabId);
    this.#attachments.pin(tabId, "network");
    await this.#attachments.send(tabId, undefined, "Network.enable", {});
    for (const childId of capture.childSessions) {
      await this.#attachments.send(tabId, childId, "Network.enable", {}).catch(() => {});
    }
  }

  /** Re-enables CDP Network after an attachment reconnects. @param {number} tabId */
  async restore(tabId) {
    const capture = this.#captures.get(tabId);
    if (!capture) return;
    await this.#attachments.send(tabId, undefined, "Network.enable", {}).catch(() => {});
    for (const childId of capture.childSessions) {
      await this.#attachments.send(tabId, childId, "Network.enable", {}).catch(() => {});
    }
  }

  /** Releases all captured bodies and unpins the tab (on capture off, tab close, or detach). @param {number} tabId */
  forget(tabId) {
    this.#captures.delete(tabId);
    this.#attachments.unpin(tabId, "network");
  }

  /** @param {number} tabId */
  isCapturing(tabId) {
    return this.#captures.has(tabId);
  }

  /** @param {number} tabId */
  clear(tabId) {
    const capture = this.#captures.get(tabId);
    if (!capture) return;
    capture.bodies = [];
    capture.bytes = 0;
    capture.inflight.clear();
  }

  /** @param {{tabId: number, sessionId?: string, method: string, params: any}} e */
  onEvent(e) {
    const capture = this.#captures.get(e.tabId);
    if (!capture) return;
    if (!e.sessionId && e.method === "Target.attachedToTarget" && e.params?.sessionId) {
      const childId = String(e.params.sessionId);
      capture.childSessions.add(childId);
      this.#attachments.send(e.tabId, childId, "Network.enable", {}).catch(() => {});
      return;
    }
    if (!e.sessionId && e.method === "Target.detachedFromTarget" && e.params?.sessionId) {
      capture.childSessions.delete(String(e.params.sessionId));
      return;
    }
    const requestId = e.params?.requestId;
    if (!requestId) return;
    const reqKey = `${e.sessionId ?? ""}:${requestId}`;
    switch (e.method) {
      case "Network.requestWillBeSent":
        this.#onRequestWillBeSent(capture, e, reqKey, requestId);
        return;
      case "Network.responseReceived":
        this.#onResponseReceived(capture, e, reqKey);
        return;
      case "Network.loadingFailed":
        capture.inflight.delete(reqKey);
        return;
      case "Network.loadingFinished":
        this.#onLoadingFinished(capture, e, reqKey, requestId);
        return;
    }
  }

  /** @param {Capture} capture @param {any} e @param {string} reqKey @param {string} requestId */
  #onRequestWillBeSent(capture, e, reqKey, requestId) {
    const req = e.params.request;
    const existing = capture.inflight.get(reqKey);
    if (e.params.redirectResponse && existing) {
      if (!existing.redirectChain.includes(req.url)) existing.redirectChain.push(req.url);
      existing.url = req.url;
      existing.method = req.method;
      if (req.postData !== undefined) existing.postData = req.postData;
      return;
    }
    const meta = {
      seq: ++capture.seq,
      url: req.url,
      redirectChain: [req.url],
      method: req.method,
      at: Date.now(),
      sessionId: e.sessionId,
      postData: req.postData,
      frameId: e.params.frameId,
      initiator: e.params.initiator,
    };
    capture.inflight.set(reqKey, meta);
    if (req.hasPostData && req.postData === undefined) {
      this.#attachments
        .send(e.tabId, e.sessionId, "Network.getRequestPostData", { requestId })
        .then((/** @type {any} */ r) => {
          if (r?.postData !== undefined) meta.postData = r.postData;
        })
        .catch(() => {});
    }
  }

  /** @param {Capture} capture @param {any} e @param {string} reqKey */
  #onResponseReceived(capture, e, reqKey) {
    if (SKIPPED_BODIES.has(e.params.type)) {
      capture.inflight.delete(reqKey);
      return;
    }
    const meta = capture.inflight.get(reqKey);
    if (!meta) {
      capture.inflight.set(reqKey, {
        seq: ++capture.seq,
        url: e.params.response.url,
        redirectChain: [e.params.response.url],
        method: "",
        at: Date.now(),
        sessionId: e.sessionId,
        mimeType: e.params.response.mimeType,
      });
      return;
    }
    meta.mimeType = e.params.response.mimeType;
    if (e.params.response?.url && !meta.redirectChain.includes(e.params.response.url)) {
      meta.redirectChain.push(e.params.response.url);
    }
  }

  /** @param {Capture} capture @param {any} e @param {string} reqKey @param {string} requestId */
  #onLoadingFinished(capture, e, reqKey, requestId) {
    const meta = capture.inflight.get(reqKey);
    capture.inflight.delete(reqKey);
    if (!meta) return;
    this.#attachments
      .send(e.tabId, e.sessionId, "Network.getResponseBody", { requestId })
      .then((/** @type {any} */ r) => {
        if (typeof r?.body !== "string") return;
        const size = r.body.length;
        capture.bodies.push({
          seq: meta.seq,
          cdpRequestId: requestId,
          sessionId: meta.sessionId,
          url: meta.url,
          redirectChain: meta.redirectChain,
          method: meta.method,
          at: meta.at,
          body: r.body,
          base64: Boolean(r.base64Encoded),
          size,
          postData: meta.postData,
          mimeType: meta.mimeType,
          frameId: meta.frameId,
          initiator: meta.initiator,
        });
        capture.bodies.sort((a, b) => a.seq - b.seq);
        capture.bytes += size;
        while (capture.bytes > TAB_BODY_LIMIT && capture.bodies.length) {
          capture.bytes -= /** @type {CapturedBody} */ (capture.bodies.shift()).size;
        }
      })
      .catch(() => {});
  }

  /**
   * Correlates unmatched CDP bodies with completed webRequest entries once in FIFO order, returning
   * an O(1) map by webRequest `id`.
   * @param {number} tabId @param {any[]} requests
   * @returns {Map<number, CapturedBody>}
   */
  correlate(tabId, requests) {
    /** @type {Map<number, CapturedBody>} */
    const byId = new Map();
    const capture = this.#captures.get(tabId);
    if (!capture) return byId;
    for (const b of capture.bodies) {
      if (b.matchedId !== undefined) byId.set(b.matchedId, b);
    }
    const matchesUrl = (/** @type {CapturedBody} */ b, /** @type {any} */ r) => {
      if (b.url === r.url || b.redirectChain.includes(r.url)) return true;
      return Array.isArray(r.redirectChain) && r.redirectChain.some((/** @type {string} */ u) => b.url === u || b.redirectChain.includes(u));
    };
    for (const r of requests) {
      if (r.error || r.status === null || SKIPPED_WEB_TYPES.has(r.type) || byId.has(r.id)) continue;
      const hit = capture.bodies.find((b) => b.matchedId === undefined && (!b.method || b.method === r.method) && matchesUrl(b, r));
      if (hit) {
        hit.matchedId = r.id;
        byId.set(r.id, hit);
      }
    }
    return byId;
  }

  /** @param {CapturedBody} rec */
  decodedText(rec) {
    rec.decoded ??= decodeBody(rec.body, rec.base64);
    return rec.decoded.text;
  }

  /** @param {number} tabId @param {any} entry @param {any[]} [requests] @returns {CapturedBody | null} */
  capturedRecord(tabId, entry, requests) {
    const map = this.correlate(tabId, requests?.length ? requests : [entry]);
    return map.get(entry.id) ?? null;
  }

  /** @param {number} tabId @param {any} entry @param {{requests?: any[]}} [options] */
  responseBody(tabId, entry, { requests } = {}) {
    const rec = this.capturedRecord(tabId, entry, requests);
    if (!rec) return null;
    const decoded = (rec.decoded ??= decodeBody(rec.body, rec.base64));
    if (decoded.binary) {
      return {
        bodyBase64: decoded.bodyBase64,
        base64Encoded: true,
        bodyTruncated: false,
        byteLength: decoded.byteLength,
        ...(rec.mimeType ? { mimeType: rec.mimeType } : {}),
      };
    }
    return { body: decoded.text, bodyTruncated: false, totalChars: decoded.text.length };
  }
}
