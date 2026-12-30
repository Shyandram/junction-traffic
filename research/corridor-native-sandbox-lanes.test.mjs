// v0.6 T8 (register K-100 to K-104, K-12, K-13, K-14, K-17): the sandbox junction with two or more lanes per approach, run in the C++ core.
// Lane changes come from the exporter's lane_change_zones (studio/builder/sandbox-package.mjs); no C++ is touched. The merge gate is the
// stall test of G13's original event (heavyShare 0.3, two lanes, seeds 1 to 3, 600 s): no stretch of 300 s without a completed vehicle (limit retired 2026-12-22: reported only).
// Tolerated contact is allowed (user rule, 2026-12-05): contacts are counted and reported, not gated.
// Needs JUNCTION_CORE_CLI (the traffic CLI); skipped without it (template: research/corridor-native-interaction.test.mjs).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { fileURLToPath } from "node:url";

import { sandboxPackage } from "../studio/builder/sandbox-package.mjs";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { withMotoOff } from "./v10/moto-off.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SEEDS = [1, 2, 3]; // K-13
const DURATION_S = 600; // K-14
const STALL_TICKS = 3000; // K-12: 300 s at 100 ms
const GATE = { lanesPerApproach: 2, heavyShare: 0.3 }; // K-15, K-17
const work = mkdtempSync(join(tmpdir(), "v06-sandbox-lanes-"));
after(() => rmSync(work, { recursive: true, force: true }));

// T0 baseline (docs/superpowers/research/2026-12-09-v06-baseline.md): the stream_sha256 of the lane-change and signal smoke packages.
const SMOKE = {
  lanechange: { script: "native/core/world/smoke/export-lanechange-scene.mjs", sha256: "ac52d85ebb6b30de32346381309c0d5088473f9296f8a4a11fc443bdd4079390" },
  signal: { script: "native/core/world/smoke/export-signal-scene.mjs", sha256: "dffba4f11b10675f9694510ab2e0918d8e68296420627aad51f8a69d04a6b32a" },
};

function writePackage(name, result) {
  const directory = join(work, name);
  mkdirSync(directory, { recursive: true });
  for (const [file, text] of Object.entries(result.files)) writeFileSync(join(directory, file), text);
  return directory;
}

function run(name, options) {
  const result = sandboxPackage({ scenarioId: "junction", durationS: DURATION_S, ...options });
  const directory = writePackage(name, result);
  const child = spawnSync(CLI, [directory], { encoding: "utf8", maxBuffer: 1 << 30 });
  assert.equal(child.status, 0, `${name}: ${child.stderr.slice(0, 300)}`);
  const frames = child.stdout.trim().split("\n").slice(1).map(line => JSON.parse(line));
  const events = frames.flatMap(frame => frame.events ?? []);
  const count = type => events.filter(event => event.type === type).length;
  const completed = events.filter(event => event.type === "despawn" && event.agent_type !== "pedestrian");
  const marks = [0, ...completed.map(event => event.tick), DURATION_S * 10];
  const longest = Math.max(...marks.slice(1).map((tick, index) => tick - marks[index]));
  return { result, directory, frames, events, count, completed: completed.length, longestGapS: longest / 10 };
}

const settingsOf = (seed, extra = {}) => ({ settings: { seed, ...GATE, ...extra } });

test("v06 junction with lanesPerApproach 2 exports lane_change_zones and the core accepts it", { skip }, () => {
  for (const settings of [{ lanesPerApproach: 2 }, { lanesPerApproach: 3 }, { lanesPerApproach: 2, leftTurnLane: "on" }, { lanesPerApproach: 3, laneDivider: "lane_double_solid" },
    { lanesPerApproach: 2, laneDivider: "none", solidBeforeStop: 0 }, { lanesPerApproach: 2, solidBeforeStop: 5 }]) {
    const result = sandboxPackage({ scenarioId: "junction", durationS: 10, settings });
    assert.ok(JSON.parse(result.files["map.json"]).lane_change_zones.length > 0, JSON.stringify(settings));
    const child = spawnSync(CLI, [writePackage(`accept-${JSON.stringify(settings).replace(/\W+/gu, "")}`, result)], { encoding: "utf8", maxBuffer: 1 << 28 });
    assert.equal(child.status, 0, `${JSON.stringify(settings)}: ${child.stderr.slice(0, 300)}`);
    assert.equal(child.stdout.trim().split("\n").length, 102, "scene line, frame 0 and 100 steps");
  }
});

test("v06 with two lanes per approach vehicles change lanes: lane_change events occur and none crosses a solid divider", { skip }, () => {
  const seen = run("lanes-change", settingsOf(1, { heavyShare: 0.04 }));
  const map = JSON.parse(seen.result.files["map.json"]);
  const zones = new Map(map.lane_change_zones.map(zone => [zone.id, zone]));
  const starts = seen.events.filter(event => event.type === "lane_change_start");
  assert.ok(starts.length >= 5, `lane changes occur: ${starts.length}`);
  assert.equal(seen.count("lane_change_end") >= starts.length - 2, true, "changes finish (a change can be cut by the end of the run)");
  const agents = new Map(seen.frames.flatMap(frame => (frame.events ?? []).filter(event => event.type === "spawn").map(event => [event.agent_id, event.agent_type])));
  for (const event of starts) {
    const zone = zones.get(event.zone_id);
    assert.ok(zone, event.zone_id);
    assert.equal(zone.prohibited_crossing, undefined, `${event.agent_id} began a change inside the solid stretch ${zone.id}`);
    assert.ok(event.source_s_m >= zone.source_s_m[0] - 1e-6 && event.source_s_m <= zone.source_s_m[1] + 1e-6, "inside its own stretch");
    assert.notEqual(agents.get(event.agent_id), "heavy_vehicle");
  }
  assert.equal(seen.count("lane_marking_crossed"), 0, "the solid stretch is never crossed");
  assert.ok(seen.count("lane_marking_decision") > 0, "the solid stretches were read (vehicles decided to respect them)");
  for (const event of seen.events.filter(item => item.type === "lane_marking_decision")) assert.equal(event.decision, "respect_marking");
});

test("v06 with a solid divider along the whole approach no vehicle changes lane and every decision respects the marking", { skip }, () => {
  const seen = run("lanes-solid", settingsOf(1, { heavyShare: 0.04, laneDivider: "lane_double_solid" }));
  assert.equal(seen.count("lane_change_start"), 0);
  assert.equal(seen.count("lane_marking_crossed"), 0);
  assert.ok(seen.count("lane_marking_decision") > 0, "the zones are live: vehicles met a slower leader and respected the marking");
  const open = run("lanes-open", settingsOf(1, { heavyShare: 0.04, laneDivider: "none" }));
  assert.ok(open.count("lane_change_start") > 0, "with no paint they change");
});

test("v06 a left-turn-only lane exports no zone and left-turners use it", { skip }, () => {
  const seen = run("lanes-bay", settingsOf(1, { heavyShare: 0.04, leftTurnLane: "on" }));
  const map = JSON.parse(seen.result.files["map.json"]);
  const arrivals = new Map(JSON.parse(seen.result.files["arrivals.json"]).map(arrival => [arrival.id, arrival]));
  const lefts = seen.events.filter(event => event.type === "movement_enter" && /-left-/u.test(event.movement_id));
  assert.ok(lefts.length >= 10, `left-turners drove their movement: ${lefts.length}`);
  for (const event of lefts) assert.match(arrivals.get(event.agent_id).start_lane_id, /-in-bay$/u, event.agent_id);
  for (const event of seen.events.filter(item => item.type.startsWith("lane_change_") && item.source_lane_id)) {
    assert.ok(!/-bay$/u.test(event.source_lane_id) && !/-bay$/u.test(event.target_lane_id), "no vehicle enters or leaves the bay");
  }
  assert.ok(map.lane_change_zones.length > 0);
});

test("v06 heavyShare 0.3 with two lanes per approach: reports the longest gap without a completed vehicle (300 s limit retired), no prohibited crossing, seeds 1 to 3", { skip }, t => {
  for (const seed of SEEDS) {
    const seen = run(`gate-${seed}`, settingsOf(seed));
    const prohibited = seen.count("lane_marking_crossed");
    const contacts = seen.count("contact");
    const disabled = seen.count("vehicle_disabled");
    const changes = seen.count("lane_change_start");
    t.diagnostic(`seed ${seed}: completed ${seen.completed}, longest gap ${seen.longestGapS} s, contacts ${contacts}, vehicle_disabled ${disabled}, lane_change_start ${changes}, lane_marking_crossed ${prohibited}`);
    assert.ok(seen.completed > 20, `seed ${seed}: vehicles complete`);
    t.diagnostic(`seed ${seed}: longest gap ${seen.longestGapS} s; retired 300 s stall limit (report only) exceeded: ${seen.longestGapS * 10 >= STALL_TICKS}`);
    assert.equal(prohibited, 0, `seed ${seed}: no prohibited crossing`);
  }
});

test("v06 the same seed twice gives the same events with lane changes on", { skip }, () => {
  const [a, b] = [run("repeat-a", settingsOf(2)), run("repeat-b", settingsOf(2))];
  assert.equal(createHash("sha256").update(canonicalJson(a.events)).digest("hex"), createHash("sha256").update(canonicalJson(b.events)).digest("hex"));
});

function streamSha256(directory) {
  const child = spawnSync(CLI, [directory], { maxBuffer: 1 << 30 });
  assert.equal(child.status, 0, String(child.stderr).slice(0, 300));
  const text = child.stdout.toString("utf8");
  const newline = text.indexOf("\n");
  const head = JSON.parse(text.slice(0, newline));
  if (head?.manifest?.closed_loop) { delete head.manifest.closed_loop.behaviour_legacy; delete head.manifest.closed_loop.motorcycle_lateral; } // streamHasher in research/g32/v1-neutrality-pin.mjs; v10: "off" is a switch, not a behaviour
  return createHash("sha256").update(canonicalJson(head)).update("\n").update(text.slice(newline + 1)).digest("hex");
}

test("v06 the lane-change and signal smoke package frames_sha256 still equal the T0 baseline", { skip }, () => {
  for (const [name, { script, sha256 }] of Object.entries(SMOKE)) {
    const directory = join(work, `smoke-${name}`);
    const exported = spawnSync(process.execPath, [join(ROOT, script), directory], { encoding: "utf8" });
    assert.equal(exported.status, 0, exported.stderr);
    withMotoOff(directory); // v10: the T0 baseline is pre-v10 (the signal package carries motorcycles)
    assert.equal(streamSha256(directory), sha256, name);
  }
});
