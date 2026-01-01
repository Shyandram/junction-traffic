import { requireValid } from "./road-map.mjs";

const UNITS = { car: 2, motorcycle: 1 };
const counters = () => ({ requested: 0, admitted: 0, crossed_during_window: 0, crossed_after_window: 0, completed: 0 });

export function createYingcaiPcuLedger(period, arrivals) {
  const byType = { car: counters(), motorcycle: counters() };
  const movementUnits = new Map(period.turns.map(row => [row.id, counters()]));
  const vehicles = new Map();
  for (const { id, type } of arrivals) {
    const movement = movementUnits.get(id.split("#")[0]);
    requireValid(movement && Object.hasOwn(UNITS, type) && !vehicles.has(id), `Invalid movement, vehicle class or duplicate request: ${id}`);
    vehicles.set(id, { type, movement, state: "requested" });
    byType[type].requested++;
    movement.requested += UNITS[type];
  }
  for (const { id, pcu } of period.turns) {
    requireValid(movementUnits.get(id).requested === pcu * 2, `C01 mixed PCU differs from survey: ${id}`);
  }
  return {
    record(id, field) {
      const vehicle = vehicles.get(id);
      const crossing = field === "crossed_during_window" || field === "crossed_after_window";
      const valid = field === "admitted" ? vehicle?.state === "requested" : crossing ? vehicle?.state === "admitted" :
        field === "completed" && vehicle?.state === "crossed";
      requireValid(valid, `Invalid C01 lifecycle transition for ${id}: ${field}`);
      vehicle.state = crossing ? "crossed" : field;
      byType[vehicle.type][field]++;
      vehicle.movement[field] += UNITS[vehicle.type];
    },
    summarize(result) {
      const pcu = field => Array.from(movementUnits.values()).reduce((total, row) => total + row[field], 0) / 2;
      const count = field => byType.car[field] + byType.motorcycle[field];
      requireValid(pcu("requested") === result.requested_pcu && count("completed") === result.completed_trips &&
        count("admitted") === result.active_at_end + result.completed_trips && count("requested") - count("admitted") === result.waiting_to_enter_at_end &&
        count("crossed_during_window") === result.crossed_during_window && count("crossed_after_window") === result.crossed_after_window,
      "C01 mixed count or unit accounting mismatch");
      const crossed_during_window_pcu = pcu("crossed_during_window"), crossed_after_window_pcu = pcu("crossed_after_window");
      const movements = result.movements.map(row => ({ ...row, ...Object.fromEntries(Object.entries(movementUnits.get(row.id))
        .map(([key, value]) => [`${key}_pcu`, value / 2])) }));
      return { ...result, requested_vehicles: vehicles.size, crossed_during_window_pcu, crossed_after_window_pcu,
        not_crossed_at_end_pcu: result.requested_pcu - crossed_during_window_pcu - crossed_after_window_pcu,
        completed_pcu: pcu("completed"), active_at_end_pcu: pcu("admitted") - pcu("completed"),
        waiting_to_enter_at_end_pcu: result.requested_pcu - pcu("admitted"), by_type: byType, movements };
    },
  };
}
