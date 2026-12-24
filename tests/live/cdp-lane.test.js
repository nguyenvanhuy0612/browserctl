// @ts-check
// CDP lane: trusted input, background rendering, screenshots, response bodies, run, idle detach.
// The popup and the tests about the user's view are in headed/ui.test.js.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, afterEach, before, describe, test } from "node:test";
import { freshPage, pageLog, sleep, startHarness } from "./harness.js";

/** @type {Awaited<ReturnType<typeof startHarness>>} */
let h;
before(async () => {
  h = await startHarness();
});
after(async () => {
  await h?.close();
});
// each test opens its own tabs: close them so a long file does not pile tabs up
afterEach(() => h.closeTabs());

describe("actions that need the cdp lane", () => {
  test("CLICK-E09 a handler that needs isTrusted: DOM lane hints, lane cdp works", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const dom = await h.ok("click", { target: "#trustedonly" }, s);
    assert.match(dom.hint ?? "", /lane: "cdp"/);
    const real = await h.ok("click", { target: "#trustedonly", lane: "cdp" }, s);
    assert.equal(real.lane, "cdp");
    assert.equal(real.resolved.name, "Trusted only");
    assert.ok((await pageLog(h, s)).includes("trusted click"));
  });

  test("CLICK-E10 window.open is blocked in the DOM lane with a hint; lane cdp opens a tab owned by the session", async () => {
    const s = h.newSession();
    // the handler changes nothing in the page, so a blocked popup leaves the click without effect
    const opener = h.content(`<button id="popup" onclick="window.__opened = Boolean(window.open('${h.base}/other.html'))">Open popup</button>`);
    await h.ok("navigate", { url: opener }, s);
    const dom = await h.ok("click", { target: "#popup" }, s);
    assert.equal(dom.outcome.newTabs.length, 0);
    assert.match(dom.hint ?? "", /lane: "cdp"/);
    assert.equal((await h.ok("evaluate", { function: "() => window.__opened" }, s)).value, false);
    const real = await h.ok("click", { target: "#popup", lane: "cdp" }, s);
    assert.equal(real.outcome.newTabs.length, 1, JSON.stringify(real.outcome));
    const list = await h.ok("tabs", { action: "list" }, s);
    assert.ok(list.tabs.some((/** @type {any} */ t) => t.tab === real.outcome.newTabs[0].tab && t.mine));
  });

  test("HOV-E01 / HOV-E02 / HOV-E03 a script menu opens in the DOM lane; a CSS :hover menu only with lane cdp", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const js = await h.ok("hover", { target: "#jsmenu" }, s);
    assert.equal(js.lane, "dom");
    assert.equal(js.outcome.domChanged, true);
    const display = async () => (await h.ok("evaluate", { function: "() => getComputedStyle(document.querySelector('#hovermenu .item')).display" }, s)).value;
    const css = await h.ok("hover", { target: "#hovermenu" }, s);
    assert.match(css.hint ?? "", /lane: "cdp"/);
    assert.equal(await display(), "none");
    await h.ok("hover", { target: "#hovermenu", lane: "cdp" }, s);
    assert.equal(await display(), "block");
  });

  test("RLY-E06 run sees the main world after the daemon's Playwright attached the tab", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("evaluate", { function: "() => 1", lane: "cdp" }, s);
    assert.equal((await h.ok("run", { code: "return await page.evaluate(() => 1 + 1);", timeout: 10 }, s)).value, 2);
  });
});

describe("beforeunload", () => {
  /** A page that asks before unloading, touched with real input so Chrome would ask. @param {string} s */
  async function guardedPage(s, page = "unload.html") {
    await freshPage(h, s, page);
    await h.ok("click", { target: "#touch", lane: "cdp" }, s);
  }
  const handlersRan = async (/** @type {string} */ s) => (await h.ok("evaluate", { function: "() => sessionStorage.getItem('unloadHandlers')" }, s)).value;

  test("NAV-E04 / DLG-E05 after the idle detach, navigate and a DOM-lane link click leave pages whose beforeunload handlers ask, in each way a page sets them", async () => {
    const guarded = [];
    for (const [page, handlers] of [
      ["unload.html", "listener property "],
      ["unload-attr.html", "attribute "],
      ["unload-prop.html", "body property "],
    ]) {
      const s = h.newSession();
      await guardedPage(s, page);
      guarded.push({ s, page, handlers });
    }
    const clicking = h.newSession();
    await guardedPage(clicking);
    assert.deepEqual(await h.untilDetached(), []); // the shim, not the debugger, must handle it
    for (const { s, page, handlers } of guarded) {
      const started = Date.now();
      const r = await h.ok("navigate", { url: `${h.base}/other.html` }, s);
      assert.equal(r.title, "Other page", page);
      assert.equal(r.settled, true);
      assert.ok(Date.now() - started < 5000, `${page} took ${Date.now() - started} ms`);
      assert.equal(await handlersRan(s), handlers, page);
    }
    const r = await h.ok("click", { target: "#away" }, clicking);
    assert.equal(r.outcome.urlChanged, true);
    assert.equal(r.outcome.title, "Other page");
  });
});

describe("background rendering", () => {
  test("SCR-E04 / SCR-E05 lazy list: DOM lane hints in a background tab, lane cdp loads more", async () => {
    const s = h.newSession();
    await freshPage(h, s, "lazy.html");
    const dom = await h.ok("scroll", { to: "bottom" }, s);
    assert.equal(dom.contentGrew, false);
    assert.match(dom.hint ?? "", /lane: "cdp"/);
    const real = await h.ok("scroll", { direction: "down", amount: 5000, lane: "cdp" }, s);
    assert.equal(real.lane, "cdp");
    assert.equal(real.contentGrew, true, JSON.stringify(real));
  });

  test("SHOT-E02 background tab screenshot through the CDP lane", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const r = await h.ok("take_screenshot", {}, s);
    assert.equal(r.lane, "cdp");
    assert.ok(fs.statSync(r.path).size > 5000 && r.width > 100, JSON.stringify(r));
    const el = await h.ok("take_screenshot", { target: "#native", format: "png" }, s);
    assert.ok(el.width > 10 && el.width < 400, JSON.stringify(el));
  });

  test("SHOT-E01 the active tab is captured without the debugger", async (t) => {
    const s = h.newSession();
    const tab = await freshPage(h, s);
    await h.ok("tabs", { action: "select", tab, focus: true }, s);
    // the window takes 0.5 to 1.5 s to become visible after activation
    const visible = async () => (await h.ok("evaluate", { function: "() => document.visibilityState" }, s)).value === "visible";
    let shown = await visible();
    for (let i = 0; i < 50 && !shown; i++) shown = (await sleep(100), await visible());
    if (!shown) {
      t.skip("the tab never became visible: the screen is locked or the window cannot be shown, so no DOM-lane capture is possible");
      return;
    }
    const r = await h.ok("take_screenshot", {}, s);
    assert.equal(r.lane, "dom", JSON.stringify(r));
    assert.ok(fs.statSync(r.path).size > 5000);
  });
});

describe("network and evaluate", () => {
  test("NET-E06 same endpoint across capture epochs", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const fetchOne = async () => {
      await h.ok("evaluate", { function: "async () => (await fetch('/other.html', {cache:'no-store'})).text()" }, s);
      return (await h.ok("network_requests", { filter: "/other.html", types: ["xhr"] }, s)).requests[0].id;
    };
    const historical = await fetchOne();
    await h.ok("network_requests", { captureBodies: true }, s);
    const first = await fetchOne();
    await h.ok("network_requests", { captureBodies: true }, s);
    const expectBody = async (/** @type {number} */ id) => {
      for (let attempt = 0; attempt < 30; attempt++) {
        const r = await h.call("network_requests", { id, body: true }, s);
        if (r.ok) return assert.match(r.request.body, /Other page/);
        assert.equal(r.error.code, "BODY_UNAVAILABLE");
        await sleep(50);
      }
      assert.fail(`no body for captured request ${id}`);
    };
    await expectBody(first);
    assert.equal((await h.call("network_requests", { id: historical, body: true }, s)).error.code, "BODY_UNAVAILABLE");
    await h.ok("network_requests", { captureBodies: false }, s);
    const gap = await fetchOne();
    await h.ok("network_requests", { captureBodies: true }, s);
    await expectBody(await fetchOne());
    for (const id of [first, gap]) assert.equal((await h.call("network_requests", { id, body: true }, s)).error.code, "BODY_UNAVAILABLE");
  });

  test("EVAL-E13 duplicate frame URLs and selectors round trip through both lanes", async () => {
    const s = h.newSession();
    const child = h.content("<button id='same'>child</button>");
    await h.ok("navigate", { url: h.content("<button id='same'>main</button>") }, s);
    await h.ok("evaluate", { arg: child, function: `async url => {
      for (const name of ['discard', 'left', 'right']) {
        const f = document.createElement('iframe'); f.name = name; f.src = url;
        const loaded = new Promise(resolve => f.onload = resolve); document.body.append(f); await loaded;
        if (name === 'discard') f.remove();
      }
    }` }, s);
    const list = async (/** @type {string} */ lane) => (await h.ok("evaluate", { lane, frame: "all", function: "() => window.name || 'main'" }, s)).frames;
    const dom = await list("dom");
    const ids = (/** @type {{value: string, frameId: number}[]} */ frames) => Object.fromEntries(frames.map(f => [f.value, f.frameId]));
    assert.deepEqual(Object.keys(ids(dom)).sort(), ["left", "main", "right"]);
    for (const f of dom) {
      for (const frame of [f.frameId, `f${f.frameId}`]) {
        const r = await h.ok("evaluate", { lane: "cdp", frame, target: "#same", function: "el => [window.name || 'main', el.textContent]" }, s);
        assert.deepEqual(r.value, [f.value, f.value === "main" ? "main" : "child"]);
      }
    }
    assert.deepEqual(ids(await list("cdp")), ids(dom));
    const byUrl = await h.ok("evaluate", { lane: "cdp", frame: child, target: "#same", function: "el => el.textContent" }, s);
    assert.equal(byUrl.value, "child");
    const missing = await h.call("evaluate", { lane: "cdp", frame: "no-such-frame", target: "#same", function: "el => el.textContent" }, s);
    assert.equal(missing.error.code, "TARGET_NOT_FOUND");
  });

  test("DL-E01 real click downloads a fixture and returns its completed file", async () => {
    const s = h.newSession();
    await h.ok("navigate", { url: h.content('<a id="save" download="bctl-fixture.txt" href="data:text/plain,download-fixture">save</a>') }, s);
    await h.ok("click", { target: "#save", lane: "cdp" }, s);
    const { download } = await h.ok("downloads", { action: "wait", filter: "bctl-fixture.txt", timeout: 10 }, s);
    assert.equal(download.state, "complete");
    assert.equal(fs.readFileSync(download.filename, "utf8"), "download-fixture");
    assert.equal((await h.ok("downloads", { action: "list", id: download.id }, s)).downloads[0].filename, download.filename);
  });

  test("STO-E01 HttpOnly cookie round trip", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const key = "fixture_http_only";
    await h.ok("storage", { action: "set", key, value: { value: "private-fixture", httpOnly: true, path: "/" } }, s);
    assert.equal((await h.ok("storage", { key }, s)).cookies[0].httpOnly, true);
    assert.doesNotMatch((await h.ok("evaluate", { function: "() => document.cookie" }, s)).value, /fixture_http_only/);
    await h.ok("storage", { action: "delete", key }, s);
    assert.equal((await h.ok("storage", { key }, s)).count, 0);
  });

  test("NET-E04 response bodies with captureBodies", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("network_requests", { captureBodies: true }, s);
    await h.ok("evaluate", { function: "async () => { await new Promise((r) => { const i = new Image(); i.onload = i.onerror = r; i.src = '/pw/pptr.png'; }); return (await fetch('/other.html')).status; }" }, s);
    await sleep(500);
    const list = await h.ok("network_requests", { filter: "other.html" }, s);
    const detail = await h.ok("network_requests", { id: list.requests[0].id, body: true }, s);
    assert.match(detail.request.body, /Other page/);
    const image = await h.ok("network_requests", { filter: "pptr.png" }, s);
    assert.equal((await h.call("network_requests", { id: image.requests[0].id, body: true }, s)).error.code, "BODY_UNAVAILABLE");
    assert.equal(detail.capturingBodies, true);
    await h.ok("network_requests", { captureBodies: false }, s);
  });

  test("EVAL-E08 evaluate with lane cdp through Playwright", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    assert.equal((await h.ok("evaluate", { function: "() => document.title", lane: "cdp" }, s)).value, "Fixture page");
    assert.equal((await h.ok("evaluate", { function: "(el) => el.id", target: "#native", lane: "cdp" }, s)).value, "native");
  });
});

describe("run", () => {
  test("RUN-E01 / RUN-E02 value and persistent state", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    assert.equal((await h.ok("run", { code: "return await page.title();" }, s)).value, "Fixture page");
    await h.ok("run", { code: "state.n = (state.n ?? 0) + 1; return state.n;" }, s);
    assert.equal((await h.ok("run", { code: "state.n = (state.n ?? 0) + 1; return state.n;" }, s)).value, 2);
    const logged = await h.ok("run", { code: "console.log('hi', 1); return null;" }, s);
    assert.deepEqual(logged.console, ["hi 1"]);
  });

  test("RUN-E03 page.mouse.click by coordinates on a canvas", async () => {
    const s = h.newSession();
    await freshPage(h, s, "canvas.html");
    await h.ok("run", { code: "await page.mouse.click(60, 50);" }, s);
    assert.deepEqual(await pageLog(h, s), ["canvas 10,10 trusted=true"]);
  });

  test("RUN-E04 error names the line", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const r = await h.call("run", { code: "const a = 1;\nconst b = 2;\nthrow new Error('bad line');" }, s);
    assert.equal(r.error.code, "EVAL_ERROR");
    assert.match(r.error.message, /bad line \(line 3 of code\)/);
  });

  test("RUN-E05 a synchronous loop is killed, the daemon keeps answering, state starts over", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("run", { code: "state.kept = true; return 1;" }, s);
    const loop = h.call("run", { code: "while (true) {}", timeout: 2 }, s);
    await sleep(500);
    const meanwhile = await h.ok("status", {}, s);
    assert.ok(meanwhile.browsers.length === 1);
    const r = await loop;
    assert.equal(r.error.code, "TIMEOUT");
    assert.equal((await h.ok("run", { code: "return state.kept ?? false;" }, s)).value, false);
  });

  test("RLY-E07 waitForLoadState resolves on a loaded tab, every time", async () => {
    for (let i = 0; i < 8; i++) {
      const s = h.newSession();
      await freshPage(h, s);
      const code = "for (const state of ['domcontentloaded', 'load']) await page.waitForLoadState(state, { timeout: 3000 }); return 'loaded';";
      assert.equal((await h.ok("run", { code, timeout: 10 }, s)).value, "loaded", `run ${i}`);
      await h.closeTabs();
    }
  });

  test("RUN-E12 a tab the page opens is the worker's popup", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const code = `await page.evaluate((u) => { const a = document.createElement("a"); a.href = u; a.target = "_blank"; a.id = "pop"; a.textContent = "pop"; document.body.prepend(a); }, ${JSON.stringify(`${h.base}/other.html`)});
const [popup] = await Promise.all([page.waitForEvent("popup", { timeout: 5000 }), page.click("#pop")]);
await popup.waitForLoadState("domcontentloaded");
return { url: popup.url(), pages: context.pages().length };`;
    const r = await h.ok("run", { code, timeout: 20 }, s);
    assert.match(r.value.url, /other\.html$/);
    assert.equal(r.value.pages, 2);
  });

  test("RUN-E13 state and the worker stay across the session's tabs; page is the call's tab", async () => {
    const s = h.newSession();
    const a = await freshPage(h, s);
    const b = await freshPage(h, s, "other.html");
    await h.ok("run", { code: "state.from = page.url(); return null;", tab: a }, s);
    const r = await h.ok("run", { code: "return [state.from, page.url()];", tab: b }, s);
    assert.match(r.value[0], /page\.html$/);
    assert.match(r.value[1], /other\.html$/);
    assert.match((await h.ok("run", { code: "return page.url();", tab: a }, s)).value, /page\.html$/);
  });

  test("RUN-E14 after the extension reconnects run starts a new worker", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("run", { code: "state.n = 1; return 1;" }, s);
    await h.stopServiceWorker();
    const r = await h.ok("run", { code: "return [state.n ?? null, page.url()];", timeout: 20 }, s);
    assert.equal(r.value[0], null);
    assert.match(r.value[1], /page\.html$/);
  });

  // RUN-E07 to RUN-E11 adopt playwright-mcp's run-code.spec.ts cases.
  test("RUN-E07 role click, then return an object", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const r = await h.ok("run", { code: 'await page.getByRole("button", { name: "Native button" }).click(); return { message: "Hello, world!" };' }, s);
    assert.deepEqual(r.value, { message: "Hello, world!" });
    assert.ok((await pageLog(h, s)).includes("native trusted=true"));
  });

  test("RUN-E08 require is not defined", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const r = await h.call("run", { code: "require('fs');" }, s);
    assert.equal(r.error.code, "EVAL_ERROR");
    assert.match(r.error.message, /require is not defined/);
  });

  test("RUN-E09 benign globals", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const code = "return { setTimeout: typeof setTimeout, URL: typeof URL, fetch: typeof fetch, Buffer: typeof Buffer, crypto: typeof crypto, AbortController: typeof AbortController, TextEncoder: typeof TextEncoder, require: typeof require };";
    const r = await h.ok("run", { code }, s);
    assert.deepEqual(r.value, { setTimeout: "function", URL: "function", fetch: "function", Buffer: "function", crypto: "object", AbortController: "function", TextEncoder: "function", require: "undefined" });
  });

  test("RUN-E10 delayed route with setTimeout", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const code = `await page.route("**/api/slow", async (route) => {
      await new Promise((r) => setTimeout(r, 100));
      await route.fulfill({ body: JSON.stringify({ path: new URL(route.request().url()).pathname }) });
    });
    return await page.evaluate(async () => (await fetch("/api/slow")).json());`;
    assert.deepEqual((await h.ok("run", { code }, s)).value, { path: "/api/slow" });
  });

  test("RUN-E11 errors from route handlers and listeners keep the worker", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("run", { code: "state.kept = true;" }, s);
    const route = await h.call("run", { code: "await page.route('**/route-throws.json', async () => { throw new Error('route handler failed'); }); return await page.evaluate(async () => (await fetch('/route-throws.json')).text());", timeout: 10 }, s);
    assert.equal(route.error?.code, "EVAL_ERROR", JSON.stringify(route));
    assert.match(route.error.message, /uncaught in a listener or route handler: .*route handler failed/);
    await h.ok("tabs", { action: "list" }, s);

    await h.ok("run", { code: "await page.unrouteAll({ behavior: 'ignoreErrors' }); const onDone = (req) => { if (req.url().endsWith('/other.html')) { page.off('requestfinished', onDone); throw new TypeError('page listener failed'); } }; page.on('requestfinished', onDone);" }, s);
    const during = await h.call("run", { code: "await Promise.all([page.waitForEvent('requestfinished'), page.evaluate(() => fetch('/other.html').then((r) => r.text()))]); await page.waitForTimeout(100);" }, s);
    assert.match(during.error?.message ?? "", /page listener failed/, JSON.stringify(during));

    await h.ok("run", { code: "setTimeout(() => { throw new Error('late failure'); }, 50);" }, s);
    await sleep(200);
    const next = await h.ok("run", { code: "return state.kept;" }, s);
    assert.equal(next.value, true);
    assert.deepEqual(next.console, ["uncaught: Error: late failure"]);
  });

  test("RUN-E11 an async error from one overlapping run does not fail the other", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("run", { code: "state.ready = false;" }, s);
    const [failed, other] = await Promise.all([
      h.call("run", { code: `
        while (!state.ready) await new Promise(resolve => setTimeout(resolve, 10));
        setTimeout(() => { state.fired = true; throw new Error("first call"); }, 0);
        await new Promise(() => {});
      `, timeout: 4 }, s),
      h.call("run", { code: `
        state.ready = true;
        while (!state.fired) await new Promise(resolve => setTimeout(resolve, 10));
        return "second call";
      `, timeout: 4 }, s),
    ]);
    assert.equal(failed.error?.code, "EVAL_ERROR", JSON.stringify(failed));
    assert.match(failed.error.message, /first call/);
    assert.equal(other.value, "second call", JSON.stringify(other));
  });
});

describe("targets in the CDP lane", () => {
  test("TGT-E05 a ref and a frame ref acted on with lane cdp; markers removed", async () => {
    const s = h.newSession();
    await freshPage(h, s, "frames.html");
    await sleep(500);
    const snap = (await h.ok("snapshot", {}, s)).snapshot;
    const childRef = /\[ref=(f\d+e\d+)\]/.exec(snap.split("\n").find((/** @type {string} */ l) => l.includes('button "Child button"')) ?? "")?.[1];
    assert.ok(childRef, snap);
    const r = await h.ok("click", { target: childRef, lane: "cdp" }, s);
    assert.equal(r.lane, "cdp");
    assert.equal(r.resolved.name, "Child button");
    assert.equal((await h.ok("get", { target: childRef, what: "attribute", name: "data-bctl-target" }, s)).value, null);
    await freshPage(h, s, "page.html");
    const page = (await h.ok("snapshot", {}, s)).snapshot;
    const native = /\[ref=(e\d+)\]/.exec(page.split("\n").find((/** @type {string} */ l) => l.includes('button "Native button"')) ?? "")?.[1];
    assert.ok(native);
    await h.ok("click", { target: native, lane: "cdp" }, s);
    assert.ok((await pageLog(h, s)).some((/** @type {string} */ e) => e.startsWith("native")));
    assert.equal((await h.ok("evaluate", { function: "() => document.querySelectorAll('[data-bctl-target]').length" }, s)).value, 0);
  });
});

describe("common action parameters, cdp", () => {
  test("ACT-E05 / TGT-E08 cdp: locators, wait, scroll none and center", async () => {
    const s = h.newSession();
    await freshPage(h, s, "locators.html");
    await h.ok("click", { target: "testid=submit-btn", lane: "cdp" }, s);
    await h.ok("click", { target: "title=Close dialog", lane: "cdp" }, s);
    const typed = await h.ok("type", { target: "label=Email", text: "x@y.z", lane: "cdp" }, s);
    assert.equal(typed.value, "x@y.z");
    assert.deepEqual(await pageLog(h, s), ["submit", "close"]);
    await freshPage(h, s, "actions.html");
    const met = await h.ok("click", { target: "#show", lane: "cdp", wait: { text: "Shown later" } }, s);
    assert.equal(met.waited.ok, true);
    const none = await h.call("click", { target: "#far", lane: "cdp", scroll: "none" }, s);
    assert.equal(none.error?.code, "TARGET_OUTSIDE_VIEWPORT", JSON.stringify(none));
    await h.ok("click", { target: "#far", lane: "cdp", scroll: "center" }, s);
    assert.deepEqual(await pageLog(h, s), ["far"]);
    /** @param {Promise<any>} call */
    const fast = async (call) => {
      const started = Date.now();
      const r = await Promise.race([call, sleep(8000).then(() => ({ hung: true }))]);
      return { r, ms: Date.now() - started };
    };
    await freshPage(h, s, "actions.html");
    const covered = await fast(h.call("click", { target: "#covered", lane: "cdp", timeout: 0 }, s));
    assert.ok(covered.ms < 3000 && covered.r.ok === false, `timeout 0: ${covered.ms} ms ${JSON.stringify(covered.r).slice(0, 200)}`);
    const upload = await fast(h.call("file_upload", { target: "#nochooser", paths: [new URL(import.meta.url).pathname], timeout: 0.5 }, s));
    assert.ok(upload.ms < 3000 && upload.r.ok === false, `upload: ${upload.ms} ms ${JSON.stringify(upload.r).slice(0, 200)}`);
  });
});

describe("new tools (pdf, drag, batch, downloads fetch)", () => {
  test("PDF-E01 saves a real PDF from a background tab with default path and explicit landscape path", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const r1 = await h.ok("pdf", {}, s);
    assert.equal(r1.lane, "cdp");
    assert.ok(r1.pages >= 1);
    assert.ok(r1.bytes > 100);
    assert.equal(fs.readFileSync(r1.path).subarray(0, 5).toString("latin1"), "%PDF-");

    const outPath = path.join(os.tmpdir(), `bctl-pdf-e01-${Date.now()}.pdf`);
    try {
      const r2 = await h.ok("pdf", { path: outPath, landscape: true }, s);
      assert.equal(r2.path, outPath);
      assert.equal(fs.readFileSync(outPath).subarray(0, 5).toString("latin1"), "%PDF-");
    } finally {
      fs.rmSync(outPath, { force: true });
    }
  });

  test("DRAG-E01 drags both pointer-driven and HTML5 draggable cards in a background tab", async () => {
    const s = h.newSession();
    await freshPage(h, s, "drag.html");
    const r1 = await h.ok("drag", { source: "#p-card", target: "#p-done" }, s);
    assert.equal(r1.lane, "cdp");
    assert.equal(r1.outcome.domChanged, true);
    const r2 = await h.ok("drag", { source: "#h-card", target: "#h-done" }, s);
    assert.equal(r2.lane, "cdp");
    assert.deepEqual(await pageLog(h, s), ["pointer-moved", "html5-moved"]);
  });

  test("BAT-E01 multi-step commands batch runs navigate, type, click, and eval with verbatim regex backslashes", async () => {
    const s = h.newSession();
    const res = await h.ok(
      "batch",
      {
        commands: [
          `navigate ${h.base}/page.html`,
          'type #name "Ada 42"',
          "click #native",
          'eval "() => /\\d+/.exec(document.querySelector(\'#name\').value)?.[0]"',
        ].join("\n"),
      },
      s,
    );
    assert.equal(res.completed, 4);
    assert.equal(res.total, 4);
    assert.equal(res.results[3].result.value, "42");
  });

  test("DL-E02 downloads fetch downloads relative URL and link target in DOM lane without attaching debugger", async () => {
    const s = h.newSession();
    const pageUrl = h.content(`<!doctype html><title>Fetch DL</title><a id="dl" href="/page.html" download="saved-page.html">Download</a>`);
    await h.ok("navigate", { url: pageUrl }, s);
    // Wait out any prior CDP attachment idle timer so we verify zero debugger attachments occur.
    for (let i = 0; i < 60 && (await h.ok("status", {}, s)).browsers[0].attached.length; i++) await sleep(100);

    const byUrl = await h.ok("downloads", { action: "fetch", url: "/page.html" }, s);
    assert.equal(byUrl.lane, "dom");
    assert.ok(byUrl.bytes > 50);
    assert.match(fs.readFileSync(byUrl.path, "utf8"), /Native button/);

    const byTarget = await h.ok("downloads", { action: "fetch", target: "#dl" }, s);
    assert.equal(byTarget.lane, "dom");
    assert.equal(path.basename(byTarget.path), "saved-page.html");
    assert.match(fs.readFileSync(byTarget.path, "utf8"), /Native button/);
    assert.deepEqual((await h.ok("status", {}, s)).browsers[0].attached, []);
  });
});

describe("health", () => {
  test("API-E01 the extension's Errors page stays empty after CDP-lane work", async () => {
    assert.deepEqual(await h.extensionErrors(), []);
  });
});
