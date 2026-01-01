import { nativeCore } from "../physics/native-core.js";
import { requireValid } from "./road-map.mjs";

const stride = 7;
const tau = 2 * Math.PI;

function sampleModes(modes) {
  if (nativeCore) {
    nativeCore.sampleSuspensionModes(modes);
    return;
  }
  for (let i = 0; i < modes.length; i += stride) {
    const [value, velocity, w, c0, c1, p2, t] = modes.subarray(i, i + stride);
    if (t === 0) continue;
    const p1 = c1 - 4 * p2 / w;
    const p0 = c0 - 2 * p1 / w - 2 * p2 / (w * w);
    const displacement = value - p0;
    const rate = velocity - p1;
    const transient = rate + w * displacement;
    const decay = Math.exp(-w * t);
    modes[i] = p0 + t * (p1 + t * p2) + (decay === 0 ? 0 : (displacement + transient * t) * decay);
    modes[i + 1] = p1 + 2 * p2 * t + (decay === 0 ? 0 : (rate - w * transient * t) * decay);
  }
}

export function compileTowSuspension(config) {
  const { pitch_hz, truck_roll_hz, load_roll_hz, pitch_stiffness_nm_per_rad, truck_roll_stiffness_nm_per_rad,
    load_roll_stiffness_nm_per_rad, truck_track_m, load_track_m } = config;
  requireValid([pitch_hz, truck_roll_hz, load_roll_hz, pitch_stiffness_nm_per_rad, truck_roll_stiffness_nm_per_rad,
    load_roll_stiffness_nm_per_rad, truck_track_m, load_track_m].every(value => Number.isFinite(value) && value > 0),
  "Tow suspension requires positive frequencies, stiffnesses and tracks");
  return { pitch_hz, truck_roll_hz, load_roll_hz, pitch_stiffness_nm_per_rad, truck_roll_stiffness_nm_per_rad,
    load_roll_stiffness_nm_per_rad, truck_track_m, load_track_m };
}

export function createTowSuspensionProfile(settings, phases, { radius, direction, frontAt, wheelbase, truckRollLever, loadRollLever }) {
  const { pitch_hz, truck_roll_hz, load_roll_hz, pitch_stiffness_nm_per_rad, truck_roll_stiffness_nm_per_rad,
    load_roll_stiffness_nm_per_rad } = settings;
  const initialFront = frontAt(0, false);
  const packet = new Float64Array(3 * stride);
  packet[0] = initialFront;
  const makeRoll = (value, rate, hz, lever, speed, acceleration) => {
    const factor = direction * lever / radius;
    return [value, rate, tau * hz, factor * speed ** 2, 2 * factor * speed * acceleration, factor * acceleration ** 2, 0];
  };
  let phaseStart = 0;
  const entries = phases.map(({ duration, speed, acceleration, moving }) => {
    packet.set([packet[0], packet[1], tau * pitch_hz, frontAt(acceleration, moving), 0, 0, 0]);
    packet.set(makeRoll(packet[stride], packet[stride + 1], truck_roll_hz, truckRollLever, speed, acceleration), stride);
    packet.set(makeRoll(packet[2 * stride], packet[2 * stride + 1], load_roll_hz, loadRollLever, speed, acceleration), 2 * stride);
    const entry = { start: phaseStart, coefficients: packet.slice() };
    if (Number.isFinite(duration)) {
      for (let offset = 0; offset < packet.length; offset += stride) packet[offset + 6] = duration;
      sampleModes(packet);
      phaseStart += duration;
    }
    return entry;
  });
  return elapsed => {
    const { start, coefficients } = entries.findLast(entry => elapsed >= entry.start);
    packet.set(coefficients);
    for (let offset = 0; offset < packet.length; offset += stride) packet[offset + 6] = elapsed - start;
    sampleModes(packet);
    const truckMoment = packet[stride], loadMoment = packet[2 * stride];
    return { front: packet[0], truckMoment, loadMoment,
      truck_pitch_rad: (initialFront - packet[0]) * wheelbase / pitch_stiffness_nm_per_rad,
      truck_roll_rad: truckMoment / truck_roll_stiffness_nm_per_rad, load_roll_rad: loadMoment / load_roll_stiffness_nm_per_rad };
  };
}
