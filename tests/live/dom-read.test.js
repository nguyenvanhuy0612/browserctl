// @ts-check
// DOM-lane reading (snapshot, read, get), locators, common action parameters, waiting and evaluate
// against fixture pages in background tabs.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import { freshPage, pageLog, refIn, sleep, startHarness } from "./harness.js";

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

describe("snapshot and read", () => {
  const closedElement = `customElements.define("x-closed", class extends HTMLElement {
  constructor() {
    super();
    const root = this.attachShadow({ mode: "closed" });
    root.innerHTML = "<p>Closed text</p><button>Closed button</button>";
    root.querySelector("button").onclick = () => (window.__log ??= []).push("closed clicked");
  }
});`;
  const pdfNotice = "- (PDF in Chrome's viewer; its text is not in the page; take_screenshot shows it, evaluate with fetch(location.href) gets the file)";

  test("SNAP-E13 a closed shadow root is listed and acted on; built-in controls are unchanged", async () => {
    const s = h.newSession();
    const url = h.content(`<input value="v"><select><option>One</option></select><details><summary>More</summary><p>Inside</p></details><x-closed></x-closed><script>${closedElement}</script>`);
    await h.ok("navigate", { url }, s);
    const text = /** @type {string} */ ((await h.ok("snapshot", {}, s)).snapshot);
    assert.match(text, /Closed text/);
    await h.ok("click", { target: refIn(text, 'button "Closed button"') }, s);
    assert.deepEqual(await pageLog(h, s), ["closed clicked"]);
    const lines = text.split("\n");
    const indent = (/** @type {string} */ l) => l.length - l.trimStart().length;
    const at = lines.findIndex((l) => l.includes("- textbox"));
    assert.ok(indent(lines[at + 1] ?? "") <= indent(lines[at]), `textbox has no children:\n${text}`);
    assert.equal(lines.filter((l) => l.includes("- option")).length, 1, text);
  });

  test("SNAP-E14 a PDF tab gives the PDF notice in snapshot and read", async () => {
    const s = h.newSession();
    await h.ok("navigate", { url: `${h.base}/doc.pdf` }, s);
    assert.equal((await h.ok("snapshot", {}, s)).snapshot, pdfNotice);
    assert.equal((await h.ok("read", {}, s)).text, pdfNotice);
  });

  test("SNAP-E15 a canvas notice for drawn areas; frames 6 deep are read, deeper than 10 marked not read", async () => {
    const s = h.newSession();
    const nest = (/** @type {number} */ n, /** @type {string} */ inner) => {
      let html = inner;
      for (let i = 0; i < n; i++) html = `<iframe srcdoc="${html.replace(/&/g, "&amp;").replace(/"/g, "&quot;")}"></iframe>`;
      return html;
    };
    const url = h.content(`<canvas width="300" height="150"></canvas><canvas width="16" height="16"></canvas>${nest(6, "<p>Six levels down</p>")}${nest(12, "<p>Twelve levels down</p>")}`);
    await h.ok("navigate", { url }, s);
    const text = /** @type {string} */ ((await h.ok("snapshot", {}, s)).snapshot);
    const notices = text.split("\n").filter((l) => l.includes("canvas"));
    assert.deepEqual(notices, ["- (1 canvas area drawn on the page, largest 300x150 px; their content is pixels, not text; take_screenshot shows it)"]);
    assert.match(text, /Six levels down/);
    assert.doesNotMatch(text, /Twelve levels down/);
    assert.match((await h.ok("read", {}, s)).text, /Six levels down/);
    assert.equal(text.split("\n").filter((l) => l.includes("[not read]")).length, 1, text);
  });

  test("READ-E08 / READ-E09 read walks open and closed shadow roots and slots; an SVG document reads", async () => {
    const s = h.newSession();
    const url = h.content(`<x-open><span>Slotted child</span></x-open><x-closed></x-closed><script>
customElements.define("x-open", class extends HTMLElement { constructor() { super(); this.attachShadow({ mode: "open" }).innerHTML = "<p>Open text</p><slot></slot>"; } });
${closedElement}</script>`);
    await h.ok("navigate", { url }, s);
    const text = (await h.ok("read", {}, s)).text;
    for (const part of ["Open text", "Slotted child", "Closed text"]) assert.ok(text.includes(part), `${part} in:\n${text}`);
    assert.ok(text.indexOf("Open text") < text.indexOf("Slotted child"), "the shadow tree renders before its slot's child");
    await h.ok("navigate", { url: `${h.base}/image.svg` }, s);
    assert.match((await h.ok("read", {}, s)).text, /SVG document text/);
  });

  test("SNAP-E01 / SNAP-E04 cursor:pointer div has a ref; background tab, no debugger", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const r = await h.ok("snapshot", {}, s);
    assert.equal(r.lane, "dom");
    assert.equal(r.background, true);
    assert.ok(refIn(r.snapshot, "Open conversation"), r.snapshot);
    assert.ok(refIn(r.snapshot, 'button "Native button"'));
    assert.ok(r.folded > 0, "50 list items folded");
    assert.deepEqual(h.daemon.browsers.connected()[0].link && (await /** @type {any} */ (h.daemon.browsers.connected()[0].link).request("debugger.list")).tabIds, []);
  });

  test("TGT-E01 / TGT-E07 refs are stable and survive a partial snapshot", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const first = (await h.ok("snapshot", {}, s)).snapshot;
    const native = refIn(first, 'button "Native button"');
    const list = refIn(first, /- list/);
    const partial = await h.ok("snapshot", { target: list }, s);
    assert.ok(!partial.snapshot.includes("Native button"));
    const again = (await h.ok("snapshot", {}, s)).snapshot;
    assert.equal(refIn(again, 'button "Native button"'), native);
    await h.ok("click", { target: native }, s);
    assert.ok((await pageLog(h, s)).includes("native trusted=false"));
  });

  test("SNAP-E03 / TGT-E04 same-origin and cross-origin frames nest with frame refs", async () => {
    const s = h.newSession();
    await freshPage(h, s, "frames.html");
    await sleep(500);
    const r = await h.ok("snapshot", {}, s);
    const childButtons = r.snapshot.split("\n").filter((/** @type {string} */ l) => l.includes('button "Child button"'));
    assert.equal(childButtons.length, 2, r.snapshot);
    const frameRefs = childButtons.map((/** @type {string} */ l) => /\[ref=(f\d+e\d+)\]/.exec(l)?.[1]);
    assert.ok(frameRefs.every(Boolean) && frameRefs[0] !== frameRefs[1], r.snapshot);
    const clicked = await h.ok("click", { target: frameRefs[1] }, s);
    assert.equal(clicked.resolved.name, "Child button");
  });

  test("SNAP-E06 an iframe inside an open shadow root nests with a frame ref", async () => {
    const s = h.newSession();
    await freshPage(h, s, "shadow-frame.html");
    await sleep(500);
    const r = await h.ok("snapshot", {}, s);
    const lines = r.snapshot.split("\n").filter((/** @type {string} */ l) => l.includes('button "Child button"'));
    assert.equal(lines.length, 1, r.snapshot);
    const ref = /\[ref=(f\d+e\d+)\]/.exec(lines[0])?.[1];
    assert.ok(ref, r.snapshot);
    assert.equal((await h.ok("click", { target: ref }, s)).resolved.name, "Child button");
  });

  test("SNAP-E07 facts: empty, type, near, value, ctx; every annotated ref acts", async () => {
    const s = h.newSession();
    await freshPage(h, s, "facts.html");
    const r = await h.ok("snapshot", {}, s);
    const line = (/** @type {string} */ part) => r.snapshot.split("\n").find((/** @type {string} */ l) => l.includes(part)) ?? "";
    assert.match(line('textbox "First name"'), /\[empty\]/, r.snapshot);
    assert.doesNotMatch(line('textbox "Last name"'), /\[empty\]/, r.snapshot);
    assert.match(line('textbox "Email"'), /\[type=email\] \[empty\]/, r.snapshot);
    assert.match(line("- combobox"), /\[near="State and City"\]/, r.snapshot);
    assert.match(line('slider "Volume"'), /\[value=40\]/, r.snapshot);
    assert.match(line('progressbar "Upload"'), /\[value=30\]/, r.snapshot);
    const replies = r.snapshot.split("\n").filter((/** @type {string} */ l) => l.includes('button "Reply"'));
    assert.equal(replies.length, 2, r.snapshot);
    assert.match(replies[0], /\[ctx="First post title"\]/);
    assert.match(replies[1], /\[ctx="Second post title"\]/);
    await h.ok("fill_form", { fields: [{ target: refIn(r.snapshot, 'textbox "First name"'), value: "Ann" }, { target: refIn(r.snapshot, "- combobox"), value: "Hanoi" }] }, s);
    await h.ok("click", { target: refIn(replies[1], "Reply") }, s);
    assert.deepEqual(await pageLog(h, s), ["reply second"]);
    const again = await h.ok("snapshot", {}, s);
    assert.doesNotMatch(again.snapshot.split("\n").find((/** @type {string} */ l) => l.includes('textbox "First name"')) ?? "", /\[empty\]/);
  });

  test("SNAP-E11 ctx of look-alike buttons outside items: the closest heading before each, other components' shadow headings ignored", async () => {
    const s = h.newSession();
    await freshPage(h, s, "ctx.html");
    const r = await h.ok("snapshot", {}, s);
    const edits = r.snapshot.split("\n").filter((/** @type {string} */ l) => l.includes('button "Edit"'));
    assert.equal(edits.length, 2, r.snapshot);
    assert.match(edits[0], /\[ctx="Section A"\]/, r.snapshot);
    assert.match(edits[1], /\[ctx="Section B"\]/, r.snapshot);
  });

  test("SNAP-E12 ctx of look-alike buttons inside a component: the heading before them in its shadow root", async () => {
    const s = h.newSession();
    await freshPage(h, s, "ctx-shadow.html");
    const r = await h.ok("snapshot", {}, s);
    const edits = r.snapshot.split("\n").filter((/** @type {string} */ l) => l.includes('button "Edit"'));
    assert.equal(edits.length, 2, r.snapshot);
    assert.match(edits[0], /\[ctx="Shadow A"\]/, r.snapshot);
    assert.match(edits[1], /\[ctx="Shadow B"\]/, r.snapshot);
  });

  test("SNAP-E02 / SNAP-E05 snapshot of a ref's subtree; open shadow root content with refs that act", async () => {
    const s = h.newSession();
    await freshPage(h, s, "targets.html");
    const all = await h.ok("snapshot", {}, s);
    assert.ok(all.snapshot.includes("Shadow text"), all.snapshot);
    await h.ok("click", { target: refIn(all.snapshot, 'button "Shadow button"') }, s);
    const part = await h.ok("snapshot", { target: refIn(all.snapshot, 'region "Part"') }, s);
    assert.ok(part.snapshot.includes('button "Inside button"') && !part.snapshot.includes("Same"), part.snapshot);
    await h.ok("click", { target: refIn(part.snapshot, 'button "Inside button"') }, s);
    assert.deepEqual(await pageLog(h, s), ["shadow", "inside"]);
  });

  test("TGT-E02 / TGT-E03 / TGT-E06 refs die with navigation and with their element; ambiguity lists the matches", async () => {
    const s = h.newSession();
    await freshPage(h, s, "targets.html");
    const snap = (await h.ok("snapshot", {}, s)).snapshot;
    const old = refIn(snap, 'button "Replace me"');
    await h.ok("click", { target: "#replace" }, s);
    assert.equal((await h.call("click", { target: old }, s)).error.code, "REF_NOT_FOUND");
    assert.deepEqual(await pageLog(h, s), [], "the new identical button was not clicked");
    const many = (await h.call("click", { target: 'role=button[name="Same"]', timeout: 0 }, s)).error;
    assert.equal(many.code, "AMBIGUOUS_TARGET");
    assert.equal(many.count, 3);
    assert.equal(many.candidates.length, 3);
    const inside = refIn(snap, 'button "Inside button"');
    await h.ok("navigate", { url: `${h.base}/other.html` }, s);
    assert.equal((await h.call("click", { target: inside }, s)).error.code, "REF_NOT_FOUND");
  });

  test("TGT-E09 a ref of an earlier document never names an element of a later one", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    const first = (await h.ok("snapshot", {}, s)).snapshot;
    const heading = refIn(first, 'heading "Fixture page"');
    await h.ok("navigate", { url: `${h.base}/other.html` }, s);
    await h.ok("read", {}, s);
    assert.equal((await h.call("get", { target: heading, timeout: 0 }, s)).error?.code, "REF_NOT_FOUND");
    const second = (await h.ok("snapshot", {}, s)).snapshot;
    const refs = (/** @type {string} */ text) => new Set([...text.matchAll(/\[ref=(e\d+)\]/g)].map((m) => m[1]));
    const reused = [...refs(second)].filter((r) => refs(first).has(r));
    assert.deepEqual(reused, [], "the second document's refs are new");
  });

  test("TYPE-E04 / FORM-E04 / FORM-E05 masked field, missing option, custom switch", async () => {
    const s = h.newSession();
    await freshPage(h, s, "targets.html");
    assert.equal((await h.ok("type", { target: "#phone", text: "1234567890" }, s)).value, "(123) 456-7890");
    const missing = await h.ok("fill_form", { fields: [{ target: "#size", value: "Huge" }], timeout: 0.5 }, s);
    assert.equal(missing.failed?.error.code, "OPTION_NOT_FOUND");
    const sw = await h.ok("fill_form", { fields: [{ target: "#dark", value: true }] }, s);
    assert.equal(sw.failed, null);
    assert.equal((await h.ok("get", { target: "#dark", what: "value" }, s)).value, true);
  });

  test("SNAP-E08 a full-screen overlay is a modal; a fixed app shell is not; the modal's button acts", async () => {
    const s = h.newSession();
    await freshPage(h, s, "overlay.html");
    const r = await h.ok("snapshot", {}, s);
    assert.ok(r.modal, JSON.stringify(r.modal));
    assert.match(r.snapshot.split("\n")[0], /^- \(a modal layer covers the page, starting at \[ref=e\d+\]; act inside it or close it first\)$/, r.snapshot);
    assert.ok(r.snapshot.includes(`[ref=${r.modal.ref}] [modal]`), r.snapshot);
    await h.ok("click", { target: refIn(r.snapshot, 'button "Accept all"') }, s);
    const after = await h.ok("snapshot", {}, s);
    assert.equal(after.modal, null, after.snapshot);
    await freshPage(h, s, "shell.html");
    const shell = await h.ok("snapshot", {}, s);
    assert.equal(shell.modal, null, shell.snapshot);
    assert.doesNotMatch(shell.snapshot, /modal/);
    await freshPage(h, s, "overlay2.html");
    const backdrop = await h.ok("snapshot", {}, s);
    assert.match(backdrop.snapshot.split("\n")[0], /^- \(a modal dialog "Welcome" covers the page, starting at \[ref=e\d+\]/, backdrop.snapshot);
  });

  test("SNAP-E09 a page that renders after a slow request is waited for", async () => {
    const s = h.newSession();
    await h.ok("navigate", { url: `${h.base}/late.html` }, s);
    const r = await h.ok("snapshot", {}, s);
    assert.ok(r.snapshot.includes('button "Loaded content"'), r.snapshot);
    assert.equal(r.ready, true, JSON.stringify(r.readiness));
    assert.ok(r.readiness.waitedMs >= 200, JSON.stringify(r.readiness));
    assert.ok(!r.snapshot.startsWith("- (page not ready"), r.snapshot);
  });

  test("SNAP-E10 a link in a closed menu is marked hidden, gets a ref once the menu opens", async () => {
    const s = h.newSession();
    await freshPage(h, s, "menu.html");
    const r = await h.ok("snapshot", {}, s);
    assert.match(r.snapshot, /- link "Edit" \[hidden\]/, r.snapshot);
    await h.ok("click", { target: refIn(r.snapshot, 'button "Menu"') }, s);
    const open = await h.ok("snapshot", {}, s);
    const edit = refIn(open.snapshot, 'link "Edit"');
    assert.ok(edit, open.snapshot);
    await h.ok("click", { target: edit }, s);
    assert.deepEqual(await pageLog(h, s), ["edit"]);
  });

  test("READ-E02 / READ-E03 / READ-E01 full table across slices, hidden text absent, main only", async () => {
    const s = h.newSession();
    await freshPage(h, s, "table.html");
    let offset = 0;
    let text = "";
    for (let i = 0; i < 20; i++) {
      const r = await h.ok("read", { main: true, offset, maxChars: 2000 }, s);
      text += r.text;
      if (r.nextOffset === null) break;
      offset = r.nextOffset;
    }
    assert.ok(text.includes("| Row 1 | 10 |") && text.includes("| Row 300 | 3000 |"), text.slice(0, 300));
    assert.ok(!text.includes("Hidden secret text"));
    assert.ok(!text.includes("Nav link") && !text.includes("Footer text"));
  });

  test("READ-E04 frame text appears where the frame is", async () => {
    const s = h.newSession();
    await freshPage(h, s, "frames.html");
    await sleep(500);
    const r = await h.ok("read", {}, s);
    assert.equal(r.text.split("Child text here").length - 1, 2, r.text);
  });
});

describe("locators, get and common action parameters", () => {
  /** @param {string} s @param {string} tool @param {object} params */
  const fails = async (s, tool, params) => (await h.call(tool, params, s)).error;

  test("TGT-E08 every locator form resolves and acts in the DOM lane", async () => {
    const s = h.newSession();
    await freshPage(h, s, "locators.html");
    const text = async (/** @type {string} */ target) => (await h.ok("get", { target }, s)).value;
    const value = async (/** @type {string} */ target) => (await h.ok("get", { target, what: "value" }, s)).value;
    assert.equal(await text("id=save"), "Save");
    assert.equal(await text("#save"), "Save");
    assert.equal(await text('role=button[name="Save"]'), "Save");
    assert.equal(await text("text=Docs"), "Docs");
    assert.equal(await text('xpath=//a[@id="doc"]'), "Docs");
    assert.equal(await text("#items li >> nth=2"), "three");
    assert.equal(await value("name=email"), "a@b.c");
    assert.equal(await value("label=Email"), "a@b.c");
    assert.equal(await value('label="Email"'), "a@b.c");
    assert.equal((await h.ok("get", { target: "placeholder=search", what: "attribute", name: "id" }, s)).value, "q");
    for (const target of ["id=save", "testid=submit-btn", "alt=Company logo", "title=Close dialog"]) await h.ok("click", { target }, s);
    assert.deepEqual(await pageLog(h, s), ["save", "submit", "logo", "close"]);
    const bad = await fails(s, "click", { target: "label=Nope", timeout: 0 });
    assert.equal(bad.code, "TARGET_NOT_FOUND");
    assert.match(bad.message, /label=Nope/, "message names the locator as written");
  });

  test("GET-E01 / GET-E02 / GET-E03 values, attributes, properties, html and hidden text", async () => {
    const s = h.newSession();
    await freshPage(h, s, "locators.html");
    const get = async (/** @type {object} */ params) => (await h.ok("get", params, s)).value;
    assert.equal(await get({ target: "#one", what: "value" }), "g");
    assert.deepEqual(await get({ target: "#many", what: "value" }), ["a", "c"]);
    assert.equal(await get({ target: "#agree", what: "value" }), true);
    assert.equal(await get({ target: "#sw", what: "value" }), true);
    assert.equal(await get({ target: "#doc", what: "attribute", name: "href" }), "/docs/page");
    assert.equal(await get({ target: "#doc", what: "attribute", name: "nope" }), null);
    assert.equal(await get({ target: "#doc", what: "property", name: "dataset.id" }), "42");
    assert.equal(await get({ target: "#bad", what: "property", name: "validity.valid" }), false);
    assert.equal(await get({ target: "#bad", what: "property", name: "validity" }), "[object ValidityState]");
    assert.equal(await get({ target: "#hidden" }), "Secret text");
    const note = await h.ok("get", { target: "#note", what: "value", maxChars: 100 }, s);
    assert.equal(note.value.length, 100);
    assert.ok(note.cut > 0);
    const html = await h.ok("get", { target: "#long", what: "html", maxChars: 100 }, s);
    assert.equal(html.value.length, 100);
    assert.ok(html.cut > 0);
  });

  test("GET-E04 / GET-E05 / GET-E07 state, box, all matches, frame ref", async () => {
    const s = h.newSession();
    await freshPage(h, s, "locators.html");
    const off = (await h.ok("get", { target: "#off", what: "state" }, s)).value;
    assert.equal(off.enabled, false);
    assert.equal(off.visible, true);
    assert.equal((await h.ok("get", { target: "#agree", what: "state" }, s)).value.checked, true);
    assert.equal((await h.ok("get", { target: "#far", what: "state" }, s)).value.inViewport, false);
    const box = (await h.ok("get", { target: "#save", what: "box" }, s)).value;
    assert.ok(box.width > 0 && box.inViewport, JSON.stringify(box));
    const all = await h.ok("get", { target: "css=#items li", all: true }, s);
    assert.equal(all.count, 12);
    assert.equal(all.items[11].value, "twelve");
    assert.equal((await fails(s, "get", { target: "css=#items li", timeout: 0 })).code, "AMBIGUOUS_TARGET");
    await sleep(500);
    const snap = await h.ok("snapshot", {}, s);
    const child = /\[ref=(f\d+e\d+)\]/.exec(snap.snapshot.split("\n").find((/** @type {string} */ l) => l.includes('button "Child button"')) ?? "")?.[1];
    assert.ok(child, snap.snapshot);
    assert.equal((await h.ok("get", { target: child }, s)).value, "Child button");
  });

  test("ACT-E01 / ACT-E02 wait after a click: met, and timed out without failing the click", async () => {
    const s = h.newSession();
    await freshPage(h, s, "actions.html");
    const met = await h.ok("click", { target: "#show", wait: { text: "Shown later" } }, s);
    assert.equal(met.waited.ok, true, JSON.stringify(met.waited));
    const missed = await h.ok("click", { target: "#show", wait: { text: "never there", timeout: 0.5 } }, s);
    assert.equal(missed.waited.ok, false);
    assert.match(missed.hint, /action ran, but the wait condition did not hold/);
    assert.equal((await h.ok("click", { target: "#show" }, s)).waited, null);
  });

  test("ACT-E03 / GET-E06 timeout: short fails fast, long waits for the element", async () => {
    const s = h.newSession();
    await freshPage(h, s, "actions.html");
    await h.ok("click", { target: "#spawn" }, s);
    const started = Date.now();
    const quick = await fails(s, "click", { target: "#late", timeout: 0.3 });
    assert.equal(quick.code, "TARGET_NOT_FOUND");
    assert.match(quick.message, /gave up after 0\.3 s; raise timeout to wait longer/);
    assert.ok(Date.now() - started < 1500, `${Date.now() - started} ms`);
    await h.ok("click", { target: "#late", timeout: 5 }, s);
    assert.deepEqual(await pageLog(h, s), ["late"]);
    await freshPage(h, s, "actions.html");
    await h.ok("click", { target: "#spawn" }, s);
    assert.equal((await h.call("get", { target: "#late", timeout: 0 }, s)).error?.code, "TARGET_NOT_FOUND", "absent when the wait begins");
    assert.equal((await h.ok("get", { target: "#late", timeout: 6 }, s)).value, "Late button");
  });

  test("ACT-E04 scroll: none refuses an element outside the viewport, center scrolls it to the middle", async () => {
    const s = h.newSession();
    await freshPage(h, s, "actions.html");
    assert.equal((await fails(s, "click", { target: "#far", scroll: "none" })).code, "TARGET_OUTSIDE_VIEWPORT");
    assert.deepEqual(await pageLog(h, s), []);
    await h.ok("click", { target: "#far", scroll: "center" }, s);
    assert.deepEqual(await pageLog(h, s), ["far"]);
    assert.equal((await h.ok("get", { target: "#far", what: "state" }, s)).value.inViewport, true);
  });

  test("ACT-E07 fill_form with a failing field does not wait", async () => {
    const s = h.newSession();
    await freshPage(h, s, "locators.html");
    const started = Date.now();
    const r = await h.ok("fill_form", { fields: [{ target: "#q", value: "x" }, { target: "#nope", value: "y" }], timeout: 0.3, wait: { text: "never there", timeout: 5 } }, s);
    assert.equal(r.failed.index, 1);
    assert.equal(r.waited, null);
    assert.ok(Date.now() - started < 4000, `${Date.now() - started} ms`);
  });

  test("ACT-E06 navigate with wait", async () => {
    const s = h.newSession();
    const r = await h.ok("navigate", { url: `${h.base}/late.html`, wait: { text: "Loaded content" } }, s);
    assert.equal(r.waited.ok, true, JSON.stringify(r.waited));
  });
});

describe("waiting and evaluate", () => {
  test("WAIT-E01 / WAIT-E03 text appears in a background tab; timeout reports last state", async () => {
    const s = h.newSession();
    await freshPage(h, s, "delayed.html");
    await h.ok("click", { target: "#later" }, s);
    const r = await h.ok("wait_for", { text: "Appeared", timeout: 5 }, s);
    assert.ok(r.waitedMs < 4000, String(r.waitedMs));
    const never = await h.call("wait_for", { text: "Never there", timeout: 0.5 }, s);
    assert.equal(never.error.code, "TIMEOUT");
  });

  test("EVAL-E01 / EVAL-E02 / EVAL-E03 / EVAL-E04 / EVAL-E07 values, element argument, errors, page globals", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    assert.equal((await h.ok("evaluate", { function: "() => document.title" }, s)).value, "Fixture page");
    assert.equal((await h.ok("evaluate", { function: "document.title" }, s)).value, "Fixture page");
    assert.equal((await h.ok("evaluate", { function: "(el) => el.textContent", target: "#native" }, s)).value, "Native button");
    assert.equal((await h.ok("evaluate", { function: "() => window.__app.name" }, s)).value, "fixture-app");
    assert.equal((await h.ok("evaluate", { function: "async () => { await new Promise(r => setTimeout(r, 1000)); return 7; }" }, s)).value, 7);
    const thrown = await h.call("evaluate", { function: "() => { throw new Error('boom'); }" }, s);
    assert.equal(thrown.error.code, "EVAL_ERROR");
    assert.match(thrown.error.message, /boom/);
    const node = await h.ok("evaluate", { function: "() => document.body" }, s);
    assert.equal(node.type, "node");
  });

  test("EVAL-E11 action: true waits for the page to react and reports the outcome", async () => {
    const s = h.newSession();
    await freshPage(h, s, "reactions.html");
    const r = await h.ok("evaluate", { function: "() => document.querySelector('#t0').click()", action: true }, s);
    assert.equal(r.outcome.domChanged, true);
    assert.equal(r.outcome.settled, true);
    assert.deepEqual((await h.ok("evaluate", { function: "() => [...document.querySelectorAll('.done')].map((e) => e.textContent)" }, s)).value, ["done t0"]);
  });

  test("EVAL-E12 code still running after timeout is TIMEOUT naming evaluate, in both lanes", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    for (const lane of ["dom", "cdp"]) {
      const started = Date.now();
      const r = await h.call("evaluate", { function: "() => new Promise(() => {})", timeout: 1, lane }, s);
      const took = Date.now() - started;
      assert.equal(r.error.code, "TIMEOUT", `lane=${lane}`);
      assert.match(r.error.message, /evaluate .*1 s/);
      assert.ok(took < 3000, `took ${took} ms`);
      assert.equal((await h.ok("evaluate", { function: "() => 1 + 1", lane }, s)).value, 2);
    }
  });

  test("EVAL-E09 page globals named like the wrapper's variables are the page's", async () => {
    const s = h.newSession();
    await freshPage(h, s);
    await h.ok("evaluate", { function: "() => { window.result = 'r'; window.value = 'v'; window.element = 'e'; window.mark = 'm'; window.input = 'i'; }" }, s);
    assert.deepEqual((await h.ok("evaluate", { function: "() => [result, value, element, mark, input]" }, s)).value, ["r", "v", "e", "m", "i"]);
    assert.deepEqual((await h.ok("evaluate", { function: "[result, value]" }, s)).value, ["r", "v"]);
    assert.equal((await h.ok("evaluate", { function: "(el) => [el.id, result]", target: "#native" }, s)).value.join(), "native,r");
  });
});

describe("extension health", () => {
  test("API-E01 the extension's Errors page stays empty", async () => {
    assert.deepEqual(await h.extensionErrors(), []);
  });
});
