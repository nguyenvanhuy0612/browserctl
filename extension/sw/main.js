// @ts-check
// Service worker entry. Listeners are registered synchronously at top level so browser events can
// wake a stopped worker.
import { configure, connect, connectionState, emit, reconnect, setPausedTitle } from "./connection.js";
import * as debuggerRelay from "./debugger.js";
import { forwardDiagnostics, guarded, readDiagnostics } from "./diag.js";
import * as dom from "./dom.js";
import * as downloads from "./downloads.js";
import * as events from "./events.js";
import * as storage from "./storage.js";
import * as tabs from "./tabs.js";

async function identity() {
  const local = await chrome.storage.local.get("instanceId");
  let instanceId = local.instanceId;
  if (typeof instanceId !== "string") {
    instanceId = crypto.randomUUID();
    await chrome.storage.local.set({ instanceId });
  }
  // Session storage is cleared when the browser restarts, not when the worker does.
  const session = await chrome.storage.session.get("browserStartedAt");
  let browserStartedAt = session.browserStartedAt;
  if (typeof browserStartedAt !== "number") {
    browserStartedAt = Date.now();
    await chrome.storage.session.set({ browserStartedAt });
  }
  return { instanceId, browserStartedAt };
}

function browserInfo() {
  const ua = navigator.userAgent;
  const brands = /** @type {any} */ (navigator).userAgentData?.brands ?? [];
  const brand = brands.find((/** @type {any} */ b) => !/not.?a.?brand|chromium/i.test(b.brand))?.brand;
  const name = brand ?? (/Edg\//.test(ua) ? "Microsoft Edge" : "Chrome");
  return { name, version: /Chrom(?:e|ium)\/([\d.]+)/.exec(ua)?.[1] ?? "", userAgent: ua };
}

const PAUSED_KEY = "bctl.paused";
/** Read-only / cleanup methods allowed while paused so status and cleanup still work (specs/extension-ui.md). */
const PAUSE_EXEMPT = new Set(["ext.info", "tabs.list", "tabs.get", "debugger.list", "debugger.detach", "diag.read"]);

async function isPaused() {
  try {
    return Boolean((await chrome.storage.local.get(PAUSED_KEY))[PAUSED_KEY]);
  } catch {
    return false;
  }
}

/** @param {boolean} paused */
async function setPaused(paused) {
  await chrome.storage.local.set({ [PAUSED_KEY]: paused });
  setPausedTitle(paused);
  if (paused) await debuggerRelay.detachAll("paused");
  emit("browser.paused", { paused });
}

async function hello() {
  const [{ instanceId, browserStartedAt }, paused] = await Promise.all([identity(), isPaused()]);
  const profile = await chrome.identity?.getProfileUserInfo?.().catch(() => null);
  setPausedTitle(paused);
  return {
    extensionVersion: chrome.runtime.getManifest().version,
    instanceId,
    browserStartedAt,
    browser: browserInfo(),
    profileLabel: profile?.email || "",
    userScripts: dom.userScriptsAvailable(),
    paused,
  };
}

configure(
  {
    "ext.info": async () => ({ ...(await hello()) }),
    "tabs.list": tabs.list,
    "tabs.get": tabs.get,
    "tabs.create": tabs.create,
    "tabs.navigate": tabs.navigate,
    "tabs.history": tabs.history,
    "tabs.close": tabs.close,
    "tabs.activate": tabs.activate,
    "dom.call": dom.call,
    "dom.frames": dom.frames,
    "dom.capture": dom.capture,
    "eval.user": dom.evaluate,
    "cookies.getAll": storage.cookiesGetAll,
    "cookies.set": storage.cookiesSet,
    "cookies.remove": storage.cookiesRemove,
    "downloads.list": downloads.list,
    "downloads.cancel": downloads.cancel,
    "debugger.attach": debuggerRelay.attach,
    "debugger.detach": debuggerRelay.detach,
    "debugger.send": debuggerRelay.send,
    "debugger.list": debuggerRelay.list,
    "diag.read": async () => ({ entries: readDiagnostics() }),
  },
  hello,
  async (method) => {
    if (!PAUSE_EXEMPT.has(method) && (await isPaused())) {
      throw Object.assign(new Error("The user paused browserctl in the extension popup."), { code: "PAUSED" });
    }
  },
);

debuggerRelay.setPausedChecker(isPaused);

forwardDiagnostics((entry) => emit("diag", entry));

// The toolbar popup (specs/extension-ui.md).
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || typeof message?.type !== "string") return false;
  const answer = async () => {
    if (message.type === "bctl.reconnect") await reconnect();
    if (message.type === "bctl.setPort") {
      await chrome.storage.local.set({ daemonPort: Number(message.port) });
      await reconnect();
    }
    if (message.type === "bctl.setPaused") {
      await setPaused(Boolean(message.paused));
    }
    const [{ tabIds }, paused] = await Promise.all([debuggerRelay.list(), isPaused()]);
    return {
      ...connectionState(),
      userScripts: dom.userScriptsAvailable(),
      paused,
      attachedTabs: tabIds.length,
      extensionVersion: chrome.runtime.getManifest().version,
    };
  };
  answer().then(sendResponse, (error) => sendResponse({ error: String(error?.message ?? error) }));
  return true;
});
debuggerRelay.listen();
dom.listen();
downloads.listen();
events.listen();
chrome.alarms.create("bctl.reconnect", { periodInMinutes: 0.5 });
chrome.alarms.onAlarm.addListener(guarded("alarm", () => connect()));
chrome.runtime.onStartup.addListener(guarded("onStartup", () => connect()));
chrome.runtime.onInstalled.addListener(guarded("onInstalled", () => connect()));
connect();
