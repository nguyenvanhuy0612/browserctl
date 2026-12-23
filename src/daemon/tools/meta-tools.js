// @ts-check
// Meta tools: `help` (registry-driven on-demand docs) and `batch` (multi-step execution with
// verbatim backslash quoting for `evaluate`/`eval`) (specs/tools/help.md, specs/tools/batch.md).
import { BctlError } from "../errors.js";
import { tab } from "./common.js";

// ---------- help ----------

/** @param {any} schema @returns {string} */
function typeOf(schema) {
  if (schema.anyOf) return schema.anyOf.map(typeOf).join(" | ");
  if (schema.enum) return schema.enum.map((/** @type {unknown} */ v) => JSON.stringify(v)).join(", ");
  if (schema.type === "array") return `${typeOf(schema.items ?? {})}[]`;
  return schema.type ?? "any";
}

/** @param {any} schema */
function limitsOf(schema) {
  const parts = [];
  if (schema.minimum !== undefined && schema.maximum !== undefined) parts.push(`${schema.minimum}..${schema.maximum}`);
  else if (schema.minimum !== undefined) parts.push(`>= ${schema.minimum}`);
  if (schema.minItems !== undefined || schema.maxItems !== undefined) parts.push(`${schema.minItems ?? 0}..${schema.maxItems ?? "*"} items`);
  if (schema.type === "object" && schema.properties) parts.push(`keys: ${Object.keys(schema.properties).join(", ")}`);
  return parts.join("; ");
}

/** @type {Record<string, string[]>} */
const EXAMPLES = {
  navigate: ['navigate({url: "https://example.com"})', 'navigate({action: "reload", wait: {text: "Dashboard"}})'],
  snapshot: ["snapshot()", 'snapshot({target: "#main", depth: 6, maxChars: 0})'],
  click: ['click({target: "e5"})', 'click({target: "role=button[name=\\"Save\\"]", lane: "cdp", wait: {text: "Saved"}})'],
  type: ['type({target: "label=Search", text: "laptop", slowly: true, submit: true})'],
  drag: ['drag({source: "#card-1", target: "#col-done"})'],
  pdf: ['pdf({landscape: true, path: "/tmp/report.pdf"})'],
  downloads: [
    'downloads({action: "list", limit: 10})',
    'downloads({action: "fetch", url: "/export.csv"})',
    'downloads({action: "fetch", target: "e12", path: "/tmp/file.pdf"})',
  ],
  evaluate: ['evaluate({function: "() => document.title"})', 'evaluate({function: "(el) => el.value", target: "e7"})'],
  run: ['run({code: "const logs = []; page.on(\\"console\\", m => logs.push(m.text())); await page.reload(); return logs;"})'],
  batch: [
    'batch({commands: "navigate https://example.com\\ntype #q \\"hello\\"\\nclick #go\\neval \\"() => /\\\\d+/.test(document.title)\\""})',
    'batch({steps: [{tool: "click", params: {target: "e5"}}, {tool: "snapshot"}]})',
  ],
};

/** @type {import("../registry.js").Tool} */
export const help = {
  name: "help",
  description: "Show concise usage for all tools, or full parameters and examples for one tool (pass tool).",
  inputSchema: {
    type: "object",
    properties: {
      tool: { type: "string", minLength: 1, description: "Tool name for detailed parameters and examples." },
    },
  },
  async handler(p, { daemon }) {
    const list = daemon.registry.list();
    if (!p.tool) {
      const lines = [
        "# browserctl tools",
        "",
        ...list.map((t) => `- \`${t.name}\`: ${t.description}`),
        "",
        "Targets: ref (`e5`, `f1e3`) or locator (CSS, `id=`, `name=`, `text=`, `role=button[name=\"Save\"]`, `label=`, `placeholder=`, `testid=`, `alt=`, `title=`, `xpath=`; chain with `>>`, pick with `>> nth=0`).",
        'Lanes: `"auto"` (default: DOM lane with no debugging bar, automatic CDP fallback), `"dom"` (never attach debugger), `"cdp"` (real input / debugger domains).',
        'Batch: pass `steps: [{tool, params}]` or newline `commands` (`navigate`, `click`, `type`, `press`, `drag`, `scroll`, `wait`, `snapshot`, `read`, `get`, `eval`, `pdf`, or `<tool> {json}`). Call `help({tool: "<name>"})` for full parameters.',
      ];
      return { tool: null, text: lines.join("\n") };
    }
    const found = list.find((t) => t.name === p.tool);
    if (!found) {
      throw new BctlError("INVALID_PARAMS", `unknown tool ${p.tool} (valid: ${list.map((t) => t.name).join(", ")})`, {
        hint: "Call help() with no arguments to list all tools.",
      });
    }
    const req = new Set(found.inputSchema.required ?? []);
    const props = Object.entries(found.inputSchema.properties ?? {});
    const lines = [`# ${found.name}`, "", found.description, ""];
    if (!props.length) {
      lines.push("Parameters: none.");
    } else {
      lines.push("| Parameter | Type | Required | Default | Limits | Meaning |", "| --- | --- | --- | --- | --- | --- |");
      for (const [name, raw] of props) {
        const s = /** @type {any} */ (raw);
        const def = s.default === undefined ? "" : `\`${JSON.stringify(s.default)}\``;
        lines.push(`| \`${name}\` | ${typeOf(s)} | ${req.has(name) ? "yes" : "no"} | ${def} | ${limitsOf(s)} | ${s.description ?? ""} |`);
      }
    }
    if (EXAMPLES[found.name]?.length) {
      lines.push("", "Examples:", ...EXAMPLES[found.name].map((ex) => `- \`${ex}\``));
    }
    return { tool: found.name, text: lines.join("\n") };
  },
};

// ---------- batch command parser (verbatim backslash quoting for eval/evaluate) ----------

const CLOSERS = /** @type {Record<string, string>} */ ({ "(": ")", "[": "]", "{": "}" });

/** @param {string} line @param {number} i */
function isRegexStart(line, i) {
  const before = line.slice(0, i).trimEnd().at(-1);
  return before === "(" || before === "," || before === ":";
}

/** @param {string} line @param {number} start @param {string} quote */
function scanQuoted(line, start, quote) {
  let i = start + 1;
  while (i < line.length) {
    if (line[i] === "\\") i += 2;
    else if (line[i] === quote) return i + 1;
    else i++;
  }
  throw new BctlError("INVALID_PARAMS", `missing closing ${quote} for quote at column ${start + 1}`);
}

/**
 * Decodes a quoted token. When `verbatim` is true (`eval` / `evaluate`), JavaScript escapes such as
 * `\n`, `\d`, `\u00a0` are kept verbatim; only the enclosing quote's own escape is decoded.
 * @param {string} line @param {number} start @param {number} end @param {boolean} verbatim
 */
function unquote(line, start, end, verbatim) {
  const quote = line[start];
  if (verbatim) {
    return line.slice(start + 1, end - 1).replace(/\\([^])/g, (match, next) => (next === quote ? quote : match));
  }
  let literal = line.slice(start, end);
  if (quote === "'") {
    literal = `"${literal.slice(1, -1).replace(/\\(.)|"/g, (match, escaped) => (escaped === "'" ? "'" : escaped === undefined ? '\\"' : match))}"`;
  }
  try {
    return /** @type {string} */ (JSON.parse(literal));
  } catch {
    throw new BctlError("INVALID_PARAMS", `bad escaping in quoted argument at column ${start + 1}`);
  }
}

/**
 * Tokenizes one batch command line. Balanced brackets keep Playwright locators and JSON objects as
 * single tokens; `eval` and `evaluate` keep backslashes verbatim inside quoted JS arguments.
 * @param {string} line
 * @returns {{text: string, quoted: boolean}[]}
 */
export function tokenizeLine(line) {
  /** @type {{text: string, quoted: boolean}[]} */
  const tokens = [];
  const head = line.split(/\s/, 1)[0] ?? "";
  const verbatim = head === "eval" || head === "evaluate";
  let i = 0;
  while (i < line.length) {
    if (/\s/.test(line[i])) {
      i++;
      continue;
    }
    if (line[i] === '"' || line[i] === "'") {
      const end = scanQuoted(line, i, line[i]);
      tokens.push({ text: unquote(line, i, end, verbatim), quoted: true });
      i = end;
      continue;
    }
    const start = i;
    /** @type {string[]} */
    const stack = [];
    while (i < line.length) {
      const ch = line[i];
      if (stack.length === 0 && /\s/.test(ch)) break;
      if (ch in CLOSERS) {
        stack.push(CLOSERS[ch]);
        i++;
      } else if (stack.length > 0 && ch === stack.at(-1)) {
        stack.pop();
        i++;
      } else if (stack.length > 0 && (ch === "'" || ch === '"' || ch === "`")) {
        i = scanQuoted(line, i, ch);
      } else if (stack.length > 0 && ch === "/" && isRegexStart(line, i)) {
        i = scanQuoted(line, i, "/");
        while (/[a-z]/.test(line[i] ?? "")) i++;
      } else {
        i++;
      }
    }
    if (stack.length > 0) {
      throw new BctlError("INVALID_PARAMS", `unbalanced brackets at column ${start + 1}: missing ${stack.reverse().join("")}`);
    }
    tokens.push({ text: line.slice(start, i), quoted: false });
  }
  return tokens;
}

/**
 * Parses a multi-line `batch` `commands` string into `{tool, params}[]` before any step runs.
 * @param {string} input
 * @returns {{tool: string, params: Record<string, any>}[]}
 */
export function parseBatchCommands(input) {
  const lines = input
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith("#"));
  if (!lines.length) throw new BctlError("INVALID_PARAMS", "commands contains no executable lines");
  if (lines.length > 50) throw new BctlError("INVALID_PARAMS", "commands exceeds maximum of 50 steps");

  /** @type {{tool: string, params: Record<string, any>}[]} */
  const steps = [];
  for (let idx = 0; idx < lines.length; idx++) {
    let tokens;
    try {
      tokens = tokenizeLine(lines[idx]);
    } catch (error) {
      throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: ${/** @type {Error} */ (error).message}`);
    }
    const [cmd, ...rest] = tokens;
    const name = cmd.text;
    // Generic `<tool> {json}` escape hatch
    if (rest.length === 1 && !rest[0].quoted && rest[0].text.startsWith("{")) {
      let params;
      try {
        params = JSON.parse(rest[0].text);
      } catch {
        throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: invalid JSON parameters for ${name}`);
      }
      steps.push({ tool: name, params });
      continue;
    }
    if (name === "navigate" || name === "goto") {
      if (!rest[0]) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: ${name} needs a url or action`);
      const v = rest[0].text;
      steps.push({ tool: "navigate", params: ["back", "forward", "reload"].includes(v) ? { action: v } : { url: v } });
    } else if (name === "back" || name === "forward" || name === "reload") {
      steps.push({ tool: "navigate", params: { action: name } });
    } else if (name === "click" || name === "hover") {
      if (!rest[0]) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: ${name} needs a target`);
      steps.push({ tool: name, params: { target: rest[0].text } });
    } else if (name === "drag") {
      if (rest.length < 2) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: drag needs <source> <target>`);
      steps.push({ tool: "drag", params: { source: rest[0].text, target: rest[1].text } });
    } else if (name === "type") {
      if (rest.length < 2) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: type needs <target> "<text>"`);
      const params = /** @type {Record<string, any>} */ ({ target: rest[0].text, text: rest[1].text });
      for (const flag of rest.slice(2)) {
        if (flag.text === "--submit") params.submit = true;
        else if (flag.text === "--slowly") params.slowly = true;
        else throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: unknown type flag ${flag.text}`);
      }
      steps.push({ tool: "type", params });
    } else if (name === "press" || name === "press_key") {
      if (!rest[0]) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: ${name} needs a key`);
      steps.push({ tool: "press_key", params: { key: rest[0].text, ...(rest[1] && { target: rest[1].text }) } });
    } else if (name === "scroll") {
      const a = rest[0]?.text ?? "down";
      if (a === "top" || a === "bottom") steps.push({ tool: "scroll", params: { to: a } });
      else if (["up", "down", "left", "right"].includes(a)) {
        steps.push({ tool: "scroll", params: { direction: a, ...(rest[1] && { amount: Number(rest[1].text) }) } });
      } else steps.push({ tool: "scroll", params: { target: a } });
    } else if (name === "wait" || name === "wait_for") {
      if (!rest[0]) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: ${name} needs a number of seconds or text`);
      const n = Number(rest[0].text);
      if (!rest[0].quoted && Number.isFinite(n) && n > 0) steps.push({ tool: "wait_for", params: { time: n } });
      else steps.push({ tool: "wait_for", params: { text: rest[0].text } });
    } else if (name === "snapshot") {
      steps.push({ tool: "snapshot", params: rest[0] ? { target: rest[0].text } : {} });
    } else if (name === "read") {
      steps.push({ tool: "read", params: rest[0] ? { target: rest[0].text } : {} });
    } else if (name === "get") {
      if (rest.length < 2) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: get needs <what> <target>`);
      steps.push({ tool: "get", params: { what: rest[0].text, target: rest[1].text, ...(rest[2] && { name: rest[2].text }) } });
    } else if (name === "eval" || name === "evaluate") {
      if (!rest[0]) throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: ${name} needs a JS function string`);
      steps.push({ tool: "evaluate", params: { function: rest[0].text, ...(rest[1] && { target: rest[1].text }) } });
    } else if (name === "pdf") {
      const params = /** @type {Record<string, any>} */ ({});
      for (const tok of rest) {
        if (!tok.quoted && tok.text === "--landscape") params.landscape = true;
        else if (!params.path) params.path = tok.text;
      }
      steps.push({ tool: "pdf", params });
    } else if (rest.length === 0) {
      steps.push({ tool: name, params: {} });
    } else {
      throw new BctlError("INVALID_PARAMS", `line ${idx + 1}: pass JSON params for ${name}, e.g. ${name} {"key":"val"}`);
    }
  }
  return steps;
}

/** @type {import("../registry.js").Tool} */
export const batch = {
  name: "batch",
  description:
    'Run multiple tool steps in one call, stopping at the first error. Pass steps: [{tool, params}] or newline commands (e.g. click e5, type #q "hi", eval "() => /\\d+/").',
  inputSchema: {
    type: "object",
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        maxItems: 50,
        items: {
          type: "object",
          properties: {
            tool: { type: "string", minLength: 1 },
            params: { type: "object" },
          },
          required: ["tool"],
          additionalProperties: false,
        },
      },
      commands: { type: "string", minLength: 1, description: "Newline-separated command lines (eval keeps backslashes verbatim)." },
      tab,
    },
  },
  async handler(p, { daemon, session }) {
    if ((p.steps === undefined) === (p.commands === undefined)) {
      throw new BctlError("INVALID_PARAMS", "batch takes exactly one of steps or commands");
    }
    const parsed = p.commands !== undefined ? parseBatchCommands(p.commands) : p.steps.map((/** @type {any} */ s) => ({ tool: s.tool, params: s.params ?? {} }));
    // Pre-validate every tool name and forbid nested batch before running step 1.
    for (let i = 0; i < parsed.length; i++) {
      if (parsed[i].tool === "batch") throw new BctlError("INVALID_PARAMS", `step ${i + 1}: nested batch is not allowed`);
      daemon.registry.get(parsed[i].tool);
    }
    const results = [];
    let completed = 0;
    for (let i = 0; i < parsed.length; i++) {
      const step = parsed[i];
      const toolDef = daemon.registry.get(step.tool);
      const stepParams = { ...step.params };
      if (p.tab !== undefined && stepParams.tab === undefined && toolDef.inputSchema.properties && "tab" in toolDef.inputSchema.properties) {
        stepParams.tab = p.tab;
      }
      const res = await daemon.call(step.tool, stepParams, { sessionId: session.id, client: session.client });
      if (!res.ok) {
        results.push({ index: i, tool: step.tool, ok: false, error: res.error });
        return { completed, total: parsed.length, results, failed: { index: i, tool: step.tool, error: res.error } };
      }
      const { ok: _ok, ...body } = res;
      results.push({ index: i, tool: step.tool, ok: true, result: body });
      completed++;
    }
    return { completed, total: parsed.length, results };
  },
};
