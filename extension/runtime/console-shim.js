// MAIN world, document_start, every frame. Passively records console calls, uncaught errors,
// resource load failures, unhandled promise rejections, and CSP violations into a 500-entry
// closure ring buffer (zero DOM writes, zero side effects on unowned tabs). Read/cleared on
// demand by the isolated runtime via a synchronous CustomEvent channel.
(() => {
  const MAX_ENTRIES = 500;
  const LEVELS = /** @type {const} */ (["log", "info", "warn", "error", "debug"]);
  const docId = Math.random().toString(36).slice(2, 10);

  /** @param {unknown} v @returns {string} */
  const formatArg = (v) => {
    if (typeof v === "string") return v;
    if (v === null || v === undefined || typeof v === "number" || typeof v === "boolean" || typeof v === "bigint" || typeof v === "symbol") {
      return String(v);
    }
    if (v instanceof Error) return v.stack ? String(v.stack).split("\n").slice(0, 10).join("\n") : `${v.name}: ${v.message}`;
    try {
      return JSON.stringify(v);
    } catch {
      try {
        return String(v);
      } catch {
        return "[unprintable]";
      }
    }
  };

  let seq = 0;
  /** @type {{seq: number, docId: string, level: string, text: string, url?: string, line?: number, at: number, source: string}[]} */
  let log = [];

  /** @param {{level: string, text: string, url?: string, line?: number, source: string}} entry */
  const record = (entry) => {
    seq += 1;
    log.push({
      seq,
      docId,
      level: entry.level,
      text: entry.text,
      ...(entry.url ? { url: entry.url } : {}),
      ...(typeof entry.line === "number" && entry.line > 0 ? { line: entry.line } : {}),
      at: Date.now(),
      source: entry.source,
    });
    if (log.length > MAX_ENTRIES) log = log.slice(-MAX_ENTRIES);
  };

  window.addEventListener("__bctl_console_cmd", (event) => {
    try {
      const detail = typeof /** @type {CustomEvent} */ (event).detail === "string" ? JSON.parse(/** @type {CustomEvent} */ (event).detail) : null;
      if (!detail || typeof detail.token !== "string") return;
      let payload;
      if (detail.op === "clear") {
        log = [];
        payload = { cleared: true };
      } else {
        const since = typeof detail.since === "number" ? detail.since : 0;
        payload = { messages: log.filter((m) => m.seq > since) };
      }
      window.dispatchEvent(new CustomEvent(`__bctl_console_res_${detail.token}`, { detail: JSON.stringify(payload) }));
    } catch {
      // ignore malformed bridge events
    }
  });

  for (const level of LEVELS) {
    const orig = /** @type {any} */ (console)[level];
    if (typeof orig !== "function") continue;
    /** @type {any} */ (console)[level] = function bctlConsoleProxy(/** @type {any[]} */ ...args) {
      try {
        record({ level, text: args.map(formatArg).join(" "), source: "console" });
      } catch {
        // never break page console calls
      }
      return orig.apply(console, args);
    };
  }

  window.addEventListener(
    "error",
    (event) => {
      try {
        const target = /** @type {any} */ (event.target);
        if (target && target !== window && typeof target.tagName === "string") {
          const resourceUrl = target.src || target.href;
          if (resourceUrl) {
            record({ level: "error", text: `Failed to load <${String(target.tagName).toLowerCase()}>: ${resourceUrl}`, url: String(resourceUrl), source: "network" });
          }
          return;
        }
        const errEvent = /** @type {ErrorEvent} */ (event);
        const text = errEvent.error ? formatArg(errEvent.error) : errEvent.message || "Uncaught error";
        record({ level: "exception", text, url: errEvent.filename || undefined, line: errEvent.lineno || undefined, source: "exception" });
      } catch {
        // ignore
      }
    },
    true,
  );

  window.addEventListener("unhandledrejection", (event) => {
    try {
      record({ level: "exception", text: formatArg(event.reason), source: "unhandledrejection" });
    } catch {
      // ignore
    }
  });

  document.addEventListener("securitypolicyviolation", (event) => {
    try {
      const directive = event.violatedDirective || event.effectiveDirective || "csp";
      const blocked = event.blockedURI || "inline";
      record({
        level: "csp",
        text: `${directive}: ${blocked}`,
        url: event.sourceFile || undefined,
        line: event.lineNumber || undefined,
        source: "csp",
      });
    } catch {
      // ignore
    }
  });
})();
