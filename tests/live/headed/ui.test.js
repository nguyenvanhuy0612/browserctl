// @ts-check
// The live tests that run in a browser window (specs/README.md, Live suite): the user's view and
// focus, the toolbar popup, native dialogs, and input to a page that paints nothing. One browser for
// the whole file, one test after another: `npm run test:live:headed`, with the screen on and
// unlocked.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { freshPage, pageLog, sleep, startHarness } from "../harness.js";
import { pwPage } from "../pw.js";

/** @type {import("../harness.js").Harness} */
let h;
before(async () => {
  h = await startHarness({ headed: true });
});
after(async () => {
  await h?.close();
});
// each test opens its own tabs: close them so they do not pile up in the one browser
afterEach(() => h.closeTabs());

describe("the user's view", () => {
  test("SES-E01 / TABS-E01 new tab is inactive, not grouped, current; user's tab unchanged", async () => {
    const s = h.newSession();
    const userTab = await h.activeTab();
    const r = await h.ok("tabs", { action: "new", url: `${h.base}/page.html` }, s);
    assert.equal(r.current, r.tab.tab);
    assert.equal(r.tab.title, "Fixture page");
    const active = await h.activeTab();
    assert.equal(active.tabId, userTab.tabId);
    const list = await h.ok("tabs", { action: "list" }, s);
    assert.ok(list.tabs.some((/** @type {any} */ t) => t.tab === r.tab.tab && t.mine && t.current));
  });

  test("CLICK-E01 / CLICK-E02 synthetic clicks in a background tab; user's tab unchanged", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const userTab = await h.activeTab();
    const native = await h.ok("click", { target: "#native" }, s);
    assert.equal(native.lane, "dom");
    assert.equal(native.resolved.by, "selector");
    assert.equal(native.resolved.name, "Native button");
    await h.ok("click", { target: "text=Open conversation" }, s);
    const log = await pageLog(h, s);
    assert.ok(log.includes("native trusted=false") && log.includes("fake"), String(log));
    assert.equal((await h.activeTab()).tabId, userTab.tabId);
  });

  test("CLICK-E04 target=_blank opens a tab owned by the session, in the background, also while another session's tab is active", async () => {
    for (const otherActive of [false, true]) {
      if (otherActive) {
        const other = h.newSession();
        const tab = await freshPage(h, other);
        await h.ok("tabs", { action: "select", tab, focus: true }, other);
      }
      const before = await h.activeTab();
      const s = h.newSession();
      await freshPage(h, s);
      const r = await h.ok("click", { target: "#blank" }, s);
      assert.equal(r.outcome.newTabs.length, 1, JSON.stringify(r.outcome));
      const list = await h.ok("tabs", { action: "list" }, s);
      assert.ok(list.tabs.some((/** @type {any} */ t) => t.tab === r.outcome.newTabs[0].tab && t.mine));
      assert.equal((await h.activeTab()).tabId, before.tabId, "the user's view did not change");
    }
  });

  test("RLY-E01 cdp click, type, fill_form and screenshot in a background tab; the user's tab stays", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const userTab = await h.activeTab();
    await h.ok("click", { target: "#native", lane: "cdp" }, s);
    assert.equal((await h.ok("type", { target: "#tracked", text: "real", lane: "cdp" }, s)).value, "real");
    const form = await h.ok("fill_form", { fields: [{ target: "#agree", value: true }, { target: "#color", value: "Green" }], lane: "cdp" }, s);
    assert.equal(form.failed, null);
    assert.equal((await h.ok("take_screenshot", {}, s)).lane, "cdp");
    const log = await pageLog(h, s);
    assert.ok(log.includes("native trusted=true") && log.includes("tracked real"), String(log));
    assert.equal((await h.activeTab()).tabId, userTab.tabId);
  });

  test("RUN-E06 context.newPage joins the session", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("run", { code: "const p = await context.newPage(); await p.goto(page.url().replace('page.html', 'other.html')); return p.url();" }, s);
    const list = await h.ok("tabs", { action: "list" }, s);
    const opened = list.tabs.find((/** @type {any} */ t) => t.mine && t.url.endsWith("other.html"));
    assert.ok(opened, JSON.stringify(list.tabs));
    assert.equal(opened.active, false);
  });

  test("TABS-E02 select with focus shows the tab to the user", async () => {
    const s = h.newSession();
    const tab = await freshPage(h, s);
    await h.ok("tabs", { action: "select", tab, focus: true }, s);
    assert.equal((await h.activeTab()).tabId, tab);
  });
});

describe("focus", () => {
  /** @param {"dom" | "cdp"} lane */
  const open = (lane) => pwPage(h, h.newSession(), lane);
  /** @param {ReturnType<typeof pwPage>} page */
  const snapshot = async (page) => /** @type {string} */ ((await h.ok("snapshot", { full: true }, page.session)).snapshot);

  test("AR-077 the focused element is marked active in a focused tab", async (t) => {
    const page = open("dom");
    await page.setContent(`<button id="btn1">Button 1</button><button id="btn2" autofocus>Button 2</button>`);
    // [active] needs a focused document, as in Playwright's runs: show the tab
    const { current } = await h.ok("tabs", { action: "list" }, page.session);
    await h.ok("tabs", { action: "select", tab: current, focus: true }, page.session);
    let focused = false;
    for (let i = 0; i < 50 && !focused; i++) focused = (await page.evaluate("document.hasFocus() && document.activeElement?.id === 'btn2'")) || (await sleep(100), false);
    if (!focused) return t.skip("the browser window never got OS focus (another app is in front, or the screen is locked)");
    assert.match((await snapshot(page)).split("\n").find((l) => l.includes('"Button 2"')) ?? "", /\[active\]/);
  });
});

describe("native dialogs", () => {
  test("DOM-E09 an alert opened while loading in the focused tab: TIMEOUT with the page-blocked hint", async () => {
    const s = h.newSession();
    const tab = await freshPage(h, s);
    await h.ok("tabs", { action: "select", tab, focus: true }, s);
    // The alert deliberately prevents load completion. Start the navigation without waiting for load.
    const ref = { instanceId: h.daemon.browsers.connected()[0].instanceId, tabId: tab };
    const observer = h.daemon.observe(ref);
    try {
      const url = `${h.base}/early-alert.html`;
      await h.daemon.linkOf(ref).request("tabs.navigate", { tabId: tab, url });
      const committed = () => observer.events.some(e => e.name === "nav.committed" && e.data.url === url);
      const deadline = Date.now() + 5000;
      while (!committed() && Date.now() < deadline) await sleep(50);
      assert.ok(committed(), "early-alert fixture committed in focused tab");
    } finally {
      observer.stop();
    }
    const r = await h.call("snapshot", {}, s);
    assert.equal(r.error?.code, "TIMEOUT", JSON.stringify(r));
    assert.match(r.error.hint, /dialog only the user can answer/);
    await h.ok("tabs", { action: "close", tab }, s);
    const open = (await h.ok("tabs", { action: "list" }, s)).tabs.map((/** @type {any} */ t) => t.tab);
    assert.ok(!open.includes(tab));
  });

  test("DOM-E05 / DLG-E06 an armed confirm is answered and logged; a user's tab keeps the real dialog", async () => {
    const s = h.newSession();
    await freshPage(h, s, "widgets.html");
    const r = await h.ok("click", { target: "#sure" }, s);
    assert.deepEqual(r.outcome.dialogs, [{ type: "confirm", message: "Sure?", answer: false }]);
    const user = await h.userTab(`${h.base}/widgets.html`);
    try {
      assert.equal(await user.evaluate("document.documentElement.dataset.bctlDialogPolicy ?? null"), null);
      const dialog = await user.dialogFrom("document.querySelector('#sure').click()");
      assert.deepEqual([dialog.type, dialog.message], ["confirm", "Sure?"]);
      assert.equal(await user.evaluate("document.documentElement.dataset.bctlDialogLog ?? null"), null);
    } finally {
      await user.close();
    }
  });
});

describe("input to a page that paints nothing", () => {
  test("RLY-E05 the first cdp click after attaching a background tab lands", async () => {
    const s = h.newSession();
    await freshPage(h, s, "canvas.html");
    await h.ok("click", { target: "#c", lane: "cdp" }, s);
    assert.deepEqual(await pageLog(h, s), ["canvas 100,50 trusted=true"]);
  });
});

describe("popup", () => {
  test("UI-E01 / UI-E02 popup shows connection, alias, user scripts and attachments", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const idle = await h.popupText();
    assert.match(idle, /Connection\s+Connected/);
    assert.match(idle, /Control\s+Active/);
    assert.match(idle, new RegExp(`Alias\\s+${h.daemon.browsers.connected()[0].alias}`));
    assert.match(idle, /Allow User Scripts\s+On/);
    // tabs of earlier tests stay attached until the harness's 3 s idle detach: wait them out
    for (let i = 0; i < 60 && (await h.ok("status", {}, s)).browsers[0].attached.length; i++) await sleep(100);
    await h.ok("click", { target: "#native", lane: "cdp" }, s);
    assert.match(await h.popupText(), /Attached to 1 tab/);
  });

  test("UI-E04 clicking Stop in the popup detaches CDP and blocks DOM/CDP calls until Resume", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("click", { target: "#native", lane: "cdp" }, s);
    assert.equal((await h.ok("status", {}, s)).browsers[0].attached.length, 1);

    const stoppedText = await h.clickPopup("#pause");
    try {
      assert.match(stoppedText, /Control\s+Paused/);
      const st = await h.ok("status", {}, s);
      assert.equal(st.browsers[0].paused, true);
      assert.equal(st.browsers[0].attached.length, 0);

      const domBlocked = await h.call("click", { target: "#native", lane: "dom" }, s);
      assert.equal(domBlocked.ok, false);
      assert.equal(domBlocked.error.code, "PAUSED");

      const cdpBlocked = await h.call("click", { target: "#native", lane: "cdp" }, s);
      assert.equal(cdpBlocked.ok, false);
      assert.equal(cdpBlocked.error.code, "PAUSED");
    } finally {
      const resumedText = await h.clickPopup("#pause");
      assert.match(resumedText, /Control\s+Active/);
    }
    const afterResume = await h.ok("click", { target: "#native", lane: "dom" }, s);
    assert.equal(afterResume.ok, true);
  });
});

describe("extension health", () => {
  test("API-E01 / UI-E03 Errors page empty after CDP-lane work and the popup", async () => {
    assert.deepEqual(await h.extensionErrors(), []);
  });
});
