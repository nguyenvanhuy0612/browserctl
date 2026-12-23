// @ts-check
// Scripted baseline solutions for the hard eval tasks (specs/eval.md). Runs without an LLM API key
// to verify every fixture, checker, and baseline character/CDP budget against browserctl.
import { EVAL_TASKS } from "./fixtures.js";

/**
 * Runs one scripted solution through `call(tool, params)` and returns its final text answer (if any).
 * @param {string} taskId
 * @param {string} base
 * @param {(tool: string, params: Record<string, any>) => Promise<any>} call
 * @returns {Promise<string | undefined>}
 */
export async function runScriptedTask(taskId, base, call) {
  if (taskId === "form") {
    await call("navigate", { url: `${base}/form` });
    await call("fill_form", {
      fields: [
        { target: "#name", value: "Ada" },
        { target: "#plan", value: "pro" },
        { target: "#agree", value: true },
      ],
    });
    await call("click", { target: "#submit", wait: { text: "Ordered" } });
    return "Ordered";
  }
  if (taskId === "signup") {
    await call("navigate", { url: `${base}/signup` });
    await call("type", { target: "#email", text: "ops@example.com", wait: { target: "#size", state: "visible" } });
    await call("type", { target: "#size", text: "4" });
    await call("click", { target: "#add", wait: { target: "#member-1", state: "visible" } });
    await call("type", { target: "#member-1", text: "Grace" });
    await call("click", { target: "#finish", wait: { text: "Saved" } });
    return "Saved";
  }
  if (taskId === "iframe") {
    await call("navigate", { url: `${base}/iframe` });
    const snap = await call("snapshot", {});
    const cardRef = /textbox "Card" \[ref=(f\d+e\d+)\]/.exec(snap.snapshot)?.[1];
    const payRef = /button "Pay" \[ref=(f\d+e\d+)\]/.exec(snap.snapshot)?.[1];
    if (!cardRef || !payRef) throw new Error("iframe refs missing in snapshot");
    await call("type", { target: cardRef, text: "4242424242424242" });
    await call("click", { target: payRef, wait: { text: "Paid" } });
    return "Paid";
  }
  if (taskId === "shadow") {
    await call("navigate", { url: `${base}/shadow` });
    const snap = await call("snapshot", {});
    const swRef = /switch "Dark mode" \[ref=(e\d+)\]/.exec(snap.snapshot)?.[1];
    const saveRef = /button "Save settings" \[ref=(e\d+)\]/.exec(snap.snapshot)?.[1];
    if (!swRef || !saveRef) throw new Error("shadow refs missing in snapshot");
    await call("click", { target: swRef });
    await call("click", { target: saveRef, wait: { text: "Saved" } });
    return "Saved";
  }
  if (taskId === "spa") {
    await call("navigate", { url: `${base}/spa` });
    await call("click", { target: "#go-items", wait: { target: "#pick", state: "visible" } });
    await call("click", { target: "#pick", wait: { text: "Selected Beta" } });
    return "Selected Beta";
  }
  if (taskId === "autocomplete") {
    await call("navigate", { url: `${base}/autocomplete` });
    await call("type", { target: "#city", text: "Ha", slowly: true, wait: { text: "Hanoi" } });
    await call("click", { target: 'role=option[name="Hanoi"]', wait: { text: "Picked Hanoi" } });
    return "Picked Hanoi";
  }
  if (taskId === "drag") {
    await call("navigate", { url: `${base}/drag` });
    await call("drag", { source: "#card-1", target: "#done", wait: { text: "Moved" } });
    return "Moved";
  }
  if (taskId === "dialog") {
    await call("navigate", { url: `${base}/dialog` });
    await call("handle_dialog", { accept: true, scope: "next" });
    await call("click", { target: "#del", wait: { text: "Deleted" } });
    return "Deleted";
  }
  if (taskId === "newtab") {
    await call("navigate", { url: `${base}/newtab` });
    const clicked = await call("click", { target: "#open-inv" });
    const newTabId = clicked.outcome?.newTabs?.[0]?.tab;
    if (!newTabId) throw new Error("newtab did not open");
    await call("wait_for", { tab: newTabId, text: "INV-" });
    const got = await call("get", { tab: newTabId, what: "text", target: "#code" });
    return String(got.value ?? "");
  }
  throw new Error(`unknown eval task ${taskId}`);
}

export { EVAL_TASKS };
