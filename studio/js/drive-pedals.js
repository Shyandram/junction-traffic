// Driving with the steering wheel and pedals (port/README.md「方向盤與踏板」): the control of one step from what is held, and what the
// panel says of it. Pure, so that it is tested without a page.
import { NONE } from "./drive-info.js";
import { lengthText } from "./units.js";

export const PEDALS = Object.freeze({
  max_rad: 0.55,     // of the front wheels, a little under the car's own limit (0.6)
  turn_rad_s: 0.35,  // ASSUMED: slow enough that a held key can be let go at the angle wanted
  return_rad_s: 0.7, // back to the middle when let go
  throttle: 0.5, brake: 0.6, // ASSUMED: what a held key presses
  wheelbase_m: 2.8, lateral_mps2: 3.5, // ASSUMED: a held key turns no further than gives this sideways acceleration
  deadzone: 0.08,    // of a controller's stick
});

const toward = (from, to, step) => (Math.abs(to - from) <= step ? to : from + Math.sign(to - from) * step);

export const standardPad = pads => [...(pads ?? [])].find(pad => pad?.mapping === "standard") ?? null;

// `steer`: the wheel as last sent. `held`: of "left", "right", "throttle", "brake". `pad`: a browser Gamepad, or null. `dt_s`: one step.
// -> the whole action: what is not said would be held by the port, so a released pedal is 0.
export function pedalsControl(steer, held, pad, dt_s, speed_mps = 0) {
  const side = (held.has("left") ? 1 : 0) - (held.has("right") ? 1 : 0);
  const lock = Math.min(PEDALS.max_rad, Math.atan(PEDALS.lateral_mps2 * PEDALS.wheelbase_m / Math.max(speed_mps, 0.1) ** 2));
  let steer_rad = toward(steer, side * lock, (side ? PEDALS.turn_rad_s : PEDALS.return_rad_s) * dt_s);
  let brake = held.has("brake") ? PEDALS.brake : 0;
  let throttle = held.has("throttle") && !brake ? PEDALS.throttle : 0;
  // A standard controller: left stick across, left trigger 6, right trigger 7.
  const stick = pad?.axes?.[0] ?? 0;
  if (Math.abs(stick) > PEDALS.deadzone) steer_rad = -stick * PEDALS.max_rad;
  const press = index => pad?.buttons?.[index]?.value ?? 0;
  if (press(6) > PEDALS.deadzone) { brake = press(6); throttle = 0; }
  if (press(7) > PEDALS.deadzone && !brake) throttle = press(7);
  return { mode: "pedals", steer_rad, throttle, brake };
}

// [name, value, alert] rows about the wheel and where the car is.
export function pedalsRows(observation, country = null) {
  const distance = m => lengthText(m, country);
  const ego = observation?.ego, off = ego?.off_road;
  const degrees = Number.isFinite(ego?.steer_rad) ? Math.round(ego.steer_rad * 180 / Math.PI) : null;
  return [
    ["方向盤（前輪轉角）", degrees === null ? NONE : degrees === 0 ? "置中" : `${degrees > 0 ? "左" : "右"} ${Math.abs(degrees)} 度`, false],
    ["路線", typeof ego?.on_route === "boolean" ? (ego.on_route ? "在路線上" :  `偏離路線超過 ${lengthText(5, country, 0)}`) : NONE, ego?.on_route === false],
    ["出路面", !off ? NONE : off.beyond_edge_m > 0 ? `超出路邊 ${distance(off.beyond_edge_m)}；累計 ${distance(off.distance_m)}、${off.duration_s.toFixed(1)} 秒` :
      off.distance_m > 0 ? `已回到路上；累計 ${distance(off.distance_m)}、${off.duration_s.toFixed(1)} 秒` : "沒有", Boolean(off && off.beyond_edge_m > 0)],
  ];
}

export const VIOLATIONS = Object.freeze({ vehicle_signal_violation: "闖紅燈", stop_sign_violation: "停車再開的線沒有停下",
  right_of_way_violation: "沒有讓有路權的車" });
export const violationText = type => VIOLATIONS[type] ?? null;
