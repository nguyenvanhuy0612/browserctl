#!/usr/bin/env node
// @ts-check
// Live test runner (specs/README.md, Live suite): the files in tests/live run in parallel, each with
// its own daemon and headless Chrome for Testing. tests/live/headed is run separately.
// Usage: node scripts/test-live.js   (BROWSERCTL_TEST_CONCURRENCY=<n> sets the files at once)
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "tests/live");

/** Started first, longest first, so that no long file is left to run by itself at the end. */
const LONGEST = ["dom-lane.test.js", "dom-read.test.js", "cdp-lane.test.js", "tools.test.js", "pw-click.test.js", "pw-page.test.js", "pw-fill.test.js", "mcp-cases.test.js"];
const COUNTS = /** @type {const} */ (["tests", "suites", "pass", "fail", "cancelled", "skipped", "todo"]);

/** @typedef {{name: string, code: number | null, counts: Record<string, number>, body: string, failures: string, skipped: string[], seconds: number}} Result */

/** @param {string} name a file in tests/live @returns {Promise<Result>} */
function run(name) {
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["--test", "--test-reporter=spec", path.join(dir, name)], { cwd: root, stdio: ["ignore", "pipe", "pipe"] });
    let output = "";
    for (const stream of [child.stdout, child.stderr]) stream.setEncoding("utf8").on("data", (chunk) => (output += chunk));
    child.on("close", (code) => {
      const counts = Object.fromEntries(COUNTS.map((c) => [c, Number(new RegExp(`^ℹ ${c} (\\d+)`, "m").exec(output)?.[1] ?? 0)]));
      // node --test reports a file without a test as one passing test named after the file
      if (output.split("\n").some((l) => l.startsWith("✔ ") && l.includes(`${path.sep}${name} (`))) {
        counts.tests = 0;
        counts.pass = 0;
      }
      // the file's own summary is replaced by one for the whole run
      const [body, failures = ""] = output.replace(/^ℹ (tests|suites|pass|fail|cancelled|skipped|todo|duration_ms) .*\n/gm, "").split(/^✖ failing tests:$/m);
      const skipped = [...body.matchAll(/^\s*﹣ (.*) \([\d.]+m?s\).*$/gm)].map((m) => `${name}: ${m[1]}`);
      resolve({ name, code, counts, body: body.trimEnd(), failures: failures.trimEnd(), skipped, seconds: (Date.now() - started) / 1000 });
    });
  });
}

/** @param {string[]} names @param {number} concurrency @returns {Promise<Result[]>} */
async function pool(names, concurrency) {
  /** @type {Result[]} */
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const result = await run(names[next++]);
      results.push(result);
      console.log(`\n=== ${result.name} (${result.seconds.toFixed(0)} s)\n${result.body}`);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, names.length) }, worker));
  return results;
}

const asked = process.env.BROWSERCTL_TEST_CONCURRENCY;
if (asked !== undefined && !/^[1-9]\d*$/.test(asked)) throw new Error(`BROWSERCTL_TEST_CONCURRENCY must be a positive integer, not "${asked}"`);
const concurrency = asked ? Number(asked) : Math.max(1, Math.min(10, Math.floor((os.availableParallelism() * 2) / 3)));

const rank = (/** @type {string} */ file) => (LONGEST.indexOf(file) + 1 || LONGEST.length + 1);
const files = fs.readdirSync(dir).filter((f) => f.endsWith(".test.js")).sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
const started = Date.now();
console.log(`${files.length} files, ${concurrency} at once`);
const results = await pool(files, concurrency);

const broken = results.filter((r) => r.code !== 0 || !r.counts.tests);
const skipped = results.flatMap((r) => r.skipped);
if (skipped.length) console.log(`\nskipped:\n${skipped.map((s) => `  ${s}`).join("\n")}`);
if (broken.length) console.log(`\n✖ failing tests:\n${broken.map((r) => `=== ${r.name} (exit ${r.code}, ${r.counts.tests} tests)\n${r.failures}`).join("\n")}`);
console.log("");
for (const c of COUNTS) console.log(`ℹ ${c} ${results.reduce((sum, r) => sum + r.counts[c], 0)}`);
console.log(`ℹ duration_ms ${Date.now() - started}`);
process.exitCode = broken.length || results.some((r) => r.counts.fail || r.counts.cancelled) ? 1 : 0;
