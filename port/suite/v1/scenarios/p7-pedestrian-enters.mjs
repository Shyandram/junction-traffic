// P7: a pedestrian steps into the lane from the kerb; the ego car can stop. Probe pedestrian-ext-avoid: external physics.pedestrians
// poses (a scenario walker on an unsignalised crosswalk is not an injection in C++).
import { defineCell, vehicle } from "../matrix.mjs";
import { pedestrianCrossing } from "../pedestrian.mjs";

export const template = defineCell({
  id: "v1/p7-pedestrian-enters", cell: "P7", title: "Pedestrian steps into the lane, ego can stop", probe: "pedestrian-ext-avoid", durationTicks: 400,
  vehicles: [vehicle("ego", 1, "main", 100, 12, { note: "probe pedestrian-ext-avoid agent car" })],
  ...pedestrianCrossing({ startTick: 102, speed: 0.8 }),
  roles: { car: "ego", pedestrian: "ped", crossing_x_m: 300 },
}, import.meta.url);
export const provenance = template.provenance;
