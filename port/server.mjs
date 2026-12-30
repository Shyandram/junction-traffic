// junction-av-v1 stdio server (spec §5.1): one UTF-8 JSON request per stdin line, exactly one reply line on stdout, strictly
// in order. The logic is port/messages.mjs; this file only does I/O, and loads the scenarios of the suites (port/scenario-episode.mjs)
// when the first one is asked for: a drive at a real place needs none. Usage: node port/server.mjs
import { mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

import { nativeCoreHash, sourceFingerprint } from "../studio/lab/provenance.mjs";
import { handleMessage, initialState, placeEpisode } from "./messages.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
// The source hash is made from git's list of files: a downloaded archive has none, and then none is claimed.
const source_sha256 = await sourceFingerprint(ROOT).then(found => found.sha256, error => {
  process.stderr.write(`no source hash (not a git checkout?): ${error.message.split("\n")[0]}\n`);
  return null;
});
const engine = { source_sha256, native_core_sha256: await nativeCoreHash(),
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

let scenarioEpisode = null;
let state = initialState({ engine, io, createEpisode: options => (options.place === undefined ? scenarioEpisode : placeEpisode)(options) });
let exiting = false;
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
const finish = code => {
  exiting = true;
  lines.close();
  // Exit only once the reply has been flushed to the pipe.
  process.stdout.write("", () => process.exit(code));
};

// Whether a line resets to a scenario. What else is wrong with it is for handleMessage to say.
const asksForScenario = line => {
  try {
    const message = JSON.parse(line);
    return message?.type === "reset" && message.place === undefined;
  } catch {
    return false;
  }
};

async function answer(line) {
  if (exiting) return;
  if (!scenarioEpisode && asksForScenario(line)) {
    scenarioEpisode = await import("./scenario-episode.mjs").then(found => found.scenarioEpisode, error => () => { throw error; });
  }
  const result = handleMessage(state, line);
  state = result.state;
  process.stdout.write(`${JSON.stringify(result.reply)}\n`);
  if (result.exit !== undefined) finish(result.exit);
}
let answered = Promise.resolve(); // one line after another, also while the scenarios are being loaded
lines.on("line", line => { answered = answered.then(() => answer(line)); });
lines.on("close", () => { answered = answered.then(() => { if (!exiting) finish(0); }); });
