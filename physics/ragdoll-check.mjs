// Validation for engines item 4: pedestrian impact kinematics (physics/ragdoll.js) against reconstruction
// relations and test-procedure geometry, numerical properties (energy, determinism, settling), the vehicle-fire
// smoke volumes (physics/smoke.js), and both replay cases through the core (read-only imports of research/).
// Run: node physics/ragdoll-check.mjs
import { compileWeather } from "../research/corridor-weather.mjs";
import { buildCase } from "./impact-effects-package.mjs";
import { PedestrianImpact, ragdollBackend } from "./ragdoll.js";
import { extinctionAt, smokeVolumes, sootRate, visibilityFromExtinction } from "./smoke.js";
import { G } from "./weather.js";

let failures = 0;
const check = (label, ok, detail = "") => {
  if (!ok) failures++;
  console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};
const MU = 0.6;

function impact(type, kmh, facing = "side") {
  const v = kmh / 3.6;
  const model = new PedestrianImpact({ vehicle: { type, position_m: [0, 0], heading_rad: 0.3, speed_mps: v, brake_mps2: 7 },
    pedestrian: { position_m: [3 * Math.cos(0.3), 3 * Math.sin(0.3)], velocity_mps: [-1.2 * Math.sin(0.3), 1.2 * Math.cos(0.3)], facing } });
  const start = model.points.foot;
  const pose = model.run(8);
  const along = (pose.position_m[0] - start[0]) * Math.cos(0.3) + (pose.position_m[1] - start[1]) * Math.sin(0.3);
  return { model, pose, summary: model.summary(), throw_m: along, eta: model.summary().peak_speed_mps / v, v };
}

console.log(`— Car wrap trajectory (${ragdollBackend}): projection efficiency and throw distance (Searle bounds, μ = 0.6) —`);
let previousThrow = 0;
for (const kmh of [20, 30, 40, 50, 60]) {
  const { throw_m, eta, v, pose } = impact("car", kmh);
  // Searle: horizontal launch at ηv gives the shortest slide, the optimal launch angle the longest throw.
  const low = (eta * v) ** 2 / (2 * MU * G), high = v * v * (1 + MU * MU) / (2 * MU * G);
  check(`car ${kmh} km/h`, eta > 0.7 && eta < 0.95 && throw_m >= low && throw_m <= 1.1 * high && throw_m > previousThrow &&
    pose.physics_state === "settled", `η ${eta.toFixed(2)}・throw ${throw_m.toFixed(1)} m (Searle ${low.toFixed(1)}–${high.toFixed(1)} m)`);
  previousThrow = throw_m;
}

console.log("— Head contact geometry (adult 1.75 m) —");
{
  const { summary } = impact("car", 40);
  const head = summary.head_contact;
  // Euro NCAP adult headform zone: wrap-around distance 1700–2100 mm; head contact ~0.1–0.15 s at 40 km/h.
  check("car 40 km/h head strikes the windscreen region", head && ["windscreen", "bonnet"].includes(head.surface) &&
    head.wrap_around_distance_m >= 1.7 && head.wrap_around_distance_m <= 2.2 && head.time_after_contact_s >= 0.09 &&
    head.time_after_contact_s <= 0.17, head ? `${head.surface}・WAD ${head.wrap_around_distance_m} m・${head.time_after_contact_s} s` : "no head contact");
  for (const type of ["suv", "van"]) {
    const high = impact(type, 40).summary.head_contact;
    check(`${type} 40 km/h head strikes the bonnet (high leading edge)`, high?.surface === "bonnet" &&
      high.wrap_around_distance_m >= 1.3 && high.wrap_around_distance_m < 1.9, high ? `WAD ${high.wrap_around_distance_m} m` : "none");
  }
  const truck = impact("truck", 40);
  const wrapped = truck.summary.contacts.some(contact => ["bonnet", "windscreen", "roof"].includes(contact.surface));
  check("truck 40 km/h projects the body forward", !wrapped && truck.eta >= 0.95 && truck.eta < 1.12, `η ${truck.eta.toFixed(2)}`);
}

console.log("— Numerical properties —");
{
  const runs = ["car", "suv", "van", "truck", "bus"].flatMap(type => [15, 35, 55].flatMap(kmh =>
    ["side", "front", "back"].map(facing => ({ type, kmh, facing, ...impact(type, kmh, facing) }))));
  const unsettled = runs.filter(run => run.pose.physics_state !== "settled");
  check("every case comes to rest within 8 s", !unsettled.length, unsettled.map(run => `${run.type}/${run.kmh}/${run.facing}`).join(" "));
  const standing = runs.filter(run => run.pose.body_bounds_m.max[2] > 0.6);
  check("every body ends lying on the road (bounds height ≤ 0.6 m)", !standing.length, standing.map(run => `${run.type}/${run.kmh}/${run.facing}`).join(" "));
  const fast = runs.filter(run => run.eta > 1.15);
  check("no body leaves faster than 1.15 × the impact speed", !fast.length, fast.map(run => `${run.type}/${run.kmh}: ${run.eta.toFixed(2)}`).join(" "));
  const a = JSON.stringify(impact("car", 45).pose), b = JSON.stringify(impact("car", 45).pose);
  check("deterministic: identical inputs give identical poses", a === b);
}
{
  // A body tipping over with no vehicle must lose energy (friction, inelastic ground), never gain it.
  const model = new PedestrianImpact({ vehicle: { type: "car", position_m: [-500, 0], heading_rad: 0, speed_mps: 0 },
    pedestrian: { position_m: [0, 0], facing: "side" } });
  model.position[4][0] += 0.05; model.previous[4][0] += 0.05; model.position[3][0] += 0.03; model.previous[3][0] += 0.03;
  const mass = model.inverseMass.map(w => 1 / w);
  const energy = () => model.position.reduce((sum, p, i) => sum + mass[i] * G * p[2] + 0.5 * mass[i] *
    ((p[0] - model.previous[i][0]) ** 2 + (p[1] - model.previous[i][1]) ** 2 + (p[2] - model.previous[i][2]) ** 2) / model.lastStep ** 2, 0);
  // The first substep restores the segment lengths changed by the nudge; measure from the second.
  model.step(0.0005);
  let worst = 0, last = energy();
  for (let k = 0; k < 16000 && model.state === "moving"; k++) {
    model.step(0.0005);
    const now = energy();
    worst = Math.max(worst, now - last);
    last = now;
  }
  check("falling body never gains energy (> 1 J per substep) and comes to rest", worst < 1 && model.state === "settled", `largest gain ${worst.toFixed(3)} J・${model.state}`);
}

console.log("— Solver consistency (review findings) —");
{
  const make = (extra = {}) => new PedestrianImpact({ vehicle: { type: "car", position_m: [0, 0], heading_rad: 0, speed_mps: 40 / 3.6, ...extra.vehicle },
    pedestrian: { position_m: [3, extra.lateral ?? 0], velocity_mps: [0, 1.2], facing: "side" } });
  const reference = make().run(8).position_m[0];
  const sixty = make(); while (sixty.state === "moving" && sixty.time < 8) sixty.step(1 / 60);
  const ragged = make(); for (let k = 1; ragged.state === "moving" && k < 80; k++) ragged.stepTo(k * 0.1 - 0.0137);
  const spread = Math.max(Math.abs(sixty.pose().position_m[0] - reference), Math.abs(ragged.pose().position_m[0] - reference));
  check("rest position does not depend on how the caller steps time", spread < 0.02, `run ${reference.toFixed(3)} m・spread ${spread.toFixed(4)} m`);
  const wide = make({ lateral: 10 });
  check("a pedestrian 10 m beside the vehicle path is not struck", wide.miss && wide.run(3) && wide.contactTime === null);
  const standing = make().pose().body_bounds_m.max[2];
  check("standing body is as tall as height_m", Math.abs(standing - 1.75) < 0.005, `${standing} m`);
  const head = impact("car", 40).summary.head_contact, v = 40 / 3.6;
  check("head contact speed is the approach speed, not the residual after correction",
    head && head.closing_speed_mps > 0.6 * v && head.closing_speed_mps < 1.4 * v, head ? `${head.closing_speed_mps} m/s (vehicle ${v.toFixed(1)})` : "none");
  const truck = impact("truck", 40).summary;
  check("flat-front head strike is recorded", truck.head_contact?.surface === "front", truck.head_contact ? `${truck.head_contact.closing_speed_mps} m/s` : "none");
}

console.log("— Vehicle-fire smoke volumes —");
{
  const fire = { id: "f", source_m: [0, 0, 0], start_tick: 0, end_tick: 600, age_s: 300, peak_mw: 4, growth_s: 300, soot_yield: 0.08 };
  const volumes = smokeVolumes(fire, { speed_mps: 3, to_rad: 0 }, { until_tick: 600 });
  const near = extinctionAt(volumes, [3, 0, 1.2], 100), far = extinctionAt(volumes, [45, 0, 1.2], 300);
  // 4 MW car fire: soot ≈ 13 g/s; dense smoke at the vehicle (sign visibility of a few metres), tens of metres downwind.
  check("soot rate of a 4 MW fire", Math.abs(sootRate(4) - 12.8) < 0.01, `${sootRate(4).toFixed(1)} g/s`);
  check("dense near the vehicle, thinning downwind", near > far && visibilityFromExtinction(near) < 5 && visibilityFromExtinction(far) > 8,
    `K ${near.toFixed(2)} → ${far.toFixed(3)} /m・sign visibility ${visibilityFromExtinction(near).toFixed(1)} → ${visibilityFromExtinction(far).toFixed(1)} m`);
  const concurrent = Math.max(...Array.from({ length: 600 }, (_, tick) => volumes.filter(v => tick >= v.tick && tick < v.until_tick).length));
  check("at most four smoke boxes active at a time", concurrent <= 4, `${concurrent}`);
  let accepted = true;
  try { compileWeather({ volumes }); } catch { accepted = false; }
  check("volumes pass the core weather validation", accepted, `${volumes.length} volumes`);
  const upwind = extinctionAt(volumes, [-5, 0, 1.2], 300), lateral = extinctionAt(volumes, [10, 15, 1.2], 300);
  check("no smoke upwind or far to the side", upwind === 0 && lateral === 0);
  // Buoyant rise: in a light wind the plume lifts clear of the road, in a moderate one it stays at eye height.
  const calm = smokeVolumes(fire, { speed_mps: 0.5, to_rad: 0 }, { until_tick: 600 });
  const calmEye = Math.max(...[5, 10, 20].map(x => extinctionAt(calm, [x, 0, 1.2], 500)));
  const calmAloft = Math.max(...calm.map(volume => volume.optical_extinction_per_m));
  check("light wind (0.5 m/s): smoke rises above eye height", calmEye === 0 && calmAloft > 0, `eye K ${calmEye}・aloft K ${calmAloft}`);
  // A 4 MW plume at 3 m/s rises about 10 m within 15 m (≈ 33°): eye-height smoke only beside the wreck. A strong
  // wind bends it over the road.
  const moderateNear = extinctionAt(volumes, [3, 0, 1.2], 300), moderateFar = extinctionAt(volumes, [15, 0, 1.2], 300);
  const strong = smokeVolumes(fire, { speed_mps: 10, to_rad: 0 }, { until_tick: 600 }), strongEye = extinctionAt(strong, [15, 0, 1.2], 300);
  check("3 m/s: eye-height smoke beside the wreck, lifted 15 m downwind; 10 m/s: still on the road there",
    moderateNear > 0.5 && moderateFar === 0 && strongEye > 0.05, `K ${moderateNear.toFixed(2)} → ${moderateFar}・10 m/s ${strongEye.toFixed(3)} /m`);
}

console.log("— Through the core —");
{
  const { summary, sidecar, actions } = buildCase("pedestrian", { front: "car", speed_kmh: 40 });
  const moving = actions.filter(input => input.physics?.pedestrians?.[0]?.physics_state === "moving").length;
  const poses = sidecar.filter(row => row.type === "physics_poses");
  check("pedestrian impact accepted by the core and settles", summary.settled_tick > summary.contact_tick && moving > 5,
    `contact tick ${summary.contact_tick}・settled tick ${summary.settled_tick}・throw ${(summary.rest_position_m[0] - 48).toFixed(1)} m`);
  check("sidecar carries the body segments of every reported tick", poses.length === moving + 1 &&
    poses.every(row => row.agents[0].segments.length === 4));
  // Contact reported in the step that contains it, at low speed and for flat fronts; the fastest truck enters later. In "off" (C-PI2b, the exogenous entry) the vehicle
  // also strikes at the chosen speed (impact_speed_kmh, the speed just before first contact) and the world counts one exogenous collision.
  const late = [["car", 5], ["car", 17], ["truck", 10], ["truck", 15], ["truck", 90]].map(([front, speed_kmh]) => {
    try {
      const built = buildCase("pedestrian", { front, speed_kmh });
      const index = built.actions.findIndex(input => input.physics?.contacts), ns = built.actions[index].physics.contacts[0].contact_time_ns;
      const { impact_speed_kmh: impact, collisions } = built.summary;
      if (impact !== undefined && (impact !== speed_kmh || collisions.exogenous !== 1 || collisions.total !== 1)) return `${front}/${speed_kmh}: struck at ${impact} km/h`;
      return ns > index * 1e8 && ns <= (index + 1) * 1e8 && built.summary.settled_tick ? null : `${front}/${speed_kmh}: outside step`;
    } catch (error) { return `${front}/${speed_kmh}: ${error.message}`; }
  }).filter(Boolean);
  check("contact lies inside its target step at 5–90 km/h, all fronts", !late.length, late.join("; "));
  const smoke = buildCase("fire", {}), clear = buildCase("fire", { peak_mw: 1e-6 });
  const attenuated = smoke.summary.driver_target_statuses.attenuated ?? 0;
  check("smoke attenuates the driver's view of the wreck", attenuated > 0 && !(clear.summary.driver_target_statuses.attenuated),
    `attenuated ticks ${attenuated} (clear air ${clear.summary.driver_target_statuses.attenuated ?? 0})`);
  check("smoke suppresses lidar returns from the wreck", smoke.summary.lidar.returns < clear.summary.lidar.returns,
    `returns ${smoke.summary.lidar.returns} vs ${clear.summary.lidar.returns} in clear air`);
}

console.log(failures ? `\n${failures} check(s) failed` : "\nAll checks passed");
process.exitCode = failures ? 1 : 0;
