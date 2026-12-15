// @ts-check
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../scripts/check-deprecations.js", import.meta.url));
const config = JSON.stringify({ compilerOptions: { allowJs: true, checkJs: true }, include: ["src/**/*.js"] });
const api = `/** @deprecated Use currentApi instead. */
export function legacyApi() {}
export function currentApi() {}
`;

/** @param {import("node:test").TestContext} t @param {Record<string, string>} files */
function run(t, files) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "bctl-deprecations-"));
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
  for (const [file, source] of Object.entries({ "jsconfig.json": config, ...files })) {
    const target = path.join(cwd, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, source);
  }
  const result = spawnSync(process.execPath, [script], { cwd, encoding: "utf8" });
  if (result.error) throw result.error;
  return result;
}

test("DEP-U01 deprecated calls in an extra runtime script fail at the usage site", (t) => {
  const result = run(t, {
    "src/api.js": api,
    "extension/runtime/shim.js": `import { currentApi, legacyApi } from "../../src/api.js";
currentApi();
legacyApi();
`,
  });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /extension[\\/]runtime[\\/]shim\.js\(3,1\): error TS\d+: .*legacyApi.*deprecated/i);
  assert.doesNotMatch(result.stderr, /\(2,\d+\): error/);
});

test("DEP-U02 unused deprecated declarations and plain text do not fail the check", (t) => {
  const result = run(t, { "src/api.js": `${api}\nexport const label = "@deprecated";` });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /No deprecated API usages/);
});

test("DEP-U03 malformed project configuration fails with a diagnostic", (t) => {
  const result = run(t, { "jsconfig.json": "{", "src/api.js": api });
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /jsconfig\.json\(1,2\): error TS\d+/);
});
