// L5: the car ahead is struck from behind by a scripted body; the ego follows the body. Probe moving-impact-rear (lead = the probe's
// ego, struck at tick 53); the ego car about 52 m behind the body at the body's speed is added.
import { bodyPoses, defineCell, vehicle } from "../matrix.mjs";

const poses = bodyPoses({ id: "body", spawnTick: 2, front: 60, speed: 20, untilTick: 300 });
export const template = defineCell({
  id: "v1/l5-lead-struck", cell: "L5", title: "Lead struck by a scripted body, ego behind", probe: "moving-impact-rear", durationTicks: 300,
  vehicles: [vehicle("lead", 1, "main", 140, 5, { note: "probe moving-impact-rear agent ego (the struck car)" }), vehicle("body", 2, "main", 60, 20, { note: "probe moving-impact-rear agent body" }),
    vehicle("ego", 3, "main", 5, 20, { assumed: "added for the ego role: enters one tick after the body, behind it at the body's 20 m/s, about 52 m of bumper gap (two arrivals on one lane in the same tick: the second one enters a tick late and at rest, so the ego has its own tick)" })],
  inputs: poses.map(({ tick, row }) => ({ tick, physics: { moving: [row] } })),
  roles: { struck: "lead", striker: "body", follower: "ego" },
  expect: { first_contact_tick: 53 },
}, import.meta.url);
export const provenance = template.provenance;
