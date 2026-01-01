// Every control type and every event type, compiled from a scenario file and run on the real C++ core (skipped without
// JUNCTION_CORE_CLI). Each case checks that the core accepts the package and that the replay shows the behaviour the control or
// event is meant to produce (an event type seen in the replay), not just that something ran.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { compileScenario, writePackage } from "./compile.mjs";
import { runCore } from "./run-core.mjs";

const haveCore = Boolean(process.env.JUNCTION_CORE_CLI && existsSync(process.env.JUNCTION_CORE_CLI));
const base = () => JSON.parse(readFileSync(new URL("./fixtures/crossing.scenario.json", import.meta.url), "utf8"));
const closure = { id: "c1", kind: "closure", road: "rn", direction: "forward", lane_index: 0, from_s: 20, until_s: 40 };
const cases = {
  signal: { change: () => {}, expect: ["signal_pass"] },
  priority: { change: s => { s.junctions[0].control = { type: "priority", major_roads: ["rw", "re"] }; }, expect: ["junction_pass", "junction_stop"] },
  yield: { change: s => { s.junctions[0].control = { type: "yield", yield_roads: ["rs", "rn"] }; }, expect: ["junction_pass"] },
  stop: { change: s => { s.junctions[0].control = { type: "stop", stop_roads: ["rs", "rn"] }; }, expect: ["stop_sign_pass"] },
  all_way_stop: { change: s => { s.junctions[0].control = { type: "all_way_stop" }; }, expect: ["stop_sign_full_stop", "stop_sign_pass"] },
  none: { change: s => { s.junctions[0].control = { type: "none" }; }, expect: ["movement_enter"] },
  right_on_red: { change: s => { s.junctions[0].right_on_red = true; s.run.duration_s = 120; }, expect: ["right_turn_on_red_full_stop"] },
  ego: { change: s => { s.ego = { road: "rw", direction: "backward", lane_index: 0, s_m: 30, speed_mps: 8, destination: "e", script: [{ from_s: 5, until_s: 10, target_speed_mps: 3 }] }; }, expect: ["spawn"], agent: "ego" },
  breakdown: { change: s => { s.events = [{ id: "b1", kind: "breakdown", road: "re", direction: "forward", lane_index: 0, s_m: 60, from_s: 10, until_s: 50 }]; }, expect: ["vehicle_disabled", "vehicle_cleared"], agent: "b1" },
  closure: { change: s => { s.events = [closure]; }, expect: ["lane_closed", "lane_reopened"] },
  pedestrian: { change: s => { s.events = [{ id: "p1", kind: "pedestrian", road: "rw", s_m: 60, from_s: 15.5 }]; s.demand.entries = [s.demand.entries[0]]; }, expect: ["pedestrian_requested", "despawn"], agent: "p1" },
  weather: { change: s => { s.events = [{ id: "w1", kind: "weather", condition: "rain", rain_mm_h: 10, grip_scale: 0.8, visibility_m: 300 }]; }, expect: ["signal_pass"], weather: true },
};

for (const [name, spec] of Object.entries(cases)) {
  test(`core runs the ${name} case and the replay shows it`, { skip: !haveCore && "JUNCTION_CORE_CLI is not set" }, async () => {
    const scratch = mkdtempSync(join(tmpdir(), "ui2-matrix-"));
    try {
      const scenario = base();
      scenario.run.duration_s = 60;
      spec.change(scenario);
      const result = compileScenario(scenario);
      assert.ok(result.ok, JSON.stringify(result.report.issues.filter(row => row.level === "block")));
      writePackage(join(scratch, "package"), result.files);
      const run = await runCore({ packageDir: join(scratch, "package"), replayPath: join(scratch, "replay.jsonl") });
      assert.equal(run.ok, true, run.error);
      const frames = readFileSync(join(scratch, "replay.jsonl"), "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line)).filter(row => row.type === "frame");
      assert.equal(frames.length, scenario.run.duration_s * 10 + 1);
      const seen = new Set(frames.flatMap(frame => frame.events.map(event => event.type)));
      for (const type of spec.expect) assert.ok(seen.has(type), `${name}: no ${type} event; saw ${[...seen].join(", ")}`);
      if (spec.agent) assert.ok(frames.some(frame => frame.observation.agents.some(agent => agent.id === spec.agent)), `${spec.agent} appears`);
      if (spec.weather) assert.ok(frames.some(frame => frame.observation.weather?.ambient?.condition === "rain"), "the frames carry the weather");
    } finally { rmSync(scratch, { recursive: true, force: true }); }
  });
}
