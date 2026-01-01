// R5: a scripted body drives into the rear of the ego (ego struck). Probe moving-impact-rear: contact at tick 53. The body is posed every
// tick to the end, as the probe's C++ stream did (the core requires a pose for every tick once a body is posed, and the body
// ignores the contact: a scripted actor); the episode ends at the ego's contact tick.
import { bodyPoses, defineCell, vehicle } from "../matrix.mjs";

const poses = bodyPoses({ id: "body", spawnTick: 2, front: 60, speed: 20, untilTick: 160 });
export const template = defineCell({
  id: "v1/r5-rear-ended", cell: "R5", title: "Ego rear-ended by a scripted body", probe: "moving-impact-rear", durationTicks: 160,
  vehicles: [vehicle("ego", 1, "main", 140, 5, { note: "probe moving-impact-rear agent ego" }), vehicle("body", 2, "main", 60, 20, { note: "probe moving-impact-rear agent body" })],
  inputs: poses.map(({ tick, row }) => ({ tick, physics: { moving: [row] } })),
  roles: { struck: "ego", striker: "body" },
  expect: { first_contact_tick: 53 },
}, import.meta.url);
export const provenance = template.provenance;
