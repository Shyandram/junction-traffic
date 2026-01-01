import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";

import { validateBoundaryArrivals } from "../../research/corridor-boundary.mjs";
import { CorridorWorld } from "../../research/corridor-world.mjs";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { createDemand } from "../demand.mjs";
import { createRng, deriveSeed } from "../seeds.mjs";
import { V0_SELECTION } from "./conversion-probe.mjs";
import { buildFromTemplate, buildScenario, listScenarios, splitsSha256, SUITE_VERSION, TEMPLATES } from "./index.mjs";
import { runBuild } from "./run.mjs";

const IDS = listScenarios().map(row => row.id);
const SPLITS_URL = new URL("./splits.json", import.meta.url);
const builds = new Map();
function build(id, seed) {
  const key = `${id}#${seed}`;
  if (!builds.has(key)) builds.set(key, buildScenario(id, seed));
  return builds.get(key);
}
// Background demand arrivals carry their entrance id prefix `bg:` (port/suite/template.mjs); the ego and scripted actors do not.
const demandArrivals = schedule => [...schedule.values()].flatMap(input => input.arrivals ?? []).filter(row => row.id.startsWith("bg:"));

// Steps the template to its full duration with the scheduled boundary input and an empty traffic policy.
function runToEnd({ scenario, schedule, limits }, onFrame = () => {}) {
  const world = new CorridorWorld();
  world.reset(structuredClone(scenario));
  let exitTick = null, spawnTick = null;
  for (let tick = 1; tick <= limits.durationTicks; tick++) {
    const { frame } = world.stepWithTrafficPolicy(schedule.get(tick) ?? { target_tick: tick }, () => []);
    if (spawnTick === null && frame.events.some(event => event.type === "spawn" && event.agent_id === "ego")) spawnTick = tick;
    if (exitTick === null && frame.boundary.exited.some(row => row.id === "ego")) exitTick = tick;
    onFrame(frame, tick);
  }
  return { spawnTick, exitTick };
}

test("ten templates", () => {
  assert.equal(SUITE_VERSION, "0.1.0");
  const rows = listScenarios();
  assert.equal(rows.length, 10);
  assert.deepEqual(rows.map(row => row.id), V0_SELECTION.map(row => row.id));
  for (const row of rows) {
    assert.match(row.id, /^[a-z0-9-]+\/[a-z0-9-]+$/);
    assert.equal(row.family, V0_SELECTION.find(v => v.id === row.id).family);
    assert.equal(typeof row.title, "string");
    assert.ok(row.sources.length >= 1 && row.sources.every(path => /^research\//.test(path)), row.id);
  }
  assert.throws(() => buildScenario("no-such/template", 1), /Unknown/);
});

test("builds are deterministic", () => {
  for (const id of IDS) {
    const again = buildScenario(id, 1);
    const once = build(id, 1);
    assert.equal(again.scenarioSha256, once.scenarioSha256, id);
    assert.equal(once.scenarioSha256,
      createHash("sha256").update(canonicalJson({ scenario: once.scenario, schedule: [...once.schedule] })).digest("hex"), id);
    // Different seeds give different builds. A template without demand or signal offset varies only by the ego entry tick,
    // so two seeds may legitimately collide; over five seeds every template must vary.
    const hashes = new Set([1, 2, 3, 4, 5].map(seed => build(id, seed).scenarioSha256));
    assert.ok(hashes.size > 1, `${id}: seeds 1-5 give one scenario`);
    if (TEMPLATES.get(id).entrances.length) assert.notEqual(build(id, 2).scenarioSha256, once.scenarioSha256, id);
    assert.deepEqual(once.limits, { durationTicks: once.scenario.manifest.duration_ticks, egoBlockedS: 180, entryCapTicks: 600 });
  }
});

test("ego entry tick is derived from the seed", () => {
  for (const id of IDS) {
    const [first, last] = TEMPLATES.get(id).egoEntryWindowTicks;
    assert.ok(Number.isSafeInteger(first) && first >= 1 && last >= first, id);
    const ticks = new Set();
    for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
      const { ego, schedule } = build(id, seed);
      const expected = first + Math.floor(createRng(deriveSeed(seed, "ego_entry"))() * (last - first + 1));
      assert.equal(ego.entryTick, expected, `${id} seed ${seed}`);
      assert.ok(ego.entryTick >= first && ego.entryTick <= last, id);
      ticks.add(ego.entryTick);
      assert.equal(ego.id, "ego");
      // The full ego arrival is in the schedule at entryTick, exactly once (freeway/exit-queued's source row `ego` is not).
      const rows = [...schedule].flatMap(([tick, input]) => (input.arrivals ?? []).filter(row => row.id === "ego").map(row => [tick, row]));
      assert.equal(rows.length, 1, id);
      assert.equal(rows[0][0], ego.entryTick, id);
      assert.deepEqual(ego.route, { start_lane_id: rows[0][1].start_lane_id, end_lane_id: rows[0][1].end_lane_id }, id);
    }
    if (last > first) assert.ok(ticks.size > 1, `${id}: the entry tick never moves`);
  }
});

test("dev and test seeds are disjoint", () => {
  const text = readFileSync(SPLITS_URL, "utf8");
  const splits = JSON.parse(text);
  assert.deepEqual(splits, { dev: { seeds: [1, 1000] }, test: { seeds: [1000001, 1000020] } });
  const [devFirst, devLast] = splits.dev.seeds;
  const [testFirst, testLast] = splits.test.seeds;
  assert.ok(devLast < testFirst || testLast < devFirst, "inclusive ranges do not overlap");
  assert.equal(testLast - testFirst + 1, 20, "spec: test has 20 seeds");
  assert.equal(splitsSha256(), createHash("sha256").update(text).digest("hex"));
});

test("every rate and share has a source or is marked assumed", async () => {
  for (const id of IDS) {
    const template = TEMPLATES.get(id);
    const module = await import(template.modulePath);
    const { provenance } = module;
    assert.equal(provenance, template.provenance, `${id}: the module exports its provenance map`);
    for (const [key, entry] of Object.entries(provenance)) {
      const kinds = ["source", "assumed"].filter(kind => typeof entry[kind] === "string" && entry[kind].trim());
      assert.equal(kinds.length, 1, `${id} ${key}: exactly one of source or assumed`);
      assert.ok(Object.hasOwn(entry, "value"), `${id} ${key}: records its value`);
    }
    const { sourceDemand } = template.converted;
    for (const entrance of template.entrances) {
      const at = name => provenance[`entrances.${entrance.id}.${name}`];
      for (const name of ["rate_veh_per_h", "class_shares", "desired_mps", "end_lane_ids", "exclude_variants"]) {
        assert.ok(at(name), `${id}: ${entrance.id}.${name} has provenance`);
        assert.deepEqual(at(name).value, entrance[name] ?? null, `${id}: ${entrance.id}.${name} provenance matches the value used`);
      }
      const rate = at("rate_veh_per_h");
      if (!rate.rows.length) assert.ok(rate.assumed || /^field: /.test(rate.source), `${id}: ${entrance.id} is field data or assumed`);
      if (rate.source && rate.rows.length) {
        // A sourced rate is the listed source rows over the source duration (Task 1's lead).
        const rows = rate.rows.map(rowId => sourceDemand.rows.find(row => row.id === rowId));
        assert.ok(rows.every(Boolean), `${id}: ${entrance.id} cites existing source rows`);
        assert.ok(Math.abs(entrance.rate_veh_per_h - rows.length * 3600 / sourceDemand.duration_s) < 1e-9, `${id}: ${entrance.id} rate`);
        for (const row of rows) {
          assert.equal(row.start_lane_id, entrance.start_lane_id);
          assert.deepEqual([row.end_lane_id], entrance.end_lane_ids);
          assert.deepEqual({ [row.type]: 1 }, entrance.class_shares);
          assert.equal(row.desired_mps, entrance.desired_mps);
        }
      }
      if (entrance.class_shares.car > 0) {
        for (const variant of ["car.police", "car.ambulance"]) assert.ok(entrance.exclude_variants.includes(variant), `${id}: ruling P8`);
      }
    }
    const one = build(id, 1);
    for (const [name, value] of [["duration_ticks", one.limits.durationTicks], ["ego_entry_window_ticks", template.egoEntryWindowTicks],
      ["signal_cycle_ticks", template.signalCycleTicks], ["driver_profiles", template.hasDriverProfiles]]) {
      assert.ok(provenance[name], `${id}: ${name} has provenance`);
      assert.deepEqual(provenance[name].value, value, `${id}: ${name} provenance matches`);
    }
    // Coverage: every stripped source row stands behind exactly one entrance, or is excluded with a reason.
    const covered = [...template.entrances.flatMap(e => provenance[`entrances.${e.id}.rate_veh_per_h`].rows),
      ...provenance.excluded_rows.value, ...(provenance.restored_actors?.value ?? [])];
    assert.deepEqual([...covered].sort(), sourceDemand.rows.map(row => row.id).sort(), `${id}: every source row is used once`);
  }
});

test("sub-seeds reach the scenario", () => {
  // Demand: the schedule's background arrivals are createDemand at deriveSeed(seed, "demand"), with `variant` dropped.
  for (const id of IDS) {
    const template = TEMPLATES.get(id);
    const { schedule, subSeeds, limits } = build(id, 3);
    assert.equal(subSeeds.demand, deriveSeed(3, "demand"));
    assert.equal(subSeeds.ego_entry, deriveSeed(3, "ego_entry"));
    const demand = createDemand({ entrances: template.entrances, seed: deriveSeed(3, "demand"),
      stepNs: template.converted.scenario.manifest.step_ns, durationTicks: limits.durationTicks });
    const overrides = template.entryOverrides;
    assert.deepEqual(demandArrivals(schedule), [...demand.values()].flat().map(({ variant, ...row }) =>
      ({ ...row, ...overrides[row.id.replace(/-\d+$/, "")] })), id);
  }
  // Signal offset: a template with a fixed-cycle plan shifts it by floor(rng() * cycle), and two seeds differ.
  const cyclic = IDS.filter(id => TEMPLATES.get(id).signalCycleTicks !== null);
  assert.ok(cyclic.length >= 1, "at least one v0 template has a fixed-cycle plan");
  for (const id of cyclic) {
    const cycle = TEMPLATES.get(id).signalCycleTicks;
    const offsets = [1, 2, 3, 4].map(seed => build(id, seed).signalOffsetTicks);
    for (const [index, seed] of [1, 2, 3, 4].entries()) {
      assert.equal(offsets[index], Math.floor(createRng(deriveSeed(seed, "signal_offset"))() * cycle), id);
      assert.equal(build(id, seed).subSeeds.signal_offset, deriveSeed(seed, "signal_offset"));
    }
    assert.ok(new Set(offsets).size > 1, `${id}: offsets differ across seeds`);
    const [a, b] = [1, 2].map(seed => build(id, seed));
    if (a.signalOffsetTicks !== b.signalOffsetTicks) assert.notDeepEqual(a.scenario.signalIntervals, b.scenario.signalIntervals, id);
  }
  for (const id of IDS.filter(id => TEMPLATES.get(id).signalCycleTicks === null)) {
    const { scenario, signalOffsetTicks, subSeeds } = build(id, 1);
    assert.equal(signalOffsetTicks, null, id);
    assert.equal(subSeeds.signal_offset, null, id);
    assert.deepEqual(scenario.signalIntervals, TEMPLATES.get(id).converted.scenario.signalIntervals, `${id}: plan unchanged`);
  }
  // Driver profiles: no v0 template has them (each module records driver_profiles: false), so the seam is checked on a
  // test-only template. Its configuration is research/corridor-driver-profiles-integration.test.mjs:18.
  for (const id of IDS) assert.equal(build(id, 1).subSeeds.driver_profiles, null, id);
  const base = TEMPLATES.get(IDS[0]);
  const withProfiles = { ...base, converted: structuredClone(base.converted), hasDriverProfiles: true };
  withProfiles.converted.scenario.manifest.closed_loop.driver_profiles = { seed: 12, vehicle_types: { car: {
    standstill_gap_m: [2.1, 2.1], following_headway_s: [1.9, 1.9], comfortable_braking_mps2: [2, 2] } } };
  const [p1, p2] = [1, 2].map(seed => buildFromTemplate(withProfiles, seed));
  assert.equal(p1.scenario.manifest.closed_loop.driver_profiles.seed, deriveSeed(1, "driver_profiles"));
  assert.equal(p1.subSeeds.driver_profiles, deriveSeed(1, "driver_profiles"));
  assert.notEqual(p1.scenario.manifest.closed_loop.driver_profiles.seed, p2.scenario.manifest.closed_loop.driver_profiles.seed);
});

test("offset signal plans are fixed-cycle and keep their phase lengths", () => {
  for (const id of IDS.filter(id => TEMPLATES.get(id).signalCycleTicks !== null)) {
    const cycle = TEMPLATES.get(id).signalCycleTicks;
    const original = TEMPLATES.get(id).converted.scenario.signalIntervals;
    const end = Math.max(...original.map(row => row.until_tick));
    const { durationTicks } = build(id, 1).limits;
    const stateAt = (rows, group, tick) => rows.find(row => row.signal_group_id === group && row.tick <= tick && tick < row.until_tick)?.state;
    const groups = [...new Set(original.map(row => row.signal_group_id))];
    for (const group of groups) {
      // Up to the last simulated tick: weather-experiment's last cycle runs one tick long to cover until_tick = duration + 1.
      for (let tick = 0; tick + cycle < durationTicks; tick++) {
        assert.equal(stateAt(original, group, tick + cycle), stateAt(original, group, tick), `${id} ${group}: periodic at ${tick}`);
      }
    }
    const { scenario, signalOffsetTicks: offset } = build(id, 1);
    for (const group of groups) {
      for (let tick = 0; tick < end; tick++) {
        assert.equal(stateAt(scenario.signalIntervals, group, tick), stateAt(original, group, (tick + offset) % cycle), `${id} ${group} ${tick}`);
      }
    }
  }
});

test("scheduled boundary input is core-valid", () => {
  for (const id of IDS) {
    for (const seed of [1, 2]) {
      const { schedule, limits } = build(id, seed);
      for (const [tick, input] of schedule) {
        assert.ok(Number.isSafeInteger(tick) && tick >= 1 && tick <= limits.durationTicks, id);
        assert.equal(input.target_tick, tick, id);
        if (input.arrivals) validateBoundaryArrivals(input.arrivals);
      }
      const ids = [...schedule.values()].flatMap(input => input.arrivals ?? []).map(row => row.id);
      assert.equal(new Set(ids).size, ids.length, `${id}: arrival ids are unique`);
    }
  }
});

// One run per template and seed, shared by the tests below.
const runs = new Map();
function run(id, seed) {
  const key = `${id}#${seed}`;
  if (!runs.has(key)) runs.set(key, runBuild(build(id, seed)));
  return runs.get(key);
}

test("every template runs to its full duration and the ego exits or the reason is recorded (seed 1, empty policy)", () => {
  for (const id of IDS) {
    const built = build(id, 1);
    const result = run(id, 1);
    assert.ok(["exited", "scenario_ended", "not_spawned"].includes(result.outcome), id);
    if (result.outcome === "exited") assert.equal(result.reason, null, id);
    else assert.match(result.reason, /\S/, `${id}: a non-exit records why`);
    if (result.spawnTick !== null) assert.ok(result.spawnTick <= built.ego.entryTick + built.limits.entryCapTicks, id);
  }
});

test("every v0 template varies across seeds", () => {
  // Seeds 1-20: the ego's trip time (exit tick minus entry tick) takes at least two values on every template.
  for (const id of IDS) {
    const trips = [];
    for (let seed = 1; seed <= 20; seed++) {
      const result = run(id, seed);
      if (result.outcome !== "exited") assert.match(result.reason, /\S/, `${id} seed ${seed}`);
      trips.push(result.tripTicks);
    }
    const distinct = new Set(trips.filter(value => value !== null));
    assert.ok(distinct.size >= 2, `${id}: trip ticks over seeds 1-20 are ${[...new Set(trips)].join(", ")}`);
  }
});

test("narrow-road/meeting: one oncoming car per seed, inside the meeting window", () => {
  const template = TEMPLATES.get("narrow-road/meeting");
  const [low, high] = template.meeting.offsetTicks;
  for (let seed = 1; seed <= 20; seed++) {
    const { schedule, ego, meetingTick, subSeeds } = build("narrow-road/meeting", seed);
    assert.equal(subSeeds.meeting, deriveSeed(seed, "meeting"));
    const rows = [...schedule].flatMap(([tick, input]) => (input.arrivals ?? []).filter(row => row.id === "oncoming").map(() => tick));
    assert.deepEqual(rows, [meetingTick]);
    assert.ok(meetingTick >= 1 && meetingTick - ego.entryTick >= low && meetingTick - ego.entryTick <= high, `seed ${seed}`);
  }
});

test("arterial-filtering/straight-street: a motorcycle filters past the ego at seed 1", () => {
  const built = build("arterial-filtering/straight-street", 1);
  const types = new Map([...built.schedule.values()].flatMap(input => input.arrivals ?? []).map(row => [row.id, row.type]));
  const passes = [];
  runToEnd(built, frame => {
    for (const event of frame.events) if (event.type === "filter_pass" && event.passed_agent_id === "ego") passes.push(event.agent_id);
  });
  assert.ok(passes.some(agent => types.get(agent) === "motorcycle"), `no motorcycle passed the ego: ${passes.join(", ")}`);
});

test("a non-exit is an outcome with its reason (pedestrian/early-red, dev seed 106)", () => {
  // Found by the dev-seed sweep: the ego enters at tick 203 and is caught by the town signal's final red (340 to the end of
  // the run, research/corridor-red-pedestrian-demo.mjs:37-38), so it waits at the stop line until the run ends.
  const result = runBuild(buildScenario("pedestrian/early-red", 106));
  assert.equal(result.outcome, "scenario_ended");
  assert.equal(result.tripTicks, null);
  assert.match(result.reason, /stopped for the last \d+ ticks; last wait reason: signal$/);
});

test("runBuild hands onFrame the core frame unchanged", () => {
  // The ego speed runBuild reports is kept in its own state; the frame passed to onFrame carries no injected key.
  const built = build("arterial-filtering/mixed-queued", 1);
  const seen = [];
  runBuild(built, { onFrame: frame => { const ego = frame.observation.agents.find(agent => agent.id === "ego"); if (ego) seen.push(ego); } });
  assert.ok(seen.length > 0);
  for (const ego of seen) assert.ok(!Object.hasOwn(ego, "speed"), "onFrame frame has an injected speed key");
  const reference = [];
  runToEnd(built, frame => { const ego = frame.observation.agents.find(agent => agent.id === "ego"); if (ego) reference.push(ego); });
  assert.deepEqual(seen, reference);
});

test("runBuild's non-exit reason names the last ego state without a recorded pose", async () => {
  // The tracker never dereferences a missing last ego row (the reason still builds).
  const { createEgoTracker } = await import("./run.mjs");
  const built = build("arterial-filtering/mixed-queued", 1);
  const tracker = createEgoTracker(built);
  tracker.observe({ events: [{ type: "spawn", agent_id: "ego" }], boundary: { exited: [] }, observation: { agents: [] } }, 1);
  const summary = tracker.summary(10);
  assert.equal(summary.outcome, "scenario_ended");
  assert.match(summary.reason, /the run ended at tick 10/);
});
