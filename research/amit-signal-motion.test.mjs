import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { START_RULE_FUNCTIONS, confirmedOnsetStep, createAmitSignalMotionAudit, findLeader, queuedAtGreen } from "./amit-signal-motion.mjs";

const step = 100_000_000;
const line = (id, x) => ({ id, line_m: [[x, -2, 0], [x, 2, 0]], direction_xy: [1, 0] });
const monitoring = { upstream: line("upstream", -12), stop: line("stop", 0) };
const intervals = [{ tick: 0, until_tick: 10, state: "red" }, { tick: 10, until_tick: 40, state: "green" }];
const actor = x => ({ id: "car", valid: true, x, position_m: [x, 0, 0], velocity_mps: [0, 0, 0] });
const crossing = { line_id: "stop", signal_state: "green", agent_id: "car", type: "car", time_ns: 15 * step };

function run(positions, passages = [crossing], options = {}) {
  const audit = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0], ...options });
  positions.forEach((position, index) => {
    const tick = 9 + index;
    audit.observe({ tick, agents: position === null ? [] : [actor(position)] });
  });
  return audit.result(passages).cycles[0];
}

test("splits stationary front setback, start of sustained movement, and stop-line passage", () => {
  const row = run([-0.2, -0.205, -0.2, -0.16, -0.09, -0.03, 0.03]);
  assert.equal(row.status, "paired");
  assert.equal(row.initial_front_to_stop_m, 0.2);
  assert.equal(row.sustained_motion_offset_s, 0.1);
  assert.equal(row.motion_to_passage_s, 0.4);
});

test("retains missing tracks and tied first vehicles without inferring a start time", () => {
  assert.equal(run([-0.2, null, -0.04, 0.1, 0.3]).status, "track_gap_before_motion");
  const tie = { ...crossing, agent_id: "second" };
  assert.equal(run([-0.2, -0.16, -0.09, -0.03], [crossing, tie]).status, "tied_first_passage");
  assert.equal(run([0.7, 0.73, 0.82, 0.9]).status, "outside_approach_at_pregreen");
});

test("uses the raw AMIT frame tick to enforce cohort eligibility", () => {
  const positions = [-0.2, -0.2, -0.1, 0, 0.1];
  const audit = minimum => run(positions, [crossing], { include: (_, timeNs) => timeNs >= minimum });
  assert.equal(audit(9 * step).status, "paired");
  assert.equal(audit(10 * step).status, "outside_upstream_cohort_at_pregreen");
});

test("paired first vehicles report the speed at onset and at detection", () => {
  const row = run([-0.2, -0.17, -0.14, -0.11]); assert.equal(row.status, "paired");
  assert.ok(Number.isFinite(row.onset_speed_mps) && Number.isFinite(row.detection_speed_mps));
});

test("onset speed is the speed at the onset tick and detection speed the speed at the third advancing interval", () => {
  const audit = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0] });
  // Ticks 9..13: stopped at pregreen, a non-advancing frame, then three advancing intervals; speeds differ per tick.
  const frames = [[-0.2, 0], [-0.2, 0.05], [-0.17, 0.3], [-0.14, 0.4], [-0.11, 0.6]];
  frames.forEach(([x, speed], index) => audit.observe({ tick: 9 + index, agents: [{ ...actor(x), velocity_mps: [speed, 0, 0] }] }));
  const row = audit.result([crossing]).cycles[0];
  assert.equal(row.status, "paired");
  assert.equal(row.sustained_motion_offset_s, 0); // onset = tick 10, the start of the first advancing interval
  assert.equal(row.onset_speed_mps, 0.05);
  assert.equal(row.detection_speed_mps, 0.6);
});

test("a missing velocity gives null speeds, never NaN, and unpaired rows carry no speeds", () => {
  const audit = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0] });
  [-0.2, -0.17, -0.14, -0.11].forEach((x, index) => {
    const agent = actor(x);
    audit.observe({ tick: 9 + index, agents: [index === 0 ? agent : { ...agent, velocity_mps: undefined }] });
  });
  const row = audit.result([crossing]).cycles[0];
  assert.equal(row.status, "paired");
  assert.equal(row.onset_speed_mps, 0);
  assert.equal(row.detection_speed_mps, null);
  const gap = run([-0.2, null, -0.04, 0.1, 0.3]);
  assert.equal("onset_speed_mps" in gap, false);
  assert.equal("detection_speed_mps" in gap, false);
});

// ---------------------------------------------------------------------------------------------------------------------
// G15 Task 15 (fix round 1): start rows of every queued vehicle out to the site's insertion offset L, a confirmed-onset
// trigger (net advance above the site's standing-jitter amplitude) and leaders by longitudinal precedence and lateral
// body overlap.

const J = 0.1; // the test sites' standing-jitter amplitude
const FOOTPRINT = { car: [4, 1.8], motorcycle: [2, 0.8], other: [10, 2.5], pedestrian: [0.5, 0.5] };
/** A start rule with the shared functions (research/amit-signal-motion.mjs START_RULE_FUNCTIONS; parity/amit-run.mjs startOptions). */
const rule = patch => ({ jitter_m: J, window_m: 30, channelOf: () => 0, ...START_RULE_FUNCTIONS, ...patch });
/** Feeds `agents` unchanged for the second before tick 9 (ticks −1..8), so a standing vehicle passes the queued test. */
const settle = (audit, agents) => { for (let tick = -1; tick < 9; tick++) audit.observe({ tick, agents }); };

/**
 * A scene of stopped vehicles at pregreen (tick 9; green from tick 10). Each vehicle's front sits at (x0, y) and, from its
 * `move` tick on, advances 0.03 m per tick at 0.3 m/s, so its advancing run starts at `move` and its net advance first
 * exceeds J = 0.1 m four intervals later (0.12 m). `back` makes the front step back 0.03 m at that tick and stop there
 * (a run that falls back). `creep` (m per tick) moves the front towards x0 over the second before pregreen, so it reaches
 * x0 at tick 9. Every frame from tick −1 is observed, so a vehicle that does not creep passes the queued test. Cars are
 * 4 m by 1.8 m, motorcycles 2 m by 0.8 m, `other` 10 m by 2.5 m; the centre is half a length behind the front.
 */
function scene(vehicles, { ticks = 30, start = {}, monitor = monitoring } = {}) {
  const audit = createAmitSignalMotionAudit(monitor, intervals, step, { front: agent => [agent.x, agent.y],
    ...(start && { start: rule(start) }) });
  for (let tick = -1; tick < 9 + ticks; tick++) {
    const agents = vehicles.map(({ id, type = "car", x0, y = 0, move = Infinity, back = Infinity, speeds = {}, creep = 0 }) => {
      const moved = Math.max(0, Math.min(tick, back) - move);
      const x = x0 + 0.03 * moved - (tick >= back ? 0.03 : 0) - creep * Math.max(0, 9 - tick);
      const speed = speeds[tick] ?? (tick > move && tick < back ? 0.3 : 0);
      const [length_m, width_m] = FOOTPRINT[type];
      return { id, type, valid: true, x, y, length_m, width_m, position_m: [x - length_m / 2, y, 0], velocity_mps: [speed, 0, 0] };
    });
    audit.observe({ tick, agents });
  }
  const first = vehicles.toSorted((a, b) => b.x0 - a.x0)[0];
  return audit.result([{ ...crossing, agent_id: first.id, time_ns: 25 * step }]);
}
const startsOf = (vehicles, options) => scene(vehicles, options).starts;
const threeQueued = [{ id: "a", x0: -0.5, move: 10 }, { id: "b", x0: -6, move: 15 }, { id: "c", x0: -11.5, move: 20 }];

test("existing first-vehicle cycles are unchanged by start rows, whatever the start window holds", () => {
  const deep = [...threeQueued, { id: "deep", x0: -20, move: 24 }];
  assert.deepEqual(scene(deep).cycles, scene(deep, { start: null }).cycles);
  assert.equal("starts" in scene(deep, { start: null }), false);
  // The first vehicle's row is the one the audit gave before start rows existed.
  assert.deepEqual(scene(deep).cycles[0], { green_start_ns: 10 * step, pregreen_frame_observed: true, first_vehicle_id: "a", type: "car",
    passage_offset_s: 1.5, initial_front_to_stop_m: 0.5, status: "paired", sustained_motion_offset_s: 0, motion_to_passage_s: 1.5,
    onset_speed_mps: 0, detection_speed_mps: 0.3 });
});

test("a confirmed onset is the start of an advancing run whose net advance exceeds the jitter amplitude", () => {
  const [row] = startsOf([{ id: "a", x0: -0.5, move: 10 }]);
  // Onset at the run's first frame (tick 10); 0.09 m after three intervals is not above 0.1 m, 0.12 m after four is.
  assert.deepEqual([row.onset_s, row.detection_s, row.status], [0, 0.4, "paired"]);
  // A larger amplitude delays the detection, never the onset.
  const [wide] = startsOf([{ id: "a", x0: -0.5, move: 10 }], { start: { jitter_m: 0.2 } });
  assert.deepEqual([wide.onset_s, wide.detection_s], [0, 0.7]);
  assert.deepEqual(scene([{ id: "a", x0: -0.5, move: 10 }]).start_rule, { jitter_m: J, window_m: 30, standing_window_s: 1 });
  // The shared trigger step on its own: run start kept, confirmed when the cumulative net advance exceeds J.
  const state = { tick: 0, distance: -1, run: 0, runTick: null, runDistance: null, onset: null, detection: null, lost: false };
  [-0.97, -0.94, -0.91, -0.88].forEach((d, i) => confirmedOnsetStep(state, d, i + 1, 0.1));
  assert.deepEqual([state.onset, state.detection], [0, 4]);
});

test("the net advance must exceed the amplitude, and the run needs three advancing intervals", () => {
  // Binary-exact steps of 0.125 m: three intervals net 0.375 m, which does not exceed J = 0.375 m; the fourth does.
  const audit = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0],
    start: rule({ jitter_m: 0.375 }) });
  settle(audit, [{ ...actor(-2), type: "car", length_m: 4, width_m: 1.8 }]);
  [-2, -2, -1.875, -1.75, -1.625, -1.5].forEach((x, index) => audit.observe({ tick: 9 + index,
    agents: [{ ...actor(x), type: "car", length_m: 4, width_m: 1.8 }] }));
  assert.deepEqual([audit.result([]).starts[0].onset_s, audit.result([]).starts[0].detection_s], [0, 0.4]);
  // One interval of 0.5 m exceeds any amplitude below it but is not three advancing intervals.
  const jump = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0], start: rule() });
  settle(jump, [{ ...actor(-2), type: "car", length_m: 4, width_m: 1.8 }]);
  [-2, -1.5, -1.5, -1.5].forEach((x, index) => jump.observe({ tick: 9 + index, agents: [{ ...actor(x), type: "car", length_m: 4, width_m: 1.8 }] }));
  assert.equal(jump.result([]).starts[0].status, "no_sustained_motion");
});

test("a run that falls back before its net advance exceeds the amplitude is no onset; the first-vehicle rule still sees one", () => {
  // Three intervals of 0.03 m (0.09 m net), then a step back: the unconfirmed 3-interval rule fires, the confirmed one does not.
  const result = scene([{ id: "a", x0: -0.5, move: 10, back: 14 }]);
  assert.equal(result.cycles[0].sustained_motion_offset_s, 0);
  assert.deepEqual([result.starts[0].onset_s, result.starts[0].detection_s, result.starts[0].status], [null, null, "no_sustained_motion"]);
});

test("A03-02 amit:394:496 steps three pixels at green and falls back: no confirmed onset (review C3)", () => {
  // The exact frames of AMIT-SI A03-02 ticks 632 to 670 (642 is pregreen) (green from tick 643): front (y down flipped), centre,
  // velocity. The front advances 0.027 m on each of ticks 644, 645 and 646 (0.082 m net) and then falls back.
  const frames = [
    [632, 27.445, -36.08, 26.4825, -36.1075, 0.38984091371967095, 0.011138311820561964], [633, 27.445, -36.108, 26.5375, -36.108, 0.27, 0],
    [634, 27.472, -36.108, 26.537, -36.108, 0, 0], [635, 27.5, -36.108, 26.5375, -36.108, 0, 0], [636, 27.472, -36.108, 26.537, -36.108, 0.39, 0],
    [637, 27.445, -36.052, 26.4825, -36.052, 0, 0], [638, 27.445, -36.08, 26.5375, -36.1075, 0.26987611836925296, 0.008178064193007619],
    [639, 27.445, -36.08, 26.4825, -36.1075, 0.2698898633443876, 0.007711138952696745],
    [640, 27.445, -36.08, 26.4825, -36.1075, 0.2698898633443876, 0.007711138952696745], [641, 27.472, -36.108, 26.537, -36.108, 0.27, 0],
    [642, 27.445, -36.052, 26.4825, -36.052, 0.27, 0], [643, 27.418, -36.08, 26.483, -36.1075, 0.26988329370537534, 0.007937743932510994],
    [644, 27.445, -36.052, 26.4825, -36.107, 0.2695602602944737, 0.015403443445398412],
    [645, 27.472, -36.08, 26.537, -36.1075, 0.3898314242410977, 0.011465630124738103], [646, 27.5, -36.052, 26.5375, -36.052, 0, 0],
    [647, 27.472, -36.08, 26.537, -36.1075, 0.3898314242410977, 0.011465630124738103], [648, 27.472, -36.08, 26.482, -36.1075, 0, 0],
    [649, 27.472, -36.08, 26.537, -36.1075, 0.5497622649553942, 0.016169478381040915],
    [650, 27.528, -36.08, 26.593, -36.1075, 0.5497622649553942, 0.016169478381040946],
    [651, 27.528, -36.135, 26.538, -36.2175, 0.26906735472611754, 0.022422279560509673], [652, 27.472, -36.108, 26.537, -36.108, 0.27, 0],
    [653, 27.528, -36.108, 26.538, -36.163, 0.38939953775011077, 0.021633307652785212],
    [654, 27.472, -36.08, 26.482, -36.1625, 0.26906735472611754, 0.022422279560509673],
    [655, 27.528, -36.135, 26.538, -36.2175, 0.26906735472611754, 0.022422279560509673],
    [656, 27.555, -36.135, 26.5375, -36.1625, 0.3898576382504128, 0.010536692925686778],
    [657, 27.528, -36.108, 26.593, -36.163, 0.26953408075724883, 0.015854945926897953],
    [658, 27.472, -36.108, 26.482, -36.163, 0.38939953775011077, 0.021633307652785212],
    [659, 27.445, -36.08, 26.5375, -36.1075, 0.26987611836925296, 0.008178064193007619],
    [660, 27.39, -36.08, 26.4825, -36.1075, 0.38982105986669874, 0.011812759389899893],
    [661, 27.472, -36.108, 26.482, -36.163, 0.2695842953654613, 0.014976905298082072],
    [662, 27.472, -36.108, 26.482, -36.163, 0.38939953775011077, 0.021633307652785212],
    [663, 27.472, -36.08, 26.537, -36.1075, 0.26988329370537534, 0.007937743932510994],
    [664, 27.472, -36.108, 26.537, -36.163, 0.26953408075724883, 0.015854945926897925], [665, 27.528, -36.135, 26.538, -36.1625, 0, 0],
    [666, 27.528, -36.108, 26.538, -36.163, 0.38939953775011077, 0.021633307652785212],
    [667, 27.5, -36.08, 26.5925, -36.1075, 0.26987611836925296, 0.008178064193007619],
    [668, 27.445, -36.08, 26.5375, -36.1075, 0.38982105986669874, 0.011812759389899893],
    [669, 27.445, -36.135, 26.5375, -36.1625, 0.38982105986669874, 0.011812759389899893],
    [670, 27.418, -36.08, 26.483, -36.1625, 0.6076392085154824, 0.05361522428077756],
  ];
  const direction_xy = [0.999596497609645, -0.028404963765709404];
  const stop = { id: "stopline:A", line_m: [[31.53, -34.27, 0], [31.53, -38.9, 0]], direction_xy };
  const upstream = { id: "upstream", line_m: [[19.53, -34.27, 0], [19.53, -38.9, 0]], direction_xy };
  const stepNs = 100_100_100;
  const site = JSON.parse(readFileSync(new URL("./fixtures/g15/standing-jitter.json", import.meta.url), "utf8")).sites.A03;
  const audit = createAmitSignalMotionAudit({ upstream, stop }, [{ tick: 0, until_tick: 643, state: "red" },
    { tick: 643, until_tick: 1000, state: "green" }], stepNs, { front: agent => agent.front,
    start: rule({ jitter_m: site.jitter_m, window_m: 16.5 }) });
  for (const [tick, fx, fy, cx, cy, vx, vy] of frames) audit.observe({ tick, agents: [{ id: "amit:394:496", type: "motorcycle", valid: true,
    front: [fx, fy], position_m: [cx, cy, 0], velocity_mps: [vx, vy, 0], length_m: 1.896, width_m: 0.844 }] });
  const result = audit.result([{ line_id: "stop", signal_state: "green", agent_id: "amit:394:496", type: "motorcycle", time_ns: 700 * stepNs }]);
  assert.ok(site.jitter_m > 0.082, "the measured A03 amplitude exceeds the 3-pixel run");
  // The unconfirmed 3-interval rule (first-vehicle cycles, unchanged) dates sustained motion to green; the start row does not.
  assert.equal(result.cycles[0].sustained_motion_offset_s, 0);
  assert.deepEqual([result.starts[0].onset_s, result.starts[0].status], [null, "no_sustained_motion"]);
});

test("a follower's leader is the nearest candidate ahead with longitudinal precedence and lateral body overlap", () => {
  // Single file: each car's rear (front − 4 m) is ahead of the next car's front.
  assert.deepEqual(startsOf(threeQueued).map(r => [r.agent_id, r.position, r.leader_id]), [["a", 1, null], ["b", 2, "a"], ["c", 3, "b"]]);
  // Side-by-side motorcycles 1 m apart (widths 0.8 m) are both heads; one directly behind follows its own.
  const pair = startsOf([{ id: "m1", type: "motorcycle", x0: -0.5, y: -0.5 }, { id: "m2", type: "motorcycle", x0: -0.5, y: 0.5 },
    { id: "m3", type: "motorcycle", x0: -3, y: -0.5 }]);
  assert.deepEqual(pair.map(r => [r.agent_id, r.position, r.leader_id]), [["m1", 1, null], ["m2", 1, null], ["m3", 2, "m1"]]);
  // Lateral overlap is strict: |Δlat| = (0.8 + 0.8) / 2 is no overlap, 0.05 m less is.
  const offset = y => startsOf([{ id: "m1", type: "motorcycle", x0: -0.5 }, { id: "m2", type: "motorcycle", x0: -3, y }])[1].leader_id;
  assert.deepEqual([offset(0.8), offset(0.75)], [null, "m1"]);
  // A car beside a motorcycle overlaps it at |Δlat| < (1.8 + 0.8) / 2 = 1.3 m.
  assert.equal(startsOf([{ id: "m", type: "motorcycle", x0: -0.5 }, { id: "c", x0: -3, y: 1.25 }])[1].leader_id, "m");
});

test("longitudinal precedence: the leader's rear may touch the follower's front but not be behind it", () => {
  const behind = x0 => startsOf([{ id: "a", x0: -0.5 }, { id: "f", x0, y: 1.5 }]).find(r => r.agent_id === "f");
  // a's rear is at −4.5 m: a follower front at −4.5 m follows it, one at −3 m (beside a, overlapping it) does not.
  assert.deepEqual([behind(-4.5).leader_id, behind(-4.5).position], ["a", 2]);
  assert.deepEqual([behind(-3).leader_id, behind(-3).position], [null, 1]);
});

test("the leader is the nearest qualifying candidate, and the position is the depth of the leader chain", () => {
  const s = startsOf([{ id: "a", x0: -0.5 }, { id: "b", x0: -6, y: 0.9 }, { id: "f", x0: -12, y: 0.45 }, { id: "side", type: "motorcycle", x0: -1, y: 1.6 }]);
  // f overlaps a and b laterally; b's rear (−10 m) is nearer to f's front than a's (−4.5 m). side overlaps no one ahead.
  assert.deepEqual(s.map(r => [r.agent_id, r.position, r.position_group, r.leader_id]),
    [["a", 1, "1", null], ["side", 1, "1", null], ["b", 2, "2-4", "a"], ["f", 3, "2-4", "b"]]);
  const file = Array.from({ length: 6 }, (_, i) => ({ id: `m${i}`, x0: -0.5 - 5 * i }));
  assert.deepEqual(startsOf(file).map(r => [r.position, r.position_group]), [[1, "1"], [2, "2-4"], [3, "2-4"], [4, "2-4"], [5, "5+"], [6, "5+"]]);
});

test("leaders are within one channel", () => {
  const channelOf = record => (record.line_fraction < 0.5 ? 0 : 1);
  const s = startsOf([{ id: "a", x0: -0.5, y: -0.2 }, { id: "f", x0: -6, y: 0.2 }], { start: { channelOf } });
  assert.deepEqual(s.map(r => [r.agent_id, r.channel, r.position, r.leader_id]), [["a", 0, 1, null], ["f", 1, 1, null]]);
});

test("a follower's response counts from its leader's confirmed-onset detection tick", () => {
  // Detections are four intervals after each move: a at tick 14 (0.4 s), b at tick 19 (0.9 s).
  assert.deepEqual(startsOf(threeQueued).map(r => [r.onset_s, r.detection_s, r.leader_trigger_s, r.status]),
    [[0, 0.4, null, "paired"], [0.5, 0.9, 0.4, "paired"], [1, 1.4, 0.9, "paired"]]);
  // An onset at the leader's detection tick is paired (zero delay); one tick earlier is a pre-leader start.
  const follower = move => startsOf([{ id: "a", x0: -0.5, move: 10 }, { id: "b", x0: -6, move }])[1].status;
  assert.deepEqual([follower(14), follower(13)], ["paired", "pre_leader_start"]);
  // A leader with no confirmed onset (still, or a run that falls back) gives its follower no trigger.
  assert.equal(startsOf([{ id: "a", x0: -0.5 }, { id: "b", x0: -6, move: 14 }])[1].status, "no_leader_trigger");
  assert.equal(startsOf([{ id: "a", x0: -0.5, move: 10, back: 14 }, { id: "b", x0: -6, move: 14 }])[1].status, "no_leader_trigger");
});

test("start rows reach the start window L upstream: queued at green onset, admitted by the start rule's own filter", () => {
  const s = startsOf([{ id: "a", x0: -0.5, move: 10 }, { id: "deep", x0: -20, move: 20 }, { id: "beyond", x0: -31 },
    { id: "past", x0: 0.5 }, { id: "creeping", x0: -25, creep: 0.05 }, { id: "other", x0: -8, y: 3 }],
  { start: { include: agent => agent.id !== "other" } });
  // 20 m upstream is outside the 12 m approach window but inside L = 30 m; it follows a (a's rear is ahead of it). A vehicle
  // that crept 0.5 m in the last second is not queued; one outside the start rule's filter has no start row.
  assert.deepEqual(s.map(r => [r.agent_id, r.position, r.leader_id, r.front_to_stop_m]), [["a", 1, null, 0.5], ["deep", 2, "a", 20]]);
});

test("queued is position-based: net front displacement over the second before green at most J, whatever the speed reads", () => {
  // A reported 0.55 m/s at pregreen (CSV quantisation) does not unqueue a standing vehicle; 0.1 m of creep (= J) is queued,
  // 0.11 m is not; a vehicle without the frame one second before green cannot be judged and is not queued.
  const s = startsOf([{ id: "noisy", x0: -0.5, move: 10, speeds: { 9: 0.55 } }, { id: "edge", x0: -6, y: 3, creep: 0.01 },
    { id: "slow", x0: -12, y: -3, creep: 0.011 }]);
  assert.deepEqual(s.map(r => r.agent_id), ["noisy", "edge"]);
  const late = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0], start: rule() });
  for (let tick = 0; tick <= 9; tick++) late.observe({ tick, agents: [{ ...actor(-1), type: "car", length_m: 4, width_m: 1.8 }] });
  assert.deepEqual(late.result([]).starts, []);
  // The shared test itself: the trace must span the window, endpoints within J.
  assert.equal(queuedAtGreen([[-1, -1], [9, -0.9]], { jitterM: 0.1, fromTick: -1, toTick: 9 }), true);
  assert.equal(queuedAtGreen([[-1, -1], [9, -0.85]], { jitterM: 0.1, fromTick: -1, toTick: 9 }), false);
  assert.equal(queuedAtGreen([[0, -1], [9, -1]], { jitterM: 0.1, fromTick: -1, toTick: 9 }), false);
});

test("a follower's leader may be any tracked vehicle ahead, not only a start candidate (fix round 2)", () => {
  // `bus` (class other) is outside the start filter but stands between a and f: it is f's leader, and the chain depth counts it.
  const vehicles = [{ id: "a", x0: -0.5, move: 10 }, { id: "bus", type: "other", x0: -6, move: 14 }, { id: "f", x0: -17, move: 20 }];
  const s = startsOf(vehicles, { start: { include: agent => agent.type !== "other" } });
  assert.deepEqual(s.map(r => [r.agent_id, r.position, r.leader_id, r.leader_start, r.leader_trigger_s, r.status]),
    [["a", 1, null, null, null, "paired"], ["f", 3, "bus", false, 0.8, "paired"]]);
  // The non-candidate leader's onset uses the same confirmed rule: a bus that never moves gives no trigger; one that moves
  // before green (not queued) still leads; a pedestrian never leads; a vehicle beyond L is outside the search.
  const still = startsOf([{ ...vehicles[0] }, { id: "bus", type: "other", x0: -6 }, vehicles[2]], { start: { include: agent => agent.type !== "other" } });
  assert.deepEqual([still[1].leader_id, still[1].status], ["bus", "no_leader_trigger"]);
  const rolling = startsOf([{ id: "bus", type: "other", x0: -6, creep: 0.05, move: 9 }, vehicles[2]], { start: { include: agent => agent.type !== "other" } });
  assert.deepEqual([rolling[0].leader_id, rolling[0].leader_start], ["bus", false]);
  const walker = startsOf([{ id: "p", type: "pedestrian", x0: -5 }, { id: "f", x0: -6, move: 12 }], { start: { include: agent => agent.type === "car" } });
  assert.deepEqual([walker[0].leader_id, walker[0].position], [null, 1]);
  const far = startsOf([{ id: "f", x0: -29, move: 12 }, { id: "x", type: "other", x0: -18 }], { start: { include: agent => agent.type === "car", window_m: 30 } });
  assert.equal(far[0].leader_id, "x");
  // A vehicle on the stop line (front over it, rear still upstream) is physically ahead and leads; one wholly downstream
  // of the line (crossed on red, or in the junction) is outside the search.
  const onLine = startsOf([{ id: "f", x0: -10, move: 12 }, { id: "x", type: "other", x0: 2 }], { start: { include: agent => agent.type === "car" } });
  assert.deepEqual([onLine[0].leader_id, onLine[0].position], ["x", 2]);
  assert.equal(startsOf([{ id: "f", x0: -10, move: 12 }, { id: "x", type: "other", x0: 10.5 }], { start: { include: agent => agent.type === "car" } })[0].leader_id, null);
  assert.equal(startsOf([{ id: "f", x0: -2, move: 12 }, { id: "m", type: "motorcycle", x0: 1.5 }], { start: { include: agent => agent.type === "car" } })[0].leader_id, "m");
  assert.equal(startsOf([{ id: "f", x0: -2, move: 12 }, { id: "m", type: "motorcycle", x0: 2.5 }], { start: { include: agent => agent.type === "car" } })[0].leader_id, null);
});

test("the start rule's functions are the shared exports, and the audit calls the ones it is handed", () => {
  assert.deepEqual(START_RULE_FUNCTIONS, { trigger: confirmedOnsetStep, leaderOf: findLeader, queued: queuedAtGreen });
  const calls = { trigger: 0, leaderOf: 0, queued: 0 };
  const spied = Object.fromEntries(Object.entries(START_RULE_FUNCTIONS).map(([name, fn]) => [name, (...args) => { calls[name]++; return fn(...args); }]));
  const plain = startsOf(threeQueued);
  assert.deepEqual(startsOf(threeQueued, { start: spied }), plain);
  assert.ok(calls.trigger > 0 && calls.leaderOf === 3 && calls.queued === 3, JSON.stringify(calls));
  // Without the functions the rule is refused: field and model must take them from startOptions.
  assert.throws(() => createAmitSignalMotionAudit(monitoring, intervals, step, { start: { jitter_m: J, window_m: 30, channelOf: () => 0 } }), /start rule/);
});

test("on a skewed approach, channels and leaders use the approach direction, not the stop line", () => {
  // The approach runs along (1, 0.1); a vehicle 50 m back at y = −5 meets the stop line (x = 0, y −2..2) at its middle.
  const u = [1 / Math.hypot(1, 0.1), 0.1 / Math.hypot(1, 0.1)];
  const skew = { upstream: { ...line("upstream", -12), direction_xy: [1, 0.1] }, stop: { ...line("stop", 0), direction_xy: [1, 0.1] } };
  const audit = createAmitSignalMotionAudit(skew, intervals, step, { front: agent => agent.front, start: rule({ window_m: 60 }) });
  const at = (id, s, offset = 0) => {
    const front = [-s * u[0] - offset * u[1], -s * u[1] + offset * u[0] - 0.05 * 10];
    return { id, type: "motorcycle", valid: true, front, position_m: [front[0] - u[0], front[1] - u[1], 0], velocity_mps: [0, 0, 0],
      length_m: 2, width_m: 0.8 };
  };
  // Along the approach, f is 10 m behind a with no lateral offset; across the stop line they are 1 m apart (> 0.8 m).
  const agents = [at("a", 0.5), at("f", 10.5), { ...at("deep", 50), front: [-50, -5], position_m: [-51, -5.1, 0] }];
  settle(audit, agents);
  audit.observe({ tick: 9, agents });
  const s = audit.result([]).starts;
  assert.equal(s.find(r => r.agent_id === "f").leader_id, "a");
  assert.ok(Math.abs(s.find(r => r.agent_id === "deep").line_fraction - 0.5) < 1e-12);
});

test("standing rows give each candidate's largest backward excursion over at most three intervals in the second before green", () => {
  const late = [{ tick: 0, until_tick: 20, state: "red" }, { tick: 20, until_tick: 50, state: "green" }];
  const audit = createAmitSignalMotionAudit(monitoring, late, step, { front: agent => [agent.x, 0], start: rule({ jitter_m: 1 }) });
  const still = [-0.25, -0.5, -0.5, -0.5, -1, -1, -1, -1, -1, -1, -1]; // ticks 9..19
  still.forEach((x, index) => audit.observe({ tick: 9 + index, agents: [{ ...actor(x), id: "s", type: "car", length_m: 4, width_m: 1.8 },
    ...(index === 4 ? [] : [{ ...actor(-6), id: "gap", type: "car", length_m: 4, width_m: 1.8 }])] }));
  // 0.75 m back over four intervals is outside the span; 0.5 m over one is inside. A missing frame leaves no value.
  assert.deepEqual(audit.result([]).standing, [{ green_start_ns: 20 * step, agent_id: "gap", type: "car", backward_excursion_m: null },
    { green_start_ns: 20 * step, agent_id: "s", type: "car", backward_excursion_m: 0.5 }]);
});

test("a candidate without a finite footprint is refused, and a lost track before confirmation is a track gap", () => {
  const audit = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0], start: rule() });
  settle(audit, [actor(-0.5)]);
  assert.throws(() => audit.observe({ tick: 9, agents: [actor(-0.5)] }), /footprint/);
  const gap = createAmitSignalMotionAudit(monitoring, intervals, step, { front: agent => [agent.x, 0], start: rule() });
  const at = (id, x) => ({ ...actor(x), id, type: "car", length_m: 4, width_m: 1.8 });
  settle(gap, [at("a", -0.5), at("b", -6)]);
  gap.observe({ tick: 9, agents: [at("a", -0.5), at("b", -6)] });
  gap.observe({ tick: 10, agents: [at("a", -0.5)] });
  assert.deepEqual(gap.result([]).starts.map(r => [r.agent_id, r.status, r.onset_s]),
    [["a", "no_sustained_motion", null], ["b", "track_gap_before_motion", null]]);
});

test("the start rule refuses a missing or negative amplitude or window", () => {
  for (const start of [{ window_m: 30 }, { jitter_m: -1, window_m: 30 }, { jitter_m: J }, { jitter_m: J, window_m: Number.NaN }])
    assert.throws(() => createAmitSignalMotionAudit(monitoring, intervals, step, { start: { channelOf: () => 0, ...START_RULE_FUNCTIONS, ...start } }), /start rule/);
});
