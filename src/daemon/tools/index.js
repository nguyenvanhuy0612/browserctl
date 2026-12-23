// @ts-check
// Every tool, in the order agents see them (specs/interface.md).
import { click, drag, file_upload, fill_form, handle_dialog, hover, press_key, scroll, type } from "./act-tools.js";
import { downloads, storage } from "./chrome-tools.js";
import { batch, help } from "./meta-tools.js";
import { evaluate, network_requests, pdf, run, take_screenshot } from "./other-tools.js";
import { get, read, snapshot, wait_for } from "./read-tools.js";
import { navigate, status, tabs } from "./session-tools.js";

export const tools = [
  status,
  tabs,
  navigate,
  snapshot,
  read,
  get,
  click,
  hover,
  type,
  fill_form,
  press_key,
  scroll,
  drag,
  wait_for,
  take_screenshot,
  pdf,
  file_upload,
  handle_dialog,
  evaluate,
  run,
  network_requests,
  storage,
  downloads,
  batch,
  help,
];
