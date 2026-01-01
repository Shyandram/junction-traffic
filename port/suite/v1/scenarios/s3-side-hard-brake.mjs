// S3: the car ahead in the adjacent lane brakes hard (asked -6.0 m/s2); its follower in that lane reacts, the ego drives on in its
// own lane. Probe brake-adjacent; the ego's lane is empty in the probe, the ego car is added beside the braking pair.
import { SCRIPTED_BRAKE_MPS2, defineCell, span, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/s3-side-hard-brake", cell: "S3", title: "Side car hard brake, ego in the next lane", probe: "brake-adjacent", durationTicks: 300,
  vehicles: [vehicle("adj-lead", 1, "adjacent", 150, 20, { note: "probe brake-adjacent agent lead" }),
    vehicle("adj-rear", 2, "adjacent", 110, 20, { note: "probe brake-adjacent agent rear" }),
    vehicle("ego", 3, "main", 130, 20, { assumed: "added for the ego role: a car in the main lane at the middle of the braking pair at the same 20 m/s; the probe's main lane is empty" })],
  inputs: span(80, 139, { accelerations: [{ agent_id: "adj-lead", acceleration_mps2: -6 }] }, { note: "probe brake-adjacent: accelerations -6 on ticks 80-139" }),
  roles: { braker: "adj-lead", follower: "adj-rear", other: "ego" },
  on: { decelOverride: { braker: SCRIPTED_BRAKE_MPS2 } },
}, import.meta.url);
export const provenance = template.provenance;
