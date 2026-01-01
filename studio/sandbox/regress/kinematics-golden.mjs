// kinematics-golden.mjs
// Flag-on single-vehicle trajectories of the rear-axle integrator (G26 plan Task 4), pinned as hex doubles under
// Node 24 by kinematics-pins.test.mjs: rigid_truck, bus.city, car.sedan and scooter × a 1 m sidestep at 2 m/s on a
// straight 400 m path, the junction's north-right turn at 3 m/s, and a 0.5 m reverse sidestep at −1 m/s; 20 s each,
// sampled every 1 s as [x, y, theta, kappa], each an IEEE-754 double written big-endian as 16 hex digits.
// Prints fixtures-rear-axle/kinematics-trajectories.json. No later task regenerates it without listing the old and new
// hex and the reason (plan Task 4 Step 4).
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DT, LATERAL, SandboxWorld } from "../engine.js";
import { createKinState, kinStep, vehicleGeometry } from "../kinematics.js";
import { RoutePath } from "../path.js";
import { SCENARIOS, settingsFor } from "../scenarios.js";

const hex = value => {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, value);
  return view.getBigUint64(0).toString(16).padStart(16, "0");
};

export function trajectories() {
  const straight = new RoutePath([[0, 0, 0], [400, 0, 0]], [{ kind: "lane", id: "t", s0: 0, s1: Infinity, lane: { width_m: 4.5 } }]);
  const junction = SCENARIOS.find(item => item.id === "junction");
  const w = new SandboxWorld(junction, settingsFor(junction, { seed: 1, maxFrames: 0, demandScale: 0, pedestrianScale: 0 }));
  const turn = w.movements.get("north-right");
  const northRight = w.route([turn.incoming_lane_id, turn.outgoing_lane_id]).path;
  const bodies = {
    rigid_truck: { type: "heavy_vehicle", variant: "heavy_vehicle.rigid_truck", length: 11.105, width: 2.5 },
    bus_city: { type: "bus", variant: "bus.city", length: 11.98, width: 2.49 },
    car_sedan: { type: "car", variant: "car.sedan", length: 4.63, width: 1.78 },
    scooter: { type: "motorcycle", variant: "motorcycle.scooter", length: 1.8, width: 0.7 },
  };
  const cases = { sidestep: [straight, 20, 1, 2], north_right: [northRight, 95, 0, 3], reverse: [straight, 300, 0.5, -1] };
  const out = {};
  for (const [name, body] of Object.entries(bodies)) {
    const kind = body.type === "motorcycle" ? "motorcycle" : "other";
    const geom = vehicleGeometry({ ...body, bodyLength: body.length }, { ratio: LATERAL.ratio[kind] });
    for (const [label, [path, s, dTarget, v]] of Object.entries(cases)) {
      const kin = createKinState(geom, path, s, 0);
      const samples = [];
      for (let step = 1; step <= Math.round(20 / DT); step++) {
        kinStep(kin, geom, { path, lat: LATERAL, kind, vAvg: v, vNew: v, dTarget, shuffle: false, mu: Infinity, dt: DT });
        if (step % Math.round(1 / DT) === 0) samples.push([kin.x, kin.y, kin.theta, kin.kappa].map(hex));
      }
      out[`${name}/${label}`] = samples;
    }
  }
  return out;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(JSON.stringify(trajectories(), null, 2));
