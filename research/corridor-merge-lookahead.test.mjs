// C-MZ1 tier 2 as an ENGINE LOOKAHEAD (rev 5.6, 4.2 / 5.3-5.5 / 7; MZ-4 prototype round 2 on g27-1b-mzi). A candidate plan is verified by cloning the whole world
// through the exact checkpoint and stepping the same engine, with the arbiter in replay mode, to an end point. Research code: no engine change.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { CorridorForkRefused, CorridorWorld, FORK_COVERED, corridorVehicleBraking, corridorVehicleFootprint } from "./corridor-world.mjs";
import { canStopBefore } from "./corridor-longitudinal.mjs";
import { corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { oracleMembers, oracleSceneJson, playMember } from "./corridor-merge-oracle.mjs";
import { tier1 } from "./corridor-merge-arbiter.mjs";
import { tickInventoryInert } from "./corridor-tick-inventory.mjs";
import { dRead } from "./corridor-read-range-inventory.mjs";
import { LEAD_GRID, LOOKAHEAD_HORIZON_STEPS, J_MAX, READ_RANGE_AUDIT, SHARED_KEY_INVENTORY, TICK_AUDIT, TICK_INVENTORY, appendNewcomers, certificateState, cloneWorld, restoreClone, commandEnvelope, compareCandidateKeys,
  contactClassification, createController, createLedger, heldRestCertificate, lookahead, measureLookaheadCorpus, placeTail, playPlan, regionProblems, replayArbitration,
  leadTriggered, runArbiter, sceneOf, tier2Candidates, tier2Count } from "./corridor-merge-lookahead.mjs";
import { HARD_LIMIT } from "./corridor-merge-arbiter.mjs";
import { LEAD_CONTROLS } from "./corridor-merge-oracle.mjs";

const all = corpusScenes({ tier: "full", raw: true });
const scene = id => all.find(row => row.id === id);
const membersOf = row => [...oracleMembers(row, "A")];
const membersIn = (row, live) => new Set(regionProblems(row, live.previous).flatMap(problem => [...problem.bodies.keys()]));
const holdControls = ids => new Map(ids.map(id => [id, [{ kind: "brake", seam: Infinity, forever: true }]]));
const liveAt = (row, step = 0, levels = null, controls = new Map()) => {
  let live = null;
  // the world is cloned at the step start: playPlan steps its own world right after onStep
  playPlan(row, controls, { steps: step + 1, onStep: (at, state) => { if (at === step) live = { ...state, world: cloneWorld(state.world, sceneOf(row).json).world }; } });
  return levels ? { ...live, levels } : live;
};
const strip = run => JSON.stringify([run.frames, run.decisions, run.searches.map(({ wallMs, ...rest }) => rest), run.joints, run.invalidations]);

for (const [kind, take] of [["world.fork(), the clone seam", cloneWorld], ["exact checkpoint, the round trip", restoreClone]]) test(`lookahead: the whole-world clone (${kind}) stepped with the real run's caps reproduces the real frames bit for bit (many 6+4@8)`, () => {
  const row = scene("many/exclusive/6+4@8");
  const member = membersOf(row).find(entry => entry.label.startsWith("b0>c0"));
  const clones = new Map();
  const real = playPlan(row, member.controls, { onStep: (step, live) => { if ([0, 40, 79, 122].includes(step)) clones.set(step, take(live.world, oracleSceneJson(row))); } });
  assert.equal(real.ended, "end");
  assert.deepEqual(playPlan(row, member.controls).frames, real.frames, "taking clones does not perturb the run");
  for (const [s, { world }] of clones) {
    for (let step = s; step < real.frames.length; step++) {
      const frame = world.step({ speed_caps: real.caps[step] });
      assert.equal(JSON.stringify([frame.events.map(event => JSON.stringify(event)).sort(), frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : 1)]),
        real.frames[step], `clone at ${s}, step ${step}`);
      if (frame.done) break;
    }
  }
});

test("lookahead (K10 scene many 6+4@8, s = 79 and 122): a fixed plan's lookahead frames equal the real run's bit for bit until its members have cleared", () => {
  const row = scene("many/exclusive/6+4@8");
  const member = membersOf(row).find(entry => entry.label.startsWith("b0>c0"));
  const results = new Map();
  const real = playPlan(row, member.controls, { onStep: (step, live) => {
    if (step === 79 || step === 122) {
      const members = membersIn(row, live).size ? membersIn(row, live) : new Set(live.previous.map(agent => agent.id));
      results.set(step, lookahead({ row, live, planControls: member.controls, verify: new Map([["out", members]]), mode: "plan", record: true, heldRest: "off" }));
    }
  } });
  for (const [s, result] of results) {
    assert.equal(result.verdict, "verified", `s=${s}: ${result.reason}`);
    assert.equal(result.endKind, "clear");
    assert.ok(result.frames.length <= LOOKAHEAD_HORIZON_STEPS);
    assert.deepEqual(result.frames, real.frames.slice(s, s + result.frames.length), `s=${s}: bit-identical frames`);
  }
});

// K10 queue start (spec 4.2 rev 5, "the queue-start hold depends on when the body asked"): the exact checkpoint refuses signals, so the clone seam could not run a
// queue-start scene before the integration round; world.fork() carries the per-body start-response state (when each body asked), so the clone replays it
test("clone seam (K10 queue start, two or more leaders released by a green): a fork at every step around the onset replays the real frames bit for bit", () => {
  const json = { manifest: { schema_version: "0.1", scenario_id: "lookahead-queue-start", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, duration_ticks: 700, step_ns: 100_000_000,
    closed_loop: { model: "lane-following-v1", behaviour_legacy: "off", queue_start_response: { mode: "signal_queue", seed: 7, distance_m: 40, by_type_s: { car: [1.5, 3.5] } } } },
  map: { topology_version: "connected-3d-v1",
    lanes: [{ id: "west", centerline_m: [[-95, 0, 0], [-5, 0, 0]], successors: ["east"], allowed_types: ["car"] }, { id: "east", centerline_m: [[5, 0, 0], [200, 0, 0]], successors: [], allowed_types: ["car"] }],
    movements: [{ id: "through", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]] }],
    stop_lines: [{ id: "west-stop", lane_id: "west", line_m: [[-5, -1.5, 0], [-5, 1.5, 0]] }], signal_groups: [{ id: "west-light", movement_ids: ["through"], stop_line_ids: ["west-stop"] }] },
  signalIntervals: [["red", 0, 300], ["green", 300, 700]].map(([state, tick, until_tick]) => ({ signal_group_id: "west-light", tick, until_tick, state, source: "fixture" })),
  arrivals: Array.from({ length: 5 }, (_, k) => ({ id: `q${k}`, tick: 1 + k * 15, type: "car", start_lane_id: "west", end_lane_id: "east", desired_mps: 10 })) };
  const frameOf = frame => JSON.stringify([frame.events.map(event => JSON.stringify(event)).sort(), frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : 1)]);
  const real = new CorridorWorld(), frames = [], forks = new Map();
  real.reset(json);
  for (let step = 0; step < 720 - 120; step++) {
    if (step >= 290 && step < 420) {
      if (step === 290) assert.throws(() => restoreClone(real, json), /does not support exact flow checkpoints/, "the exact checkpoint refuses the signal plan");
      assert.ok(real.forkCoverage().present.includes("longitudinal internals"), "queue-start response state present");
      forks.set(step, cloneWorld(real, json).world);
    }
    frames.push(frameOf(real.step()));
  }
  // the scene exercises the queue start: all five cars stand at the green onset (step 299) and start one after another, each after its own response
  const resting = step => JSON.parse(frames[step])[1].filter(agent => agent.lane_id === "west" && Math.hypot(...agent.velocity_mps) === 0).map(agent => agent.id);
  assert.deepEqual(resting(299), ["q0", "q1", "q2", "q3", "q4"]);
  assert.deepEqual(resting(320), ["q0", "q1", "q2", "q3", "q4"], "the leader still waits out its start response 2 s after the onset");
  assert.deepEqual(resting(360), ["q2", "q3", "q4"]);
  for (const [s, fork] of forks) for (let step = s; step < Math.min(s + LOOKAHEAD_HORIZON_STEPS, frames.length); step++) {
    assert.equal(frameOf(fork.step()), frames[step], `fork at ${s}, step ${step}`);
  }
});

const C1_SCENES = ["grid:exclusive H=12 off=0.1 bf=22@1.5", ...corpusScenes({ tier: "core", families: ["r8-c1"], raw: true }).map(row => row.id)];

test("lookahead validation (round-8 C1 scenes): every family-A member as a fixed plan at step 0 agrees with its full play; the round-8 brake plan is rejected (Q12 evidence)", t => {
  assert.equal(C1_SCENES.length, 10);
  const table = [];
  let brakeRejected = 0;
  for (const id of C1_SCENES) {
    const row = scene(id), live = liveAt(row);
    let rejected = 0, verified = 0, standOff = 0;
    for (const member of membersOf(row)) {
      const truth = playMember(row, member);
      const result = lookahead({ row, live, planControls: member.controls, verify: new Map([["out", new Set(["b-feeder", "c-ramp"])]]), mode: "plan", heldRest: "off" });
      if (!truth.contactFree) {
        assert.equal(result.verdict, "rejected", `${id} ${member.label}: the full play contacts at ${truth.contactAt}`);
        rejected++;
        if (member.label === "b-feeder>c-ramp c-ramp:brake/b-feeder") { brakeRejected++; t.diagnostic(`${id}: brake plan contact at clone step ${result.at} (full play ${truth.contactAt})`); }
      } else if (truth.complete) {
        assert.equal(result.verdict, "verified", `${id} ${member.label}: contact-free and complete in the full play`);
        verified++;
      } else {
        assert.deepEqual([result.verdict, result.reason], ["unknown", "horizon"], `${id} ${member.label}: a stand-off never clears (K_max)`);
        standOff++;
      }
    }
    assert.ok(verified > 0, `${id}: a contact-free plan is verified`);
    table.push(`${id}: rejected ${rejected}, verified ${verified}, stand-off (horizon) ${standOff}`);
  }
  t.diagnostic(table.join("\n"));
  assert.equal(brakeRejected, C1_SCENES.length, "the round-8 brake plan contacts and is rejected in every C1 scene");
});

test("lookahead: over the deterministic budget is unknown; a world the fork refuses is unknown (fork_refused), never a guess", () => {
  const row = scene("r8-c1/exclusive/H10/off0.1/bf22@3"), live = liveAt(row);
  const budgeted = lookahead({ row, live, verify: new Map([["out", membersIn(row, live)]]), budget: { steps: 3, candidates: 1 } });
  assert.deepEqual([budgeted.verdict, budgeted.reason, budgeted.steps], ["unknown", "budget", 3]);
  const json = { manifest: { schema_version: "0.1", scenario_id: "lookahead-signal", site_id: "synthetic", coordinate_frame: { axes: "ENU" }, duration_ticks: 100, step_ns: 100_000_000,
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: "off", queue_start_response: { mode: "signal_queue", seed: 7, distance_m: 12, by_type_s: { car: [2, 2] } } } },
  map: { topology_version: "connected-3d-v1",
    lanes: [{ id: "west", centerline_m: [[-60, 0, 0], [-5, 0, 0]], successors: ["east"], allowed_types: ["car"] }, { id: "east", centerline_m: [[5, 0, 0], [80, 0, 0]], successors: [], allowed_types: ["car"] }],
    movements: [{ id: "through", incoming_lane_id: "west", outgoing_lane_id: "east", path_m: [[-5, 0, 0], [5, 0, 0]] }],
    stop_lines: [{ id: "west-stop", lane_id: "west", line_m: [[-5, -1.5, 0], [-5, 1.5, 0]] }], signal_groups: [{ id: "west-light", movement_ids: ["through"], stop_line_ids: ["west-stop"] }] },
  arrivals: [{ id: "car", tick: 1, type: "car", start_lane_id: "west", end_lane_id: "east", desired_mps: 9 }] };
  const world = new CorridorWorld();
  world.reset(json);
  world.step();
  // a signal plan and a queue-start timer: world.fork() covers both (every D1 class is gated), the exact checkpoint does not
  assert.throws(() => world.checkpointExactFlow(), /does not support exact flow checkpoints/);
  assert.deepEqual(world.forkCoverage().uncovered, []);
  assert.ok(cloneWorld(world, json).world instanceof CorridorWorld);
  // a caller that does not accept the signal class: the fork refuses, so held_rest is never reached (A16 (i) 5 signal / timer counterexamples on the clone)
  const covered = new Set([...FORK_COVERED].filter(klass => klass !== "signals and stop lines"));
  assert.throws(() => cloneWorld(world, json, { covered }), error => error instanceof CorridorForkRefused && error.classes.includes("signals and stop lines"));
  const unsupported = lookahead({ row, scene: json, live: { world, previous: [], completed: new Set(), step: 1, levels: new Map([["car", 0]]) }, verify: new Map([["east", new Set(["car"])]]),
    heldRest: "provisional", forkCovered: covered });
  assert.deepEqual([unsupported.verdict, unsupported.reason, unsupported.steps, unsupported.probes, unsupported.classes], ["unknown", "fork_refused", 0, 0, ["signals and stop lines"]]);
});

test("tier-2 candidates (5.3, 5.4): closed-prefix FIFO interleavings, run heads P or their yield, the tail placed last by the tier-1 DP, lexicographic order", t => {
  let checked = 0;
  for (const row of corpusScenes({ tier: "core", raw: true })) {
    const run = runArbiter(row, { steps: 1 });
    const live = liveAt(row);
    for (const problem of regionProblems(row, live.previous)) {
      const first = tier1(problem);
      if (first.status !== "none") continue;
      const candidates = [...tier2Candidates(problem, first)];
      assert.ok(candidates.length > 0 && candidates.length <= tier2Count(problem, first));
      const prefix = new Set(Object.values(first.diagnostics["arbitration.prefix"]).flat());
      for (const candidate of candidates) {
        for (const queue of problem.queues) assert.deepEqual(candidate.order.filter(id => queue.includes(id)), queue);
        const lastPrefix = Math.max(...candidate.order.map((id, index) => prefix.has(id) ? index : -1));
        assert.ok(candidate.order.slice(0, lastPrefix + 1).every(id => prefix.has(id)), `${row.id}: tail last`);
        assert.equal(candidate.actions[0], "P", "the first body has no predecessor");
      }
      for (let index = 1; index < candidates.length; index++) assert.ok(compareCandidateKeys(candidates[index - 1].key, candidates[index].key) < 0, `${row.id}: order`);
      checked++;
      t.diagnostic(`${row.id}: ${candidates.length} candidates, first ${candidates[0].label}; step-0 decision ${JSON.stringify(run.decisions.map(entry => entry.tier))}`);
    }
  }
  assert.ok(checked > 0);
});

test("placeTail (5.4, H17): the tier-1 DP's tail placement equals brute force over every FIFO interleaving of the tail (best feasible by R2 key) on random tails", () => {
  const row = scene("c-cd1/exclusive/17"), live = liveAt(row, 0);
  const [problem] = regionProblems(row, live.previous);
  assert.ok(problem, "a problem at step 0");
  let compared = 0;
  // synthetic tails: the problem's bodies plus stoppable followers far upstream on each approach
  for (let seed = 1; seed <= 40; seed++) {
    let x = seed * 7919;
    const rand = () => ((x = (x * 48271) % 2147483647) / 2147483647);
    const bodies = new Map(problem.bodies);
    const queues = problem.queues.map(queue => [...queue]);
    for (const [index, queue] of queues.entries()) {
      const lead = bodies.get(queue.at(-1));
      for (let extra = 0, front = lead.front - 8; extra < 1 + Math.floor(rand() * 3); extra++, front -= 7 + rand() * 6) {
        const id = `t${index}${extra}`;
        bodies.set(id, { ...lead, id, front, speed: rand() * 4, requestTick: 1 + Math.floor(rand() * 3) });
        queue.push(id);
      }
    }
    const synthetic = Object.defineProperties({ ...problem }, { bodies: { value: bodies }, queues: { value: queues } });
    const prefixOrder = queues.map(queue => queue[0]); // the heads as the prefix, in queue order
    const keys = new Map([...bodies.values()].map(body => [body.id, [1, -body.front, body.requestTick, body.id]]));
    const dp = placeTail(synthetic, prefixOrder, keys);
    // brute force
    const tails = queues.map(queue => queue.slice(1));
    const orders = [];
    (function rec(k, out) {
      if (out.length === tails.flat().length) { orders.push([...out]); return; }
      for (let q = 0; q < tails.length; q++) if (k[q] < tails[q].length) { k[q]++; out.push(tails[q][k[q] - 1]); rec(k, out); out.pop(); k[q]--; }
    })(tails.map(() => 0), []);
    const keyOf = order => order.flatMap(id => keys.get(id));
    const cmp = (a, b) => { for (let i = 0; i < a.length; i++) { if (a[i] < b[i]) return -1; if (a[i] > b[i]) return 1; } return 0; };
    const best = orders.sort((a, b) => cmp(keyOf(a), keyOf(b)))[0];
    assert.deepEqual(dp.map(entry => entry.id), best, `seed ${seed}`);
    compared++;
  }
  assert.equal(compared, 40);
});

test("tier 2 (review Critical 1): grid exclusive H=10 off=3 bf=28.5@3 has no tier-1 plan at step 0; the first verified candidate is P/P, end kind clear", () => {
  const run = runArbiter(scene("grid:exclusive H=10 off=3 bf=28.5@3"), { steps: 1 });
  const decision = run.decisions.find(entry => entry.tier === 2);
  assert.ok(decision, JSON.stringify(run.decisions));
  assert.deepEqual([decision.step, decision.actions, decision.endKind], [0, ["P", "P"], "clear"]);
  assert.equal(run.searches[0].tried, 1);
});

test("tier 3 (5.5, A12 converse): c-cd1 at 17 m assigns B to b-feeder and c-ramp in all three modes; the B rows carry potential-contact wait-for edges (diagnostic)", () => {
  for (const mode of ["exclusive", "predictive_zipper", "approach_following"]) {
    const run = runArbiter(scene(`c-cd1/${mode}/17`), { steps: 1 });
    const decision = run.decisions.find(entry => entry.step === 0 && entry.rows);
    assert.ok(decision, mode);
    const action = id => decision.rows.find(row => row.id === id)?.action;
    assert.deepEqual([action("b-feeder"), action("c-ramp")], ["B", "B"], mode);
    assert.ok(decision.edges.some(([from, to, type]) => from === "c-ramp" && to === "b-feeder" && type === "potential_contact"), JSON.stringify(decision.edges));
  }
});

test("A14 lookahead equality + replay fixtures (locked replay): committed tier-2 plans replayed through several steps; live frames equal the lookahead's; no divergence", t => {
  let checks = 0, plans = 0, replayed = 0;
  const ids = ["grid:exclusive H=10 off=3 bf=28.5@3", ...corpusScenes({ tier: "core", families: ["c-aq7-regress", "cross", "c-aq6c"], raw: true }).map(row => row.id)];
  for (const id of ids) for (const reversed of [false, true]) {
    const row = scene(id), order = row.vehicles.map((_, index) => index);
    const run = runArbiter(row, { order: reversed ? order.toReversed() : order });
    assert.deepEqual(run.equality.divergences, [], `${id}${reversed ? " reversed" : ""}`);
    assert.notEqual(run.ended, "contact", id);
    checks += run.equality.checks;
    plans += run.decisions.filter(entry => entry.tier === 2).length;
    replayed += run.decisions.filter(entry => entry.tier === "replay").length;
    for (const joint of run.joints) assert.ok(joint.lookaheads <= J_MAX + joint.components + 2 && joint.reSearches <= J_MAX, JSON.stringify(joint));
  }
  t.diagnostic(`${plans} committed tier-2 plans, ${replayed} replayed steps, ${checks} live frames equal to their lookahead`);
  assert.ok(plans > 0 && replayed > plans && checks >= replayed);
});

test("A16 (i) 3: identical frames, decisions and charges under two different wall clocks (wall time is diagnostic only)", () => {
  for (const id of ["grid:exclusive H=10 off=3 bf=28.5@3", "c-cd1/exclusive/17"]) {
    const row = scene(id);
    let tick = 0;
    const a = runArbiter(row, { steps: 60 });
    const b = runArbiter(row, { steps: 60, clock: () => (tick += 7919) % 104729 });
    assert.equal(strip(a), strip(b), id);
  }
});

test("A16 (i) 7: one-shot commands fire once in the real run and once within each independent fork; a later command is never fired in a fork; it invalidates before motion", () => {
  const row = scene("grid:exclusive H=10 off=3 bf=28.5@3");
  const arrival = (id, tick) => ({ tick, id, arrival: { id, type: "car", start_lane_id: "ramp", end_lane_id: "out", desired_mps: 10 } });
  const run = runArbiter(row, { steps: 40, oneShots: [arrival("x-now", 0), arrival("x-later", 6)] });
  assert.deepEqual(Object.fromEntries(run.ledger.fired), { "x-now": 1, "x-later": 1 }, "the real run fires each once");
  assert.ok(run.forkFirings.length > 0);
  for (const fork of run.forkFirings) {
    for (const [id, count] of Object.entries(fork.fired)) assert.equal(count, 1, `${fork.kind} fork at ${fork.step}: ${id}`);
    assert.ok(!fork.fired["x-later"] || fork.step === 6, "never fired in a fork that starts before its tick");
    if (fork.step === 0) assert.equal(fork.fired["x-now"], 1, "a fork at the command's step fires it once at clone step 0");
  }
  assert.ok(run.invalidations.some(entry => entry.step === 6 && entry.kind === "input" && entry.reason === "one-shot"), JSON.stringify(run.invalidations));
  const ledger = createLedger([arrival("y", 3)]);
  assert.deepEqual(ledger.take(2), []);
  const fork = ledger.fork();
  assert.equal(fork.take(3).length, 1);
  assert.equal(fork.take(3).length, 0, "consumed in the fork");
  assert.equal(ledger.take(3).length, 1, "forks do not share the record");
});

test("A16 (i) 8: an exogenous level change in mid-plan invalidates the committed plan before motion and re-arbitrates", () => {
  const row = scene("grid:exclusive H=10 off=3 bf=28.5@3");
  const run = runArbiter(row, { steps: 20, levels: step => new Map(step >= 5 ? [["c-ramp", 3]] : []) });
  assert.ok(run.decisions.some(entry => entry.step === 0 && entry.tier === 2));
  assert.ok(run.invalidations.some(entry => entry.step === 5 && entry.kind === "input" && entry.reason === "level change"), JSON.stringify(run.invalidations));
  assert.ok(!run.decisions.some(entry => entry.step === 5 && entry.tier === "replay"), "re-arbitrated at the change, not replayed");
  assert.deepEqual(run.equality.divergences, []);
});

// --- held_rest (A16 (i) 5) -------------------------------------------------------------------------------------------------------------------------------------------
const base = scene("c-aq6/exclusive/hold14/bf25"), base8 = scene("c-aq6/exclusive/hold8/bf25");
const variant = (from, id, vehicles, extra = {}) => ({ ...from, id, vehicles, actions: null, ...extra });
const held = ids => new Map(ids.map(id => [id, 0]));
// held_rest fixtures fork at step 1, after one held step: the first step after restoreFlow changes the exact checkpoint state (restore bookkeeping), so the state at
// step 0 is no fixed point and a fork there would reach k* = 1
const heldLive = (row, ids, extra = {}) => ({ ...liveAt(row, 1, held(ids), holdControls(ids)), ...extra });
const verifyBoth = new Map([["out", new Set(["b-feeder", "c-ramp"])]]);
const withExtra = (row, live, extraRows) => {
  // a world with geometrically separate traffic: the exact checkpoint of the row's world with extra active rows (each on its own lane, its own route)
  const checkpoint = live.world.checkpointExactFlow();
  const world = new CorridorWorld({ testUncontrolledSeams: true });
  const observation = world.restoreExactFlow(sceneOf(row).json, { ...checkpoint, active: [...checkpoint.active, ...extraRows], reserved_ids: [...checkpoint.reserved_ids, ...extraRows.map(entry => entry.id)] });
  return { ...live, world, previous: observation.agents.toSorted((a, b) => a.id < b.id ? -1 : 1) };
};
const extraCar = (id, lane, position, speed) => ({ id, type: "car", tick: 1, desired_mps: 10, start_lane_id: lane, end_lane_id: lane, route_lane_ids: [lane], position, speed_mps: speed, wait_reason: null });

test("held_rest legacy mode \"certified\" (round 2, no longer the default since the user approved \"audited\" on 2026-12-03): without the audits the certificate is undecidable and the lookahead stays unknown", () => {
  const row = variant(base, "P1", [["b-feeder", "feeder", 25, 0]]);
  const live = heldLive(row, ["b-feeder"], { completed: new Set(["c-ramp"]) });
  const result = lookahead({ row, live, verify: verifyBoth, heldRest: "certified" });
  assert.deepEqual([result.verdict, result.reason], ["unknown", "horizon"]);
  assert.match(result.heldRest[0].reason, /not audited/);
  assert.equal(TICK_INVENTORY.find(entry => entry.inert === null).entry.startsWith("engine-wide audit"), true);
});

test("held_rest positive cases P1-P5 (provisional mode: the two audits assumed, everything else evaluated): verified with end kind held_rest at the expected k*", t => {
  const L = 4.63, gap = 1.7;
  // P1: one member held at rest behind sigma by a harness zero level, the other already cleared: k* = 0
  const p1 = variant(base, "P1", [["b-feeder", "feeder", 25, 0]]);
  const live1 = heldLive(p1, ["b-feeder"], { completed: new Set(["c-ramp"]) });
  const r1 = lookahead({ row: p1, live: live1, verify: verifyBoth, heldRest: "provisional" });
  assert.deepEqual([r1.verdict, r1.endKind, r1.at], ["verified", "held_rest", 0], JSON.stringify(r1.heldRest));
  // P2: the other member passes and clears inside the lookahead: k* = the first step start after it has despawned (the closure is then static)
  const p2 = variant(base, "P2", [["b-feeder", "feeder", 25, 0], ["c-ramp", "ramp", 15.9, 10]], { actions: { kind: "cap", agent: "b-feeder", until: 1e9 } });
  const truth = playPlan(p2, new Map(), { steps: 200 });
  const despawn = truth.frames.findIndex(frame => JSON.parse(frame)[0].map(event => JSON.parse(event)).some(event => event.type === "despawn" && event.agent_id === "c-ramp"));
  assert.ok(despawn > 0);
  const r2 = lookahead({ row: p2, live: liveAt(p2, 0), verify: verifyBoth, heldRest: "provisional" });
  assert.deepEqual([r2.verdict, r2.endKind, r2.at], ["verified", "held_rest", despawn + 1], JSON.stringify(r2.heldRest));
  t.diagnostic(`P2: c-ramp despawns in step ${despawn}; k* = ${r2.at}; probes ${r2.probes}`);
  // P3: two members, both harness-held at rest behind sigma. Both are involved, so the replay's tier 1 commits lock rows for them: the lookahead is called here with an
  // empty arbiter state, the replay at clone step 1 commits the rows (since = that tick) and the probe at clone step 1 commits them again, so the complete arbiter
  // state is first a fixed point at k* = 2 (in a real run the fork's state already holds the step's rows)
  const p3 = variant(base, "P3", [["b-feeder", "feeder", 25, 0], ["c-ramp", "ramp", 20, 0]]);
  const r3 = lookahead({ row: p3, live: heldLive(p3, ["b-feeder", "c-ramp"]), verify: verifyBoth, heldRest: "provisional" });
  assert.deepEqual([r3.verdict, r3.endKind, r3.at], ["verified", "held_rest", 2], JSON.stringify(r3.heldRest));
  // P4: a held member with a non-member queue behind it (car-following, placed at the standstill gap; not involved at hold 8). Expected k*: the first clone step whose
  // start state equals the next one's in the plain engine run (b2 settles by car-following; the oracle here is the engine's own frames, not the certificate)
  const p4 = variant(base8, "P4", [["b-feeder", "feeder", 25, 0], ["b2", "feeder", 25 - L - gap, 0]]);
  const live4 = heldLive(p4, ["b-feeder"], { completed: new Set(["c-ramp"]) });
  assert.deepEqual([...membersIn(p4, live4)], [], "b2 is no member");
  const plain = playPlan(p4, holdControls(["b-feeder"]), { steps: 30 }).frames.map(frame => JSON.stringify(JSON.parse(frame)[1].map(({ position_m, velocity_mps, id }) => [id, position_m, velocity_mps])));
  const expected4 = plain.findIndex((state, index) => state === plain[index + 1]); // plain[k] = the state at clone step k (the fork is at step 1)
  const r4 = lookahead({ row: p4, live: live4, verify: verifyBoth, heldRest: "provisional" });
  assert.deepEqual([r4.verdict, r4.endKind, r4.at], ["verified", "held_rest", expected4], JSON.stringify(r4.heldRest));
  t.diagnostic(`P4: b2 settles; k* = ${r4.at} (engine frames: first repeated state at clone step ${expected4})`);
  // P5: a geometrically separate lane with moving traffic (its reach set is disjoint from the closure): excluded by geometry although present. k* = 1: the world is
  // an exact restore (withExtra) taken at once, and the first step after a restore normalises the restore's bookkeeping (traffic.incidentClosed null -> an empty
  // map), which the certificate's complete fork state shows (integration round 2; the exact checkpoint did not carry it, so round 3 had k* = 0), as heldLive notes
  const p5 = variant(base, "P5", [["b-feeder", "feeder", 25, 0]], { extraLanes: [{ id: "far", centerline_m: [[0, 200, 0], [300, 200, 0]], successors: [], allowed_types: ["car"] }] });
  const live5 = withExtra(p5, heldLive(p5, ["b-feeder"], { completed: new Set(["c-ramp"]) }), [extraCar("far-car", "far", 10, 8)]);
  const r5 = lookahead({ row: p5, live: live5, verify: verifyBoth, heldRest: "provisional" });
  assert.deepEqual([r5.verdict, r5.endKind, r5.at], ["verified", "held_rest", 1], JSON.stringify(r5.heldRest));
  assert.deepEqual(r5.heldRest.map(entry => [entry.k, entry.failed, entry.reason]), [[0, 4, "probe changes the closure state"], [1, null, "held_rest"]]);
});

test("held_rest counterexamples (provisional mode): chosen rest, a crossing swept body, an over-budget probe and every live inventory entry keep it from applying; the probe fires nothing", () => {
  // chosen rest: c-ramp at rest behind sigma but NOT harness-held (the arbiter's or car-following rest): condition 1 fails
  const chosen = variant(base, "chosen", [["b-feeder", "feeder", 25, 0], ["c-ramp", "ramp", 20, 0]]);
  const rc = lookahead({ row: chosen, live: { ...liveAt(chosen, 1, held(["b-feeder"]), holdControls(["b-feeder", "c-ramp"])) }, verify: verifyBoth, heldRest: "provisional", horizon: 5 });
  assert.equal(rc.heldRest[0].failed, 1);
  assert.match(rc.heldRest[0].reason, /c-ramp/);
  assert.notEqual(rc.endKind, "held_rest");
  // a crossing body outside the closure (no lane-graph link) whose swept reach crosses b-feeder: condition 2 fails
  const crossing = variant(base, "crossing", [["b-feeder", "feeder", 25, 0]], { extraLanes: [{ id: "cross", centerline_m: [[-40, -7.3, 0], [90, -7.3, 0]], successors: [], allowed_types: ["car"] }] });
  const liveX = withExtra(crossing, heldLive(crossing, ["b-feeder"], { completed: new Set(["c-ramp"]) }), [extraCar("x-car", "cross", 5, 8)]);
  const rx = lookahead({ row: crossing, live: liveX, verify: verifyBoth, heldRest: "provisional", horizon: 2 });
  assert.deepEqual([rx.heldRest[0].failed, rx.heldRest[0].reason], [2, "x-car can reach the closure"]);
  assert.notEqual(rx.endKind, "held_rest");
  // a probe that does not fit the budget leaves the certificate unproven
  const p1 = variant(base, "P1", [["b-feeder", "feeder", 25, 0]]);
  const live1 = heldLive(p1, ["b-feeder"], { completed: new Set(["c-ramp"]) });
  const rb = lookahead({ row: p1, live: live1, verify: verifyBoth, heldRest: "provisional", budget: { steps: 0, candidates: 1 } });
  assert.deepEqual([rb.heldRest[0].failed, rb.verdict], [4, "unknown"]);
  // the probe fires zero one-shot commands: a command pending for the fork's step is fired by clone step 0 only
  const ledger = createLedger([{ tick: 1, id: "c", arrival: { id: "c", type: "car", start_lane_id: "ramp", end_lane_id: "out", desired_mps: 10 } }]);
  const rp = lookahead({ row: p1, live: { ...live1, ledger }, verify: verifyBoth, heldRest: "provisional" });
  assert.deepEqual([rp.endKind, rp.at, rp.fired.get("c") ?? 0], ["held_rest", 0, 0], "held_rest at k = 0 ends before clone step 0 fires; the probe itself fired nothing");
  assert.equal(ledger.fired.size, 0, "the real record is untouched");
  // every inventory entry with a predicate is live for its feature
  const checkpoint = { pending: [{ id: "p" }], overrun_episodes: { open: ["a"] }, contact_incidents: [1] };
  const json = { manifest: { closed_loop: { congestion_routing: {}, queue_start_response: {} } }, map: { signal_groups: [{}] }, closures: [{}], arrivals: [{}], parking: {}, pedestrians: {},
    weather: {}, driver_visibility: {}, driver_response: {}, range_sensors: {}, emergency_response: {} };
  for (const { entry, inert } of TICK_INVENTORY) if (inert !== null && !/locks keyed on since|liveness timers/.test(entry)) assert.equal(inert({ json, checkpoint }), false, entry);
});

// A16 (i) 5 and 6 (round 3): mode "audited" decides conditions 2 and 3 from the linted tick-dependency inventory (corridor-tick-inventory.mjs) and read-range
// inventory d_read (corridor-read-range-inventory.mjs). Mode "certified" keeps its round-2 meaning (the test above) until that test is replaced.
const positiveCases = () => {
  const L = 4.63, gap = 1.7;
  const p1 = variant(base, "P1", [["b-feeder", "feeder", 25, 0]]);
  const p2 = variant(base, "P2", [["b-feeder", "feeder", 25, 0], ["c-ramp", "ramp", 15.9, 10]], { actions: { kind: "cap", agent: "b-feeder", until: 1e9 } });
  const p3 = variant(base, "P3", [["b-feeder", "feeder", 25, 0], ["c-ramp", "ramp", 20, 0]]);
  const p4 = variant(base8, "P4", [["b-feeder", "feeder", 25, 0], ["b2", "feeder", 25 - L - gap, 0]]);
  const p5 = variant(base, "P5", [["b-feeder", "feeder", 25, 0]], { extraLanes: [{ id: "far", centerline_m: [[0, 200, 0], [300, 200, 0]], successors: [], allowed_types: ["car"] }] });
  return [
    ["P1", p1, () => heldLive(p1, ["b-feeder"], { completed: new Set(["c-ramp"]) })],
    ["P2", p2, () => liveAt(p2, 0)],
    ["P3", p3, () => heldLive(p3, ["b-feeder", "c-ramp"])],
    ["P4", p4, () => heldLive(p4, ["b-feeder"], { completed: new Set(["c-ramp"]) })],
    ["P5", p5, () => withExtra(p5, heldLive(p5, ["b-feeder"], { completed: new Set(["c-ramp"]) }), [extraCar("far-car", "far", 10, 8)])],
  ];
};

test("held_rest audited mode (A16 (i) 5 and 6): P1-P5 verify with end kind held_rest at the same k* as in provisional mode", t => {
  for (const [name, row, live] of positiveCases()) {
    const provisional = lookahead({ row, live: live(), verify: verifyBoth, heldRest: "provisional" });
    const audited = lookahead({ row, live: live(), verify: verifyBoth, heldRest: "audited" });
    assert.deepEqual([audited.verdict, audited.endKind], ["verified", "held_rest"], `${name}: ${JSON.stringify(audited.heldRest.slice(-3))}`);
    assert.equal(audited.at, provisional.at, name);
    t.diagnostic(`${name}: audited k* = ${audited.at} (provisional ${provisional.at}); certificates tried ${audited.heldRest.length}`);
  }
});

// Integration round 2: the certificate reads the fork state, so a world the exact checkpoint refuses (here: a signal plan) reaches it. The signal is on a separate
// approach (lanes sw -> se, 300 m away); the held member b-feeder is at rest behind sigma under a harness zero level, the only body (d_read is unbounded with a
// signal present, so condition 2 needs every body in the closure). Harness speed caps reach a signal world only through the synchronous boundary (the step
// accepts caps from a migrating external-flow world, which has no signals, or from a boundary world), so the fixture is a boundary world.
const signalWorld = intervals => {
  const row = variant(base, "P1-signal", [["b-feeder", "feeder", 25, 0]], { extraLanes: [
    { id: "sw", centerline_m: [[0, 300, 0], [100, 300, 0]], successors: ["se"], allowed_types: ["car"] },
    { id: "se", centerline_m: [[110, 300, 0], [300, 300, 0]], successors: [], allowed_types: ["car"] }] });
  const plain = sceneOf(row).json;
  const json = { ...plain, manifest: { ...plain.manifest, closed_loop: { ...plain.manifest.closed_loop, boundary_exchange: "synchronous-v1" } },
    map: { ...plain.map, movements: [{ id: "sig-through", incoming_lane_id: "sw", outgoing_lane_id: "se", path_m: [[100, 300, 0], [110, 300, 0]] }],
      stop_lines: [{ id: "sw-stop", lane_id: "sw", line_m: [[100, 298.5, 0], [100, 301.5, 0]] }], signal_groups: [{ id: "far-light", movement_ids: ["sig-through"], stop_line_ids: ["sw-stop"] }] },
    signalIntervals: intervals(plain.manifest.duration_ticks).map(([state, tick, until_tick]) => ({ signal_group_id: "far-light", tick, until_tick, state, source: "fixture" })) };
  // b-feeder enters at rest at its corpus front and is held by a harness zero level from its first step
  const world = new CorridorWorld({ testUncontrolledSeams: true });
  world.reset(json);
  const [{ id, start_lane_id, s_m }] = initialRows(row);
  const caps = [{ agent_id: id, max_speed_mps: 0 }];
  let frame = world.step({ target_tick: 1, arrivals: [{ id, type: "car", desired_mps: 10, start_lane_id, end_lane_id: "out", entry_front_s_m: s_m + 4.63 / 2, entry_speed_mps: 0 }] });
  for (let tick = 2; tick <= 3; tick++) frame = world.step({ target_tick: tick, speed_caps: caps });
  const agents = frame.observation.agents.toSorted((a, b) => a.id < b.id ? -1 : 1);
  assert.deepEqual(agents.map(agent => [agent.id, agent.lane_id, Math.hypot(...agent.velocity_mps)]), [[id, start_lane_id, 0]]);
  const certify = () => heldRestCertificate({ row, scene: json, world, agents, completed: new Set(["c-ramp"]), step: 3, levels: held([id]), members: new Set([id, "c-ramp"]),
    state: { locks: Object.freeze([]), plans: new Map() }, ledger: createLedger(), replayCaps: () => ({ caps: new Map() }), budget: { steps: 1 }, mode: "audited" });
  return { json, world, certify, view: () => certificateState(world).view };
};

test("held_rest through the fork on a signal world (integration round 2): decided from the fork state; a steady plan leaves the signal rules inert, a pending transition makes them live", () => {
  // steady: red over the whole run (the last interval ends past the duration)
  const steady = signalWorld(duration => [["red", 0, duration + 1]]);
  assert.throws(() => steady.world.checkpointExactFlow(), /does not support exact flow checkpoints/, "the exact checkpoint refuses the signal world");
  assert.ok(steady.world.forkCoverage().present.includes("signals and stop lines"));
  const t = steady.view().tick;
  // conditions 1 and 2 pass on the fork state; condition 3 fails on the boundary channel's rules alone (the exchange is tick-keyed and can deliver arrivals and
  // vehicle failures: their predicates require no boundary), not on the signal rules
  const decided = steady.certify();
  assert.deepEqual([decided.holds, decided.failed, decided.reason],
    [false, 3, "engine-wide tick inventory (corridor-tick-inventory.mjs, linted): live (rules boundary, vehicle-failure, demand)"]);
  const { boundary_exchange, ...closedLoop } = steady.json.manifest.closed_loop;
  const unbounded = { ...steady.json, manifest: { ...steady.json.manifest, closed_loop: closedLoop } };
  assert.equal(TICK_AUDIT.inert({ json: unbounded, checkpoint: steady.view() }, null, Infinity).inert, true, "steady signals are inert");
  // a transition pending inside the run (green at t + 50): the signal rules are live too, and the round-2 signal entry fails first
  const pending = signalWorld(duration => [["red", 0, t + 50], ["green", t + 50, duration + 1]]);
  const refused = pending.certify();
  assert.deepEqual([refused.holds, refused.failed], [false, 3]);
  assert.match(refused.reason, /^signal plans .*: live$/);
  const audit = TICK_AUDIT.inert({ json: pending.json, checkpoint: pending.view() }, null, Infinity);
  assert.deepEqual(audit.rules.filter(rule => ["boundary", "signals", "control-schedule", "signals-or-stop-controls"].includes(rule)).sort(),
    ["boundary", "control-schedule", "signals", "signals-or-stop-controls"]);
  // a transition past the duration is no transition of the run; one at the duration itself is (the last step reads that tick)
  const inertWith = intervals => TICK_AUDIT.inert({ json: { ...unbounded, signalIntervals: intervals.map(([state, tick, until_tick]) => ({ signal_group_id: "far-light", tick, until_tick, state })) },
    checkpoint: steady.view() }, null, Infinity).inert;
  const duration = steady.json.manifest.duration_ticks;
  assert.equal(inertWith([["red", 0, duration + 1], ["green", duration + 1, duration + 2]]), true);
  assert.equal(inertWith([["red", 0, duration], ["green", duration, duration + 1]]), false);
  assert.equal(inertWith([["yellow", 0, duration + 1]]), true, "a steady yellow without yellow commitment has no onset in the window");
  assert.equal(inertWith([]), false, "a signal group with no interval over the window is not steady");
});

test("held_rest audited mode counterexamples: a live tick rule fails condition 3, an unbounded d_read with traffic outside the closure fails condition 2", () => {
  const [[, p1, live1], , , , [, p5, live5]] = positiveCases();
  // weather present (an empty volume list): the weather rule's predicate is feature absence, so the tick inventory is live
  const weather = { ...sceneOf(p1).json, weather: { volumes: [] } };
  const rw = lookahead({ row: p1, scene: weather, live: live1(), verify: verifyBoth, heldRest: "audited", horizon: 2 });
  assert.equal(rw.heldRest[0]?.failed, 3, JSON.stringify(rw.heldRest));
  assert.match(rw.heldRest[0].reason, /^weather .*: live$/); // the round-2 weather entry is checked first; the audit agrees:
  assert.notEqual(rw.endKind, "held_rest");
  const audit = TICK_AUDIT.inert({ json: weather, checkpoint: live1().world.checkpointExactFlow() }, null, Infinity);
  assert.deepEqual([audit.inert, audit.rules], [false, ["weather"]]);
  // range sensors present (no sensor listed: no finite range): d_read is unbounded, and P5 has a body outside the closure
  const sensed = { ...sceneOf(p5).json, range_sensors: {} };
  const rs = lookahead({ row: p5, scene: sensed, live: live5(), verify: verifyBoth, heldRest: "audited", horizon: 2 });
  assert.equal(rs.heldRest[0]?.failed, 2, JSON.stringify(rs.heldRest));
  assert.match(rs.heldRest[0].reason, /^d_read unbounded \(sensors\)/);
  assert.notEqual(rs.endKind, "held_rest");
  // the audit entries the certificate uses are the linted modules' own
  assert.equal(TICK_AUDIT.inert, tickInventoryInert);
  assert.equal(READ_RANGE_AUDIT.dRead, dRead);
});

test("held_rest P6 (provisional), real run: a tier-2 plan ends held_rest; on two-approach geometry its component dissolves before k* (no re-validation is reachable)", t => {
  // two committed bodies (b0 on the feeder, c-ramp) make tier 1 empty; b-feeder, harness-held at rest behind sigma behind b0, is a member that never clears
  const row = variant(base, "P6", [["b0", "feeder", 27, 10], ["b-feeder", "feeder", 18, 0], ["c-ramp", "ramp", 20, 10]], { steps: 120 });
  const lift = 100;
  const run = runArbiter(row, { heldRest: "provisional", levels: step => new Map(step < lift ? [["b-feeder", 0]] : []) });
  const plan = run.decisions.find(entry => entry.tier === 2);
  assert.ok(plan, JSON.stringify(run.decisions.slice(0, 3)));
  assert.equal(plan.endKind, "held_rest");
  const kStar = plan.step + plan.k;
  const lastArbitrated = Math.max(...run.decisions.map(entry => entry.step));
  assert.ok(lastArbitrated < kStar, "the region has fewer than two involved approaches before k*");
  assert.deepEqual(run.heldRestChecks, []);
  assert.notEqual(run.ended, "contact");
  t.diagnostic(`P6: plan at step ${plan.step} (${plan.label}), k* = ${kStar}; last arbitrated step ${lastArbitrated}: the component dissolves first`);
});

for (const mode of ["provisional", "audited"]) test(`held_rest P6 (${mode}), real run with a held body on each approach: re-validation from k* with every probe charged, a precondition change fails the certificate, the lifted hold re-arbitrates before motion`, t => {
  // two committed leaders (b0 on the feeder, c-ramp) make tier 1 empty at step 0; behind them b-feeder and c-held are harness-held at rest behind sigma and inside the
  // hold distance (H = 17), so both approaches stay involved after the leaders clear and the component persists past k*
  const row = variant(base, "P6b", [["b0", "feeder", 27, 10], ["b-feeder", "feeder", 18, 0], ["c-ramp", "ramp", 20, 10], ["c-held", "ramp", 13.5, 0]], { hold: 17, steps: 160 });
  const lift = 120, at = 100;
  const levels = step => new Map(step < lift ? [["b-feeder", 0], ["c-held", 0]] : []);
  let live = null;
  const run = runArbiter(row, { heldRest: mode, levels, onStepStart: (step, state) => { if (step === at) live = { ...state, world: cloneWorld(state.world, sceneOf(row).json).world }; } });
  const plan = run.decisions.find(entry => entry.tier === 2);
  assert.ok(plan, JSON.stringify(run.decisions.slice(0, 3)));
  assert.equal(plan.endKind, "held_rest");
  const kStar = plan.step + plan.k;
  assert.ok(kStar < at, `k* ${kStar}`);
  // (1) the certificate is re-validated at every real step start from k* while the hold lasts; each probe is one step charged to B_steps
  assert.deepEqual(run.heldRestChecks.map(check => check.step), Array.from({ length: lift - kStar }, (_, index) => kStar + index));
  assert.ok(run.heldRestChecks.every(check => check.holds && check.probe === 1), JSON.stringify(run.heldRestChecks.find(check => !check.holds)));
  // (2) a precondition change fails the certificate at a re-validated step (the real state at step `at`)
  const members = live.state.plans.get("out").members;
  const certificate = changes => heldRestCertificate({ row, world: live.world, agents: live.previous, completed: live.completed, step: at, levels: live.levels, members, state: live.state,
    ledger: live.ledger, replayCaps: replayArbitration(row), budget: { steps: 10, candidates: 10 }, mode, ...changes });
  assert.equal(certificate({}).holds, true, certificate({}).reason);
  const lifted = certificate({ levels: new Map([["b-feeder", 0]]) });
  assert.deepEqual([lifted.holds, lifted.failed], [false, 1], lifted.reason);
  const joined = withExtra(row, live, [{ ...extraCar("joiner", "feeder", 4, 6), end_lane_id: "out", route_lane_ids: ["feeder", "out"] }]);
  const withJoiner = certificate({ world: joined.world, agents: joined.previous });
  assert.deepEqual([withJoiner.holds, withJoiner.failed], [false, 4], withJoiner.reason); // a moving body on the feeder is inside the closure: the probe changes its state
  const overBudget = certificate({ budget: { steps: 0, candidates: 10 } });
  assert.deepEqual([overBudget.holds, overBudget.failed], [false, 4], overBudget.reason);
  // (3) the hold lifts at `lift`: the plan is invalidated at that step start, before motion, and the component is arbitrated afresh (no replay from then on)
  assert.deepEqual(run.invalidations.filter(entry => entry.step >= kStar), [{ step: lift, target: "out", kind: "input", reason: "level change" }]);
  assert.ok(!run.decisions.some(entry => entry.step >= lift && entry.tier === "replay"));
  assert.notEqual(run.ended, "contact");
  t.diagnostic(`P6b (${mode}): plan at step ${plan.step}, k* = ${kStar}; ${run.heldRestChecks.length} re-validations (${run.heldRestChecks.reduce((sum, check) => sum + check.probe, 0)} probe steps charged); ` +
    `joiner: condition ${withJoiner.failed} (${withJoiner.reason}); decisions at ${lift}: ${JSON.stringify(run.decisions.filter(entry => entry.step === lift).map(entry => entry.tier))}`);
});

test("shared-key inventory lint (rev 5.6; integration round 2): every field of the world's complete data state (forkStateForTest, which the held_rest certificate reads) and of the arbiter state is inventoried", () => {
  // the certificate reads the fork state since integration round 2 (it no longer reads the exact checkpoint): every top-level field it returns is inventoried
  // (forkStateForTest returns every field on every world: its D1 test compares a fork with a control world through it)
  const world = liveAt(scene("c-aq6/exclusive/hold14/bf25"), 1).world;
  const keys = new Set(Object.keys(certificateState(world).state));
  assert.ok(keys.size >= 30, [...keys].join(","));
  for (const key of [...keys, "locks", "plans"]) assert.ok(Object.hasOwn(SHARED_KEY_INVENTORY, key), `uninventoried shared key ${key}`);
});

test("tier 3 (rev 5.7 F1): command-faithful envelopes: a brake cap acts only upstream of the release point (the seam); past it hi is the free rollout, lo brakes only with a possible leader", () => {
  const half = 4.63 / 2, body = { id: "x", front: 22, speed: 10, capability: 4, acceleration: 2.4, cruise: 10, seamFront: 30 };
  const braked = commandEnvelope(body, { kind: "B", K: 60, braked: true });
  assert.ok(braked.releasedAt > 0);
  assert.ok(braked.hi[braked.releasedAt] - half >= 30 && braked.hi[braked.releasedAt - 1] - half < 30, "released when the centre reaches the seam");
  for (let k = 0; k <= braked.releasedAt; k++) assert.equal(braked.lo[k], braked.hi[k], "capped: braking at capability (lo = hi)");
  assert.ok(braked.hiSpeed[60] > braked.hiSpeed[braked.releasedAt], "past the release: free rollout, not a stop");
  assert.equal(braked.loSpeed[60], 0, "a possible leader: lo still brakes");
  const unled = commandEnvelope(body, { kind: "B", K: 60, braked: false });
  assert.deepEqual(unled.lo, unled.hi, "no other engine rule brakes it: lo is the free rollout too");
  const stoppable = commandEnvelope({ ...body, front: 10 }, { kind: "B", K: 60 });
  assert.equal(stoppable.releasedAt, null, "a body that stops before its seam is never released");
  assert.ok(stoppable.hi[60] - half < 30);
  assert.equal(commandEnvelope({ ...body, front: 10 }, { kind: "Y_B", K: 60, releaseHi: 5 }).releasedAt, 5, "Y_B: released when its predecessors can have cleared");
});

test("table 4.8 per pair (rev 5.7 F1): every restore-committed contact is exogenous under the oracle's contact rule (no candidate plan avoids contact or overlap at any step since the restore)", t => {
  for (const row of corpusScenes({ tier: "core", families: ["restore-committed"], raw: true })) for (const reversed of [false, true]) {
    const order = row.vehicles.map((_, index) => index);
    const result = contactClassification(row, { order: reversed ? order.toReversed() : order });
    assert.equal(result.ended, "contact", row.id);
    assert.deepEqual(result.contacts.map(entry => [entry.pair, entry.onset]), [[["b-feeder", "c-ramp"], "exogenous"]], row.id);
    assert.ok(result.avoidable.every(entry => entry === null), JSON.stringify(result.avoidable));
  }
  // diagnostic reading: on engine vehicle_contact alone (no footprint rule) the contact is now unavoidable as well. Before the merge of g27-1b-fork-f2-ccd1 it was avoidable
  // until step 4 (c-ramp yielding behind b-feeder: "model", 4, "b-feeder:P c-ramp:Y_B"), because the overlap that makes it unavoidable, the single-box footprint at the
  // 90-degree polyline corner (a few cm), was not reported by the engine; C-CD1 (shared-route contact scope) now reports it, so both readings agree
  const engineOnly = contactClassification(scene("restore-committed/exclusive"), { overlap: false });
  assert.deepEqual([engineOnly.contacts[0].onset, engineOnly.contacts[0].lastAvoidable, engineOnly.contacts[0].by], ["exogenous", null, null]);
  t.diagnostic(`engine contacts only: avoidable at steps ${engineOnly.avoidable.map((entry, step) => entry ? step : null).filter(step => step !== null).join(",")}`);
});

test("newcomers during replay (rev 5.7 F3, H17): appended as tail only if stoppable, FIFO-consistent and lock-consistent; otherwise refused and the plan is unchanged", () => {
  const row = scene("c-cd1/exclusive/17"), { routes } = sceneOf(row);
  let problem = null;
  playPlan(row, new Map(), { steps: 80, onStep: (step, state) => {
    if (problem) return;
    const found = regionProblems(row, state.previous).find(entry => entry.bodies.has("b2") && entry.bodies.has("b-feeder"));
    if (found) problem = found;
  } });
  assert.ok(problem, "b2 joins the component");
  const facts = { isInvolved: (id, target) => target === problem.target && problem.bodies.has(id), hasCleared: () => false };
  const planOf = members => ({ members: new Set(members), rows: [], controller: createController({ controls: new Map(), routes }), endKind: "clear" });
  const others = [...problem.bodies.keys()].filter(id => id !== "b2");
  // appended: a Y row at sigma behind every member on the other approach; the plan's members and controller grow
  const plan = planOf(others), state = { locks: Object.freeze([]), plans: new Map() };
  assert.deepEqual(appendNewcomers({ problem, plan, state, facts, step: 1, routes }), { ids: ["b2"], why: "tail" });
  assert.ok(plan.members.has("b2"));
  const added = plan.rows.at(-1);
  assert.deepEqual([added.id, added.action, added.line, added.predecessors], ["b2", "Y", problem.bodies.get("b2").sigma, others.filter(id => problem.bodies.get(id).approach !== problem.bodies.get("b2").approach)]);
  assert.ok(plan.controller.controls.has("b2"));
  // (1) a newcomer that cannot stop before sigma
  const fast = Object.defineProperties({ ...problem }, { bodies: { value: new Map([...problem.bodies, ["b2", { ...problem.bodies.get("b2"), front: problem.bodies.get("b2").sigma - 1, speed: 10 }]]) },
    queues: { value: problem.queues } });
  const refused1 = planOf(others);
  assert.equal(appendNewcomers({ problem: fast, plan: refused1, state: { locks: Object.freeze([]), plans: new Map() }, facts, step: 1, routes }), null);
  assert.match(refused1.refusal, /condition 1/);
  assert.ok(!refused1.members.has("b2"));
  // (2) FIFO: a stoppable newcomer ahead of a member on its approach (b-feeder, made stoppable behind sigma, ahead of member b2)
  const ahead = Object.defineProperties({ ...problem }, { bodies: { value: new Map([...problem.bodies, ["b-feeder", { ...problem.bodies.get("b-feeder"),
    front: problem.bodies.get("b-feeder").sigma - 0.5, speed: 0 }]]) }, queues: { value: problem.queues } });
  const refused2 = planOf([...problem.bodies.keys()].filter(id => id !== "b-feeder"));
  assert.equal(appendNewcomers({ problem: ahead, plan: refused2, state: { locks: Object.freeze([]), plans: new Map() }, facts, step: 1, routes }), null);
  assert.match(refused2.refusal, /FIFO/);
  // (2) locks: the newcomer already holds a lock
  const refused3 = planOf(others);
  const locked = { locks: Object.freeze([Object.freeze({ id: "b2", target: problem.target, action: "P", line: null, predecessors: Object.freeze([]), since: 0 })]), plans: new Map() };
  assert.equal(appendNewcomers({ problem, plan: refused3, state: locked, facts, step: 1, routes }), null);
  assert.match(refused3.refusal, /holds a lock/);
});

// Q12 option 1 (LEAD) adopted by the user (2026-12-03, spec 14). Before LEAD the 6 bf=29.6/5 b2=17.6/10 cf=17 scenes failed: every A candidate rejected at every step,
// tier 3 B for all, then a real b2->b-feeder contact at step 19 (C-CD1 SAT 0.09 m). With LEAD each commits b-feeder LEAD(8, 15) at step 0 (rev 4's AL member) and completes.
test("A5 on the 7 K1 scenes (rev 5.7 section 14; Q12 option 1, LEAD): every body completes without contact (listed order; every order in the Q12 evidence doc)", t => {
  const k1 = corpusScenes({ tier: "full" }).filter(row => row.realised?.completes === "F");
  assert.equal(k1.length, 7);
  const failing = [];
  for (const row of k1) {
    const run = runArbiter(row);
    const despawned = new Set(run.frames.flatMap(key => JSON.parse(key)[0].map(text => JSON.parse(text)).filter(event => event.type === "despawn").map(event => event.agent_id)));
    const completes = run.ended !== "contact" && row.vehicles.every(([id]) => despawned.has(id));
    t.diagnostic(`${row.id}: ${completes ? "completes" : `does not complete (despawned ${[...despawned].join(",") || "none"}; stand-offs ${JSON.stringify(run.standoffs)})`}`);
    if (!completes) failing.push(row.id);
  }
  assert.deepEqual(failing, []);
});

// the 4 K1 grid scenes (realised contact F): with LEAD each commits c-ramp LEAD(8, 4) at step 2 (steps 0 and 1: no LEAD candidate verifies, tier-3 rows) and ends contact-free
test("K1 grid scenes (Q12 option 1, LEAD): the 4 bf=28.5@0.5 scenes end without contact or unreported overlap and every body completes", t => {
  const k1 = ["grid:exclusive H=10 off=1 bf=28.5@0.5", "grid:approach_following H=10 off=1 bf=28.5@0.5", "grid:exclusive H=8 off=3 bf=28.5@0.5",
    "grid:approach_following H=8 off=3 bf=28.5@0.5"].map(scene);
  assert.ok(k1.every(Boolean));
  for (const row of k1) {
    const run = runArbiter(row);
    const despawned = new Set(run.frames.flatMap(key => JSON.parse(key)[0].map(text => JSON.parse(text)).filter(event => event.type === "despawn").map(event => event.agent_id)));
    t.diagnostic(`${row.id}: ended ${run.ended}; LEAD ${JSON.stringify(run.decisions.filter(decision => decision.lead).map(decision => [decision.step, decision.lead]))}`);
    assert.equal(run.ended, "end", row.id);
    assert.equal(run.unreported.length, 0, row.id);
    assert.ok(row.vehicles.every(([id]) => despawned.has(id)), row.id);
    assert.equal(run.equality.divergences.length, 0, row.id);
  }
});

test("section 7 / A10: exactly one merge_standoff episode in each C-LV1 core scene and each of the 12 c-aq6 scenes with b-feeder at 29.99 m (predecessor and obstruction edges), both orders", t => {
  const ids = corpusScenes({ tier: "core", families: ["c-lv1", "c-aq6"], raw: true }).filter(row => row.family === "c-lv1" || row.vehicles[0][2] === 29.99).map(row => row.id);
  assert.equal(ids.length, 15);
  for (const id of ids) for (const reversed of [false, true]) {
    const row = scene(id), order = row.vehicles.map((_, index) => index);
    const run = runArbiter(row, { order: reversed ? order.toReversed() : order });
    assert.equal(run.standoffs.length, 1, `${id}: ${JSON.stringify(run.standoffs)}`);
    assert.deepEqual(run.standoffs[0].ids, ["b-feeder", "c-ramp"]);
    t.diagnostic(`${id}${reversed ? " reversed" : ""}: episode since ${run.standoffs[0].since}; with B edges enabled ${run.standoffsWithB.length}`);
  }
});

// U2 (user ruling 2026-12-03): the plays the oracle proves have no contact-free member (corridor-merge-oracle-results.mjs "nnn---": c-cd1 19.9 and 19) are asserted case
// by case (pair, contact step and tick, onset by the per-pair proof) instead of "no contact". The c-cd1 /17 plays (oracle "fffsss": a contact-free member exists) keep zero
// contacts. restore-committed (oracle "nnn---", spec 6.6 "no model contact") is held to the same per-case form; see the U2 commit for that extension. Every expected
// onset is checked against the per-case proof below (restoreOnsetProof).
const UNAVOIDABLE_CONTACTS = new Map([
  ...["exclusive", "predictive_zipper", "approach_following"].flatMap(mode => [
    [`c-cd1/${mode}/19.9`, { step: 14, tick: 16, follower: "c-ramp", leader: "b-feeder", onset: "exogenous" }],
    [`c-cd1/${mode}/19`, { step: 17, tick: 19, follower: "c-ramp", leader: "b-feeder", onset: "exogenous" }],
    // merge into g27-1b-mzi (2026-12-03): this branch's prototype plays restore-committed with tier 3 B/B (rev 5.7 F1), so the one contact comes a step later than under
    // the F2 branch's round-1 prototype (step 7, tick 9 there); same pair, same proven exogenous onset
    [`restore-committed/${mode}`, { step: 8, tick: 10, follower: "b-feeder", leader: "c-ramp", onset: "exogenous" }],
  ]),
]);
const contactsOf = run => run.frames.flatMap((key, step) => JSON.parse(key)[0].map(text => JSON.parse(text)).filter(event => event.type === "vehicle_contact")
  .map(event => ({ step, tick: event.tick, follower: event.follower_id, leader: event.leader_id, onset: event.onset })));

test("corpus (families with tier-2 steps): both orders, the round trip at every step is bit-identical, no refusal, no live-vs-lookahead divergence; no contact outside the oracle-unavoidable plays", t => {
  const { families } = measureLookaheadCorpus({ families: ["c-aq6c", "c-aq7-regress", "cross", "restore-committed", "c-cd1"], roundTrip: true });
  for (const entry of families) {
    t.diagnostic(`${entry.family}: ${entry.arbitrations} tier-2 searches, verified ${entry.verified}, unknown ${JSON.stringify(entry.unknown)}, equality checks ${entry.equalityChecks}, standoffs ${entry.standoffs}`);
    assert.equal(entry.thrown, 0, entry.defects.join("\n"));
    if (entry.family !== "c-cd1" && entry.family !== "restore-committed") assert.equal(entry.contacts, 0, entry.family);
    assert.equal(entry.refused + entry.tripRefused, 0, "the corpus is cloneable");
    assert.ok(entry.tripChecks > 0);
    assert.equal(entry.unreported, 0, "C-CD1: every overlapping pair on distinct lanes has a contact event at or before the overlap");
    assert.equal(entry.tripMismatches, 0, "exact checkpoint round trip");
    assert.deepEqual(entry.divergences, { input: 0, joint: 0, model: 0 });
    assert.equal(entry.late, 0, "A16 (i) 4: arbitration.late_involvement = 0");
    assert.equal(entry.rowsRead, 0, "A16 (i) 6 (model): no member read of an outside writer");
    assert.equal(entry.unknown.inconclusive ?? 0, 0, "rev 5.7 F3: a stoppable newcomer is appended as tail, so no replay ends inconclusive");
    assert.deepEqual(entry.newcomerRefused, {}, entry.family);
    if (entry.family === "c-cd1") assert.ok(entry.appendedFork > 0, "c-cd1's b2 is appended in the forks");
  }
});

// The F2 branch's corpus test (#8) also asserts more than 500 live frames equal to their lookahead. This branch's round 2 dropped that assertion without saying so; it was
// restored as a todo (388 here: c-aq6c 32, c-aq7-regress 260, cross 96, c-cd1 0, restore-committed 0). No c-cd1 or restore-committed play commits a tier-2 plan on this
// branch's prototype, so nothing is replayed there: c-cd1 19.9 and 19 have no contact-free member (oracle "nnn"); c-cd1 17's contact-free members are stand-offs only, the
// lookahead verifies only at clearance or held_rest, and held_rest condition 1 fails there ("not behind sigma" / "not at rest"); restore-committed is tier 3 B/B
// throughout. Controller ruling (after the f4bcc3c merge): keep "> 500" and add replay fixtures, scenes in which tier 2 really commits a plan that is then replayed.
// REPLAY_FIXTURES are three full-tier scenes found by scanning the full-only families (platoon774, gapband726, grid288, r6-cramp6: 468 plays commit a tier-2 plan, all in
// grid288 and platoon774, and none diverges):
// the K1 must-complete scene that completes (its step-0 plan replayed for 19 steps) and the two grid scenes with the longest replay (23 steps). Each commits exactly one
// plan, replays it to the end of the play and adds its live frames: 388 + 40 + 48 + 48 = 524.
const REPLAY_FIXTURES = ["platoon:approach_following H=12 bf=28/10 b2=22/8 cf=17.9", "grid:exclusive H=10 off=3 bf=28.5@0.5", "grid:exclusive H=12 off=1 bf=28.5@0.5"];
test("corpus (#8, F2 branch): more than 500 live frames equal their lookahead over the tier-2 families and the replay fixtures (a committed tier-2 plan, replayed)", t => {
  const { families } = measureLookaheadCorpus({ families: ["c-aq6c", "c-aq7-regress", "cross", "restore-committed", "c-cd1"] });
  const fixtures = measureLookaheadCorpus({ tier: "full", ids: REPLAY_FIXTURES, roundTrip: true });
  assert.deepEqual([...new Set(fixtures.rows.map(row => row.id))].sort(), [...REPLAY_FIXTURES].sort());
  for (const row of fixtures.rows) {
    t.diagnostic(`${row.id} ${row.order}: tiers ${JSON.stringify(row.tiers)}, equality checks ${row.equality.checks}, round trip ${row.trips.checks}/${row.trips.mismatches}`);
    assert.equal(row.thrown, null, row.id);
    assert.equal(row.ended, "end", `${row.id} ${row.order}`);
    assert.equal(row.tiers[2], 1, `${row.id} ${row.order}: one committed tier-2 plan`);
    assert.ok(row.tiers.replay > 0 && Object.keys(row.tiers).every(tier => tier === "2" || tier === "replay"), `${row.id} ${row.order}: the plan is replayed to the end`);
    assert.ok(row.equality.checks > 0);
    assert.deepEqual(row.equality.divergences, [], "every replayed live frame equals its lookahead");
    assert.deepEqual(row.unreported, [], "C-CD1: no unreported overlap");
    assert.equal(row.trips.mismatches + row.trips.refused, 0, "exact checkpoint round trip");
  }
  const core = families.reduce((sum, entry) => sum + entry.equalityChecks, 0), replay = fixtures.rows.reduce((sum, row) => sum + row.equality.checks, 0);
  t.diagnostic(`equality checks: tier-2 families ${core}, replay fixtures ${replay}`);
  assert.ok(core + replay > 500, `${core} + ${replay}`);
});

// The onset proof of each case, from the run's own frames (Codex R60: onset stays on the follower criterion; table 4.8 needs the constraint active at the restore step).
// Exogenous only if both hold, else model:
//  (1) the constraint, the leader's body on the follower's path, was already active at the restore: the leader could no longer stop before its seam at the restore (its
//      passage is committed), or its body at the contact is where it was at the restore (it stood there from the restore on);
//  (2) the follower could not stop (capability, tau 0, the engine's discrete canStopBefore) before the actual contact boundary (its front at the contact) at the restore
//      and at every step start after it until the contact.
// The corpus approaches end at their seam, so a route front is the approach lane's s, or the approach length plus the s on "out". F2 round 7 (M8): the seam (each
// vehicle's own approach length) and dt come from the scene, and "it stood there from the restore on" is checked at every frame from the restore to the contact.
const restoreOnsetProof = (row, run, contact) => {
  const half = corridorVehicleFootprint("car").length_m / 2, braking = corridorVehicleBraking("car"), json = oracleSceneJson(row), dt = json.manifest.step_ns / 1e9;
  const approach = id => row.vehicles.find(vehicle => vehicle[0] === id)[1];
  const seamOf = id => {
    const points = json.map.lanes.find(lane => lane.id === approach(id)).centerline_m;
    return points.slice(1).reduce((sum, point, index) => sum + Math.hypot(...point.map((value, axis) => value - points[index][axis])), 0);
  };
  const frames = run.frames.map(key => JSON.parse(key));
  const routeFront = (agents, id) => {
    const agent = agents.find(entry => entry.id === id);
    return [(agent.lane_id === approach(id) ? 0 : seamOf(id)) + agent.s_m + half, Math.hypot(...agent.velocity_mps)];
  };
  const restored = id => row.vehicles.find(vehicle => vehicle[0] === id).slice(2, 4);
  const [leaderFront, leaderSpeed] = restored(contact.leader);
  const stood = frames.slice(0, contact.step + 1).every(([, agents]) => Math.abs(routeFront(agents, contact.leader)[0] - leaderFront) <= 1e-9);
  const active = !canStopBefore(seamOf(contact.leader) - leaderFront, leaderSpeed, braking, dt, 0, 1e-9) || stood;
  const boundary = routeFront(frames[contact.step][1], contact.follower)[0];
  const starts = [restored(contact.follower), ...frames.slice(0, contact.step).map(([, agents]) => routeFront(agents, contact.follower))];
  const unable = starts.every(([front, speed]) => !canStopBefore(boundary - front, speed, braking, dt, 0, 1e-9));
  return { active, unable, onset: active && unable ? "exogenous" : "model" };
};

test("U2: each oracle-unavoidable play (c-cd1 19.9 and 19, restore-committed) has exactly its one contact, in both orders: the pair, the step and tick, and the onset the per-pair proof gives", () => {
  const rows = corpusScenes({ tier: "core", families: ["c-cd1", "restore-committed"], raw: true }).filter(row => UNAVOIDABLE_CONTACTS.has(row.id));
  assert.equal(rows.length, 9);
  for (const row of rows) {
    const listed = row.vehicles.map((_, index) => index);
    for (const order of [listed, listed.toReversed()]) {
      const run = runArbiter(row, { order });
      assert.equal(run.ended, "contact", row.id);
      const contacts = contactsOf(run);
      assert.deepEqual(contacts, [UNAVOIDABLE_CONTACTS.get(row.id)], `${row.id} order ${order.join("")}`);
      // the expected onset is the proof's: both parts hold in every case here (c-cd1: b-feeder stands at its seam from the restore; restore-committed: c-ramp is
      // committed at the restore), so exogenous
      assert.deepEqual(restoreOnsetProof(row, run, contacts[0]), { active: true, unable: true, onset: UNAVOIDABLE_CONTACTS.get(row.id).onset }, `${row.id} order ${order.join("")}`);
    }
  }
});

test("U2: the c-cd1 /17 plays (the oracle has a contact-free member) have no contact, in both orders (a known gap of the F2 branch's round-1 prototype; not loosened)", () => {
  const rows = corpusScenes({ tier: "core", families: ["c-cd1"], raw: true }).filter(row => row.id.endsWith("/17"));
  assert.equal(rows.length, 3);
  const found = [];
  for (const row of rows) {
    const listed = row.vehicles.map((_, index) => index);
    for (const order of [listed, listed.toReversed()]) found.push(...contactsOf(runArbiter(row, { order })).map(contact => ({ id: row.id, order: order.join(""), ...contact })));
  }
  assert.deepEqual(found, []);
});

// --- LEAD (Q12 option 1, user decision 2026-12-03; spec 14) ----------------------------------------------------------------------------------------------------------
const K1_FAILING = "platoon:exclusive H=10 bf=29.6/5 b2=17.6/10 cf=17";

test("LEAD grid: rev 4's AL grid and order (the oracle's LEAD_CONTROLS) without c = 0: c in {2, 5, 8} m/s for t in {2, 4, 7, 10, 15} steps; the trigger is every A candidate rejected", () => {
  // c = 0 stops the priority car; the user approved "the priority car keeps moving at a capped speed" (controller ruling 2026-12-03)
  assert.deepEqual(LEAD_GRID.map(({ c, t }) => [c, t]), LEAD_CONTROLS.filter(control => control && control.c > 0).map(({ c, t }) => [c, t]));
  assert.deepEqual(LEAD_GRID.map(({ c, t }) => [c, t]), [2, 5, 8].flatMap(c => [2, 4, 7, 10, 15].map(t => [c, t])));
  assert.ok(LEAD_GRID.every(({ c }) => c > 0));
  const stat = (rejected, extra = {}) => ({ verified: false, unknown: null, tried: 3, rejected, ...extra });
  assert.equal(leadTriggered(stat({ vehicle_contact: 2, overlap: 1 }), 3), true, "every candidate rejected (contact, overlap, model physical overrun)");
  assert.equal(leadTriggered(stat({ vehicle_contact: 2 }, { unknown: "horizon" }), 3), false, "a K_max unknown is not a trigger");
  assert.equal(leadTriggered(stat({ vehicle_contact: 2 }, { unknown: "budget" }), 3), false, "a budget end (timeout) is not a trigger");
  assert.equal(leadTriggered(stat({ vehicle_contact: 2 }, { tried: 2 }), 3), false, "an untried candidate is not a proof");
  assert.equal(leadTriggered(stat({}, { tried: 0 }), 0), false, "no candidate is not a proof");
  assert.equal(leadTriggered(stat({ vehicle_contact: 3 }, { verified: true }), 3), false);
});

test("LEAD is not considered on unknown: a harness hold ending searches at K_max (c-aq6), and a budget end on a K1 scene, never reach LEAD", () => {
  // c-aq6 (b-feeder held at 0 by a harness scene action until step 40): while held the searches end unknown at K_max (an external hold), and LEAD is not considered.
  // After the release (nose to nose, the G26 stand-off) every A candidate is rejected, LEAD is considered, none verifies, and tier 3 applies as before.
  const held = runArbiter(scene(corpusScenes({ tier: "core", families: ["c-aq6"], raw: true }).find(row => row.vehicles[0][2] === 29.99).id));
  const during = held.searches.filter(search => search.step < 40), after = held.searches.filter(search => search.step >= 40);
  assert.ok(during.length > 0 && during.every(search => search.unknown === "horizon" && !search.lead.considered && search.lead.tried === 0), "the hold: unknown, no LEAD");
  assert.ok(after.length > 0 && after.every(search => search.lead.considered && search.lead.verified === null), "after the release: proven rejections, no LEAD verifies");
  assert.ok(held.decisions.every(decision => !decision.lead && decision.tier !== 2));
  // the same K1 scene that LEAD completes, with B_steps = 100: at step 0 the budget ends the A pass after 6 of 8 candidates (a timeout), so LEAD is not considered
  // and the step falls back to tier "unknown"; LEAD is considered only in searches whose A candidates were all tried and rejected
  const starved = runArbiter(scene(K1_FAILING), { budget: () => ({ steps: 100, candidates: HARD_LIMIT }) });
  const rejectedA = search => Object.values(search.rejected).reduce((sum, count) => sum + count, 0);
  const timedOut = starved.searches.filter(search => rejectedA(search) < search.count);
  assert.equal(starved.searches[0].step, 0);
  assert.ok(timedOut.includes(starved.searches[0]) && starved.decisions.find(decision => decision.step === 0).tier === "unknown");
  assert.ok(timedOut.every(search => search.unknown === "budget" && !search.lead.considered && search.lead.tried === 0), "a budget end is not a trigger");
  assert.ok(starved.searches.every(search => !search.lead.considered || rejectedA(search) === search.count));
  // with A verifying (the K1 scene that completes on A alone) LEAD is not considered either
  const plain = runArbiter(scene("platoon:approach_following H=12 bf=28/10 b2=22/8 cf=17.9"));
  assert.ok(plain.searches.every(search => !search.lead.considered));
});

test("LEAD acceptance: a LEAD candidate is adopted only if the same lookahead verifies it; rejected ones are not; with none verified tier 3 applies as before", () => {
  // the K1 scene: every A candidate rejected at step 0 (contact or model physical overrun), then the LEAD candidates in order; the ones before b-feeder LEAD(8, 15) are
  // rejected by the lookahead and not committed; LEAD(8, 15) verifies (clearance) and is the committed plan
  const run = runArbiter(scene(K1_FAILING));
  const [first] = run.searches;
  assert.equal(first.step, 0);
  assert.equal(Object.values(first.rejected).reduce((sum, count) => sum + count, 0), first.count, "every A candidate rejected");
  assert.equal(first.lead.considered, true);
  assert.deepEqual(first.lead.verified, { id: "b-feeder", c: 8, t: 15 });
  assert.equal(Object.values(first.lead.rejected).reduce((sum, count) => sum + count, 0), first.lead.tried - 1, "every LEAD candidate before it was rejected");
  assert.ok(first.lead.tried > 1);
  const committed = run.decisions.filter(decision => decision.tier === 2);
  assert.equal(committed.length, 1);
  assert.deepEqual(committed[0].lead, { id: "b-feeder", c: 8, t: 15 });
  assert.equal(committed[0].endKind, "clear");
  assert.ok(run.decisions.every(decision => decision.tier === 2 || decision.tier === "replay"));
  assert.equal(run.ended, "end");
  assert.equal(run.equality.divergences.length, 0, "the replayed LEAD plan's live frames equal its lookahead");
  // the K1 grid scene: at steps 0 and 1 no LEAD candidate verifies (rejected, or one unknown at K_max): the step falls back to the tier-3 plan, as before LEAD
  const grid = runArbiter(scene("grid:exclusive H=10 off=1 bf=28.5@0.5"));
  for (const step of [0, 1]) {
    const search = grid.searches.find(entry => entry.step === step), decision = grid.decisions.find(entry => entry.step === step);
    assert.ok(search.lead.considered && search.lead.verified === null, `step ${step}`);
    assert.ok(decision.tier !== 2 && decision.rows?.length > 0, `step ${step}: tier ${decision.tier}, the tier-3 rows`);
  }
  assert.equal(grid.ended, "end");
});
