// @ts-check
// Shared file-saving helpers for `pdf` and `downloads` `fetch` (specs/tools/pdf.md, downloads.md).
import fs from "node:fs";
import path from "node:path";
import { BctlError } from "../errors.js";

/** Maximum file size fetched in-page by `downloads({action: "fetch"})` (25 MB). */
export const DOWNLOAD_MAX_BYTES = 25 * 1024 * 1024;

/** @type {Record<string, string>} */
const MIME_EXTENSIONS = {
  "application/pdf": ".pdf",
  "application/json": ".json",
  "application/zip": ".zip",
  "text/csv": ".csv",
  "text/plain": ".txt",
  "text/html": ".html",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/gif": ".gif",
  "image/webp": ".webp",
  "image/svg+xml": ".svg",
};

const RESERVED_WINDOWS = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;

/**
 * Sanitizes a filename derived from a page title, header, or URL: strips directories, control
 * characters, illegal path chars, leading/trailing dots/spaces, and prefixes Windows device names.
 * @param {string} name @param {string} fallback
 */
export function safeFileName(name, fallback) {
  const base = String(name ?? "").split(/[/\\]/).pop() ?? "";
  let cleaned = "";
  for (const ch of base) {
    const code = ch.charCodeAt(0);
    cleaned += code <= 0x1f || '<>:"|?*'.includes(ch) ? "_" : ch;
  }
  cleaned = cleaned.replace(/^[.\s]+/, "").slice(0, 120).replace(/[.\s]+$/, "");
  if (!cleaned) return fallback;
  return RESERVED_WINDOWS.test(cleaned) ? `_${cleaned}` : cleaned;
}

/**
 * Extracts a filename from a `Content-Disposition` header (`filename*=UTF-8''...` preferred).
 * @param {string | null | undefined} header
 */
export function dispositionFileName(header) {
  if (!header) return null;
  const encoded = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header);
  if (encoded) {
    try {
      return decodeURIComponent(encoded[1].trim().replace(/^"|"$/g, ""));
    } catch {
      // fall through to plain filename
    }
  }
  const plain = /filename\s*=\s*("([^"]*)"|[^;]+)/i.exec(header);
  return plain ? (plain[2] ?? plain[1]).trim() : null;
}

/**
 * Appends an extension inferred from `mimeType` when `name` has none.
 * @param {string} name @param {string | undefined} mimeType
 */
export function withExtension(name, mimeType) {
  if (/\.[a-z0-9]{1,8}$/i.test(name)) return name;
  const clean = String(mimeType ?? "").split(";")[0].trim().toLowerCase();
  return name + (MIME_EXTENSIONS[clean] ?? "");
}

/**
 * Writes `data` to `explicitPath` (overwriting, creating parent dirs), or saves inside `outDir`
 * under `defaultName` without overwriting existing files (` (1)`, ` (2)`... via exclusive `wx`).
 * @param {string} outDir @param {string} defaultName @param {Buffer} data @param {string} [explicitPath]
 */
export function saveUniqueFile(outDir, defaultName, data, explicitPath) {
  if (explicitPath) {
    const resolved = path.resolve(explicitPath);
    fs.mkdirSync(path.dirname(resolved), { recursive: true });
    fs.writeFileSync(resolved, data);
    return resolved;
  }
  fs.mkdirSync(outDir, { recursive: true });
  const dot = defaultName.lastIndexOf(".");
  const [stem, ext] = dot > 0 ? [defaultName.slice(0, dot), defaultName.slice(dot)] : [defaultName, ""];
  for (let i = 0; i < 100; i++) {
    const candidate = path.join(outDir, i === 0 ? defaultName : `${stem} (${i})${ext}`);
    try {
      fs.writeFileSync(candidate, data, { flag: "wx" });
      return candidate;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
    }
  }
  throw new BctlError("INTERNAL_ERROR", `too many files named like ${defaultName} in ${outDir}`, {
    hint: "Pass an explicit path parameter to overwrite a specific file.",
  });
}

/** Counts `/Type /Page` objects in a generated PDF buffer. @param {Buffer} buffer */
export function countPdfPages(buffer) {
  const matches = buffer.toString("latin1").match(/\/Type\s*\/Page(?![a-zA-Z])/g);
  return matches ? matches.length : 0;
}
