// External pedestrian poses for P5 and P7 (research/g32/v1-probe.mjs pedestrianExternal): a walker on x = 300 m crosses the lane at
// `speed` m/s from y = -4 m, driven by physics.pedestrians poses each tick until y = +4 m, then cleared. The scenario carries one
// decoy crosswalk off the road (y 8..10) and the matching scenario pedestrian record, which the core needs to know the walker id.
export function pedestrianCrossing({ startTick, speed }) {
  const last = startTick + Math.ceil(8 / speed * 10);
  const inputs = [];
  for (let tick = startTick; tick <= last; tick++) {
    inputs.push({ tick, physics: { pedestrians: [{ agent_id: "ped", physics_state: "moving", position_m: [300, -4 + speed * (tick - startTick) * 0.1, 0],
      velocity_mps: [0, speed, 0], yaw_rad: Math.PI / 2 }] } });
  }
  inputs.push({ tick: last + 1, physics: { cleared_pedestrians: ["ped"] } });
  return {
    inputs,
    pedestrians: { crosswalks: [{ id: "side", path_m: [[300, 8, 0], [300, 10, 0]], conflict_movement_ids: [] }],
      rows: [{ id: "ped", crosswalk_id: "side", tick: startTick - 1, speed_mps: 1 }] },
  };
}
