// P5: a pedestrian enters the lane too close for the ego to stop. Probe pedestrian-ext-hit: external physics.pedestrians poses.
import { defineCell, vehicle } from "../matrix.mjs";
import { pedestrianCrossing } from "../pedestrian.mjs";

export const template = defineCell({
  id: "v1/p5-pedestrian-unavoidable", cell: "P5", title: "Pedestrian steps in too close, unavoidable", probe: "pedestrian-ext-hit", durationTicks: 400,
  vehicles: [vehicle("ego", 1, "main", 100, 12, { note: "probe pedestrian-ext-hit agent car" })],
  ...pedestrianCrossing({ startTick: 135, speed: 0.8 }),
  roles: { car: "ego", pedestrian: "ped", crossing_x_m: 300 },
}, import.meta.url);
export const provenance = template.provenance;
