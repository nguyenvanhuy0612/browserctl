// MAIN world, document_start, every frame. Replaces alert/confirm/prompt; inert (calls the
// originals) until the daemon arms a policy on this document through the DOM-lane runtime, so pages
// the agent does not own keep their real dialogs. The policy and the log travel as attributes on
// <html>, and armDialogs dispatches __bctl_dialog_arm on window to wake lazy beforeunload arming
// (specs/dom-lane.md).
(() => {
  const { defineProperty, getOwnPropertyDescriptor } = Object;
  const parseJson = JSON.parse;
  const stringifyJson = JSON.stringify;
  const mathMax = Math.max;
  const dateNow = Date.now;
  const onWin = window.addEventListener.bind(window);
  const onDoc = document.addEventListener.bind(document);
  const preventDefault = Event.prototype.preventDefault;
  const beforeUnloadProto = typeof BeforeUnloadEvent !== "undefined" ? BeforeUnloadEvent.prototype : null;
  const returnValue = beforeUnloadProto ? getOwnPropertyDescriptor(beforeUnloadProto, "returnValue") : undefined;
  const owner = getOwnPropertyDescriptor(window, "onbeforeunload") ? window : typeof Window !== "undefined" ? Window.prototype : window;
  const handler = getOwnPropertyDescriptor(owner, "onbeforeunload");
  const bodyProto = typeof HTMLBodyElement !== "undefined" ? HTMLBodyElement.prototype : null;
  const frameSetTag = /** @type {string} */ ("frameset");
  const frameSetProto = Object.getPrototypeOf(document.createElement(frameSetTag));
  const bodyOwn = bodyProto ? getOwnPropertyDescriptor(bodyProto, "onbeforeunload") : undefined;
  const frameSetOwn = frameSetProto ? getOwnPropertyDescriptor(frameSetProto, "onbeforeunload") : undefined;

  const original = { alert: window.alert, confirm: window.confirm, prompt: window.prompt };
  const root = () => document.documentElement;
  const policy = () => {
    try {
      return parseJson(root()?.dataset.bctlDialogPolicy ?? "null");
    } catch {
      return null;
    }
  };
  let seq = 0;
  const record = (entry) => {
    const el = root();
    if (!el) return;
    let log = [];
    try {
      log = parseJson(el.dataset.bctlDialogLog ?? "[]");
    } catch {
      log = [];
    }
    seq = mathMax(seq, ...log.map((d) => d.seq ?? 0)) + 1;
    log.push({ ...entry, seq, at: dateNow() });
    el.dataset.bctlDialogLog = stringifyJson(log.slice(-20));
  };
  const once = (p) => {
    const el = root();
    if (el && p.scope === "next") el.dataset.bctlDialogPolicy = stringifyJson({ alert: "accept", confirm: "dismiss", prompt: "dismiss", scope: "always" });
  };
  window.alert = function alert(message) {
    const p = policy();
    if (!p) return original.alert.call(window, message);
    record({ type: "alert", message: String(message ?? ""), answer: true });
    once(p);
  };
  window.confirm = function confirm(message) {
    const p = policy();
    if (!p) return original.confirm.call(window, message);
    const answer = p.confirm === "accept";
    record({ type: "confirm", message: String(message ?? ""), answer });
    once(p);
    return answer;
  };
  window.prompt = function prompt(message, defaultValue) {
    const p = policy();
    if (!p) return original.prompt.call(window, message, defaultValue);
    const answer = p.prompt === "accept" ? (p.promptText ?? String(defaultValue ?? "")) : null;
    record({ type: "prompt", message: String(message ?? ""), answer });
    once(p);
    return answer;
  };

  // beforeunload never asks in an armed document: Chrome holds a background tab's "Leave site?"
  // until the user activates the tab, and the page answers nothing meanwhile. The page's handlers
  // still run (specs/dom-lane.md). Installed lazily on arming using intrinsics captured above so
  // unowned tabs keep native unwrapped descriptors and hostile pages cannot make the shim throw.
  let beforeUnloadArmed = false;
  function armBeforeUnload() {
    if (beforeUnloadArmed) return;
    beforeUnloadArmed = true;
    try {
      if (beforeUnloadProto) {
        defineProperty(beforeUnloadProto, "preventDefault", {
          configurable: true,
          writable: true,
          value: function preventDefault_() {
            if (!policy()) preventDefault.call(this);
          },
        });
        if (returnValue?.set) {
          defineProperty(beforeUnloadProto, "returnValue", {
            ...returnValue,
            set(value) {
              if (!policy()) returnValue.set.call(this, value);
            },
          });
        }
      }
      if (handler?.set && handler.get) {
        let assigned = null;
        let installed = null;
        const assign = (fn) => {
          assigned = typeof fn === "function" ? fn : null;
          installed =
            assigned &&
            function onbeforeunload(event) {
              const value = assigned.call(this, event);
              return policy() ? undefined : value;
            };
          handler.set.call(window, installed);
        };
        const syncCurrent = () => {
          try {
            const current = handler.get.call(window);
            if (current && current !== installed) assign(current);
          } catch {
            // ignore hostile getter failures
          }
        };
        syncCurrent();
        defineProperty(owner, "onbeforeunload", { ...handler, get: () => assigned, set: assign });
        // document.body.onbeforeunload and <frameset> forward to the window's handler
        if (bodyProto && bodyOwn) defineProperty(bodyProto, "onbeforeunload", { ...bodyOwn, get: () => assigned, set: assign });
        if (frameSetProto && frameSetOwn) defineProperty(frameSetProto, "onbeforeunload", { ...frameSetOwn, get: () => assigned, set: assign });
        // <body onbeforeunload="..."> compiles into the window's handler without a setter call
        if (document.readyState === "loading") {
          onDoc("DOMContentLoaded", syncCurrent, { once: true });
        }
      }
    } catch {
      // never throw out to chrome://extensions Errors
    }
  }

  if (policy()) armBeforeUnload();
  onWin("__bctl_dialog_arm", () => {
    if (policy()) armBeforeUnload();
  });
})();
