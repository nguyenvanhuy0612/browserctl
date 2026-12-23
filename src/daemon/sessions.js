// @ts-check
// Sessions and tab ownership, the only place that changes them (specs/sessions.md). Tabs are keyed
// by (browser instanceId, tab id) because tab ids are unique only within one browser.
import fs from "node:fs";
import path from "node:path";
import { BctlError } from "./errors.js";

export const DEFAULT_DIALOG_POLICY = Object.freeze({ alert: "accept", confirm: "dismiss", prompt: "dismiss", scope: "always" });

/** @typedef {{instanceId: string, tabId: number}} TabRef */
/**
 * @typedef {{
 *   id: string,
 *   client: string,
 *   createdAt: number,
 *   lastSeen: number,
 *   current: TabRef | null,
 *   closeTabsOnEnd: boolean,
 * }} Session
 */
/** @typedef {{sessionId: string, kind: "owned" | "adopted", since: number, dialogPolicy: object, lastUrl?: string}} Ownership */

/** Whether a URL is concrete enough to identify a tab across a browser reconnect (specs/sessions.md). @param {string | undefined} url */
export const isTrackableUrl = (url) => typeof url === "string" && url.length > 0 && url !== "about:blank";

/** @param {string} instanceId @param {number} tabId */
export const tabKey = (instanceId, tabId) => `${instanceId}:${tabId}`;

/**
 * The refusal of another session's tab, with the way to take it (specs/sessions.md).
 * @param {number} tab @param {string} holder the session that holds it
 */
export function heldByOther(tab, holder) {
  return new BctlError("TAB_NOT_OWNED", `tab ${tab} belongs to session ${holder}`, {
    hint: `Take it only if the user asked for this tab: tabs({action: "adopt", tab: ${tab}, force: true}). Otherwise open a tab of your own.`,
    holder,
  });
}

export class Sessions {
  /** @type {Map<string, Session>} */
  sessions = new Map();
  /** @type {Map<string, Ownership>} */
  owners = new Map();
  /** @type {Map<string, number>} tabs closed while owned, so the next call says TAB_CLOSED */
  closed = new Map();
  #file;
  #idleMs;
  #onChange;
  /** @type {Map<string, number>} calls in flight per session: a running call keeps its session alive */
  #inflight = new Map();

  /** @param {{home: string, idleMs?: number, onChange?: () => void}} options onChange: after every change, once saved */
  constructor({ home, idleMs = 5 * 60_000, onChange = () => {} }) {
    this.#file = path.join(home, "sessions.json");
    this.#idleMs = idleMs;
    this.#onChange = onChange;
    this.#load();
  }

  #load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.#file, "utf8"));
      for (const s of data.sessions ?? []) this.sessions.set(s.id, s);
      for (const [key, o] of Object.entries(data.owners ?? {})) this.owners.set(key, /** @type {Ownership} */ (o));
    } catch {
      // first run, or an unreadable file: start empty
    }
  }

  persist() {
    try {
      fs.mkdirSync(path.dirname(this.#file), { recursive: true });
      const data = { sessions: [...this.sessions.values()], owners: Object.fromEntries(this.owners) };
      fs.writeFileSync(this.#file, JSON.stringify(data, null, 1));
    } catch {
      // ownership still holds in memory
    }
    this.#onChange();
  }

  /**
   * The session, created on its first call (specs/sessions.md).
   * @param {string} id @param {string} client @param {{closeTabsOnEnd?: boolean}} [created] read only when the session is created
   */
  touch(id, client, { closeTabsOnEnd = false } = {}) {
    let session = this.sessions.get(id);
    if (!session) {
      session = {
        id,
        client,
        createdAt: Date.now(),
        lastSeen: Date.now(),
        current: null,
        closeTabsOnEnd,
      };
      this.sessions.set(id, session);
      this.persist();
    }
    session.lastSeen = Date.now();
    return session;
  }

  /** A heartbeat keeps an existing session alive and never creates one. @param {string} id */
  heartbeat(id) {
    const session = this.sessions.get(id);
    if (session) session.lastSeen = Date.now();
    return Boolean(session);
  }

  /** A call of the session starts. @param {string} id */
  begin(id) {
    this.#inflight.set(id, (this.#inflight.get(id) ?? 0) + 1);
  }

  /** A call of the session ended. @param {string} id */
  finish(id) {
    const left = (this.#inflight.get(id) ?? 1) - 1;
    if (left > 0) this.#inflight.set(id, left);
    else this.#inflight.delete(id);
    const session = this.sessions.get(id);
    if (session) session.lastSeen = Date.now();
  }

  /** Whether any tool call is currently in flight across all sessions. */
  busy() {
    return this.#inflight.size > 0;
  }

  /** Records the tab's latest non-empty URL for reconnect tab-ID reuse checks (specs/sessions.md). @param {string} instanceId @param {number} tabId @param {string | undefined} url */
  recordUrl(instanceId, tabId, url) {
    if (!isTrackableUrl(url)) return;
    const owner = this.owners.get(tabKey(instanceId, tabId));
    if (!owner || owner.lastUrl === url) return;
    owner.lastUrl = url;
    this.persist();
  }

  /** @param {string} instanceId @param {number} tabId */
  ownerOf(instanceId, tabId) {
    return this.owners.get(tabKey(instanceId, tabId));
  }

  /** @param {string} sessionId */
  tabsOf(sessionId) {
    /** @type {(TabRef & Ownership)[]} */
    const tabs = [];
    for (const [key, o] of this.owners) {
      if (o.sessionId !== sessionId) continue;
      const split = key.lastIndexOf(":");
      tabs.push({ instanceId: key.slice(0, split), tabId: Number(key.slice(split + 1)), ...o });
    }
    return tabs;
  }

  /**
   * @param {Session} session
   * @param {string} instanceId
   * @param {number} tabId
   * @param {"owned" | "adopted"} kind
   * @param {string} [url]
   */
  own(session, instanceId, tabId, kind, url) {
    const key = tabKey(instanceId, tabId);
    const previous = this.owners.get(key);
    const lastUrl = isTrackableUrl(url) ? url : previous?.lastUrl;
    this.owners.set(key, {
      sessionId: session.id,
      kind,
      since: Date.now(),
      dialogPolicy: previous?.dialogPolicy ?? { ...DEFAULT_DIALOG_POLICY },
      ...(lastUrl ? { lastUrl } : {}),
    });
    this.closed.delete(key);
    if (previous && previous.sessionId !== session.id) {
      const other = this.sessions.get(previous.sessionId);
      if (other?.current && tabKey(other.current.instanceId, other.current.tabId) === key) other.current = null;
    }
    this.persist();
  }

  /** @param {string} instanceId @param {number} tabId */
  release(instanceId, tabId) {
    const key = tabKey(instanceId, tabId);
    const owner = this.owners.get(key);
    this.owners.delete(key);
    if (owner) {
      const session = this.sessions.get(owner.sessionId);
      if (session?.current && tabKey(session.current.instanceId, session.current.tabId) === key) session.current = null;
    }
    this.persist();
    return owner;
  }

  /**
   * A tab closed in the browser. It stays the session's current tab, so a call without `tab` says
   * TAB_CLOSED rather than NO_TAB (specs/sessions.md).
   * @param {string} instanceId @param {number} tabId
   */
  tabClosed(instanceId, tabId) {
    const key = tabKey(instanceId, tabId);
    const owner = this.owners.get(key);
    if (!owner) return undefined;
    this.owners.delete(key);
    this.closed.set(key, Date.now());
    this.persist();
    return owner;
  }

  /** @param {TabRef} ref */
  isClosed(ref) {
    return this.closed.has(tabKey(ref.instanceId, ref.tabId));
  }

  /** @param {Session} session @param {TabRef | null} tab */
  setCurrent(session, tab) {
    session.current = tab;
    this.persist();
  }

  /** @param {string} sessionId */
  end(sessionId) {
    const tabs = this.tabsOf(sessionId);
    const session = this.sessions.get(sessionId);
    for (const t of tabs) this.owners.delete(tabKey(t.instanceId, t.tabId));
    this.sessions.delete(sessionId);
    this.persist();
    return { session, tabs };
  }

  /** Sessions idle longer than the limit. */
  expired() {
    const cutoff = Date.now() - this.#idleMs;
    return [...this.sessions.values()].filter((s) => s.lastSeen < cutoff && !this.#inflight.has(s.id)).map((s) => s.id);
  }

  /**
   * The tab a call acts on (specs/sessions.md): `tab` if given and owned by the session, else the
   * session's current tab.
   * @param {Session} session
   * @param {number | undefined} tab
   * @param {(tabId: number) => string[]} instancesWithTab connected browsers that have this tab id
   * @returns {TabRef}
   */
  resolveTab(session, tab, instancesWithTab) {
    if (tab === undefined) {
      if (!session.current) throw new BctlError("NO_TAB", "this session has no current tab");
      if (this.isClosed(session.current)) throw new BctlError("TAB_CLOSED", `tab ${session.current.tabId} was closed`);
      return session.current;
    }
    const mine = this.tabsOf(session.id).filter((t) => t.tabId === tab);
    if (mine.length === 1) return { instanceId: mine[0].instanceId, tabId: tab };
    const holders = instancesWithTab(tab);
    if (holders.length > 1) throw new BctlError("AMBIGUOUS_BROWSER", `tab ${tab} exists in several browsers`);
    for (const [key] of this.closed) if (key.endsWith(`:${tab}`)) throw new BctlError("TAB_CLOSED", `tab ${tab} was closed`);
    if (holders.length === 0) throw new BctlError("TAB_CLOSED", `no tab ${tab} in a connected browser`);
    const owner = this.ownerOf(holders[0], tab);
    if (owner) throw heldByOther(tab, owner.sessionId);
    throw new BctlError("TAB_NOT_OWNED", `tab ${tab} is not yours; adopt it first`, { hint: `tabs({action: "adopt", tab: ${tab}})` });
  }
}
