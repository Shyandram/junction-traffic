// v10 T4: the G21 capability gate on synthetic runs, default against off (design 11.3, 12.3): research/v09/g21-observer.mjs with alongHeading (hard gate) and the planar measure.
//
//   node research/v10/moto-g21.mjs [--only red,flow,long,<baseline package names>] [--modes default,off] [--minutes 40]
//
// Scenes: red (S1), flow (S2), long (the 40-minute run of moto-long-run.mjs); anything else is a baseline package name (research/v07/baseline-packages.mjs).
// One JSON line per run: observations, violations and the worst ratio of both gates, the first violation rows, and a few event counts. Exit 1 when an along-heading
// violation is found under the default. Synthetic packages only; nothing is written outside a temp directory. The braking capability per class is the
// profile.h table (native/core/world/profile.h corridor_profiles) clipped at 0.92 g, grip 1 (the packages have no weather).
import { spawnSync } from "node:child_process";
import { closeSync, createReadStream, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { baselinePackages } from "../v07/baseline-packages.mjs";
import { DRY_BRAKING_LIMIT_MPS2, createG21Observer } from "../v09/g21-observer.mjs";
import { flowStraight, redQueue, writeScene } from "./moto-scenes.mjs";

const { values } = parseArgs({ options: { only: { type: "string" }, modes: { type: "string" }, minutes: { type: "string" } } });
const cli = process.env.JUNCTION_CORE_CLI;
if (!cli) { console.error("JUNCTION_CORE_CLI must be set"); process.exit(2); }
const only = (values.only ?? "red,flow,long,signal,junction-s1,junction-s2,junction-s3,multilane-heavy30-s1,multilane-heavy30-s2,multilane-heavy30-s1-bare,multilane-heavy30-s2-bare").split(",");
const modes = (values.modes ?? "off,default").split(",");

// class braking from profile.h: {"name", length, width, has_height, height, acceleration, braking, ...}: braking is the fifth number of the row
const braking = {};
for (const line of readFileSync(new URL("../../native/core/world/profile.h", import.meta.url), "utf8").split("\n")) {
  const name = line.trim().match(/^\{"(\w+)",/)?.[1];
  if (name) braking[name] = line.match(/-?\d+(\.\d+)?/g).map(Number)[4];
}
const capability = type => {
  if (!Number.isFinite(braking[type])) throw new Error(`no braking value for ${type}`);
  return Math.min(braking[type], DRY_BRAKING_LIMIT_MPS2);
};
const monitoring = { signal_group_id: "none", upstream: { id: "u", line_m: [[1e6, -1, 0], [1e6, 1, 0]], direction_xy: [1, 0] }, stop: { id: "s", line_m: [[1e6 + 12, -1, 0], [1e6 + 12, 1, 0]], direction_xy: [1, 0] } };

async function play(dir, label, mode) {
  const manifestPath = join(dir, "manifest.json");
  if (mode === "off") {
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    manifest.closed_loop = { ...manifest.closed_loop, motorcycle_lateral: "off" };
    writeFileSync(manifestPath, `${JSON.stringify(manifest)}\n`);
  }
  const file = join(dir, "out.jsonl");
  const fd = openSync(file, "w");
  const actions = join(dir, "actions.jsonl");
  const run = spawnSync(cli, [dir, ...(readFileSafe(actions) ? ["--actions", actions] : [])], { stdio: ["ignore", fd, "pipe"], encoding: "utf8" });
  closeSync(fd);
  if (run.status !== 0) throw new Error(`${label}: core exit ${run.status}: ${String(run.stderr).slice(0, 300)}`);
  const stepNs = JSON.parse(readFileSync(manifestPath, "utf8")).step_ns ?? 100_000_000;
  const observer = createG21Observer({ monitoring, stepNs, capability, alongHeading: true });
  const counts = {};
  let steps = 0;
  // the along-heading gate again, row by row, to classify each violation: a contact event that names the vehicle within 5 ticks (crash-physics impulse, not braking), or none
  const previous = new Map();
  const contactTicks = new Map();  // agent id -> ticks of contact-like events
  const violations = [];
  for await (const line of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
    if (!line) continue;
    const row = JSON.parse(line);
    if (row.type !== "frame") continue;
    const events = (row.events ?? []).map(event => ({ ...event, tick: event.tick ?? row.observation.tick }));
    for (const event of events) counts[event.type] = (counts[event.type] ?? 0) + 1;
    for (const event of events) if (/^(contact|tolerated_touch|collision)/.test(event.type)) for (const id of [event.agent_id, event.other_id, ...(event.agent_ids ?? [])].filter(Boolean)) (contactTicks.get(id) ?? contactTicks.set(id, []).get(id)).push(event.tick);
    const tick = row.observation.tick;
    const now = new Map();
    for (const agent of row.observation.agents) {
      if (agent.type === "pedestrian" || !Array.isArray(agent.velocity_mps)) continue;
      const along = agent.velocity_mps[0] * Math.cos(agent.yaw_rad ?? 0) + agent.velocity_mps[1] * Math.sin(agent.yaw_rad ?? 0);
      now.set(agent.id, { tick, along });
      const was = previous.get(agent.id);
      if (was && was.tick === tick - 1 && (was.along - along) / (stepNs / 1e9) > capability(agent.type) + 1e-9) violations.push({ id: agent.id, type: agent.type, tick });
    }
    previous.clear();
    for (const [id, state] of now) previous.set(id, state);
    observer.observe({ tick: row.observation.tick, agents: row.observation.agents.map(agent => ({ ...agent, valid: agent.valid ?? true })), signals: {} }, events);
    steps += 1;
  }
  const result = observer.result();
  const near = window => ({ id, tick }) => (contactTicks.get(id) ?? []).some(at => tick >= at - window && tick <= at + window);
  const byCause = { within_5_ticks_of_contact: violations.filter(near(5)).length, within_30_ticks_of_contact: violations.filter(near(30)).length, total: violations.length };
  const noContact = violations.filter(v => !near(30)(v));
  const keep = Object.fromEntries(Object.entries(counts).filter(([type]) => /filter|seam|contact|overrun|touch/.test(type)));
  return { run: label, mode, frames: steps, planar: { observations: result.gate.decel_observations, violations: result.gate.violations, max_ratio: +(result.gate.max_ratio?.ratio ?? 0).toFixed(4),
    first: result.gate.violation_rows.slice(0, 2) },
  along_heading: { observations: result.gate_along_heading.decel_observations, violations: result.gate_along_heading.violations, max_ratio: +(result.gate_along_heading.max_ratio?.ratio ?? 0).toFixed(4),
    first: result.gate_along_heading.violation_rows.slice(0, 3), by_cause: byCause, agents: [...new Set(violations.map(v => v.id))].length,
    types: Object.fromEntries([...new Set(violations.map(v => v.type))].map(type => [type, violations.filter(v => v.type === type).length])),
    no_contact_first: noContact.slice(0, 5) }, events: keep, _keys: violations.map(v => `${v.id}@${v.tick}`), _violations: violations, _near: near };
}
function readFileSafe(path) { try { readFileSync(path); return true; } catch { return false; } }

const root = mkdtempSync(join(tmpdir(), "v10-g21-"));
let failed = false;
const offKeys = new Map();
try {
  const named = only.filter(name => !["red", "flow", "long"].includes(name));
  const packages = new Map((named.length ? await baselinePackages({ root: join(root, "pkg"), only: named }) : []).map(entry => [entry.name, entry.dir]));
  for (const name of only) {
    for (const mode of modes) {
      // each run gets a fresh directory: the manifest is rewritten for the off mode
      const dir = join(root, `${name}-${mode}`);
      if (packages.has(name)) {
        const copy = spawnSync("cp", ["-r", packages.get(name), dir]);
        if (copy.status !== 0) throw new Error(`cp failed for ${name}`);
      } else {
        const scene = name === "red" ? redQueue() : name === "flow" ? flowStraight() : flowStraight({ seconds: Number(values.minutes ?? 40) * 60, perLaneVph: 700, motoShare: 0.4, slowEvery: 5, seed: 11 });
        spawnSync("mkdir", [dir]);
        writeScene(scene, dir, {});
      }
      const row = await play(dir, name, mode);
      const { _keys, _violations, _near, ...printed } = row;
      if (mode === "off") offKeys.set(name, new Set(_keys)); else {
        const fresh = row._violations.filter(v => !(offKeys.get(name) ?? new Set()).has(`${v.id}@${v.tick}`));
        printed.along_heading.new_vs_off = { total: fresh.length, within_5_ticks_of_contact: fresh.filter(row._near(5)).length, within_30_ticks_of_contact: fresh.filter(row._near(30)).length,
          neither: fresh.filter(v => !row._near(30)(v)).slice(0, 6) };
      }
      console.log(JSON.stringify(printed));
      if (mode === "default" && row.along_heading.violations > 0) failed = true;
      rmSync(dir, { recursive: true, force: true });
    }
  }
} finally { rmSync(root, { recursive: true, force: true }); }
process.exit(failed ? 1 : 0);
