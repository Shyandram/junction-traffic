// E3: the ego brakes hard (asked -6.0 m/s2). Probe brake-main with the ego as the braking lead; the rear car is traffic.
import { SCRIPTED_BRAKE_MPS2, defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/e3-ego-hard-brake", cell: "E3", title: "Ego hard brake, follower behind", probe: "brake-main", durationTicks: 300,
  vehicles: [vehicle("ego", 1, "main", 150, 20, { note: "probe brake-main agent lead" }), vehicle("rear", 2, "main", 110, 20, { note: "probe brake-main agent rear" })],
  eventScript: [{ from_tick: 80, to_tick: 139, action: { acceleration_mps2: -6 }, note: "probe brake-main: accelerations -6 on ticks 80-139" }],
  roles: { braker: "ego", follower: "rear" },
  on: { decelOverride: { braker: SCRIPTED_BRAKE_MPS2 } },
}, import.meta.url);
export const provenance = template.provenance;
