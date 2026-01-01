// L4: the car ahead of the ego stalls. Probe fail-lead with the ego as the follower.
import { defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/l4-lead-stall", cell: "L4", title: "Lead stalls, ego queues", probe: "fail-lead", durationTicks: 400,
  vehicles: [vehicle("lead", 1, "main", 150, 15, { note: "probe fail-lead agent lead" }), vehicle("ego", 2, "main", 110, 15, { note: "probe fail-lead agent rear" }),
    vehicle("adj", 2, "adjacent", 110, 15, { note: "probe fail-lead agent adj" })],
  inputs: [{ tick: 80, vehicle_failures: [{ agent_id: "lead", max_speed_mps: 0 }], note: "probe fail-lead: the lead fails at tick 80" }],
  roles: { failing: "lead", follower: "ego", other: "adj" },
}, import.meta.url);
export const provenance = template.provenance;
