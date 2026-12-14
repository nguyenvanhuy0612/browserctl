// @ts-check
// Downloads API wrapper and event forwarding (DOM lane, no debugging bar; specs/tools/downloads.md).
import { emit } from "./connection.js";
import { guarded } from "./diag.js";

/** @param {chrome.downloads.DownloadItem} d */
function summarize(d) {
  return {
    id: d.id,
    url: d.url,
    ...(d.finalUrl ? { finalUrl: d.finalUrl } : {}),
    filename: d.filename,
    ...(d.mime ? { mime: d.mime } : {}),
    state: d.state,
    bytesReceived: d.bytesReceived,
    totalBytes: d.totalBytes,
    ...(d.startTime ? { startTime: d.startTime } : {}),
    ...(d.endTime ? { endTime: d.endTime } : {}),
    ...(d.error ? { error: d.error } : {}),
    exists: d.exists,
  };
}

/** @param {{id?: number, limit?: number}} [params] */
export async function list(params = {}) {
  /** @type {chrome.downloads.DownloadQuery} */
  const query = { orderBy: ["-startTime"] };
  if (params.id !== undefined) query.id = params.id;
  if (typeof params.limit === "number" && params.limit > 0) query.limit = params.limit;
  const items = await chrome.downloads.search(query);
  return { downloads: items.map(summarize) };
}

/** @param {{id: number}} params */
export async function cancel({ id }) {
  await chrome.downloads.cancel(id);
  return { canceled: true, id };
}

export function listen() {
  chrome.downloads.onCreated.addListener(
    guarded("downloads.onCreated", (item) => {
      emit("downloads.created", summarize(item));
    }),
  );
  chrome.downloads.onChanged.addListener(
    guarded("downloads.onChanged", (delta) => {
      emit("downloads.changed", {
        id: delta.id,
        ...(delta.state ? { state: delta.state.current } : {}),
        ...(delta.filename ? { filename: delta.filename.current } : {}),
        ...(delta.error ? { error: delta.error.current } : {}),
        ...(delta.endTime ? { endTime: delta.endTime.current } : {}),
        ...(delta.exists ? { exists: delta.exists.current } : {}),
      });
    }),
  );
}
