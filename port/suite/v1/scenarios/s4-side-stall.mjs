// S4: a car in the adjacent lane stalls; its follower reacts, the ego drives on. Probe fail-adjacent (the stalled car there is alone
// in its lane); the follower behind it and the ego in the main lane are added.
import { defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/s4-side-stall", cell: "S4", title: "Side car stalls, ego in the next lane", probe: "fail-adjacent", durationTicks: 400,
  vehicles: [vehicle("adj-lead", 1, "adjacent", 150, 15, { assumed: "the stalled car of probe fail-adjacent (agent adj, entry 110 m at tick 2) moved to 150 m at tick 1 so that a follower fits behind it, as the probe's fail-lead lead" }),
    vehicle("adj-rear", 2, "adjacent", 110, 15, { assumed: "follower behind the stalled side car, as probe fail-lead agent rear; the fail-adjacent probe has none" }),
    vehicle("ego", 2, "main", 110, 15, { note: "probe fail-adjacent agent rear (main lane)" })],
  inputs: [{ tick: 80, vehicle_failures: [{ agent_id: "adj-lead", max_speed_mps: 0 }], note: "probe fail-adjacent: the adjacent car fails at tick 80" }],
  roles: { failing: "adj-lead", follower: "adj-rear", other: "ego" },
}, import.meta.url);
export const provenance = template.provenance;
