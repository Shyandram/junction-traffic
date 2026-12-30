// Same in-memory setup as case 4 of physics/structure-check.mjs. The test and the
// browser look at the very same observations, including the solver's loose object.
import { PhysicsWorld } from "../physics/world.js";
import { VEHICLE_PRESETS } from "../physics/vehicle.js";
import { bodiesOf } from "../studio/js/sources/common.js";

export function sideImpact() {
  const world = new PhysicsWorld({ tyres: true });
  const car = world.add("car", { type: "car", x: 0, y: 0, yaw: 0, vx: 8, vy: 0 });
  car.setControl({ ax: 0, steer: 0 });
  const y = VEHICLE_PRESETS.car.width / 2 + 1.025 + VEHICLE_PRESETS.truck.length / 2;
  const truck = world.add("truck", { type: "truck", x: car.spec.a + 0.6, y, yaw: -Math.PI / 2, vx: 0, vy: -14 });
  truck.setControl({ ax: 0, steer: 0 });
  const observe = () => ({
    timeNs: Math.round(world.time * 1e9),
    agents: bodiesOf({ agents: world.observation(), objects: world.objects() }),
  });
  const before = observe();
  let release;
  for (let i = 0; i < 100 && !release; i++) {
    release = world.step(0.01).detached.find(e => e.agent_id === "car" && e.component_id === "wheel-front-left");
  }
  if (!release) throw new Error("No front-left wheel release within 1 s of the start");
  const detached = observe();
  for (let i = 0; i < 42; i++) world.step(0.01);
  return { before, detached, after: observe(), release };
}
