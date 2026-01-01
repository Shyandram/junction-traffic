// R4: the car behind the ego stalls in the ego's lane; a third car queues behind it and the ego is unaffected. Probe fail-rear with
// the ego as the lead; the queue car is added.
import { defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/r4-rear-stall", cell: "R4", title: "Rear car stalls, queue behind it", probe: "fail-rear", durationTicks: 400,
  vehicles: [vehicle("ego", 1, "main", 150, 15, { note: "probe fail-rear agent lead" }), vehicle("rear", 2, "main", 110, 15, { note: "probe fail-rear agent rear" }),
    vehicle("adj", 2, "adjacent", 110, 15, { note: "probe fail-rear agent adj" }),
    vehicle("queue", 3, "main", 70, 15, { assumed: "added for the queue behind the stalled car (probe fail-rear has none); 40 m behind it, same 15 m/s" })],
  inputs: [{ tick: 80, vehicle_failures: [{ agent_id: "rear", max_speed_mps: 0 }], note: "probe fail-rear: the rear car fails at tick 80" }],
  roles: { failing: "rear", follower: "queue", other: "adj", ahead: "ego" },
}, import.meta.url);
export const provenance = template.provenance;
