// L3: the lead car brakes hard (asked -6.0 m/s2); the ego is the follower. Probe brake-main, with the follower as the ego.
import { SCRIPTED_BRAKE_MPS2, defineCell, span, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/l3-lead-hard-brake", cell: "L3", title: "Lead hard brake, ego follows", probe: "brake-main", durationTicks: 300,
  vehicles: [vehicle("lead", 1, "main", 150, 20, { note: "probe brake-main agent lead" }), vehicle("ego", 2, "main", 110, 20, { note: "probe brake-main agent rear" })],
  inputs: span(80, 139, { accelerations: [{ agent_id: "lead", acceleration_mps2: -6 }] }, { note: "probe brake-main: accelerations -6 on ticks 80-139" }),
  roles: { braker: "lead", follower: "ego" },
  on: { decelOverride: { braker: SCRIPTED_BRAKE_MPS2 } },
}, import.meta.url);
export const provenance = template.provenance;
