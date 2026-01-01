import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { compareDriverResponse, createDriverResponseScenario as scenarioFor } from "./corridor-driver-response-demo.mjs";
import { CorridorWorld } from "./corridor-world.mjs";

function run(scenario, limit = 300) {
  const world = new CorridorWorld();
  world.reset(scenario);
  return Array.from({ length: limit }, () => world.step());
}

const indexedEvents = (frames, type) => frames.flatMap(frame => frame.events.filter(event => event.type === type));
const firstVisible = frames => frames.find(({ observation }) =>
  observation.driver_visibility.some(row => row.targets.some(target => target.status === "visible")))?.observation.tick;

test("a visible intrusion drives a bounded closed-loop response and propagates to a following driver", () => {
  const scenario = scenarioFor();
  const frames = run(scenario);
  const visible = firstVisible(frames);
  assert(Number.isInteger(visible));
  const notices = indexedEvents(frames, "driver_hazard_noticed");
  assert.deepEqual(notices.map(row => [row.agent_id, row.target_id, row.decision_tick]), [["ground-car", "runner", visible]]);
  const [started] = indexedEvents(frames, "driver_hazard_response_started");
  assert.equal(started.decision_tick, visible + 4);
  assert.equal(started.tick, visible + 5);
  const capped = frames.filter(frame => frame.applied_actions["ground-car"]?.driver_response_speed_cap_mps === 4);
  assert.equal(capped[0].observation.tick, started.tick);
  assert.equal(capped.length, 19);
  assert(capped[0].applied_actions["ground-car"].acceleration_mps2 < 0);
  assert.equal(indexedEvents(frames, "driver_hazard_response_ended")[0].decision_tick, started.decision_tick + 19);

  delete scenario.driver_response;
  const baseline = run(scenario);
  assert(frames.some((frame, index) => frame.applied_actions["follower-car"]?.speed_mps <
    baseline[index].applied_actions["follower-car"]?.speed_mps - 1e-6));
});

// G27 1b (rulings 1b-AI, 1b-AL, R22): the car waits at the crosswalk line only where it can stop there. In "off" it brakes at capability, crosses the line (the 1.8 overrun event) and the
// runner, who keeps walking, has crossed before the car arrives, so the car never has wait_reason pedestrian_crossing. The original is pinned "pre-g27"; the twin asserts that the crossing
// protection itself (a brake from the runner's conflict entry, before any cue response) stays active under an attention gap.
function attentionGap(behaviour) {
  const alert = run(scenarioFor());
  const visible = firstVisible(alert);
  const scenario = scenarioFor({ attentionGaps: [{ tick: visible, until_tick: visible + 7 }] });
  scenario.manifest.closed_loop.behaviour_legacy = behaviour;
  const distracted = run(scenario);
  assert.equal(firstVisible(distracted), visible);
  const [notice] = indexedEvents(distracted, "driver_hazard_noticed");
  assert.equal(notice.decision_tick, visible + 9);
  const [response] = indexedEvents(distracted, "driver_hazard_response_started");
  assert.equal(response.decision_tick, visible + 13);
  return { distracted, response };
}

test("an attention gap blocks observed cues until a fresh sample, while geometric crossing protection stays active", () => {
  const { distracted } = attentionGap("pre-g27");
  assert(distracted.some(frame => frame.observation.agents.some(agent => agent.id === "ground-car" && agent.wait_reason === "pedestrian_crossing")));
});

test("an attention gap blocks observed cues until a fresh sample, while geometric crossing protection stays active (g27-1b)", () => {
  const { distracted, response } = attentionGap("off");
  const entry = indexedEvents(distracted, "pedestrian_conflict_entry")[0].tick;
  const brake = distracted.find(frame => frame.applied_actions["ground-car"]?.acceleration_mps2 < -1e-8).observation.tick;
  assert.equal(brake, entry, "the car brakes from the runner's conflict entry");
  assert(brake < response.tick, "before the cue response starts");
  assert.equal(indexedEvents(distracted, "pedestrian_crossing_overrun").filter(row => row.agent_id === "ground-car").length, 1, "the 1.8 line event: the car cannot stop at the line");
  assert(!distracted.some(frame => frame.observation.agents.some(agent => agent.id === "ground-car" && agent.wait_reason === "pedestrian_crossing")), "the runner has crossed before the car arrives");
  assert.equal(indexedEvents(distracted, "vehicle_contact").length, 0);
});

test("configuration binds simulated drivers to the visibility observer and rejects overlapping attention windows", () => {
  const scenario = scenarioFor({ attentionGaps: [{ tick: 5, until_tick: 11 }, { tick: 10, until_tick: 12 }] });
  assert.throws(() => new CorridorWorld().reset(scenario), /attention gap/i);
  scenario.driver_response.profiles[0].attention_gaps = [];
  scenario.driver_response.profiles[0].agent_id = "follower-car";
  assert.throws(() => new CorridorWorld().reset(scenario), /visibility observer/i);
});

test("a measured loss of sight cancels a pending cue before its delay elapses", () => {
  const scenario = scenarioFor();
  scenario.weather = { volumes: [{ id: "local-fog", min_m: [-50, -10, 0], max_m: [10, 10, 3],
    optical_extinction_per_m: 12, tick: 204, until_tick: 225 }] };
  const frames = run(scenario);
  assert.equal(indexedEvents(frames, "driver_hazard_noticed")[0].decision_tick, 201);
  assert.equal(frames[203].observation.driver_visibility[0].targets[0].status, "attenuated");
  assert.equal(frames[205].applied_actions["ground-car"].driver_response_speed_cap_mps, undefined);
  assert(indexedEvents(frames, "driver_hazard_response_started").every(row => row.decision_tick >= 229));
});

test("the paired synthetic conditions and the exported replay preserve event timing", async t => {
  const { cases } = compareDriverResponse();
  assert.equal(cases.baseline.first_response_tick, null);
  assert(cases.occluded.first_visible_tick > cases.attentive.first_visible_tick);
  assert(cases.distracted.first_response_tick > cases.attentive.first_response_tick);
  assert(cases.delayed.first_response_tick > cases.attentive.first_response_tick);
  for (const result of Object.values(cases)) {
    assert.equal(result.completed_vehicles, cases.baseline.completed_vehicles);
    assert.equal(result.overlapping_frames, 0);
  }
  const root = await mkdtemp(join(process.cwd(), ".junction-driver-response-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const generated = spawnSync(process.execPath, ["research/corridor-driver-response-demo.mjs", "--condition", "distracted",
    "--export", join(root, "case")], { encoding: "utf8" });
  assert.equal(generated.status, 0, generated.stderr);
  const { manifest } = JSON.parse(generated.stdout);
  const replay = () => spawnSync(process.execPath, ["research/corridor-cli.mjs", manifest], { maxBuffer: 8 * 1024 * 1024 });
  const first = replay(), second = replay();
  assert.equal(first.status, 0, first.stderr?.toString());
  assert.equal(second.status, 0, second.stderr?.toString());
  assert.deepEqual(first.stdout, second.stdout);
  const frames = first.stdout.toString().trim().split("\n").map(line => JSON.parse(line));
  assert.equal(frames.find(frame => frame.applied_actions?.["ground-car"]?.driver_response_speed_cap_mps === 4).observation.tick,
    cases.distracted.first_response_tick);
});
