import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { OneWayBridge } from "../cosim/bridge.mjs";
import { indexCoreMap, matchLanes } from "../cosim/lane-map.mjs";
import { SumoReturnQueue } from "../cosim/return-traffic.mjs";
import { VAR } from "../cosim/traci.mjs";
import { createFreewayExitScene } from "./corridor-freeway-exit-demo.mjs";
import { writeCorridorPackage } from "./corridor-package.mjs";
import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { frameMessage, initialFrame, sceneMessage } from "./world-stream.mjs";

function setup(front, duration = 600) {
  const scenario = createFreewayExitScene();
  scenario.manifest.duration_ticks = duration;
  scenario.arrivals = [];
  Object.assign(scenario.manifest.closed_loop, { external_flow: true, boundary_exchange: "synchronous-v1" });
  const world = new CorridorWorld();
  const observation = world.reset(scenario);
  const table = { entryBySumoLane: new Map([["in_2", ["inner"]], ["in_1", ["middle"]], ["in_0", ["outer"]]]),
    exitBySumoEdge: new Map([["exit", ["ramp"]]]) };
  const network = { lanes: new Map([["in_2", { edge: "in" }]]), edges: new Map([["in", { lanes: ["in_0", "in_1", "in_2"] }]]) };
  const bridge = new OneWayBridge({ core: indexCoreMap(scenario.map), table, network, step_s: 0.1,
    planBoundaryArrival: row => world.planBoundaryArrival(row) });
  bridge.depart("t1", {
    [VAR.POSITION]: [front, 7], [VAR.ANGLE]: 90, [VAR.LANE_ID]: "in_2", [VAR.EDGES]: ["in", "exit"], [VAR.ROUTE_INDEX]: 0,
    [VAR.VEHICLECLASS]: "passenger", [VAR.SPEED]: 25, [VAR.LENGTH]: 4.5, [VAR.WIDTH]: 1.85, [VAR.HEIGHT]: 1.5,
    [VAR.MAXSPEED]: 27, [VAR.ALLOWED_SPEED]: 25, [VAR.DISTANCE]: front,
  });
  return { bridge, world, scenario, observation };
}

test("live bridge controls keep Junction IDs and replay the same physical clearance", async t => {
  const { bridge, world, scenario, observation: initial } = setup(14, 4);
  const custody = new SumoReturnQueue(0.1);
  const removals = [];
  const client = { async removeVehicle(id) { removals.push(id); } };
  bridge.planReturn = () => ({ lane_id: "mock-outlet" });
  const receivingGroups = arrivals => custody.receivingGroups(arrivals.map(({ id }) =>
    ({ id, return_plan: bridge.trips.get(id).return_plan })));
  const frames = [];
  const actions = [];
  let observation = initial;
  for (let tick = 1; tick <= 4; tick++) {
    const { action, frame } = bridge.step(world, { observation, receivingGroups, control(input) {
      assert.equal(input.target_tick, tick);
      assert.equal(input.step_ns, 100_000_000);
      assert.equal(input.observation.tick, tick - 1);
      if (tick === 1) return;
      const actor = input.observation.agents[0];
      assert.equal(actor.id, "sumo:t1");
      if (tick === 2) {
        actor.id = "mutated-by-controller";
        return { speed_caps: [{ agent_id: "sumo:t1", max_speed_mps: 2 }] };
      }
      if (tick === 3) return { physics: {
        disabled: [{ agent_id: actor.id, position_m: actor.position_m, yaw_rad: actor.yaw_rad }],
        contacts: [{ agent_ids: [actor.id, "synthetic-barrier"], position_m: actor.position_m, kind: "object",
          contact_time_ns: 200_000_000, relative_speed_mps: 2, normal_xy: [1, -0] }],
      } };
      return { physics: { cleared: [actor.id] } };
    } });
    const { active, pending, problems } = bridge.record(frame);
    assert.deepEqual(problems, []);
    for (const { id } of frame.boundary.requested) {
      const trip = bridge.trips.get(id);
      await custody.accept(client, id, trip);
      bridge.suspend(trip.sumo_id);
    }
    for (const removal of frame.boundary.removed ?? []) custody.clear(removal);
    assert.equal(custody.coreCount, active + pending);
    actions.push(action);
    frames.push(frame);
    observation = frame.observation;
  }
  assert.deepEqual(Object.keys(actions[0]), ["target_tick", "arrivals", "receiving_groups"]);
  assert.deepEqual(actions[2].receiving_groups, [{ id: "mock-outlet", agent_ids: ["sumo:t1"], slots: 1 }]);
  assert.deepEqual(removals, ["t1"]);
  assert.equal(custody.isCoreOwned("t1"), false);
  assert.equal(custody.waitingCount, 0);
  assert.equal(frames[1].applied_actions["sumo:t1"].requested_speed_cap_mps, 2);
  assert.equal(frames[0].observation.agents[0].id, "sumo:t1");
  assert.equal(frames[2].observation.agents[0].physics_state, "settled");
  const contact = frames[2].events.find(event => event.type === "contact");
  assert.equal(contact.source, "external_physics");
  assert.deepEqual(contact.agent_ids, ["sumo:t1", "synthetic-barrier"]);
  assert.deepEqual(contact.normal_xy, [1, 0]);
  assert.deepEqual(frames[3].boundary.removed, [{ id: "sumo:t1", tick: 4, reason: "disabled_vehicle_cleared" }]);
  assert.equal(bridge.trips.get("sumo:t1").core_removed, "disabled_vehicle_cleared");

  const directory = await mkdtemp(join(process.cwd(), ".junction-cosim-actions-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const manifest = await writeCorridorPackage(scenario, join(directory, "core"));
  const log = join(directory, "actions.jsonl");
  await writeFile(log, actions.map(action => `${JSON.stringify(action)}\n`).join(""));
  const cli = fileURLToPath(new URL("./corridor-cli.mjs", import.meta.url));
  const replay = execFileSync(process.execPath, [cli, manifest, "--actions", log], { encoding: "utf8" });
  const live = [sceneMessage(await loadCorridorScenario(manifest)), initialFrame(initial), ...frames.map(frameMessage)]
    .map(message => `${JSON.stringify(message)}\n`).join("");
  assert.equal(replay, live);
});

test("a rejected live step leaves staged arrivals available for retry", () => {
  const { bridge, world, observation } = setup(14);
  assert.throws(() => bridge.step(world, { observation, control: () => ({ arrivals: [] }) }), /controller.*arrivals/i);
  for (const value of [undefined, NaN, Infinity]) {
    assert.throws(() => bridge.step(world, { observation, control: () => ({
      physics: { contact_time_basis: value },
    }) }), /controller actions must be JSON values/i);
  }
  assert.throws(() => bridge.step(world, { observation, control: () => ({
    speed_caps: [{ agent_id: "sumo:t1", max_speed_mps: 2 }],
  }) }), /active traffic vehicle: sumo:t1/);
  assert.equal(bridge.trips.size, 0);
  assert.equal(bridge.skips.length, 0);
  assert.equal(bridge.totals.crossed, 0);
  assert.equal(bridge.totals.submitted, 0);
  assert.deepEqual(bridge.externalAgents().map(row => row.id), ["sumo-only:t1"]);

  const { action, frame } = bridge.step(world, { observation });
  assert.equal(action.target_tick, 1);
  assert.deepEqual(frame.boundary.entered, ["sumo:t1"]);
  assert.deepEqual(bridge.record(frame).problems, []);
});

test("the SUMO bridge preserves the real entry lane and lets the core execute a two-stage ramp transfer", () => {
  const { bridge, world, observation } = setup(14);
  const { action, frame: first } = bridge.step(world, { observation });
  const { arrivals } = action;
  assert.deepEqual(Object.keys(action), ["target_tick", "arrivals"]);
  assert.equal(arrivals.length, 1);
  assert.equal(arrivals[0].start_lane_id, "inner");
  assert.equal(arrivals[0].route_lane_ids, undefined);
  assert.equal(arrivals[0].entry_front_s_m, 14);
  assert.deepEqual(bridge.trips.get("sumo:t1").core_plan.required_lane_change_zone_ids, ["out-1", "out-2"]);
  assert.equal(first.observation.agents[0].lane_id, "inner");
  assert.deepEqual(bridge.record(first).problems, []);
  const changes = [];
  let exit;
  let previous = first.observation;
  for (let target_tick = 2; target_tick <= 600; target_tick++) {
    const { action, frame } = bridge.step(world, { observation: previous });
    assert.deepEqual(action, { target_tick });
    assert.deepEqual(bridge.record(frame).problems, []);
    changes.push(...frame.events.filter(row => row.type === "lane_change_end").map(row => row.zone_id));
    exit ??= frame.boundary.exited[0];
    previous = frame.observation;
  }
  assert.deepEqual(changes, ["out-1", "out-2"]);
  assert.equal(exit?.lane_id, "ramp");
});

test("a SUMO vehicle that has missed the marked transfer stays in SUMO", () => {
  const { bridge, world } = setup(495);
  assert.deepEqual(bridge.arrivals(1), []);
  assert.equal(bridge.skips[0].reason, "no_core_route_to_sumo_exit");
  assert.match(bridge.skips[0].detail, /transfer window/);
  assert.deepEqual(bridge.arrivals(2), []);
  assert.equal(bridge.skips.length, 1);
  assert.equal(world.step({ target_tick: 1 }).observation.agents.length, 0);
});

test("a tracked turn from outside can admit onto the mapped successor after the whole vehicle enters", () => {
  const lane = (id, shape, shapeLength, edge = id, internal = false) => ({ id, shape, shapeLength, edge, internal });
  const source = lane("west_0", [[-33, 0], [-22, 0]], 11, "west");
  const straight = lane(":straight_0", [[-22, 0], [-8, 0]], 14, ":straight", true);
  const turn = lane(":right_0", [[-22, 0], [-17, -1], [-13, -3]], 10, ":right", true);
  const receive = lane("south_0", [[-13, -3], [-13, -31]], 28, "south");
  const entry = { id: "merger", centerline: [[-20, 0], [-14, 0]], length: 6, width_m: 3.4, successors: ["south-core"] };
  const south = { id: "south-core", centerline: [[-13, -3], [-13, -31]], length: 28, width_m: 3.4, successors: [] };
  const core = { entries: [entry], exits: [south], lanes: new Map([[entry.id, entry], [south.id, south]]),
    routeInfo: () => ({ length: 28, signals: 0 }) };
  const network = { lanes: new Map([source, straight, turn, receive].map(row => [row.id, row])), edges: new Map(),
    connections: [{ from: "west", fromLane: 0, to: "east", toLane: 0, via: straight.id },
      { from: "west", fromLane: 0, to: "south", toLane: 0, via: turn.id }],
    internalExit: new Map([[turn.id, "south"]]), internalFrom: new Map() };
  const table = matchLanes(core, network, { half: 20 });
  const bridge = new OneWayBridge({ core, table, network, step_s: 0.1, half: 20,
    planBoundaryArrival: ({ start_lane_id }) => ({ initial_lane_ids: [start_lane_id] }) });
  const input = (laneId, position, angle, routeIndex = 0) => ({
    [VAR.POSITION]: position, [VAR.ANGLE]: angle, [VAR.LANE_ID]: laneId, [VAR.EDGES]: ["west", "south"], [VAR.ROUTE_INDEX]: routeIndex,
    [VAR.VEHICLECLASS]: "passenger", [VAR.SPEED]: 5, [VAR.LENGTH]: 4.5, [VAR.WIDTH]: 1.85, [VAR.HEIGHT]: 1.5,
    [VAR.MAXSPEED]: 10, [VAR.ALLOWED_SPEED]: 10, [VAR.DISTANCE]: 30,
  });
  bridge.depart("tracked", input(source.id, [-23, 0], 90));
  bridge.depart("untracked", input(receive.id, [-13, -9], 180, 1));
  assert.deepEqual(bridge.arrivals(1), []);
  bridge.update("tracked", input(turn.id, [-17, -1], 100));
  assert.deepEqual(bridge.arrivals(2), []);
  bridge.update("tracked", input(receive.id, [-13, -6], 180, 1));
  assert.deepEqual(bridge.arrivals(3), []);
  bridge.update("tracked", input(receive.id, [-13, -8], 180, 1));
  const [arrival, ...extra] = bridge.arrivals(4);
  assert.equal(extra.length, 0);
  assert.equal(arrival.id, "sumo:tracked");
  assert.equal(arrival.start_lane_id, south.id);
  assert.equal(arrival.entry_front_s_m, 5);
  assert.equal(bridge.trips.get(arrival.id).entry_connector_id, turn.id);
  assert.equal(bridge.trips.get(arrival.id).submitted_after_connector, true);
  assert.deepEqual(bridge.arrivals(5), []);
});
