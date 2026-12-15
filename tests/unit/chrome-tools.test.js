// @ts-check
// Unit tests for Chrome tools: storage (cookies), downloads
// (specs/tools/storage.md, specs/tools/downloads.md).
import assert from "node:assert/strict";
import { test } from "node:test";
import { connectFakeBrowser, startDaemon, until } from "./fake-browser.js";

test("STO-U01 storage cookies get, set, delete, and clear without debugger bar", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    /** @type {any[]} */
    let store = [
      { name: "sid", value: "abc", domain: ".example.com", path: "/", secure: true, httpOnly: true },
      { name: "theme", value: "dark", domain: ".example.com", path: "/", secure: false, httpOnly: false },
      { name: "other", value: "1", domain: ".other.test", path: "/", secure: true, httpOnly: false },
    ];
    /** @type {any[]} */
    const setCalls = [];
    /** @type {any[]} */
    const removeCalls = [];

    browser = await connectFakeBrowser(port, {
      handlers: {
        "cookies.getAll": (q) => ({
          cookies: store.filter((c) => (!q.url || q.url.includes(c.domain.replace(/^\./, ""))) && (!q.name || c.name === q.name)),
        }),
        "cookies.set": (details) => {
          setCalls.push(details);
          const cookie = { domain: ".example.com", path: "/", ...details };
          store = store.filter((c) => c.name !== cookie.name).concat(cookie);
          return { cookie };
        },
        "cookies.remove": (details) => {
          removeCalls.push(details);
          const before = store.length;
          store = store.filter((c) => c.name !== details.name);
          return { removed: store.length < before, details };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    const got = await call("storage", { url: "https://example.com/", key: "sid" });
    assert.equal(got.ok, true);
    assert.equal(got.lane, "dom");
    assert.equal(got.count, 1);
    assert.equal(got.cookies[0].name, "sid");
    assert.equal(got.cookies[0].httpOnly, true);

    const setRes = await call("storage", {
      action: "set",
      key: "token",
      url: "https://example.com/",
      value: { value: "xyz", httpOnly: true, secure: true, sameSite: "lax" },
    });
    assert.equal(setRes.ok, true);
    assert.equal(setRes.lane, "dom");
    assert.equal(setCalls[0].name, "token");
    assert.equal(setCalls[0].value, "xyz");
    assert.equal(setCalls[0].httpOnly, true);
    assert.equal(setCalls[0].secure, true);

    const delRes = await call("storage", { action: "delete", key: "token", url: "https://example.com/" });
    assert.equal(delRes.ok, true);
    assert.equal(delRes.removed, true);

    const clrRes = await call("storage", { action: "clear", url: "https://example.com/" });
    assert.equal(clrRes.ok, true);
    assert.equal(clrRes.cleared, 2);
    assert.equal(removeCalls.length, 3);
  } finally {
    browser?.close();
    await close();
  }
});

test("STO-U02 storage preserves CHIPS partitionKey, forwards Incognito cookieStoreId from tab, and allows browser-wide get without a tab", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    /** @type {any[]} */
    const getQueries = [];
    /** @type {any[]} */
    const removeCalls = [];
    const chipsCookie = {
      name: "__Host-chips",
      value: "p1",
      domain: "embed.test",
      path: "/",
      secure: true,
      storeId: "1",
      partitionKey: { topLevelSite: "https://parent.test" },
    };
    browser = await connectFakeBrowser(port, {
      handlers: {
        "tabs.get": ({ tabId }) => ({ tabId, url: "https://embed.test/frame", title: "Incognito", cookieStoreId: "1" }),
        "cookies.getAll": (q) => {
          getQueries.push(q);
          return { cookies: [chipsCookie] };
        },
        "cookies.remove": (d) => {
          removeCalls.push(d);
          return { removed: true, details: d };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    // Browser-wide get with no owned tab and no url
    const allBrowser = await call("storage", { action: "get" });
    assert.equal(allBrowser.ok, true);
    assert.equal(allBrowser.count, 1);

    // Owned Incognito tab forwards storeId="1" and clear forwards partitionKey
    await call("tabs", { action: "new" });
    const tabCookies = await call("storage", { action: "get" });
    assert.equal(tabCookies.ok, true);
    assert.equal(getQueries.at(-1).storeId, "1");

    const cleared = await call("storage", { action: "clear" });
    assert.equal(cleared.ok, true);
    assert.equal(cleared.cleared, 1);
    assert.deepEqual(removeCalls[0].partitionKey, { topLevelSite: "https://parent.test" });
    assert.equal(removeCalls[0].storeId, "1");
  } finally {
    browser?.close();
    await close();
  }
});

test("STO-U03 storage validates required parameters", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    browser = await connectFakeBrowser(port);
    await until(() => daemon.browsers.connected().length === 1);
    await call("tabs", { action: "new" });

    for (const params of [
      { action: "set", url: "https://app.test/", value: "x" },
      { action: "delete", url: "https://app.test/" },
      { action: "bogus" },
    ]) {
      const res = await call("storage", params);
      assert.equal(res.ok, false, JSON.stringify(params));
      assert.equal(res.error.code, "INVALID_PARAMS", JSON.stringify(params));
    }
  } finally {
    browser?.close();
    await close();
  }
});

test("DL-U01 downloads list filters by filter (substring and /regex/), limit, and browser alias", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    const items = [
      { id: 1, url: "https://files.test/report-2026.pdf", filename: "/tmp/report-2026.pdf", mime: "application/pdf", state: "complete", bytesReceived: 1000, totalBytes: 1000 },
      { id: 2, url: "https://files.test/archive.zip", filename: "/tmp/archive.zip", mime: "application/zip", state: "in_progress", bytesReceived: 500, totalBytes: 2000 },
      { id: 3, url: "https://files.test/report-2025.pdf", filename: "/tmp/report-2025.pdf", mime: "application/pdf", state: "complete", bytesReceived: 800, totalBytes: 800 },
    ];
    browser = await connectFakeBrowser(port, {
      handlers: {
        "downloads.list": () => ({ downloads: items }),
      },
    });
    await until(() => daemon.browsers.connected().length === 1);
    const alias = daemon.browsers.connected()[0].alias;

    const limited = await call("downloads", { action: "list", browser: alias, limit: 2 });
    assert.equal(limited.ok, true);
    assert.equal(limited.lane, "dom");
    assert.equal(limited.total, 3);
    assert.equal(limited.downloads.length, 2);

    const unlimited = await call("downloads", { action: "list", limit: 0 });
    assert.equal(unlimited.downloads.length, 3);

    const pdfs = await call("downloads", { filter: "/report-\\d+\\.pdf$/" });
    assert.equal(pdfs.ok, true);
    assert.equal(pdfs.total, 2);
    assert.equal(pdfs.downloads[0].id, 1);

    const zip = await call("downloads", { filter: "archive.zip" });
    assert.equal(zip.total, 1);
    assert.equal(zip.downloads[0].id, 2);
  } finally {
    browser?.close();
    await close();
  }
});

test("DL-U02 downloads wait ignores stale historical completed downloads and resolves on fresh or in-progress completion", async () => {
  const { daemon, port, call, close } = await startDaemon();
  /** @type {Awaited<ReturnType<typeof connectFakeBrowser>> | undefined} */
  let browser;
  try {
    const now = Date.now();
    const items = [
      // Historical download from 1 hour ago with the SAME filename: must be ignored!
      {
        id: 9,
        url: "https://files.test/report.csv",
        filename: "/tmp/report.csv",
        state: "complete",
        startTime: new Date(now - 3600_000).toISOString(),
        endTime: new Date(now - 3599_000).toISOString(),
        bytesReceived: 100,
        totalBytes: 100,
      },
      // Fresh download completed 1 second ago: resolves immediately
      {
        id: 10,
        url: "https://files.test/done.csv",
        filename: "/tmp/done.csv",
        state: "complete",
        startTime: new Date(now - 1000).toISOString(),
        endTime: new Date(now - 500).toISOString(),
        bytesReceived: 100,
        totalBytes: 100,
      },
      { id: 11, url: "https://files.test/pending.csv", filename: "/tmp/pending.csv", state: "in_progress", bytesReceived: 10, totalBytes: 100 },
    ];
    browser = await connectFakeBrowser(port, {
      handlers: {
        "downloads.list": ({ id }) => ({ downloads: id !== undefined ? items.filter((d) => d.id === id) : items }),
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    const immediate = await call("downloads", { action: "wait", filter: "done.csv", timeout: 5 });
    assert.equal(immediate.ok, true);
    assert.equal(immediate.download.id, 10);

    // Waiting for "report.csv" ignores stale id=9 from 1 hour ago and waits for new id=12
    const waitingNew = call("downloads", { action: "wait", filter: "report.csv", timeout: 5 });
    setTimeout(() => {
      items.unshift({
        id: 12,
        url: "https://files.test/report.csv",
        filename: "/tmp/report (1).csv",
        state: "complete",
        startTime: new Date().toISOString(),
        endTime: new Date().toISOString(),
        bytesReceived: 250,
        totalBytes: 250,
      });
      browser?.emit("downloads.changed", { id: 12, state: "complete" });
    }, 80);
    const freshReport = await waitingNew;
    assert.equal(freshReport.ok, true);
    assert.equal(freshReport.download.id, 12, "must resolve on new download, not 1h-old history");

    const waitingInProgress = call("downloads", { action: "wait", filter: "pending.csv", timeout: 5 });
    setTimeout(() => {
      const pending = items.find((d) => d.id === 11);
      if (pending) pending.state = "complete";
      browser?.emit("downloads.changed", { id: 11, state: "complete" });
    }, 80);
    const finished = await waitingInProgress;
    assert.equal(finished.ok, true);
    assert.equal(finished.download.id, 11);
  } finally {
    browser?.close();
    await close();
  }
});

test("DL-U03 downloads wait timeout and cancel action", async () => {
  const { daemon, port, call, close } = await startDaemon();
  let browser;
  try {
    /** @type {number[]} */
    const canceledIds = [];
    browser = await connectFakeBrowser(port, {
      handlers: {
        "downloads.list": () => ({
          downloads: [{ id: 20, url: "https://files.test/slow.bin", filename: "/tmp/slow.bin", state: "in_progress", bytesReceived: 1, totalBytes: 999 }],
        }),
        "downloads.cancel": ({ id }) => {
          canceledIds.push(id);
          return { canceled: true, id };
        },
      },
    });
    await until(() => daemon.browsers.connected().length === 1);

    const timedOut = await call("downloads", { action: "wait", filter: "slow.bin", timeout: 1 });
    assert.equal(timedOut.ok, false);
    assert.equal(timedOut.error.code, "TIMEOUT");

    const canceled = await call("downloads", { action: "cancel", filter: "slow.bin" });
    assert.equal(canceled.ok, true);
    assert.equal(canceled.canceled, true);
    assert.equal(canceled.id, 20);
    assert.deepEqual(canceledIds, [20]);
  } finally {
    browser?.close();
    await close();
  }
});
