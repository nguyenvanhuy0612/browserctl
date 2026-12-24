// @ts-check
// Client of the daemon's HTTP API, shared by the MCP server and the CLI: finds or starts the
// daemon, lists tools, calls them (specs/interface.md).
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DAEMON_MAIN = path.join(path.dirname(fileURLToPath(import.meta.url)), "daemon/main.js");
const PKG_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), "../package.json");
export const version = JSON.parse(fs.readFileSync(PKG_PATH, "utf8")).version;

export const port = Number(process.env.BROWSERCTL_PORT ?? 8765);
export const base = `http://127.0.0.1:${port}`;
export const home = process.env.BROWSERCTL_HOME ?? path.join(os.homedir(), ".browserctl");

const STARTING_GRACE_MS = 15_000;
/** Daemons before this version serve their API under /v1 (specs/interface.md). */
const OLDEST_USABLE_DAEMON = "1.0.5";
const sleep = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Semver comparison (numeric major.minor.patch, prerelease < release). Non-semver strings (e.g.
 * `"test"`) return 0 so tests and dev builds never trigger spurious restarts.
 * @param {string | undefined} a @param {string | undefined} b @returns {-1 | 0 | 1}
 */
export function compareVersions(a, b) {
  const re = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?/;
  const ma = re.exec(String(a ?? ""));
  const mb = re.exec(String(b ?? ""));
  if (!ma || !mb) return 0;
  for (let i = 1; i <= 3; i++) {
    const diff = Number(ma[i]) - Number(mb[i]);
    if (diff !== 0) return diff > 0 ? 1 : -1;
  }
  if (ma[4] === mb[4]) return 0;
  if (!ma[4]) return 1;
  if (!mb[4]) return -1;
  return ma[4] > mb[4] ? 1 : -1;
}

/** @param {string} [h] @param {number} [p] */
export function daemonStartingPath(h = home, p = port) {
  return path.join(h, `daemon-${p}.starting.json`);
}

/** @param {string} [file] @returns {{version: string, pid: number, at: number} | null} */
function readStarting(file = daemonStartingPath()) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return typeof data?.version === "string" && typeof data?.at === "number" ? data : null;
  } catch {
    return null;
  }
}

/** @param {string} ver @param {string} [file] */
function markStarting(ver, file = daemonStartingPath()) {
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(temp, JSON.stringify({ version: ver, pid: process.pid, at: Date.now() }), { mode: 0o600 });
    fs.renameSync(temp, file);
  } catch {
    // best effort coordination
  }
}

/** @param {string} [file] */
function unmarkStarting(file = daemonStartingPath()) {
  try {
    if (readStarting(file)?.pid === process.pid) fs.rmSync(file, { force: true });
  } catch {
    // already gone
  }
}

/** Asks the daemon at `targetBase` to shut down gracefully once no calls are in flight. @param {string} [targetBase] */
export async function shutdownDaemon(targetBase = base) {
  try {
    const res = await fetch(`${targetBase}/daemon/shutdown`, { method: "POST", signal: AbortSignal.timeout(70_000) });
    return res.ok;
  } catch {
    return false;
  }
}

export async function health(targetBase = base) {
  try {
    const res = await fetch(`${targetBase}/health`, { signal: AbortSignal.timeout(1500) });
    return res.ok ? await res.json() : null;
  } catch {
    return null;
  }
}

/** Starts the daemon detached from this process. */
export function spawnDaemon(targetHome = home, targetPort = port) {
  fs.mkdirSync(targetHome, { recursive: true });
  const log = fs.openSync(path.join(targetHome, "daemon.log"), "a");
  const child = spawn(process.execPath, [DAEMON_MAIN], {
    detached: true,
    stdio: ["ignore", log, log],
    env: { ...process.env, BROWSERCTL_PORT: String(targetPort), BROWSERCTL_HOME: targetHome },
  });
  child.unref();
}

/**
 * Finds the running daemon, replaces an older daemon on upgrade, honors `daemon-<port>.starting.json`
 * from concurrent newer clients, or spawns a new daemon (specs/interface.md).
 * @param {{clientVersion?: string, targetBase?: string, targetHome?: string, targetPort?: number, autoStart?: string, spawn?: () => void}} [opts]
 */
export async function ensureDaemon(opts = {}) {
  const clientVersion = opts.clientVersion ?? version;
  const targetBase = opts.targetBase ?? base;
  const targetHome = opts.targetHome ?? home;
  const targetPort = opts.targetPort ?? port;
  const autoStart = opts.autoStart ?? process.env.BROWSERCTL_AUTO_START;
  const startingFile = daemonStartingPath(targetHome, targetPort);
  const doSpawn = opts.spawn ?? (() => spawnDaemon(targetHome, targetPort));

  for (let attempt = 0; attempt < 3; attempt++) {
    const h = await health(targetBase);
    if (h) {
      if (compareVersions(clientVersion, h.version) <= 0) return;
      if (autoStart === "manual") return;
      // Client is strictly newer than the running daemon: request graceful shutdown and replace it.
      markStarting(clientVersion, startingFile);
      if (!(await shutdownDaemon(targetBase))) {
        // 1.0.6 and older have no shutdown route: use that daemon if this client still speaks its API
        const running = await health(targetBase);
        if (running && compareVersions(clientVersion, running.version) > 0) {
          unmarkStarting(startingFile);
          const older = `the running daemon is ${running.version}, older than this client (${clientVersion}), and did not accept a shutdown request`;
          if (compareVersions(running.version, OLDEST_USABLE_DAEMON) < 0) throw new Error(`${older}; this client cannot use it. Stop it with: browserctl daemon stop`);
          console.error(`browserctl: ${older}; using it. To upgrade, run: browserctl daemon stop`);
          return;
        }
        continue;
      }
      const waitGone = Date.now() + 10_000;
      while (Date.now() < waitGone) {
        const check = await health(targetBase);
        if (!check || (h.pid && check.pid !== h.pid) || compareVersions(clientVersion, check.version) <= 0) break;
        await sleep(100);
      }
      continue;
    }
    // Wait if a strictly newer client is currently starting/replacing the daemon.
    const starting = readStarting(startingFile);
    if (starting && compareVersions(starting.version, clientVersion) > 0 && Date.now() < starting.at + STARTING_GRACE_MS) {
      const until = starting.at + STARTING_GRACE_MS;
      while (Date.now() < until) {
        if (await health(targetBase)) return;
        await sleep(100);
      }
    }
    if (autoStart === "manual") throw new Error(`the browserctl daemon is not running on ${targetBase}; start it with: browserctl daemon start`);
    markStarting(clientVersion, startingFile);
    try {
      doSpawn();
      for (let i = 0; i < 50; i++) {
        await sleep(100);
        if (await health(targetBase)) return;
      }
    } finally {
      unmarkStarting(startingFile);
    }
  }
  throw new Error(`the browserctl daemon did not start on ${targetBase}; see ${path.join(targetHome, "daemon.log")}`);
}

/** @returns {Promise<{name: string, description: string, inputSchema: any}[]>} */
export async function listTools() {
  await ensureDaemon();
  const res = await fetch(`${base}/tools`);
  const body = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(body?.tools)) {
    throw new Error(`the browserctl daemon on ${base} rejected GET /tools (HTTP ${res.status}); restart it with: browserctl daemon stop && browserctl daemon start`);
  }
  return body.tools;
}

/**
 * One tool call over node:http, which waits for the answer without a time limit: the tool's own
 * timeout bounds the call, while fetch gives up after 300 s without headers (specs/interface.md).
 * A refused connection is marked `refused`: the daemon never received the call.
 * @param {string} tool @param {object} params @param {{session: string, client: string}} who
 * @returns {Promise<any>}
 */
function post(tool, params, who) {
  const lost = () => new Error(`the daemon closed the connection during ${tool}; the call may have run, so check the page before repeating it`);
  return new Promise((resolve, reject) => {
    const request = http.request(
      `${base}/tools/${tool}`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-browserctl-session": who.session,
          "x-browserctl-client": who.client,
          ...(process.env.BROWSERCTL_CLOSE_TABS === "1" && { "x-browserctl-close-tabs": "1" }),
        },
      },
      (response) => {
        /** @type {Buffer[]} */
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("close", () => {
          if (!response.complete) return reject(lost());
          try {
            resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
          } catch {
            reject(lost());
          }
        });
      },
    );
    request.on("error", (error) => reject(/** @type {any} */ (error).code === "ECONNREFUSED" ? Object.assign(error, { refused: true }) : lost()));
    request.end(JSON.stringify(params ?? {}));
  });
}

/**
 * Sends a call again only when the daemon refused the connection; a call that may have run is never
 * repeated, since a second click or run acts twice (specs/interface.md).
 * @param {string} tool @param {object} params @param {{session: string, client: string}} who
 * @returns {Promise<any>}
 */
export async function callTool(tool, params, who) {
  try {
    return await post(tool, params, who);
  } catch (error) {
    if (!(/** @type {any} */ (error).refused)) throw error;
    await ensureDaemon();
    return post(tool, params, who);
  }
}

/** Keeps the session alive while its client lives (specs/sessions.md). @param {string} session */
export async function heartbeat(session) {
  try {
    await fetch(`${base}/sessions/${encodeURIComponent(session)}/heartbeat`, { method: "POST", signal: AbortSignal.timeout(2000) });
  } catch {
    // the daemon is down; the next tool call starts it
  }
}

/** @param {string} session */
export async function endSession(session) {
  try {
    await fetch(`${base}/sessions/${encodeURIComponent(session)}`, { method: "DELETE", signal: AbortSignal.timeout(2000) });
  } catch {
    // the daemon is gone already
  }
}
