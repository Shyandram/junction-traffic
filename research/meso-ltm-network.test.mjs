import assert from "node:assert/strict";
import test from "node:test";

import { MesoLtmNetwork } from "./meso-ltm-network.mjs";
import { restoreMeso, restoreMesoForWindow } from "./exploration-checkpoint.mjs";
import { MesoNetwork } from "./meso-network.mjs";

// Small integer parameters; every expected tick below is derived by hand from the LTM conditions (spec §4.1,
// Corthout 2012 eqs. A.1–A.4): a trip leaves L/v_f after entering, a section releases at most C·Δt, and space freed at
// the downstream end reaches the upstream end L/w later (the travelling hole).
const section = (id, successor_id = null, settings = {}) => ({
  id, successor_id, storage: 2, travel_ticks: 1, headway_ticks: 1, hole_ticks: null, ...settings,
});
const trip = (id, extra = {}) => ({ id, type: "car", request_tick: 1, ...extra });
const arrival = (id, entry_section_id, extra = {}) => ({ ...trip(id, extra), entry_section_id });

// Runs `ticks` steps; command(tick) gives each step's command. Returns the frames.
function run(network, ticks, command = () => ({})) {
  const frames = [];
  for (let k = 0; k < ticks; k++) frames.push(network.step(command(network.observe().tick + 1)));
  return frames;
}
const departureTicks = frames => frames.flatMap(frame => frame.departures.map(() => frame.tick));
const exitTicks = (frames, sectionId) => frames.flatMap(frame => frame.exits.filter(row => row.section_id === sectionId).map(() => frame.tick));
const transferTicks = (frames, from, to) => frames.flatMap(frame =>
  frame.transfers.filter(row => row.from_section_id === from && row.to_section_id === to).map(() => frame.tick));

test("free flow: a lone trip leaves travel_ticks after entering", () => {
  const road = new MesoLtmNetwork([section("a", "b", { travel_ticks: 3, storage: 5, hole_ticks: 2 }),
    section("b", null, { travel_ticks: 4, storage: 5, hole_ticks: 2 })]);
  const frames = run(road, 12, tick => ({ arrivals: tick === 1 ? [arrival("x", "a")] : [], outlet_capacity: 1 }));
  assert.equal(frames[0].observation.in_sections, 1, "admitted on its arrival tick 1");
  assert.deepEqual(transferTicks(frames, "a", "b"), [1 + 3]);
  assert.deepEqual(departureTicks(frames), [1 + 3 + 4]);
  assert.deepEqual(frames[7].departures, [trip("x")]);
});

test("discharge never exceeds one trip per headway_ticks", () => {
  const road = new MesoLtmNetwork([section("a", null, { storage: 100, travel_ticks: 2, headway_ticks: 3, hole_ticks: 4 })]);
  const arrivals = Array.from({ length: 10 }, (_, k) => arrival(`x${k}`, "a"));
  // Entries are spaced by the entry headway (1, 4, …, 28); the outlet opens at 41 when every trip is ready.
  const frames = run(road, 80, tick => ({ arrivals: tick === 1 ? arrivals : [], outlet_capacity: tick >= 41 ? 10 : 0 }));
  const admitted = frames.filter((frame, k) => frame.observation.in_sections > (frames[k - 1]?.observation.in_sections ?? 0)).map(frame => frame.tick);
  assert.deepEqual(admitted, Array.from({ length: 10 }, (_, k) => 1 + 3 * k), "entries also one per headway_ticks");
  const ticks = departureTicks(frames);
  assert.equal(ticks.length, 10);
  assert.equal(ticks[0], 41);
  assert.deepEqual(ticks.slice(1).map((tick, k) => tick - ticks[k]), Array(9).fill(3));
  assert.deepEqual(frames.map(frame => frame.departures.map(row => row.id)).flat(), arrivals.map(row => row.id));
});

test("space released by an exit reaches the upstream end hole_ticks later", () => {
  const T = 21;
  const jam = (holes, Network = MesoLtmNetwork) => {
    const settings = holes ? { hole_ticks: 5 } : Network === MesoLtmNetwork ? { hole_ticks: null } : {};
    const sections = [section("a", "b", { storage: 3, ...settings }), section("b", null, settings)];
    if (Network === MesoNetwork) for (const row of sections) delete row.hole_ticks;
    const road = new Network(sections);
    const arrivals = ["x1", "x2", "x3", "x4"].map(id => arrival(id, "a"));
    const frames = run(road, 40, tick => ({ arrivals: tick === 1 ? arrivals : [], outlet_capacity: tick >= T ? 1 : 0 }));
    assert.deepEqual(frames[T - 2].observation.sections.map(row => row.occupancy), [2, 2], "b jammed before T");
    assert.deepEqual(departureTicks(frames).slice(0, 2), [T, T + 1]);
    return transferTicks(frames, "a", "b").filter(tick => tick >= T)[0];
  };
  assert.equal(jam(true), T + 5);
  assert.equal(jam(false), T);
  // The FIFO MesoNetwork gives the space back in the same tick: the spec §3.1 defect the holes fix.
  assert.equal(jam(false, MesoNetwork), T);
});

test("a jam clears upstream one hole time per section", () => {
  const settings = { storage: 2, travel_ticks: 1, headway_ticks: 1, hole_ticks: 5 };
  const road = new MesoLtmNetwork([section("s1", "s2", settings), section("s2", "s3", settings),
    section("s3", "s4", settings), section("s4", null, settings)]);
  const T = 60;
  const arrivals = Array.from({ length: 12 }, (_, k) => arrival(`x${k}`, "s1"));
  const frames = run(road, 100, tick => ({ arrivals: tick === 1 ? arrivals : [], outlet_capacity: tick >= T ? 1 : 0 }));
  const before = frames[T - 2].observation;
  assert.deepEqual(before.sections.map(row => [row.occupancy, row.holes]), [[2, 0], [2, 0], [2, 0], [2, 0]]);
  assert.equal(before.pending, 4);
  const admitted = frames.filter((frame, k) => frame.tick >= T && frame.observation.pending < frames[k - 1].observation.pending);
  // The backward wave: L/w per section, four sections between the outlet and the entry.
  assert.equal(admitted[0].tick, T + 4 * 5);
  assert.deepEqual([1, 2, 3].map(k => transferTicks(frames, `s${k}`, `s${k + 1}`).find(tick => tick >= T)), [T + 15, T + 10, T + 5]);
});

test("entry slots subtract travelling holes", () => {
  const road = new MesoLtmNetwork([section("a", null, { storage: 4, hole_ticks: 5 })]);
  // Ticks 1–3 admit x1–x3 (one per entry headway); each is ready one tick later and leaves while the outlet is open.
  const first = road.step({ arrivals: ["x1", "x2", "x3"].map(id => arrival(id, "a")) });
  assert.deepEqual(first.observation.entry_slots, { a: 4 - 1 - 0 - 2 });
  const frames = run(road, 3, () => ({ outlet_capacity: 1 }));
  assert.deepEqual(departureTicks(frames), [2, 3, 4]);
  // Tick 4: x3 has left; holes from the exits at 2, 3, 4 arrive at 7, 8, 9.
  const atFour = frames.at(-1).observation;
  assert.equal(atFour.in_sections, 0);
  assert.equal(atFour.holes, 3);
  assert.deepEqual(atFour.sections.map(row => row.holes), [3]);
  assert.deepEqual(atFour.entry_slots, { a: 1 });
  assert.equal(atFour.first_entry_slots, 1);
  const later = run(road, 3);
  assert.deepEqual(later.map(frame => frame.observation.entry_slots.a), [1, 1, 2]);
  assert.deepEqual(later.map(frame => frame.observation.holes), [3, 3, 2]);
  // A waiting trip counts against the slots, and a closed entry has none.
  const waiting = road.step({ arrivals: ["y1", "y2", "y3"].map(id => arrival(id, "a")) });
  assert.deepEqual([waiting.observation.in_sections, waiting.observation.pending, waiting.observation.holes], [1, 2, 1]);
  assert.equal(waiting.observation.entry_slots.a, 4 - 1 - 1 - 2);
  assert.equal(road.step({ closed_sections: ["a"] }).observation.entry_slots.a, 0);
  // An unbounded source reports null slots.
  const source = new MesoLtmNetwork([section("src", "a", { storage: null }), section("a")]);
  assert.deepEqual(source.step({ arrivals: [arrival("z", "src")] }).observation.entry_slots, { src: null, a: 2 });
});

test("routes diverge per trip and may end at a section that has successors", () => {
  const road = new MesoLtmNetwork([
    { ...section("a", undefined, { storage: 4 }), successor_id: undefined, successor_ids: ["b", "c"] },
    section("b", "d", { storage: 4 }), section("c", null, { storage: 4 }), section("d", null, { storage: 4 }),
  ]);
  const routed = [
    arrival("r1", "a", { route: ["a", "b", "d"] }), arrival("r2", "a", { route: ["a", "c"] }),
    arrival("r3", "a", { route: ["a", "b"] }), arrival("u", "b"),
  ];
  const frames = run(road, 20, tick => ({ arrivals: tick === 1 ? routed : [], outlet_capacity: 4 }));
  const leftFrom = new Map();
  for (const frame of frames) {
    for (const trip of frame.departures) leftFrom.set(trip.id, frame.exits.find(row => row.trip_id === trip.id).section_id);
  }
  assert.deepEqual(Object.fromEntries(leftFrom), { r1: "d", r2: "c", r3: "b", u: "d" });
  assert.deepEqual(frames.flatMap(frame => frame.departures).find(row => row.id === "r1"), trip("r1", { route: ["a", "b", "d"] }));
  // A trip without a route cannot choose at a diverge.
  assert.throws(() => road.step({ arrivals: [arrival("v", "a")] }), /meso/);
});

test("turn headway applies only toward turn successors", () => {
  const exits = (turns) => {
    const road = new MesoLtmNetwork([
      { id: "a", successor_ids: ["b", "c"], storage: 10, travel_ticks: 1, headway_ticks: 1, hole_ticks: null,
        ...(turns ? { turn_successor_ids: ["c"], turn_headway_ticks: 4 } : {}) },
      section("b", null, { storage: 10 }), section("c", null, { storage: 10 }),
    ]);
    const targets = ["b", "c", "b", "c", "b"];
    const arrivals = targets.map((to, k) => arrival(`x${k}`, "a", { route: ["a", to] }));
    return exitTicks(run(road, 20, tick => ({ arrivals: tick === 1 ? arrivals : [] })), "a");
  };
  // x0 → b at 2; x1 → c waits 4 after the exit at 2; x2 → b 1 after 6; x3 → c 4 after 7; x4 → b 1 after 11.
  assert.deepEqual(exits(true), [2, 6, 7, 11, 12]);
  assert.deepEqual(exits(false), [2, 3, 4, 5, 6]);
});

test("held exits release nothing; a closed entry still lets occupants leave", () => {
  const road = new MesoLtmNetwork([section("a", "b"), section("b")]);
  road.step({ arrivals: ["x1", "x2"].map(id => arrival(id, "a")) });
  const held = run(road, 3, () => ({ held_exits: ["a"], outlet_capacity: 1 }));
  assert.deepEqual(held.flatMap(frame => frame.transfers), []);
  assert.deepEqual(held.at(-1).observation.sections.map(row => row.occupancy), [2, 0]);
  assert.equal(road.step({ outlet_capacity: 0 }).transfers[0].trip.id, "x1");
  // Held b (and a): nothing departs. Closed b: a cannot transfer into it, a pending trip cannot enter it, but x1 leaves.
  const heldB = road.step({ held_exits: ["a", "b"], outlet_capacity: 1 });
  assert.deepEqual([heldB.departures, heldB.transfers], [[], []]);
  const closed = road.step({ arrivals: [arrival("local", "b")], closed_sections: ["b"], outlet_capacity: 1 });
  assert.deepEqual(closed.departures, [trip("x1")]);
  assert.deepEqual(closed.transfers, []);
  assert.deepEqual([closed.observation.pending, closed.observation.entry_slots.b], [1, 0]);
  assert.deepEqual(closed.observation.sections.map(row => [row.occupancy, row.entry_closed]), [[1, false], [0, true]]);
  const open = road.step({ outlet_capacity: 1 });
  assert.deepEqual(open.transfers.map(row => row.trip.id), ["x2"]);
  assert.equal(open.observation.pending, 1, "the transfer used b's entry this tick");
  assert.equal(road.step({ outlet_capacity: 0 }).observation.pending, 0);
});

test("blocked headway is off by default and applies once after a blocked lead is released", () => {
  const exits = (blocked_headway_ticks) => {
    const road = new MesoLtmNetwork([section("a", "b", { storage: 3, ...(blocked_headway_ticks ? { blocked_headway_ticks } : {}) }),
      section("b", null, { storage: 1 })]);
    const frames = run(road, 15, tick => ({ arrivals: tick === 1 ? ["x1", "x2", "x3"].map(id => arrival(id, "a")) : [],
      outlet_capacity: tick >= 5 ? 1 : 0 }));
    return exitTicks(frames, "a");
  };
  // x1 → b at 2. x2 is ready at 3 but b is full: blocked since 3. b frees at 5.
  assert.deepEqual(exits(undefined), [2, 5, 6]);
  // With blocked_headway_ticks 6, x2 waits until 2 + 6 = 8; x3 then goes 1 tick later on the normal headway.
  assert.deepEqual(exits(6), [2, 8, 9]);
});

test("requested equals pending plus in-section plus departed every tick", () => {
  // The merge grants alternate between ready approaches (round robin, spec §6.7), FIFO within each.
  const merge = new MesoLtmNetwork([section("west", "exit", { storage: 3 }), section("ramp", "exit", { storage: 3 }), section("exit", null, { storage: 1 })]);
  const order = run(merge, 20, tick => ({ arrivals: tick === 1 ? ["w1", "w2", "w3", "r1", "r2", "r3"].map(id => arrival(id, id[0] === "w" ? "west" : "ramp")) : [],
    outlet_capacity: 1 })).flatMap(frame => frame.departures.map(row => row.id));
  assert.deepEqual(order, ["w1", "r1", "w2", "r2", "w3", "r3"]);
  const road = new MesoLtmNetwork([section("west", "exit", { storage: 3, hole_ticks: 3 }),
    section("ramp", "exit", { storage: 2, hole_ticks: 2, headway_ticks: 2 }), section("exit", null, { storage: 4, hole_ticks: 4, travel_ticks: 2 })]);
  let requested = 0;
  let departed = 0;
  for (let tick = 1; tick <= 200; tick++) {
    const arrivals = [];
    if (tick % 2 === 0) arrivals.push(arrival(`w${tick}`, "west"));
    if (tick % 3 === 0) arrivals.push(arrival(`r${tick}`, "ramp"));
    requested += arrivals.length;
    const frame = road.step({ arrivals, outlet_capacity: tick % 5 === 0 ? 0 : 1 });
    departed += frame.departures.length;
    assert.equal(requested, frame.observation.pending + frame.observation.in_sections + departed, `tick ${tick}`);
  }
  assert.ok(departed > 50);
});

test("invalid descriptors and commands are rejected without side effects", () => {
  const descriptors = [
    [section("src", null, { storage: null, hole_ticks: 3 })],
    [section("a", null), section("b", "a")],
    [section("a", "missing")],
    [{ ...section("a", "b"), successor_ids: ["b"] }, section("b")],
    [section("a", null, { hole_ticks: 0 })],
    [section("a", null, { travel_ticks: 1.5 })],
    [{ ...section("a", null), successor_id: undefined, successor_ids: ["b"], turn_successor_ids: ["c"], turn_headway_ticks: 2 }, section("b"), section("c")],
    [section("a", null, { blocked_headway_ticks: 0 })],
  ];
  for (const sections of descriptors) assert.throws(() => new MesoLtmNetwork(sections), /meso/);

  const build = () => new MesoLtmNetwork([section("a", "b", { hole_ticks: 2 }), section("b", null, { hole_ticks: 2 })]);
  const road = build();
  const twin = build();
  const start = { arrivals: [arrival("x1", "a"), arrival("x2", "a")], outlet_capacity: 1 };
  road.step(start);
  twin.step(start);
  const before = road.observe();
  const commands = [
    { arrivals: [arrival("r", "a", { route: ["a", "nowhere"] })] },
    { arrivals: [arrival("r", "a", { route: ["b"] })] },
    { arrivals: [arrival("x1", "a")] },
    { arrivals: [arrival("new", "missing")] },
    { held_exits: ["nowhere"] },
    { closed_sections: ["nowhere"] },
    { outlet_capacity: -1 },
  ];
  for (const command of commands) {
    assert.throws(() => road.step(command), /meso/);
    assert.deepEqual(road.observe(), before);
  }
  for (let k = 0; k < 6; k++) assert.deepEqual(road.step({ outlet_capacity: 1 }), twin.step({ outlet_capacity: 1 }));
});

// ---- Checkpoint v2, appendPath and version dispatch (Task 12). ----
const roundTrip = value => JSON.parse(JSON.stringify(value));
const jamSections = () => [
  { id: "west", successor_ids: ["exit", "side"], storage: 3, travel_ticks: 2, headway_ticks: 1, hole_ticks: 3,
    turn_successor_ids: ["side"], turn_headway_ticks: 3, blocked_headway_ticks: 2 },
  section("ramp", "exit", { storage: 2, hole_ticks: 2, headway_ticks: 2 }),
  section("exit", null, { storage: 2, travel_ticks: 2, hole_ticks: 4 }),
  section("side", null, { storage: 2, hole_ticks: 3 }),
];
const jamCommand = tick => ({
  arrivals: [
    ...(tick % 2 === 0 ? [arrival(`w${tick}`, "west", { route: tick % 6 === 0 ? ["west", "side"] : ["west", "exit"] })] : []),
    ...(tick % 3 === 0 ? [arrival(`r${tick}`, "ramp")] : []),
  ],
  outlet_capacity: tick % 4 === 0 ? 0 : 1,
  held_exits: tick % 7 === 0 ? ["ramp"] : [],
});

test("a JSON round trip mid-jam with holes in flight continues identically", () => {
  const road = new MesoLtmNetwork(jamSections());
  run(road, 60, jamCommand);
  const saved = roundTrip(road.checkpoint());
  assert.equal(saved.version, 2);
  assert.equal(saved.model, "meso-ltm");
  assert.ok(saved.sections.some(row => row.holes.length > 0), "holes in flight");
  assert.ok(saved.sections.some(row => row.queue.some(entry => entry.hop !== undefined)), "routed trips queued");
  assert.ok(saved.pending.length > 0 && Object.keys(saved.last_grants).length > 0);
  const restored = MesoLtmNetwork.fromCheckpoint(saved);
  assert.deepEqual(restored.observe(), road.observe());
  assert.deepEqual(restored.checkpoint(), road.checkpoint());
  for (let k = 0; k < 100; k++) {
    const command = jamCommand(61 + k);
    assert.deepEqual(restored.step(structuredClone(command)), road.step(command), `frame ${61 + k}`);
  }
  assert.deepEqual(restored.checkpoint(), road.checkpoint());

  // Saved at every tick of a busy stretch, every clock matters somewhere: an entry or a block in the saved tick.
  const live = new MesoLtmNetwork(jamSections());
  run(live, 30, jamCommand);
  const clocks = { entry: 0, blocked: 0 };
  for (let tick = 31; tick <= 60; tick++) {
    live.step(jamCommand(tick));
    const snapshot = roundTrip(live.checkpoint());
    clocks.entry += snapshot.sections.filter(row => row.last_entry_tick === tick).length;
    clocks.blocked += snapshot.sections.filter(row => row.blocked_since !== null).length;
    // An uninterrupted run from tick 0 is the reference for the run resumed from this tick's save.
    const resumed = new MesoLtmNetwork(jamSections());
    run(resumed, tick, jamCommand);
    const fresh = MesoLtmNetwork.fromCheckpoint(snapshot);
    assert.deepEqual(fresh.checkpoint(), snapshot);
    for (let k = 1; k <= 20; k++) assert.deepEqual(fresh.step(jamCommand(tick + k)), resumed.step(jamCommand(tick + k)), `saved at ${tick}, frame ${tick + k}`);
  }
  assert.ok(clocks.entry > 0 && clocks.blocked > 0, JSON.stringify(clocks));
});

test("fromCheckpoint rejects stale holes and overflow unless migrated", () => {
  const road = new MesoLtmNetwork(jamSections());
  run(road, 60, jamCommand);
  const saved = roundTrip(road.checkpoint());
  const { tick } = saved;
  const edited = (index, change) => {
    const copy = structuredClone(saved);
    change(copy.sections[index], copy);
    return copy;
  };
  const exit = saved.sections.findIndex(row => row.id === "exit");
  const side = saved.sections.findIndex(row => row.id === "side");
  const always = [
    ["stale hole", edited(exit, row => { row.queue = []; row.holes = [tick]; })],
    ["hole beyond hole_ticks", edited(exit, row => { row.queue = []; row.holes = [tick + 5]; })],
    ["holes not ascending", edited(exit, row => { row.queue = []; row.holes = [tick + 2, tick + 1]; })],
    ["holes with hole_ticks null", edited(side, row => { row.hole_ticks = null; row.queue = []; row.holes = [tick + 1]; })],
    ["blocked_since in the future", edited(exit, row => { row.blocked_since = tick + 1; })],
    ["last_entry_tick in the future", edited(exit, row => { row.last_entry_tick = tick + 1; })],
    ["a hop off the route", edited(exit, row => { row.queue = [{ trip: trip("h", { route: ["west", "exit"] }), ready_tick: tick, hop: 0 }]; row.holes = []; })],
    ["an unrouted row with a hop", edited(exit, row => { row.queue = [{ trip: trip("h"), ready_tick: tick, hop: 0 }]; row.holes = []; })],
    ["v1 snapshot", { ...structuredClone(saved), version: 1 }],
    ["another model", { ...structuredClone(saved), model: "meso-fifo" }],
  ];
  for (const [label, snapshot] of always) {
    assert.throws(() => MesoLtmNetwork.fromCheckpoint(snapshot), /meso checkpoint/, label);
    assert.throws(() => MesoLtmNetwork.fromCheckpoint(snapshot, { migrated: true }), /meso checkpoint/, `${label} (migrated)`);
  }
  // queue + holes over storage: only a migrated (window-move) snapshot may hold it; its occupants drain in order.
  const over = edited(exit, row => {
    row.queue = [trip("o1"), trip("o2")].map((vehicle, k) => ({ trip: vehicle, ready_tick: tick + k }));
    row.holes = [tick + 1];
  });
  over.pending = over.pending.filter(row => row.entry_section_id !== "exit");
  assert.throws(() => MesoLtmNetwork.fromCheckpoint(over), /meso checkpoint/);
  const migrated = MesoLtmNetwork.fromCheckpoint(over, { migrated: true });
  assert.equal(migrated.observe().entry_slots.exit, 0);
  const drained = run(migrated, 8, () => ({ outlet_capacity: 1 })).flatMap(frame => frame.departures.map(row => row.id));
  assert.deepEqual(drained.filter(id => id.startsWith("o")), ["o1", "o2"]);
});

test("appendPath after an active sink keeps holes and headways", () => {
  const road = new MesoLtmNetwork([
    section("west", "exit", { hole_ticks: 2 }), section("ramp", "exit", { hole_ticks: 2 }),
    section("exit", null, { storage: 2, headway_ticks: 3, hole_ticks: 6 }), section("side"),
  ]);
  road.step({ arrivals: [arrival("w1", "west"), arrival("w2", "west"), arrival("r1", "ramp"), arrival("r2", "ramp"), arrival("r3", "ramp")] });
  road.step();
  assert.deepEqual(road.step({ outlet_capacity: 1 }).departures, [trip("w1")]);
  road.step({ arrivals: [arrival("local", "exit")], closed_sections: ["west"] });
  const before = road.checkpoint();
  const exitBefore = before.sections.find(row => row.id === "exit");
  assert.ok(exitBefore.holes.length > 0 && exitBefore.last_exit_tick !== null, "a hole in flight and an exit headway running");

  const east = section("east", "far");
  const far = section("far", undefined, { successor_id: undefined });
  const observation = road.appendPath("exit", [east, far]);
  assert.deepEqual(observation, road.observe());
  assert.deepEqual(observation.sections.map(row => row.id), ["west", "ramp", "exit", "side", "east", "far"]);
  const empty = { queue: [], holes: [], last_exit_tick: null, last_entry_tick: null, blocked_since: null };
  const after = road.checkpoint();
  assert.deepEqual(after, {
    ...before,
    sections: [
      ...before.sections.map(row => row.id === "exit" ? { ...row, successor_id: "east" } : row),
      { ...east, ...empty },
      { ...section("far"), ...empty },
    ],
  });
  const restored = MesoLtmNetwork.fromCheckpoint(roundTrip(after));
  const frames = [];
  for (let k = 0; k < 12; k++) {
    const frame = road.step({ outlet_capacity: 2 });
    assert.deepEqual(restored.step({ outlet_capacity: 2 }), frame);
    frames.push(frame);
  }
  // The exit headway (3) still counts from the release before the append; trips now continue to east and far.
  const fromExit = exitTicks(frames, "exit");
  assert.ok(fromExit[0] >= exitBefore.last_exit_tick + 3);
  assert.deepEqual(fromExit.slice(1).map((value, k) => value - fromExit[k] >= 3), fromExit.slice(1).map(() => true));
  assert.ok(frames.flatMap(frame => frame.transfers).some(row => row.from_section_id === "exit" && row.to_section_id === "east"));
  assert.ok(frames.flatMap(frame => frame.departures).length > 0);
  assert.ok(frames.every(frame => frame.exits.filter(row => row.section_id === "far").length === frame.departures.length));

  const invalid = [
    ["missing", [section("x")]], ["west", [section("x")]], ["far", []], ["far", null],
    ["far", [section("x", "west"), section("west")]], ["far", [section("x", "x"), section("x")]],
    ["far", [section("x", "y"), section("y", null, { storage: 0 })]], ["far", [section("x"), section("y")]],
    ["far", [section("x", "y"), section("y", null, { storage: null, hole_ticks: 2 })]],
  ];
  const settled = road.checkpoint();
  for (const [outlet, sections] of invalid) {
    assert.throws(() => road.appendPath(outlet, sections), /meso/i);
    assert.deepEqual(road.checkpoint(), settled);
  }
});

test("v1 snapshots still restore through MesoNetwork", () => {
  const fifoSections = [{ id: "a", successor_id: "b", storage: 2, travel_ticks: 1, headway_ticks: 1 },
    { id: "b", successor_id: null, storage: 2, travel_ticks: 1, headway_ticks: 1 }];
  const fifo = new MesoNetwork(fifoSections);
  fifo.step({ arrivals: [arrival("x", "a")] });
  const v1 = roundTrip(fifo.checkpoint());
  const restoredV1 = restoreMesoForWindow(v1, fifoSections, 1, null);
  assert.ok(restoredV1 instanceof MesoNetwork);
  assert.deepEqual(restoredV1.checkpoint(), v1);

  const ltmSections = [section("a", "b", { hole_ticks: 2 }), section("b", null, { hole_ticks: 2 })];
  const ltm = new MesoLtmNetwork(ltmSections);
  ltm.step({ arrivals: [arrival("x", "a")] });
  const v2 = roundTrip(ltm.checkpoint());
  const restoredV2 = restoreMesoForWindow(v2, ltmSections, 1, null, "ltm");
  assert.ok(restoredV2 instanceof MesoLtmNetwork);
  assert.deepEqual(restoredV2.checkpoint(), v2);
  assert.ok(restoreMeso(v1) instanceof MesoNetwork);
  assert.ok(restoreMeso(v2, { migrated: true }) instanceof MesoLtmNetwork);
  for (const version of [0, 3, "2", undefined]) {
    assert.throws(() => restoreMeso({ ...v2, version }), /Unsupported meso checkpoint version/);
  }
});

test("restoreMesoForWindow checks the model both ways", () => {
  // LTM descriptors that share every FIFO key and value, plus their own.
  const fifoSections = [{ id: "a", successor_id: "b", storage: 2, travel_ticks: 1, headway_ticks: 1 },
    { id: "b", successor_id: null, storage: 2, travel_ticks: 1, headway_ticks: 1 }];
  const ltmSections = fifoSections.map(row => ({ ...row, hole_ticks: 2 }));
  const ltm = new MesoLtmNetwork(ltmSections);
  ltm.step({ arrivals: [arrival("x", "a")] });
  const v2 = roundTrip(ltm.checkpoint());
  assert.throws(() => restoreMesoForWindow(v2, fifoSections, 1, null), /meso/);
  assert.throws(() => restoreMesoForWindow(v2, fifoSections, 1, null, "fifo"), /meso/);
  assert.ok(restoreMesoForWindow(v2, ltmSections, 1, null, "ltm") instanceof MesoLtmNetwork);
  const fifo = new MesoNetwork(fifoSections);
  fifo.step({ arrivals: [arrival("x", "a")] });
  const v1 = roundTrip(fifo.checkpoint());
  assert.throws(() => restoreMesoForWindow(v1, ltmSections, 1, null, "ltm"), /meso/);
  assert.throws(() => restoreMesoForWindow(v1, fifoSections, 1, null, "ltm"), /meso/);
  assert.ok(restoreMesoForWindow(v1, fifoSections, 1, null) instanceof MesoNetwork);
});

test("the blocked headway fires for a space-blocked or closed target, not for a lost merge slot", () => {
  const blockedSince = (closed) => {
    // west and ramp both feed exit, which has room: whichever loses the round robin is not blocked.
    const road = new MesoLtmNetwork([section("west", "exit", { storage: 3, blocked_headway_ticks: 4 }),
      section("ramp", "exit", { storage: 3, blocked_headway_ticks: 4 }), section("exit", null, { storage: 5 })]);
    const seen = { west: [], ramp: [] };
    for (let tick = 1; tick <= 8; tick++) {
      road.step({ arrivals: tick === 1 ? ["w1", "w2", "r1", "r2"].map(id => arrival(id, id[0] === "w" ? "west" : "ramp")) : [],
        outlet_capacity: 0, closed_sections: closed(tick) ? ["exit"] : [] });
      for (const row of road.checkpoint().sections) if (row.id in seen && row.blocked_since !== null) seen[row.id].push(tick);
    }
    return seen;
  };
  // Open exit with room: a lead that only lost the merge slot is never blocked.
  assert.deepEqual(blockedSince(() => false), { west: [], ramp: [] });
  // Closed exit from tick 3: both ready leads are blocked from then on.
  const closed = blockedSince(tick => tick >= 3);
  assert.ok(closed.west.length > 0 && closed.ramp.length > 0);
  assert.equal(Math.min(...closed.west, ...closed.ramp), 3);
  // Space-blocked: exit full (storage 1) with the outlet closed.
  const full = new MesoLtmNetwork([section("west", "exit", { storage: 3, blocked_headway_ticks: 4 }), section("exit", null, { storage: 1 })]);
  run(full, 6, tick => ({ arrivals: tick === 1 ? ["w1", "w2"].map(id => arrival(id, "west")) : [] }));
  assert.equal(full.checkpoint().sections[0].blocked_since, 3);
});
