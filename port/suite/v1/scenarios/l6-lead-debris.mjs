// L6: the car ahead of the ego drops a crate in the lane; the ego is the follower. Probe debris-main.
import { crate, defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/l6-lead-debris", cell: "L6", title: "Lead drops debris, ego behind", probe: "debris-main", durationTicks: 300,
  vehicles: [vehicle("lead", 1, "main", 150, 15, { assumed: "the dropper; entry as the probe fail-lead lead" }), vehicle("ego", 2, "main", 90, 15, { assumed: "follower 60 m behind the lead at entry; the probe follower starts 200 m before the crate" })],
  inputs: [{ tick: 100, physics: { objects: [crate("crate", "main", 286)] }, assumed: "crate at x = 286 m, 7 m behind the lead's rear at tick 100 (see E6); the probe injected at tick 40, x = 300 m" }],
  roles: { dropper: "lead", follower: "ego", crate: "crate", crate_x_m: 286, crate_tick: 100 },
}, import.meta.url);
export const provenance = template.provenance;
