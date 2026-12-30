// The Node side of the speed measurement of real places (port/measure/av_speed.py runs it; usage there).
//   node av-speed.mjs --serve            the stdio server of port/server.mjs, each reply with a `timing` of its own
//   node av-speed.mjs --drive PLACE SECONDS   opens one place, says "ready", waits for a line, steps, prints when each step was done
//   node av-speed.mjs --package PLACE DIR     writes the package the core gets, to run the core alone
//   node av-speed.mjs --hash PLACE            what comes out: the hashes of the package, the frames, the actions and every reply
// PLACE is the `place` of a reset, as JSON.
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";

import { NativeEpisode } from "../native-backend.mjs";
import { buildPlace } from "../place.mjs";
import { handleMessage, initialState } from "../protocol.mjs";

// The most memory a process has held, in MB (Linux).
const peakMb = pid => {
  try {
    return Math.round(Number(/VmHWM:\s+(\d+)/.exec(readFileSync(`/proc/${pid}/status`, "utf8"))[1]) / 1024);
  } catch {
    return null;
  }
};

function timedServer() {
  let parts, timing, episode;
  const createEpisode = ({ place, ...options }) => {
    let from = performance.now();
    const mark = part => {
      const now = performance.now();
      parts[`${part}_ms`] = now - from;
      from = now;
    };
    timing = null;
    const build = buildPlace(place, { mark });
    episode = new NativeEpisode({ ...options, backend: "cpp", build });
    episode.timing = timing = {}; // core_ms: how long Node waited for the core, which in the warm-up works on meanwhile
    mark("episode");
    parts.start_from = from;
    return episode;
  };
  let state = initialState({ engine: {}, createEpisode });
  createInterface({ input: process.stdin, crlfDelay: Infinity }).on("line", line => {
    const from = performance.now();
    parts = {};
    if (timing) timing = Object.assign(timing, { core_ms: 0, parse_ms: 0, hash_ms: 0, observe_ms: 0 });
    const result = handleMessage(state, line);
    state = result.state;
    const handled = performance.now();
    const text = JSON.stringify(result.reply);
    const done = performance.now();
    if (timing) {
      const { started_at: startedAt, ...spent } = timing;
      if (parts.start_from !== undefined) { // a reset
        const { start_from: startFrom, ...opening } = parts;
        parts = { ...opening, core_start_ms: startedAt - startFrom, warmup_ms: handled - startedAt };
      }
      Object.assign(parts, spent, { reply_ms: done - handled, node_ms: done - from, bytes: text.length,
        vehicles: episode.latest?.observation.agents.filter(agent => agent.type !== "pedestrian").length ?? null,
        ...(episode.tick % 100 === 0 && { node_peak_mb: peakMb("self"), core_peak_mb: episode.pid ? peakMb(episode.pid) : null }) });
    }
    process.stdout.write(`${text.slice(0, -1)},"timing":${JSON.stringify(parts)}}\n`);
    if (result.exit !== undefined) process.stdout.write("", () => process.exit(result.exit));
  });
}

async function drive(place, seconds) {
  const opened = performance.now();
  const episode = new NativeEpisode({ backend: "cpp", build: buildPlace(place) });
  episode.reset();
  console.log(JSON.stringify({ ready: true, open_ms: performance.now() - opened }));
  await new Promise(go => createInterface({ input: process.stdin }).once("line", go));
  const from = Date.now(), done = [];
  while (!episode.ended && Date.now() - from < seconds * 1000) {
    JSON.stringify(episode.step(null));
    done.push(Date.now());
  }
  console.log(JSON.stringify({ done, node_peak_mb: peakMb("self") }));
  process.exit();
}

function hashes(place) {
  let state = initialState({ engine: {} });
  const replies = createHash("sha256");
  const ask = message => {
    const result = handleMessage(state, message);
    state = result.state;
    replies.update(JSON.stringify(result.reply));
    return result.reply;
  };
  ask({ type: "hello", protocol_version: "1.0" });
  const first = ask({ type: "reset", place });
  if (first.type === "error") return { place, error: first.message };
  let reply = first;
  // Ten seconds left to the core, ten with a speed cap, and so on.
  while (reply.type !== "error" && !reply.terminated && !reply.truncated && reply.tick < 600) {
    reply = ask({ type: "step", tick: reply.tick + 1, action: Math.floor(reply.tick / 100) % 2 ? { max_speed_mps: 5 } : null });
  }
  if (reply.type === "error") return { place, error: reply.message };
  const { frames_sha256: frames, actions_sha256: actions } = state.episode.record();
  return { place, steps: reply.tick, scenario: first.scenario_sha256, frames, actions, replies: replies.digest("hex") };
}

const [mode, json, last] = process.argv.slice(2);
if (mode === "--serve") timedServer();
else if (mode === "--drive") await drive(JSON.parse(json), Number(last));
else if (mode === "--package") {
  const { files, limits } = buildPlace(JSON.parse(json));
  for (const [name, text] of files) writeFileSync(join(last, name), text);
  console.log(JSON.stringify({ ticks: limits.durationTicks }));
} else if (mode === "--hash") {
  console.log(JSON.stringify(hashes(JSON.parse(json))));
  process.exit();
} else throw new Error("use --serve, --drive, --package or --hash");
