// Paired fault experiments: the same initial speed and the same control commands, run once without faults
// and once with a timed injection. Reports stopping distance, lateral deviation, side slip, yaw rate, wheel and
// actuator state and the fault events, then checks that a pre-crash fault and crash damage on the same wheel
// stay one record (same id, both sources), and that telemetry loss hides state without changing physics.
// Run: node physics/faults-check.mjs [--json]
import { VehicleBody, vehicleSpec } from "./vehicle.js";
import { PhysicsWorld } from "./world.js";
import { FaultSet } from "./faults.js";
import { tyreFriction } from "./weather.js";

const DT = 0.005;
const json = process.argv.includes("--json");
let failures = 0;
const results = [];
const check = (label, ok, detail) => {
  if (!ok) failures++;
  if (!json) console.log(`${ok ? "✓" : "✗"} ${label}${detail ? `  ${detail}` : ""}`);
};

// Run one vehicle on dry asphalt. `command(t, car)` returns the control; stops when halted after braking or at `until`.
function run({ type = "car", speed, faults = [], command, until = 12 }) {
  const car = new VehicleBody(vehicleSpec(type), { speed });
  if (faults.length) car.setFaults(faults);
  const events = [];
  let brakeStart = null, peakYaw = 0, peakSlip = 0, peakSaturation = 0;
  let t = 0;
  for (; t < until; t += DT) {
    const control = command(t, car);
    if (control.brakeStart && brakeStart === null) brakeStart = { t, x: car.x, y: car.y, yaw: car.yaw, r: car.r };
    car.setControl(control);
    car.step(DT, { mu: tyreFriction("dry", car.speed) });
    if (car.faults) events.push(...car.faults.update(car.time, "ego").map(event => ({ ...event, seen_s: car.time })));
    peakYaw = Math.max(peakYaw, Math.abs(car.r));
    if (Math.abs(car.u) > 1) peakSlip = Math.max(peakSlip, Math.abs(Math.atan2(-car.vx * Math.sin(car.yaw) + car.vy * Math.cos(car.yaw), car.u)));
    peakSaturation = Math.max(peakSaturation, car.telemetry.saturation);
    if (brakeStart && car.speed < 0.05) break;
  }
  return {
    stopping_m: brakeStart ? Math.hypot(car.x - brakeStart.x, car.y - brakeStart.y) : null,
    stop_time_s: brakeStart ? t - brakeStart.t : null,
    at_brake: brakeStart, lateral_m: car.y, heading_rad: car.yaw, peak_yaw_rate_rad_s: peakYaw, peak_side_slip_rad: peakSlip, peak_saturation: peakSaturation,
    final_speed_mps: car.speed, final_state: [car.x, car.y, car.yaw, car.vx, car.vy, car.r], events, wheels: car.wheels.map(w => ({ id: w.id, pressure_ratio: w.pressure_ratio, brake_capacity: w.brake_capacity })),
    steer_rad: car.steer, components: car.faults?.components(car.time) ?? [],
  };
}

const pair = (name, setup, faults) => {
  const base = run(setup);
  const faulted = run({ ...setup, faults });
  results.push({ name, base, faulted });
  if (!json) {
    const f = value => value === null ? "—" : value.toFixed(3);
    console.log(`\n— ${name} —`);
    console.log(`  ${"".padEnd(10)} stop m   stop s   lat m    heading  yaw r/s  slip rad sat`);
    for (const [label, row] of [["no fault", base], ["fault", faulted]]) {
      console.log(`  ${label.padEnd(10)} ${f(row.stopping_m).padEnd(8)} ${f(row.stop_time_s).padEnd(8)} ${f(row.lateral_m).padEnd(8)} ${f(row.heading_rad).padEnd(8)} ${f(row.peak_yaw_rate_rad_s).padEnd(8)} ${f(row.peak_side_slip_rad).padEnd(8)} ${f(row.peak_saturation)}`);
    }
    for (const event of faulted.events) console.log(`  event ${event.type} ${event.kind} ${event.component_id} source=${event.source} t=${event.time_s}s onset=${event.onset_s}s`);
    for (const part of faulted.components) console.log(`  part ${part.id} ${part.state} remaining=${part.remaining_function ?? "?"} sources=${part.sources.join("+")}`);
  }
  return { base, faulted };
};

// Brake at 1.5 s from 100 km/h, steering wheel held straight (driver does not correct).
const v100 = 100 / 3.6;
const straightBrake = (t) => t < 1.5 ? { ax: 0, steer: 0 } : { ax: -12, steer: 0, brakeStart: true };

// 1. One-sided tyre deflation (front-left loses pressure from 0.5 s over 0.5 s), then emergency braking.
{
  const { base, faulted } = pair("front-left tyre deflation, braking from 100 km/h", { speed: v100, command: straightBrake },
    [{ id: "ego:wheel-front-left:tyre", kind: "tyre_deflation", component_id: "wheel-front-left", residual_pressure: 0, start_s: 0.5, onset_s: 0.5 }]);
  check("deflation: no-fault run stays straight", Math.abs(base.lateral_m) < 0.01 && base.peak_yaw_rate_rad_s < 1e-3, `lateral ${base.lateral_m.toFixed(4)} m`);
  // Cruising (0.5–1.5 s): only the flat tyre's rolling drag acts, so the car yaws toward the flat (left) side.
  check("deflation: while cruising the car yaws toward the flat (left) side", faulted.at_brake.yaw > 0 && faulted.at_brake.r > 0,
    `heading ${faulted.at_brake.yaw.toFixed(4)} rad, yaw rate ${faulted.at_brake.r.toFixed(4)} rad/s at brake start`);
  // Braking with ABS: the flat tyre's lower peak grip (assumed 0.75 of nominal) gives less brake force on the left,
  // so the yaw reverses toward the right. This direction depends on that grip assumption; reported, not asserted.
  if (!json) console.log(`  braking: lateral ${faulted.lateral_m.toFixed(2)} m, heading ${faulted.heading_rad.toFixed(3)} rad (follows the assumed flat-tyre grip)`);
  check("deflation: stopping distance not shorter", faulted.stopping_m >= base.stopping_m - 0.5, `${base.stopping_m.toFixed(1)} → ${faulted.stopping_m.toFixed(1)} m`);
  check("deflation: one vehicle_fault event, reported at injection time", faulted.events.length === 1 && faulted.events[0].time_s === 0.5
    && Math.abs(faulted.events[0].seen_s - 0.5) <= DT + 1e-9, `seen at ${faulted.events[0]?.seen_s.toFixed(3)} s`);
}

// 2. Front brake circuit fails (capacity 0 from 0.5 s): only the rear brakes act.
{
  const { base, faulted } = pair("front brake circuit failure, braking from 100 km/h", { speed: v100, command: straightBrake },
    [{ id: "ego:brake-front", kind: "brake_limited", component_id: "brake-front", capacity: 0, start_s: 0.5 }]);
  // Rear wheels alone: limited by rear static load (with load transfer forward) times μ.
  check("brake failure: stopping distance much longer", faulted.stopping_m > base.stopping_m * 1.8, `${base.stopping_m.toFixed(1)} → ${faulted.stopping_m.toFixed(1)} m`);
  check("brake failure: stays straight (symmetric)", Math.abs(faulted.lateral_m) < 0.01);
  check("brake failure: part reported failed", faulted.components.some(part => part.id === "brake-front" && part.state === "failed"));
}

// 3. One-sided brake (front-right wheel at 30 %) — asymmetric braking yaws the car.
{
  const { faulted } = pair("front-right brake limited to 30 %, braking from 100 km/h", { speed: v100, command: straightBrake },
    [{ id: "ego:wheel-front-right:brake", kind: "brake_limited", component_id: "wheel-front-right", capacity: 0.3, start_s: 0.5 }]);
  check("one-sided brake: pulls toward the working (left) side", faulted.lateral_m > 0.1, `lateral ${faulted.lateral_m.toFixed(2)} m`);
}

// 4. Steering limited during a lane change at 80 km/h: steer command is a one-period sine (≈3.5 m offset intended).
{
  const v80 = 80 / 3.6;
  const laneChange = (t) => ({ ax: 0, steer: t > 1 && t < 4 ? 0.025 * Math.sin(2 * Math.PI * (t - 1) / 3) : 0 });
  const { base, faulted } = pair("steering limited to 0.008 rad from 1.2 s, lane change at 80 km/h", { speed: v80, command: laneChange, until: 6 },
    [{ id: "ego:steering", kind: "steer_limited", component_id: "steering", max_angle_rad: 0.008, start_s: 1.2 }]);
  check("steer limit: lane change offset reduced", Math.abs(faulted.lateral_m) < Math.abs(base.lateral_m) * 0.7,
    `${base.lateral_m.toFixed(2)} → ${faulted.lateral_m.toFixed(2)} m`);
  const stuck = run({ speed: v80, command: laneChange, until: 6,
    faults: [{ id: "ego:steering", kind: "steer_limited", component_id: "steering", stuck: true, start_s: 1.5 }] });
  results.push({ name: "steering stuck from 1.5 s", base, faulted: stuck });
  check("steer stuck: wheel frozen at its angle, car keeps turning", Math.abs(stuck.steer_rad) > 0.005 && Math.abs(stuck.heading_rad) > 0.3,
    `steer ${stuck.steer_rad.toFixed(4)} rad, heading ${stuck.heading_rad.toFixed(2)} rad`);
}

// 5. Same id across pre-crash fault and crash damage: front-left already at 60 % pressure, then a side impact at
//    Variants: no pre-crash fault (control), a deeper pre-crash leak (the worse value must survive), and a leak
//    scheduled to start after the crash (the crash must still act at once).
function sideImpact(prefaults = []) {
  const world = new PhysicsWorld({ tyres: true });
  const ego = world.add("ego", { type: "car", x: 0, y: 0, yaw: 0, vx: 0, vy: 0 });
  ego.setControl({ ax: 0, steer: 0 });
  if (prefaults.length) ego.setFaults(prefaults);
  const striker = world.add("striker", { type: "car", x: ego.spec.a, y: 3.6, yaw: -Math.PI / 2, vx: 0, vy: -9 });
  striker.setControl({ ax: 0, steer: 0 });
  const events = [], contacts = [];
  let firstContact = null;
  for (let i = 0; i < 20; i++) {
    const out = world.step(0.05);
    events.push(...out.faults);
    contacts.push(...out.events);
    if (firstContact === null && out.events.length) firstContact = out.time;
  }
  const row = world.observation().find(item => item.id === "ego");
  return { row, events, contacts, firstContact, wheel: row.components?.find(part => part.id === "wheel-front-left"),
    pressure: ego.faults?.effects(world.time, ego.wheelIds).wheels["front-left"].pressure ?? 1 };
}
const leak = (residual, start) => ({ id: "ego:wheel-front-left:tyre", kind: "tyre_deflation", component_id: "wheel-front-left",
  residual_pressure: residual, start_s: start });
{
  const control = sideImpact();
  const mild = sideImpact([leak(0.6, 0), { id: "ego:wheel-rear-right:telemetry", kind: "telemetry_loss", component_id: "wheel-rear-right", start_s: 0 }]);
  const deep = sideImpact([leak(0.05, 0)]);
  const later = sideImpact([leak(0.6, 5)]);
  if (!json) {
    console.log("\n— pre-crash fault + side impact on the same wheel —");
    console.log(`  contacts ${mild.contacts.length} (first at ${mild.firstContact?.toFixed(2)} s), zone ${mild.contacts[0]?.damage?.find(Boolean)?.zone}`);
    for (const [label, run] of [["no pre-crash fault", control], ["leak to 60 % from 0 s", mild], ["leak to 5 % from 0 s", deep], ["leak to 60 % from 5 s", later]]) {
      console.log(`  ${label.padEnd(22)} pressure ${run.pressure.toFixed(3)}  record ${run.wheel ? `${run.wheel.fault_ids.join(",")} ${run.wheel.sources.join("+")}` : "—"}`);
      for (const event of run.events.filter(item => item.component_id === "wheel-front-left")) {
        console.log(`    event ${event.fault_id} source=${event.source} sources=${event.sources.join("+")} t=${event.time_s.toFixed(3)}s`);
      }
    }
    console.log(`  wheels ${JSON.stringify(mild.row.wheels)}`);
  }
  results.push({ name: "pre-crash fault + side impact", control, mild, deep, later });
  const one = run => run.wheel && run.wheel.fault_ids.length === 1 && run.wheel.fault_ids[0] === "ego:wheel-front-left:tyre";
  check("side impact alone deflates the struck wheel", control.pressure < 0.5 && control.wheel?.sources.join() === "collision",
    `pressure ${control.pressure.toFixed(3)}`);
  check("same id: one record carries both sources", one(mild) && mild.wheel.sources.includes("scenario") && mild.wheel.sources.includes("collision"));
  check("same id: the crash is reported as its own event under that id",
    mild.events.some(event => event.fault_id === "ego:wheel-front-left:tyre" && event.source === "collision"));
  check("merge keeps the worse value: crash deeper than the leak", Math.abs(mild.pressure - control.pressure) < 1e-9,
    `${mild.pressure.toFixed(3)} vs control ${control.pressure.toFixed(3)}`);
  check("merge keeps the worse value: leak deeper than the crash", Math.abs(deep.pressure - 0.05) < 1e-9 && one(deep), `${deep.pressure.toFixed(3)}`);
  check("a leak scheduled later does not delay the crash damage", Math.abs(later.pressure - control.pressure) < 1e-9 && one(later),
    `${later.pressure.toFixed(3)} vs control ${control.pressure.toFixed(3)}`);
  check("telemetry loss: rear-right state unknown, wheel row hidden",
    mild.row.components?.some(part => part.id === "wheel-rear-right" && part.state === "unknown")
    && mild.row.wheels?.some(item => item.id === "rear-right" && item.observed === false));
}

// 6. Telemetry loss changes nothing physical: the same braking-and-steering run with and without it ends in the
//    bit-identical state. A lost brake circuit hides the brake state of its wheels (tyre data stays observed).
{
  const command = t => t < 1 ? { ax: 0, steer: 0.02 } : { ax: -9, steer: 0.02, brakeStart: true };
  const base = run({ speed: 25, command });
  const blind = run({ speed: 25, command, faults: [
    { id: "t1", kind: "telemetry_loss", component_id: "wheel-rear-right", start_s: 0 },
    { id: "t2", kind: "telemetry_loss", component_id: "brake-front", start_s: 0 },
    { id: "t3", kind: "telemetry_loss", component_id: "steering", start_s: 0 }] });
  check("telemetry loss: bit-identical motion", base.final_state.every((value, i) => Object.is(value, blind.final_state[i]))
    && Object.is(base.stopping_m, blind.stopping_m), `stop ${base.stopping_m.toFixed(3)} / ${blind.stopping_m.toFixed(3)} m`);
  const world = new PhysicsWorld({ tyres: true });
  const car = world.add("ego", { type: "car", x: 0, y: 0, yaw: 0, vx: 20, vy: 0 });
  car.setControl({ ax: -6, steer: 0 });
  car.setFaults([{ kind: "brake_limited", component_id: "brake-front", capacity: 0.2 }, { kind: "telemetry_loss", component_id: "brake-front" }]);
  world.step(0.1);
  const row = world.observation()[0];
  const front = row.wheels.filter(wheel => wheel.id.startsWith("front"));
  check("telemetry loss on a brake circuit hides that brake state only",
    front.every(wheel => wheel.brake_capacity === undefined && wheel.brake_observed === false && wheel.load_n > 0)
    && row.wheels.filter(wheel => wheel.id.startsWith("rear")).every(wheel => wheel.brake_capacity === 1)
    && row.components.find(part => part.id === "brake-front")?.state === "unknown");
}

// 7. Invalid faults are rejected rather than silently doing nothing.
{
  const car = new VehicleBody(vehicleSpec("car"), { speed: 10 });
  const rejects = raw => { try { car.setFaults([raw]); return false; } catch { return true; } };
  check("a wheel id the vehicle does not have is rejected", rejects({ kind: "tyre_deflation", component_id: "wheel-front" })
    && rejects({ kind: "brake_limited", component_id: "wheel-left-front" }));
  check("a negative steering cap is clamped to 0, not a self-steering wheel", (() => {
    car.setFaults([{ kind: "steer_limited", max_angle_rad: -0.1 }]);
    car.setControl({ ax: 0, steer: 0 });
    for (let i = 0; i < 100; i++) car.step(DT);
    return car.steer === 0 && Math.abs(car.r) < 1e-9;
  })());
  check("a negative rate scale is clamped", (() => {
    car.setFaults([{ kind: "steer_limited", rate_scale: -2 }]);
    car.setControl({ ax: 0, steer: 0 });
    for (let i = 0; i < 100; i++) car.step(DT);
    return car.steer === 0;
  })());
}

if (json) console.log(JSON.stringify({ results, failures }, null, 1));
else console.log(failures ? `\n${failures} check(s) failed` : "\nall checks passed");
process.exitCode = failures ? 1 : 0;
