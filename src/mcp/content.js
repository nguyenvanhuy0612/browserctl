// @ts-check
// A tool result as MCP content blocks (specs/interface.md): the JSON result, the long text of
// snapshot, read, help, evaluate, and network_requests as its own unescaped block, screenshot
// images, and unified RESPONSE_CAP / MAX_IMAGES budgeting.
import fs from "node:fs";
import { cap, MAX_IMAGES, RESPONSE_CAP } from "./output.js";

/**
 * The parameter that lifts the response cap, for each tool that has one. Other tools are returned
 * whole, so no result is cut without a way to get it (specs/interface.md).
 */
export const CAP_PARAMETERS = /** @type {Record<string, string>} */ ({ snapshot: "maxChars", read: "maxChars", get: "maxChars", network_requests: "limit", downloads: "limit" });

/** The result field that holds a tool's long text. */
const TEXT_FIELD = /** @type {Record<string, string>} */ ({ snapshot: "snapshot", read: "text", help: "text" });

/**
 * @param {string} tool @param {any} result @param {{unlimited?: boolean, responseCap?: number, maxImages?: number}} [options]
 * @returns {({type: "text", text: string} | {type: "image", data: string, mimeType: string})[]}
 */
export function toolContent(tool, result, options = {}) {
  const unlimited = Boolean(options.unlimited);
  const limit = options.responseCap ?? RESPONSE_CAP;
  const maxImages = options.maxImages ?? MAX_IMAGES;

  /** @type {({type: "text", text: string} | {type: "image", data: string, mimeType: string})[]} */
  let blocks;
  const field = TEXT_FIELD[tool];
  if (result.ok && field && typeof result[field] === "string") {
    const { [field]: text, ...rest } = result;
    blocks = [
      { type: "text", text: JSON.stringify(rest) },
      { type: "text", text },
    ];
  } else if (result.ok && tool === "evaluate" && typeof result.value === "string" && result.value.length > 1000) {
    const { value, ...rest } = result;
    blocks = [
      { type: "text", text: JSON.stringify(rest) },
      { type: "text", text: value },
    ];
  } else if (result.ok && tool === "network_requests" && result.request && typeof result.request.body === "string" && result.request.body.length > 1000) {
    const { body, ...reqRest } = result.request;
    blocks = [
      { type: "text", text: JSON.stringify({ ...result, request: reqRest }) },
      { type: "text", text: body },
    ];
  } else {
    blocks = [{ type: "text", text: JSON.stringify(result) }];
    if (result.ok && tool === "take_screenshot" && result.path) {
      try {
        blocks.push({ type: "image", data: fs.readFileSync(result.path).toString("base64"), mimeType: result.mimeType });
      } catch {
        // the path is in the text result
      }
    }
  }

  // Enforce image cap when a tool returns extra image blocks (e.g. future multi-image responses).
  let imageCount = 0;
  let droppedImages = 0;
  /** @type {({type: "text", text: string} | {type: "image", data: string, mimeType: string})[]} */
  const filtered = [];
  for (const b of blocks) {
    if (b.type === "image") {
      if (imageCount < maxImages) {
        imageCount++;
        filtered.push(b);
      } else {
        droppedImages++;
      }
    } else {
      filtered.push(b);
    }
  }
  if (droppedImages > 0) {
    filtered.push({ type: "text", text: `(${droppedImages} additional image(s) omitted; at most ${maxImages} per MCP response)` });
  }

  const parameter = CAP_PARAMETERS[tool];
  if (unlimited || !parameter) return filtered;

  // Enforce unified RESPONSE_CAP across text blocks, preserving metadata block first.
  const totalChars = filtered.reduce((sum, b) => sum + (b.type === "text" ? b.text.length : 0), 0);
  if (totalChars <= limit) return filtered;

  let remaining = limit;
  const capped = filtered.map((b, i) => {
    if (b.type !== "text") return b;
    // Keep the first (metadata) block intact when there is a second long-text block to trim.
    const hasLaterText = filtered.slice(i + 1).some((x) => x.type === "text");
    if (i === 0 && hasLaterText && b.text.length < remaining - 256) {
      remaining -= b.text.length;
      return b;
    }
    const text = cap(b.text, Math.max(200, remaining), `response capped at ${limit} chars; narrow the request or pass ${parameter}: 0`);
    remaining = Math.max(0, remaining - text.length);
    return { type: /** @type {const} */ ("text"), text };
  });
  return capped;
}
