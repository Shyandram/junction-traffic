// N5: a scripted body drives head-on into the ego. Probe moving-impact-head-on: contact at tick 104.
import { bodyPoses, defineCell, vehicle } from "../matrix.mjs";

const poses = bodyPoses({ id: "body", spawnTick: 2, front: 400, speed: -20, untilTick: 160 });
export const template = defineCell({
  id: "v1/n5-head-on", cell: "N5", title: "Oncoming scripted body hits the ego head-on", probe: "moving-impact-head-on", durationTicks: 160,
  vehicles: [vehicle("ego", 1, "main", 140, 5, { note: "probe moving-impact-head-on agent ego" }), vehicle("body", 2, "main", 400, 20, { note: "probe moving-impact-head-on agent body" })],
  inputs: poses.map(({ tick, row }) => ({ tick, physics: { moving: [row] } })),
  roles: { struck: "ego", striker: "body" },
  expect: { first_contact_tick: 104 },
}, import.meta.url);
export const provenance = template.provenance;
