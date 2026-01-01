// S5: a car in the adjacent lane is struck from behind by a scripted body; the ego passes in the next lane. Probe moving-impact-rear
// moved to the adjacent lane (struck at tick 53); the ego car is added in the main lane.
import { bodyPoses, defineCell, vehicle } from "../matrix.mjs";

const poses = bodyPoses({ id: "body", spawnTick: 2, front: 60, speed: 20, y: 3.5, untilTick: 300 });
export const template = defineCell({
  id: "v1/s5-side-struck", cell: "S5", title: "Side car struck, ego passes in the next lane", probe: "moving-impact-rear", durationTicks: 300,
  vehicles: [vehicle("adj-lead", 1, "adjacent", 140, 5, { assumed: "probe moving-impact-rear agent ego (the struck car) placed in the adjacent lane; the probe has it in the main lane" }),
    vehicle("body", 2, "adjacent", 60, 20, { assumed: "probe moving-impact-rear agent body placed in the adjacent lane; poses at y = 3.5 m" }),
    vehicle("ego", 3, "main", 100, 15, { assumed: "added for the ego role: passes the crash site in the main lane at about the contact tick" })],
  inputs: poses.map(({ tick, row }) => ({ tick, physics: { moving: [row] } })),
  roles: { struck: "adj-lead", striker: "body", other: "ego" },
  expect: { first_contact_tick: 53 },
}, import.meta.url);
export const provenance = template.provenance;
