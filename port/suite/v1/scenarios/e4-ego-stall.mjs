// E4: the ego stalls in its lane (vehicle_failures). Probe fail-lead with the ego as the failing lead.
import { defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/e4-ego-stall", cell: "E4", title: "Ego stalls, follower and adjacent car", probe: "fail-lead", durationTicks: 400,
  vehicles: [vehicle("ego", 1, "main", 150, 15, { note: "probe fail-lead agent lead" }), vehicle("rear", 2, "main", 110, 15, { note: "probe fail-lead agent rear" }),
    vehicle("adj", 2, "adjacent", 110, 15, { note: "probe fail-lead agent adj" })],
  inputs: [{ tick: 80, vehicle_failures: [{ agent_id: "ego", max_speed_mps: 0 }], note: "probe fail-lead: the lead fails at tick 80" }],
  roles: { failing: "ego", follower: "rear", other: "adj" },
}, import.meta.url);
export const provenance = template.provenance;
