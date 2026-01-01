// S6: a car in the adjacent lane drops a crate in its lane; its follower reacts and the ego drives on in the main lane. Probe
// debris-adjacent (crate in the adjacent lane, a car in the main lane unaffected).
import { crate, defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/s6-side-debris", cell: "S6", title: "Side car drops debris, ego in the next lane", probe: "debris-adjacent", durationTicks: 300,
  vehicles: [vehicle("adj-lead", 1, "adjacent", 150, 15, { assumed: "the dropper, as the L6 lead but in the adjacent lane" }), vehicle("adj-rear", 2, "adjacent", 90, 15, { assumed: "follower in the adjacent lane, 60 m behind the dropper at entry (see E6)" }),
    vehicle("ego", 2, "main", 90, 15, { note: "probe debris-adjacent agent other (main lane)" })],
  inputs: [{ tick: 100, physics: { objects: [crate("crate", "adjacent", 286)] }, assumed: "crate at x = 286 m in the adjacent lane, 7 m behind the dropper's rear at tick 100 (see E6)" }],
  roles: { dropper: "adj-lead", follower: "adj-rear", crate: "crate", crate_x_m: 286, crate_tick: 100, other: "ego" },
}, import.meta.url);
export const provenance = template.provenance;
