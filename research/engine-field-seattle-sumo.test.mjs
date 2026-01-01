// The Seattle I-5 trial runs Junction and SUMO on one demand file. Both engines must run the same car: the Junction
// corridor car (library sizes), written into the demand file and read back by the SUMO comparator.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { corridorVehicleFootprint } from "./corridor-world.mjs";
import { seattleDemandVehicle, seattleScene } from "./engine-field-seattle-trial.mjs";

const python = spawnSync("python3", ["--version"], { encoding: "utf8" }).status === 0 ? "python3" : null;

// The SUMO comparator's vType and vehicle rows for a demand file, from research/engine-field-seattle-sumo.py itself.
function sumoRoutes(data) {
  const code = [
    "import importlib.util, json, sys",
    "spec = importlib.util.spec_from_file_location('seattle_sumo', 'research/engine-field-seattle-sumo.py')",
    "module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)",
    "print(json.dumps(module.routes(json.load(sys.stdin))))",
  ].join("\n");
  return spawnSync(python, ["-I", "-B", "-c", code], { input: JSON.stringify(data), encoding: "utf8" });
}

const input = vehicle => ({ time_step_s: 0.2, duration_s: 120, report_s: 30, reopen_s: 60, cases: { open: [], one: [0], two: [0, 2] },
  geometry: { loop_length: 2, entry: -1500, upstream: 0, obstruction: 300, merge: 500, downstream: 466.71, exit: 616.71,
    ramp_length: 180, width: 3.6, speed: 27 },
  requests: [{ id: "main-0-0-0", source: "main", lane: 0, time_s: 0.6 }, { id: "ramp-0-0-0", source: "ramp", lane: 0, time_s: 1 }],
  ...(vehicle && { vehicle }) });

test("the Seattle demand file carries the corridor car", () => {
  const { length_m, width_m } = corridorVehicleFootprint("car");
  assert.deepEqual(seattleDemandVehicle(), { type: "car", length_m, width_m });
  const scene = seattleScene(input(seattleDemandVehicle()), "one");
  assert.ok(scene.arrivals.every(row => row.type === "car" && row.entry_front_s_m === length_m));
  assert.throws(() => seattleScene(input(), "one"), /corridor car/);
  assert.throws(() => seattleScene(input({ type: "car", length_m: 4.5, width_m: 1.85 }), "one"), /corridor car/);
});

test("SUMO runs the same car as Junction on the Seattle demand", { skip: !python && "python3 is not available" }, () => {
  const vehicle = seattleDemandVehicle();
  const run = sumoRoutes(input(vehicle));
  assert.equal(run.status, 0, run.stderr);
  const rows = JSON.parse(run.stdout);
  const [, vType] = rows.find(([tag]) => tag === "vType");
  assert.deepEqual([vType.length, vType.width], [vehicle.length_m, vehicle.width_m]);
  const vehicles = rows.filter(([tag]) => tag === "vehicle").map(([, attributes]) => attributes);
  assert.equal(vehicles.length, 2);
  // Junction enters each car with its front at s = length (rear at 0); SUMO's departPos is the front position too.
  assert.ok(vehicles.every(row => row.departPos === vehicle.length_m));
  assert.notEqual(sumoRoutes(input()).status, 0, "a demand file without the car must be rejected, not run on a default");
});
