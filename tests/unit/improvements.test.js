// @ts-check
// Unit tests for BrowserMCP-inspired improvements: URL reuse guard (SES-U14), pause UI (UI-U01),
// CDP visibility guard (RLY-U10), help (HELP-U01), pdf (PDF-U01), drag (DRAG-U01), batch
// (BAT-U01, BAT-U02), downloads fetch (DL-U04), and eval harness (EVH-U01).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { CdpLane } from "../../src/daemon/cdp/lane.js";
import { parseBatchCommands, tokenizeLine } from "../../src/daemon/tools/meta-tools.js";
import { countPdfPages, dispositionFileName, DOWNLOAD_MAX_BYTES, safeFileName, saveUniqueFile, withExtension } from "../../src/daemon/tools/save-utils.js";
import { EVAL_TASKS, formatReport, startEvalServer } from "../eval/fixtures.js";
import { connectFakeBrowser, startDaemon, until } from "./fake-browser.js";

test("SES-U14 tab ID reuse guard retires ownership on URL mismatch across reconnect, keeps same or empty URL", async () => {
  const { daemon, port, call, close } = await startDaemon();
  /** @type {import("./fake-browser.js").FakeBrowser | undefined} */
  let b1;
  /** @type {import("./fake-browser.js").FakeBrowser | undefined} */
  let b2;
  /** @type {import("./fake-browser.js").FakeBrowser | undefined} */
  let b3;
  try {
    b1 = await connectFakeBrowser(port, { instanceId: "inst-u14" });
    await until(() => daemon.browsers.connected().length === 1);
    b1.addTab({ tabId: 501, url: "https://app.example/dashboard", title: "Dash" });
    b1.addTab({ tabId: 502, url: "https://app.example/keep", title: "Keep" });
    b1.addTab({ tabId: 503, url: "https://app.example/loading", title: "Loading" });

    assert.equal((await call("tabs", { action: "adopt", tab: 501 }, "s1")).ok, true);
    assert.equal((await call("tabs", { action: "adopt", tab: 502 }, "s1")).ok, true);
    assert.equal((await call("tabs", { action: "adopt", tab: 503 }, "s1")).ok, true);
    b1.close();
    await until(() => daemon.browsers.connected().length === 0);

    // Reconnect: 501 now points to a completely different URL (reused tab ID after restart),
    // 502 keeps the same URL, 503 has empty URL while still loading.
    b2 = await connectFakeBrowser(port, {
      instanceId: "inst-u14",
      handlers: {
        "tabs.list": () => ({
          tabs: [
            { tabId: 501, url: "https://other.example/unrelated", title: "Other", active: false },
            { tabId: 502, url: "https://app.example/keep", title: "Keep", active: false },
            { tabId: 503, url: "", title: "", active: false },
          ],
        }),
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    await until(() => daemon.sessions.isClosed({ instanceId: "inst-u14", tabId: 501 }));

    const stale = await call("get", { tab: 501, what: "text", target: "h1" }, "s1");
    assert.equal(stale.ok, false);
    assert.equal(stale.error.code, "TAB_CLOSED");
    assert.equal(Boolean(daemon.sessions.ownerOf("inst-u14", 502)), true, "same URL kept");
    assert.equal(Boolean(daemon.sessions.ownerOf("inst-u14", 503)), true, "empty loading URL kept");
    b2.close();
    await until(() => daemon.browsers.connected().length === 0);

    // Reconnect once 503 finishes loading with same URL: still kept.
    b3 = await connectFakeBrowser(port, {
      instanceId: "inst-u14",
      handlers: {
        "tabs.list": () => ({
          tabs: [{ tabId: 503, url: "https://app.example/loading", title: "Loaded", active: false }],
        }),
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    assert.equal(Boolean(daemon.sessions.ownerOf("inst-u14", 503)), true);
  } finally {
    b1?.close();
    b2?.close();
    b3?.close();
    await close();
  }
});

test("UI-U01 paused browser reports paused in status, rejects calls with PAUSED, and clears on resume", async () => {
  const { daemon, port, call, close } = await startDaemon();
  /** @type {import("./fake-browser.js").FakeBrowser | undefined} */
  let browser;
  try {
    let paused = false;
    browser = await connectFakeBrowser(port, {
      handlers: {
        "ext.info": () => ({ userScripts: true, paused }),
        "tabs.create": ({ url }) => {
          if (paused) return Promise.reject(Object.assign(new Error("The user paused browserctl in the extension popup."), { code: "PAUSED" }));
          return browser?.addTab({ url });
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    const active = await call("status");
    assert.equal(active.browsers[0].paused, false);

    paused = true;
    browser.emit("browser.paused", { paused: true });
    await until(() => daemon.browsers.connected()[0].paused === true);

    const stPaused = await call("status");
    assert.equal(stPaused.browsers[0].paused, true);
    assert.ok(stPaused.setup.some((/** @type {string} */ s) => /paused/i.test(s) && /Resume/i.test(s)));

    const blocked = await call("tabs", { action: "new" });
    assert.equal(blocked.ok, false);
    assert.equal(blocked.error.code, "PAUSED");
    assert.match(blocked.error.hint, /Resume/);

    paused = false;
    browser.emit("browser.paused", { paused: false });
    await until(() => daemon.browsers.connected()[0].paused === false);
    const resumed = await call("tabs", { action: "new" });
    assert.equal(resumed.ok, true);
  } finally {
    browser?.close();
    await close();
  }
});

test("RLY-U10 CdpLane ensureVisible re-emulates focus when hidden and fails with TAB_HIDDEN if still hidden", async () => {
  const { daemon, close } = await startDaemon();
  try {
    const lane = new CdpLane(daemon, { idleMs: 30_000 });
    const ref = { instanceId: "inst-rly", tabId: 7 };

    // Case 1: initially hidden, becomes visible on second poll
    let checks = 0;
    const recoveringPage = /** @type {any} */ ({
      evaluate: async () => ++checks >= 2,
    });
    await lane.ensureVisible(ref, recoveringPage, 300);
    assert.ok(checks >= 2);

    // Case 2: stays hidden -> TAB_HIDDEN with hint
    lane.forceHidden = true;
    await assert.rejects(
      lane.ensureVisible(ref, recoveringPage, 100),
      (/** @type {any} */ err) => err.code === "TAB_HIDDEN" && /snapshot/.test(err.hint),
    );
  } finally {
    await close();
  }
});

test("HELP-U01 help lists all tools, prints per-tool parameters/defaults, and rejects unknown tools", async () => {
  const { call, close } = await startDaemon();
  try {
    const overview = await call("help");
    assert.equal(overview.ok, true);
    assert.equal(overview.tool, null);
    assert.match(overview.text, /`click`/);
    assert.match(overview.text, /`drag`/);
    assert.match(overview.text, /`pdf`/);
    assert.match(overview.text, /`batch`/);

    const single = await call("help", { tool: "click" });
    assert.equal(single.ok, true);
    assert.equal(single.tool, "click");
    assert.match(single.text, /\| `target` \|/);
    assert.match(single.text, /`button`/);
    assert.match(single.text, /Examples:/);

    const bad = await call("help", { tool: "nope" });
    assert.equal(bad.ok, false);
    assert.equal(bad.error.code, "INVALID_PARAMS");
  } finally {
    await close();
  }
});

test("PDF-U01 safeFileName, reserved names, non-overwriting sequence, explicit overwrite, and pdf dispatch", async () => {
  assert.equal(safeFileName("Report: Q4/2026?.pdf", "page.pdf"), "2026_.pdf");
  assert.equal(safeFileName("...bad\x01name...", "fallback"), "bad_name");
  assert.equal(safeFileName("CON.pdf", "page.pdf"), "_CON.pdf");
  assert.equal(safeFileName("nul", "page"), "_nul");
  assert.equal(safeFileName("   ", "fallback"), "fallback");

  const fakePdf = Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Page >>\nendobj\n2 0 obj\n<< /Type /Page >>\nendobj\n", "latin1");
  assert.equal(countPdfPages(fakePdf), 2);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bctl-pdf-u01-"));
  try {
    const p1 = saveUniqueFile(dir, "doc.pdf", fakePdf);
    const p2 = saveUniqueFile(dir, "doc.pdf", fakePdf);
    const p3 = saveUniqueFile(dir, "doc.pdf", fakePdf);
    assert.equal(path.basename(p1), "doc.pdf");
    assert.equal(path.basename(p2), "doc (1).pdf");
    assert.equal(path.basename(p3), "doc (2).pdf");

    const explicit = path.join(dir, "nested", "custom.pdf");
    saveUniqueFile(dir, "ignored.pdf", Buffer.from("v1"), explicit);
    saveUniqueFile(dir, "ignored.pdf", Buffer.from("v2"), explicit);
    assert.equal(fs.readFileSync(explicit, "utf8"), "v2");

    // End-to-end tool call with stubbed CDP lane
    const { daemon, port, call, close } = await startDaemon({
      cdp: () => ({
        pdf: async () => ({ buffer: fakePdf, title: "Quarterly Report" }),
        close() {},
      }),
    });
    const browser = await connectFakeBrowser(port);
    try {
      await until(() => daemon.browsers.connected().length === 1);
      await call("tabs", { action: "new" });
      const res = await call("pdf", { landscape: true });
      assert.equal(res.ok, true);
      assert.equal(res.lane, "cdp");
      assert.equal(res.pages, 2);
      assert.equal(res.bytes, fakePdf.length);
      assert.ok(fs.existsSync(res.path));

      // a relative path would land in the daemon's folder, not the caller's
      const relative = await call("pdf", { path: "page.pdf" });
      assert.equal(relative.error?.code, "INVALID_PARAMS");
      assert.match(relative.error.message, /path must be absolute/);
      assert.ok(!fs.existsSync(path.resolve("page.pdf")));
    } finally {
      browser.close();
      await close();
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("DRAG-U01 drag validates parameters and dispatches to the CDP lane", async () => {
  /** @type {any[]} */
  const calls = [];
  const { daemon, port, call, close } = await startDaemon({
    cdp: () => ({
      drag: async (/** @type {any} */ _ref, /** @type {any} */ p) => {
        calls.push(p);
        return { source: { role: "generic", name: "Card" }, target: { role: "region", name: "Done" } };
      },
      close() {},
    }),
  });
  const browser = await connectFakeBrowser(port);
  try {
    await until(() => daemon.browsers.connected().length === 1);
    await call("tabs", { action: "new" });

    assert.equal((await call("drag", { source: "#a" })).error.code, "INVALID_PARAMS");
    assert.equal((await call("drag", { target: "#b" })).error.code, "INVALID_PARAMS");
    assert.equal((await call("drag", { source: "#a", target: "#b", wait: { text: "x", url: "y" } })).error.code, "INVALID_PARAMS");

    const ok = await call("drag", { source: "#card-1", target: "#done" });
    assert.equal(ok.ok, true);
    assert.equal(ok.lane, "cdp");
    assert.equal(ok.source.by, "selector");
    assert.equal(ok.target.by, "selector");
    assert.equal(calls.length, 1);
  } finally {
    browser.close();
    await close();
  }
});

test("BAT-U01 batch parser handles quotes, locators, comments, verbatim eval backslashes, and syntax errors", () => {
  const toks = tokenizeLine('eval "() => /\\d+\\n\\u00a0/.exec(\\"123\\")"');
  assert.equal(toks[0].text, "eval");
  assert.equal(toks[1].text, '() => /\\d+\\n\\u00a0/.exec("123")');

  const parsed = parseBatchCommands(`
    # comment line
    goto https://example.com
    click role=button[name="Save now"]
    type #q "hello world" --submit
    eval "() => /\\d+/.exec(document.title)?.[0]"
    pdf /tmp/out.pdf --landscape
  `);
  assert.deepEqual(parsed, [
    { tool: "navigate", params: { url: "https://example.com" } },
    { tool: "click", params: { target: 'role=button[name="Save now"]' } },
    { tool: "type", params: { target: "#q", text: "hello world", submit: true } },
    { tool: "evaluate", params: { function: "() => /\\d+/.exec(document.title)?.[0]" } },
    { tool: "pdf", params: { path: "/tmp/out.pdf", landscape: true } },
  ]);

  assert.throws(() => parseBatchCommands('click "unterminated'), /missing closing/);
  assert.throws(() => parseBatchCommands("click a[title=(1"), /unbalanced brackets/);
  assert.throws(() => parseBatchCommands("# only comment"), /no executable lines/);
});

test("BAT-U02 batch runs structured steps, forwards tab, stops at first failure, and rejects nested batch", async () => {
  const { daemon, port, call, close } = await startDaemon();
  const browser = await connectFakeBrowser(port);
  try {
    await until(() => daemon.browsers.connected().length === 1);
    const created = await call("tabs", { action: "new" });
    const tabId = created.tab.tab;

    // Neither or both -> INVALID_PARAMS
    assert.equal((await call("batch", {})).error.code, "INVALID_PARAMS");
    assert.equal((await call("batch", { steps: [{ tool: "status" }], commands: "status" })).error.code, "INVALID_PARAMS");
    // Nested batch refused
    assert.equal((await call("batch", { steps: [{ tool: "batch", params: { commands: "status" } }] })).error.code, "INVALID_PARAMS");

    // Stops at first failing step (step index 1 has unknown param)
    const stopped = await call("batch", {
      tab: tabId,
      steps: [
        { tool: "help", params: { tool: "click" } },
        { tool: "click", params: { selector: "#bad" } },
        { tool: "status" },
      ],
    });
    assert.equal(stopped.ok, true);
    assert.equal(stopped.completed, 1);
    assert.equal(stopped.total, 3);
    assert.equal(stopped.failed.index, 1);
    assert.equal(stopped.failed.tool, "click");
    assert.equal(stopped.failed.error.code, "INVALID_PARAMS");
    assert.equal(stopped.results.length, 2);
  } finally {
    browser.close();
    await close();
  }
});

test("DL-U04 downloads fetch validates args, decodes Content-Disposition UTF-8, avoids overwrites, and enforces 25 MB cap", async () => {
  assert.equal(dispositionFileName("attachment; filename*=UTF-8''b%C3%A1o%20c%C3%A1o.csv; filename=\"fallback.csv\""), "báo cáo.csv");
  assert.equal(dispositionFileName('attachment; filename="report.pdf"'), "report.pdf");
  assert.equal(withExtension("export", "text/csv; charset=utf-8"), "export.csv");
  assert.equal(withExtension("already.json", "text/csv"), "already.json");

  const { daemon, home, port, call, close } = await startDaemon();
  let nextFetch = {
    ok: true,
    base64: Buffer.from("a,b\n1,2\n").toString("base64"),
    size: 8,
    type: "text/csv; charset=utf-8",
    disposition: "attachment; filename*=UTF-8''report%20Q4.csv",
    url: "https://example.com/export",
    downloadAttr: "",
  };
  const browser = await connectFakeBrowser(port, {
    handlers: {
      "dom.call": ({ op }) => {
        if (op === "fetchResource") return nextFetch;
        return { ok: true, url: "https://example.com/", title: "Ex", mutations: 0 };
      },
    },
  });
  try {
    await until(() => daemon.browsers.connected().length === 1);
    await call("tabs", { action: "new" });

    // Validation: neither or both of url/target
    assert.equal((await call("downloads", { action: "fetch" })).error.code, "INVALID_PARAMS");
    assert.equal((await call("downloads", { action: "fetch", url: "/a", target: "e1" })).error.code, "INVALID_PARAMS");

    // Auto-named save + collision avoidance (1)
    const f1 = await call("downloads", { action: "fetch", url: "/export" });
    assert.equal(f1.ok, true);
    assert.equal(f1.lane, "dom");
    assert.equal(path.basename(f1.path), "report Q4.csv");
    assert.equal(fs.readFileSync(f1.path, "utf8"), "a,b\n1,2\n");

    const f2 = await call("downloads", { action: "fetch", url: "/export" });
    assert.equal(f2.ok, true);
    assert.equal(path.basename(f2.path), "report Q4 (1).csv");

    // Explicit path overwrites
    const custom = path.join(home, "explicit", "out.csv");
    const f3 = await call("downloads", { action: "fetch", url: "/export", path: custom });
    assert.equal(f3.ok, true);
    assert.equal(f3.path, custom);

    const relative = await call("downloads", { action: "fetch", url: "/export", path: "out.csv" });
    assert.equal(relative.error?.code, "INVALID_PARAMS");
    assert.match(relative.error.message, /path must be absolute/);
    assert.ok(!fs.existsSync(path.resolve("out.csv")));

    // Oversized resource fails with INVALID_PARAMS
    nextFetch = /** @type {any} */ ({ ok: false, code: "INVALID_PARAMS", message: `resource exceeds maximum size of ${DOWNLOAD_MAX_BYTES} bytes` });
    const big = await call("downloads", { action: "fetch", url: "/huge" });
    assert.equal(big.ok, false);
    assert.equal(big.error.code, "INVALID_PARAMS");
  } finally {
    browser.close();
    await close();
  }
});

test("EVH-U01 eval fixture server serves all hard tasks, validates submissions, and formats summary report", async () => {
  const srv = await startEvalServer();
  try {
    assert.equal(EVAL_TASKS.length, 9);
    for (const task of EVAL_TASKS) {
      const res = await fetch(`${srv.base}/${task.id}`);
      assert.equal(res.status, 200, task.id);
      const html = await res.text();
      assert.match(html, /<!doctype html>/i, task.id);
      assert.equal(task.check(srv.state, ""), false, `${task.id} fails before submission`);
    }
    await fetch(`${srv.base}/submit/drag`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ card: "card-1", column: "done" }),
    });
    const dragTask = EVAL_TASKS.find((t) => t.id === "drag");
    assert.equal(dragTask?.check(srv.state), true);

    const newtabTask = EVAL_TASKS.find((t) => t.id === "newtab");
    assert.equal(newtabTask?.check(srv.state, `Code is INV-${srv.state.newtabToken}`), true);

    const md = formatReport([
      { task: "form", ok: true, turns: 3, inputTokens: 1200, outputTokens: 150, toolOutputChars: 800, cdpCalls: 0, ms: 420 },
      { task: "drag", ok: true, turns: 2, inputTokens: 900, outputTokens: 100, toolOutputChars: 400, cdpCalls: 1, ms: 310 },
    ]);
    assert.match(md, /\| form \| yes \|/);
    assert.match(md, /\*\*2\/2\*\*/);
  } finally {
    await srv.close();
  }
});
