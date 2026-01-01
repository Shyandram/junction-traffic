// E6: the ego drops a crate in its lane; the car behind reacts. Probe debris-main (a crate on the lane ahead of a follower), with
// the ego as the dropper: the crate is placed 7 m behind the ego's rear at tick 100, where the ego is then.
import { crate, defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/e6-ego-debris", cell: "E6", title: "Ego drops debris, follower behind", probe: "debris-main", durationTicks: 300,
  vehicles: [vehicle("ego", 1, "main", 150, 15, { assumed: "the dropper; entry as the probe fail-lead lead" }), vehicle("follower", 2, "main", 90, 15, { assumed: "follower 60 m behind the ego at entry; the probe follower starts 200 m before the crate" })],
  inputs: [{ tick: 100, physics: { objects: [crate("crate", "main", 286)] }, assumed: "crate at x = 286 m: the ego's rear is at about 293.7 m at tick 100 (entry 147.7 m centre + 99 ticks x 1.5 m), crate 1 m wide, 7 m behind the rear; the probe injected at tick 40, x = 300 m" }],
  roles: { dropper: "ego", follower: "follower", crate: "crate", crate_x_m: 286, crate_tick: 100 },
}, import.meta.url);
export const provenance = template.provenance;
