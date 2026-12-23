#!/usr/bin/env node
// @ts-check
// Eval runner for browserctl on hard web fixtures (specs/eval.md).
// Usage:
//   node tests/eval/run.js --scripted [--tasks form,drag]
//   ANTHROPIC_API_KEY=... node tests/eval/run.js [--model claude-sonnet-4-20250514] [--max-turns 15]
//   OPENAI_API_KEY=... node tests/eval/run.js [--model gpt-4.1-mini] [--max-turns 15]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { startHarness } from "../live/harness.js";
import { EVAL_TASKS, formatReport, startEvalServer } from "./fixtures.js";
import { runScriptedTask } from "./scripted.js";

const dir = path.dirname(fileURLToPath(import.meta.url));

/** @param {string[]} argv */
function parseArgs(argv) {
  const opts = { scripted: false, tasks: /** @type {string[] | null} */ (null), model: "", maxTurns: 15, out: "" };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--scripted") opts.scripted = true;
    else if (a === "--tasks") opts.tasks = argv[++i].split(",").filter(Boolean);
    else if (a === "--model") opts.model = argv[++i];
    else if (a === "--max-turns") opts.maxTurns = Number(argv[++i]);
    else if (a === "--out") opts.out = argv[++i];
  }
  if (!process.env.ANTHROPIC_API_KEY && !process.env.OPENAI_API_KEY) opts.scripted = true;
  return opts;
}

/**
 * Runs one task with Anthropic Messages API using native `fetch` (zero extra dependencies).
 * @param {string} prompt @param {any[]} toolList @param {(name: string, args: any) => Promise<any>} execTool
 * @param {{model: string, maxTurns: number}} cfg
 */
async function runAnthropic(prompt, toolList, execTool, cfg) {
  const tools = toolList.map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
  /** @type {any[]} */
  const messages = [{ role: "user", content: prompt }];
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let answer = "";

  while (turns < cfg.maxTurns) {
    turns++;
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": /** @type {string} */ (process.env.ANTHROPIC_API_KEY),
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: cfg.model || "claude-sonnet-4-20250514",
        max_tokens: 1024,
        system: "Control the browser with the provided tools to finish the task. Reply concisely when done.",
        tools,
        messages,
      }),
    });
    if (!res.ok) throw new Error(`Anthropic API HTTP ${res.status}: ${await res.text()}`);
    const data = /** @type {any} */ (await res.json());
    inputTokens += data.usage?.input_tokens ?? 0;
    outputTokens += data.usage?.output_tokens ?? 0;
    messages.push({ role: "assistant", content: data.content });

    const uses = (data.content ?? []).filter((/** @type {any} */ c) => c.type === "tool_use");
    if (!uses.length) {
      answer = (data.content ?? []).filter((/** @type {any} */ c) => c.type === "text").map((/** @type {any} */ c) => c.text).join("\n");
      break;
    }
    const results = [];
    for (const u of uses) {
      const out = await execTool(u.name, u.input ?? {});
      results.push({ type: "tool_result", tool_use_id: u.id, content: JSON.stringify(out), is_error: !out.ok });
    }
    messages.push({ role: "user", content: results });
  }
  return { turns, inputTokens, outputTokens, answer };
}

/**
 * Runs one task with OpenAI Chat Completions API using native `fetch` (zero extra dependencies).
 * @param {string} prompt @param {any[]} toolList @param {(name: string, args: any) => Promise<any>} execTool
 * @param {{model: string, maxTurns: number}} cfg
 */
async function runOpenAI(prompt, toolList, execTool, cfg) {
  const tools = toolList.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
  /** @type {any[]} */
  const messages = [
    { role: "system", content: "Control the browser with the provided tools to finish the task. Reply concisely when done." },
    { role: "user", content: prompt },
  ];
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let answer = "";

  while (turns < cfg.maxTurns) {
    turns++;
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${process.env.OPENAI_API_KEY}` },
      body: JSON.stringify({ model: cfg.model || "gpt-4.1-mini", tools, messages }),
    });
    if (!res.ok) throw new Error(`OpenAI API HTTP ${res.status}: ${await res.text()}`);
    const data = /** @type {any} */ (await res.json());
    inputTokens += data.usage?.prompt_tokens ?? 0;
    outputTokens += data.usage?.completion_tokens ?? 0;
    const msg = data.choices?.[0]?.message;
    messages.push(msg);
    const calls = msg?.tool_calls ?? [];
    if (!calls.length) {
      answer = msg?.content ?? "";
      break;
    }
    for (const c of calls) {
      const args = JSON.parse(c.function.arguments || "{}");
      const out = await execTool(c.function.name, args);
      messages.push({ role: "tool", tool_call_id: c.id, content: JSON.stringify(out) });
    }
  }
  return { turns, inputTokens, outputTokens, answer };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = opts.tasks ? EVAL_TASKS.filter((t) => opts.tasks?.includes(t.id)) : EVAL_TASKS;
  const srv = await startEvalServer();
  const h = await startHarness();
  try {
    const toolList = h.daemon.registry.list();
    const rows = [];
    for (const task of selected) {
      srv.reset();
      const s = h.newSession();
      const started = Date.now();
      let calls = 0;
      let toolOutputChars = 0;
      let cdpCalls = 0;
      /** @param {string} tool @param {Record<string, any>} params */
      const execTool = async (tool, params) => {
        calls++;
        const r = await h.call(tool, params, s);
        toolOutputChars += JSON.stringify(r).length;
        if (r.lane === "cdp") cdpCalls++;
        return r;
      };
      let turns = 0;
      let inputTokens = 0;
      let outputTokens = 0;
      let answer = "";
      let ok = false;
      try {
        if (opts.scripted) {
          answer = (await runScriptedTask(task.id, srv.base, execTool)) ?? "";
          turns = calls;
        } else if (process.env.ANTHROPIC_API_KEY) {
          ({ turns, inputTokens, outputTokens, answer } = await runAnthropic(task.prompt(srv.base, srv.crossOrigin), toolList, execTool, opts));
        } else {
          ({ turns, inputTokens, outputTokens, answer } = await runOpenAI(task.prompt(srv.base, srv.crossOrigin), toolList, execTool, opts));
        }
        ok = task.check(srv.state, answer);
      } catch (error) {
        answer = `ERROR: ${/** @type {Error} */ (error).message}`;
      } finally {
        await h.closeTabs();
      }
      rows.push({ task: task.id, ok, turns, inputTokens, outputTokens, toolOutputChars, cdpCalls, ms: Date.now() - started });
    }
    console.log(formatReport(rows));
    const runsDir = path.join(dir, "runs");
    fs.mkdirSync(runsDir, { recursive: true });
    const outFile = opts.out || path.join(runsDir, `${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    fs.writeFileSync(outFile, JSON.stringify({ mode: opts.scripted ? "scripted" : "llm", model: opts.model || null, rows }, null, 2));
    console.log(`\nReport written to ${outFile}`);
    process.exitCode = rows.every((r) => r.ok) ? 0 : 1;
  } finally {
    await h.close();
    await srv.close();
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}
