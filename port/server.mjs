// junction-av-v1 stdio server (spec §5.1): one UTF-8 JSON request per stdin line, exactly one reply line on stdout, strictly
// in order. The logic is port/protocol.mjs; this file only does I/O. Usage: node port/server.mjs
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { nativeCoreHash, sourceFingerprint } from "../studio/lab/provenance.mjs";
import { handleMessage, initialState } from "./protocol.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const engine = { source_sha256: (await sourceFingerprint(ROOT)).sha256, native_core_sha256: await nativeCoreHash(),
  node: process.version };

// mkdir -p without { recursive: true }, which spins on some paths (/proc/nope/run). Each level is one mkdirSync; a missing or
// non-directory ancestor throws.
function makeDirectory(dir) {
  const missing = [];
  for (let path = resolve(dir); ; path = dirname(path)) {
    let info = null;
    try {
      info = statSync(path);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (info) {
      if (!info.isDirectory()) throw new Error(`${path} is not a directory`);
      break;
    }
    if (dirname(path) === path) break;
    missing.push(path);
  }
  for (const path of missing.reverse()) mkdirSync(path);
}
const io = {
  prepareRecord(dir) {
    makeDirectory(dir);
    const probe = join(dir, ".junction-record-probe");
    writeFileSync(probe, "");
    rmSync(probe);
  },
  writeFiles(files) {
    for (const { path, text } of files) {
      makeDirectory(dirname(path));
      writeFileSync(path, text);
    }
  },
};

let state = initialState({ engine, io });
let exiting = false;
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const finish = code => {
  exiting = true;
  lines.close();
  // Exit only once the reply has been flushed to the pipe.
  process.stdout.write("", () => process.exit(code));
};

lines.on("line", line => {
  if (exiting) return;
  const result = handleMessage(state, line);
  state = result.state;
  process.stdout.write(`${JSON.stringify(result.reply)}\n`);
  if (result.exit !== undefined) finish(result.exit);
});
lines.on("close", () => { if (!exiting) finish(0); });
