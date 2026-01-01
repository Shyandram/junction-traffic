// SectionFD (spec §6.1): the fundamental diagram one meso section shares across resolutions,
// and its conversion to the integer-tick quantities of a discrete-time LTM (Ni et al., spec §4.4).
import { createHash } from "node:crypto";

import { canonicalJson } from "../studio/lab/provenance.mjs";

const FD_NUMBERS = ["v_f_mps", "w_mps", "k_j_veh_per_m_lane", "capacity_veh_per_s_lane"];
const FD_KEYS = new Set([...FD_NUMBERS, "source", "shape"]);
// Equality tolerance on capacity vs the triangular apex (task-2 brief); absorbs float64 rounding only.
const APEX_TOLERANCE = 1e-12;
// Storage floor guard: k_j·L·lanes = 15 must not floor to 14 from float error (task-2 brief).
const STORAGE_EPSILON = 1e-9;

const positive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;

// Seconds → ticks, rounded up so a converted section is never faster or higher-capacity than its FD.
// The 6-decimal snap first keeps exact quotients exact: 1.22 / 2 / 0.01 is 61.000000000000014
// in float64, and a bare Math.ceil would give 62 (plan Review Focus 1).
export function toTicks(seconds, dt_s) {
  const ticks = Math.ceil(Number((seconds / dt_s).toFixed(6)));
  if (!Number.isFinite(ticks) || ticks <= 0) throw new Error(`Invalid tick conversion: ${seconds} s at dt ${dt_s} s`);
  return ticks;
}

// The triangular apex v_f·w·k_j/(v_f+w). shape is a report flag and never a rejection: LIFT ties its
// headway to τ independently of the apex, so the paper's case 2 sits about 0.4% over it.
export function sectionFd(input) {
  if (input === null || typeof input !== "object") throw new Error("Invalid fd: expected an object");
  for (const key of Object.keys(input)) if (!FD_KEYS.has(key)) throw new Error(`Invalid fd: unknown key ${key}`);
  for (const key of FD_NUMBERS) if (!positive(input[key])) throw new Error(`Invalid fd: ${key} must be positive and finite`);
  if (typeof input.source !== "string" || input.source.length === 0) throw new Error("Invalid fd: source must be a non-empty string");
  const { v_f_mps, w_mps, k_j_veh_per_m_lane, capacity_veh_per_s_lane, source } = input;
  const apex = (v_f_mps * w_mps * k_j_veh_per_m_lane) / (v_f_mps + w_mps);
  const shape = Math.abs(capacity_veh_per_s_lane - apex) <= APEX_TOLERANCE ? "triangular"
    : capacity_veh_per_s_lane < apex ? "trapezoid" : "over-apex";
  return Object.freeze({ v_f_mps, w_mps, k_j_veh_per_m_lane, capacity_veh_per_s_lane, source, shape });
}

// Hash over the normalised FD, so a raw input, the frozen FD and a JSON round trip agree (ruling F3).
export function fdSha256(fd) {
  return createHash("sha256").update(canonicalJson(sectionFd(fd))).digest("hex");
}

export function ltmTicks(fd, { length_m, storage_length_m = length_m, lanes, dt_s }) {
  const { v_f_mps, w_mps, k_j_veh_per_m_lane, capacity_veh_per_s_lane } = sectionFd(fd);
  for (const [name, value] of Object.entries({ length_m, storage_length_m, lanes, dt_s })) {
    if (!positive(value)) throw new Error(`Invalid fd ticks: ${name} must be positive and finite`);
  }
  return {
    // LIFT link.py:57: floor(length_jam · lanes / LENGTH), with k_j = 1/LENGTH.
    storage: Math.floor(k_j_veh_per_m_lane * storage_length_m * lanes + STORAGE_EPSILON),
    travel_ticks: toTicks(length_m / v_f_mps, dt_s),
    headway_ticks: toTicks(1 / (capacity_veh_per_s_lane * lanes), dt_s),
    hole_ticks: toTicks(length_m / w_mps, dt_s),
  };
}
