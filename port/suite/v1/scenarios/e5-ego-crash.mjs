// E5: the ego is commanded to 25 m/s toward a stopped car. Probe accel-into-stopped with the ego as the driver.
import { defineCell, vehicle } from "../matrix.mjs";

export const template = defineCell({
  id: "v1/e5-ego-crash", cell: "E5", title: "Ego accelerates into a stopped car", probe: "accel-into-stopped", durationTicks: 300,
  vehicles: [vehicle("stopped", 1, "main", 250, 0, { desired: 5, note: "probe accel-into-stopped agent stopped" }),
    vehicle("ego", 2, "main", 20, 10, { note: "probe accel-into-stopped agent driver" })],
  inputs: [{ tick: 3, vehicle_failures: [{ agent_id: "stopped", max_speed_mps: 0 }], note: "probe accel-into-stopped: the stopped car fails at tick 3" }],
  eventScript: [{ from_tick: 4, to_tick: null, action: { target_speed_mps: 25 }, note: "probe accel-into-stopped: target_speeds 25 m/s from tick 4" }],
  roles: { driver: "ego", struck: "stopped" },
}, import.meta.url);
export const provenance = template.provenance;
