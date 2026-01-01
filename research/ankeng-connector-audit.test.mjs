import assert from "node:assert/strict";
import test from "node:test";

import { createAnkengConnectorAudit } from "./ankeng-connector-audit.mjs";
import { corridorVehicleFootprint } from "./corridor-world.mjs";

test("counts repeated oriented car overlaps once per pair and ignores distant or same-side traffic", () => {
  const audit = createAnkengConnectorAudit({ lanes: [{ id: "ankeng-before-3", centerline_m: [[0, 0, 0], [-5, 0, 0]] }] });
  const car = (id, lane_id, x, y, yaw_rad = 0) => ({ id, lane_id, position_m: [x, y, 0], yaw_rad, ...corridorVehicleFootprint("car"), valid: true });
  const ramp = car("ramp", "ankeng-ramp-connector-0", 0, 0);
  const through = car("through", "ankeng-before-2", 0, 2.5);
  const perpendicular = { ...through, yaw_rad: Math.PI / 2 };
  audit.step([ramp, through]);
  audit.step([ramp, perpendicular]);
  // Same-side traffic 0.1 m clear of the ramp car's front.
  audit.step([ramp, perpendicular, car("passing", "ankeng-before-1", corridorVehicleFootprint("car").length_m + 0.1, 0)]);
  audit.step([car("a", "ankeng-ramp-connector-0", 52, 0), car("b", "ankeng-before-2", 52, 0)]);
  audit.step([ramp, car("c", "ankeng-ramp-connector-1", 0, 0)]);
  assert.deepEqual(audit.result(), { radius_m: 50, frames_checked: 5, overlapping_frames: 2, unique_vehicle_pairs: 1 });
});
