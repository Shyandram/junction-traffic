import assert from "node:assert/strict";
import test from "node:test";

import { planSumoReturn, SumoReturnQueue } from "../cosim/return-traffic.mjs";

const lane = { id: "exit_1", edge: "exit", index: 1, shape: [[0, 0], [40, 0]], shapeLength: 40, length: 50, speed: 12 };
const network = { lanes: new Map([[lane.id, lane]]), edges: new Map([["exit", { lanes: [lane.id] }]]),
  connections: [{ from: "exit", fromLane: 1, to: "outside" }] };

test("a return reserves the matched lane on the remaining SUMO route at the projected station", () => {
  const plan = planSumoReturn(network, ["previous", "exit", "outside"], 1, { centerline: [[-10, 0], [20, 0]], width_m: 3.5 }, 4.5);
  assert.deepEqual(plan, { edges: ["exit", "outside"], lane: 1, lane_id: "exit_1", station_m: 25, speed_limit_mps: 12 });
  assert.equal(planSumoReturn(network, ["previous", "exit", "outside"], 1,
    { centerline: [[30, 0], [20, 0]], width_m: 3.5 }, 4.5), null);
  const offset = planSumoReturn(network, ["previous", "exit", "outside"], 1,
    { centerline: [[-10, 0], [2, 0]], width_m: 3.5 }, 4.5);
  assert.equal(offset.station_m, 4.5);
  assert.equal(offset.bridged_distance_m, 1.6);
  assert.equal(planSumoReturn(network, ["previous", "exit", "outside"], 1,
    { centerline: [[-20, 0], [-9, 0]], width_m: 3.5 }, 4.5), null);
});

test("an offset return records a timed approach and keeps the receiving slot occupied", async () => {
  let insertion;
  const traci = { async removeVehicle() {}, async addRoute() {}, async addVehicle(_id, props) { insertion = props; },
    async setVehicleSpeedFactor() {} };
  const queue = new SumoReturnQueue(0.1);
  await queue.accept(traci, "core", { sumo_id: "sumo", type_id: "car", speed_factor: 1,
    return_plan: { edges: ["exit"], lane: 0, lane_id: "exit_0", station_m: 4.5, speed_limit_mps: 10, bridged_distance_m: 6 } });
  await queue.offer(traci, { id: "core", tick: 20, speed_mps: 0 });
  assert(insertion.depart_s > 2 && insertion.speed_factor > 0);
  assert.equal(insertion.speed_mps, "max");
  assert.equal(queue.waitingCount, 1);
  const receipt = await queue.confirmDeparted(traci, "sumo", 51, 3.8);
  assert.equal(receipt.bridged_distance_m, 6);
  assert.equal(queue.waitingCount, 0);
});

test("a pending return occupies its SUMO lane while other lanes remain available", async () => {
  const seen = [];
  const client = {
    async removeVehicle(id) { seen.push(["remove", id]); },
    async addRoute(id, edges) { seen.push(["route", id, edges]); },
    async addVehicle(id, input) { seen.push(["add", id, input]); },
    async setVehicleSpeedFactor(id, value) { seen.push(["factor", id, value]); },
  };
  const queue = new SumoReturnQueue();
  const record = { sumo_id: "t1", type_id: "car", speed_factor: 1.03,
    return_plan: { edges: ["exit", "outside"], lane: 1, lane_id: "exit_1", station_m: 25, speed_limit_mps: 12 } };
  const second = { ...record, sumo_id: "t2" };
  const other = { ...record, sumo_id: "t3", return_plan: { ...record.return_plan, lane: 2, lane_id: "exit_2" } };
  await queue.accept(client, "sumo:t1", record);
  assert(queue.isCoreOwned("t1"));
  assert.deepEqual(queue.receivingGroups([{ id: "sumo:t2", return_plan: second.return_plan }]),
    [{ id: "exit_1", agent_ids: ["sumo:t1", "sumo:t2"], slots: 1 }]);
  await queue.offer(client, { id: "sumo:t1", tick: 12, speed_mps: 6 });
  assert(!queue.isCoreOwned("t1"));
  assert.deepEqual(seen.slice(0, 3), [["remove", "t1"], ["route", "junction-return:sumo:t1", ["exit", "outside"]],
    ["add", "t1", { route_id: "junction-return:sumo:t1", type_id: "car", lane: 1, station_m: 25, speed_mps: "max", speed_factor: 0.5 }]]);
  await queue.accept(client, "sumo:t2", second);
  await queue.accept(client, "sumo:t3", other);
  assert.deepEqual(queue.receivingGroups(), [{ id: "exit_1", agent_ids: ["sumo:t2"], slots: 0 },
    { id: "exit_2", agent_ids: ["sumo:t3"], slots: 1 }]);
  await assert.rejects(queue.offer(client, { id: "sumo:t2", tick: 13, speed_mps: 3 }), /unexpected/i);
  await queue.offer(client, { id: "sumo:t3", tick: 13, speed_mps: 0 });
  assert.equal(seen.at(-1)[2].speed_mps, 0);
  assert.equal(await queue.confirmDeparted(client, "another", 14, 3), null);
  await assert.rejects(queue.confirmDeparted(client, "t1", 14, 6.1), /insertion speed/i);
  assert.equal(queue.receivingGroups()[0].slots, 0);
  assert.deepEqual(await queue.confirmDeparted(client, "t1", 15, 5), { core_id: "sumo:t1", sumo_id: "t1",
    queued_tick: 12, inserted_tick: 15, receiving_lane_id: "exit_1", exit_speed_mps: 6, insertion_speed_cap_mps: 6, inserted_speed_mps: 5 });
  assert.deepEqual(seen.at(-1), ["factor", "t1", 1.03]);
  assert.equal(queue.waitingCount, 1);
  assert.deepEqual(queue.receivingGroups(), [{ id: "exit_1", agent_ids: ["sumo:t2"], slots: 1 }]);
  assert.equal(await queue.confirmDeparted(client, "t1", 16, 5), null);
});

test("physical clearance releases Junction custody without queuing a SUMO return", async () => {
  const queue = new SumoReturnQueue();
  const client = { async removeVehicle() {} };
  const record = { sumo_id: "wreck", return_plan: { lane_id: "exit_1" } };
  await queue.accept(client, "sumo:wreck", record);

  const clearance = { id: "sumo:wreck", tick: 4, reason: "disabled_vehicle_cleared" };
  queue.clear(clearance);
  assert.equal(queue.coreCount, 0);
  assert.equal(queue.waitingCount, 0);
  assert.equal(queue.isCoreOwned("wreck"), false);
  assert.equal(queue.isAwaitingSumo("wreck"), false);
  assert.deepEqual(queue.receivingGroups([{ id: "next", return_plan: record.return_plan }]),
    [{ id: "exit_1", agent_ids: ["next"], slots: 1 }]);
  assert.throws(() => queue.clear(clearance), /unexpected.*clearance/i);
});
