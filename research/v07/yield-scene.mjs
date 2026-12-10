// v0.7 T4: the lockup package (T2, register K-230) with the V7-02 and V7-01 switches added to its manifest, and one-run helpers.
// Nothing here changes the core. Register rows: K-270 (the yield block), K-277 (the comparison), K-278 (the crowd).
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { lockupPackage, runLockup } from "./lockup-scene.mjs";

/** K-270: closed_loop.pedestrian_yield for every T4 test and sweep. */
export const YIELD_BLOCK = Object.freeze({ version: "gap-v1", critical_gap_margin_s: 2.0, yielded_speed_mps: 0.5, step_off_latency_s: 3.0 });
/** K-124 to K-129, K-135: the eight keys of closed_loop.pedestrian_crowd (the same values as research/corridor-native-v07-crowd.test.mjs). */
export const CROWD_BLOCK = Object.freeze({ version: "social-force-v1", tau_s: 0.5, ped_a: 25, ped_b: 0.08, wall_a: 10, wall_b: 0.1,
  veh_a: 0.93, veh_b: 1.54, body_radius_m: 0.3 });
export const MODES = Object.freeze({ off: {}, yield: { pedestrian_yield: YIELD_BLOCK }, crowd: { pedestrian_crowd: CROWD_BLOCK },
  "crowd+yield": { pedestrian_crowd: CROWD_BLOCK, pedestrian_yield: YIELD_BLOCK } });

/** The T2 package for (seed, setting) with the manifest's closed_loop extended by `modes[mode]`; `off` leaves the files as T2 wrote them. */
export function yieldPackage({ seed, setting = "default", durationS = 1800, mode = "off", dir, motoOff = false }) {
  if (!(mode in MODES)) throw new Error(`unknown mode ${mode}`);
  const built = lockupPackage({ seed, setting, durationS, dir, motoOff });
  if (mode !== "off") {
    const path = join(built.dir, "manifest.json");
    const manifest = JSON.parse(readFileSync(path, "utf8"));
    Object.assign(manifest.closed_loop, structuredClone(MODES[mode]));
    writeFileSync(path, JSON.stringify(manifest));
  }
  return built;
}

export const sha256Text = text => createHash("sha256").update(text).digest("hex");

/** Runs one (seed, setting, mode) and returns the T2 metrics plus the stream hash and the V7-02 event counts. */
export async function runMode({ cli, seed, setting, mode, dir, durationS = 1800, motoOff = false }) {
  yieldPackage({ seed, setting, durationS, mode, dir, motoOff });
  const counts = { pedestrian_wait_gap: 0, pedestrian_step_off: 0, driver_yield_to_pedestrian: 0, pedestrian_overrun: 0, contact_vehicle_vehicle: 0, contact_pedestrian: 0 };
  const run = await runLockup({ cli, dir, onFrame: frame => {
    for (const event of frame.events ?? []) {
      if (event.type === "contact") counts[JSON.stringify(event).includes('"ped-') ? "contact_pedestrian" : "contact_vehicle_vehicle"] += 1;
      else if (event.type in counts) counts[event.type] += 1;
    }
  } });
  return { ...run, counts };
}
