import { expandSignalCycles } from "./signal-timeline.mjs";

// What a package stores for a scene's signals: the cyclic plan while the rows are still its expansion (to whatever length they reach),
// else the edited rows. Rows alone cannot tell a walk clearance from an amber, so it is stored as the red it behaves as.
export function signalDocument(cycles, rows) {
  if (cycles?.format !== "red-green-cycle-v2" || rows === undefined) return cycles ?? rows;
  const horizon = Math.max(1, ...rows.map(row => row.until_tick));
  const planned = expandSignalCycles(cycles, horizon - 1);
  const keys = ["tick", "until_tick", "state", "signal_group_id", "source"];
  if (planned.length === rows.length && planned.every((row, index) => keys.every(key => row[key] === rows[index][key]))) return cycles;
  const walks = new Set(cycles.groups.filter(group => group.walk_clearance_ticks !== undefined).map(group => group.signal_group_id));
  return rows.map(row => row.state === "yellow" && walks.has(row.signal_group_id) ? { ...row, state: "red" } : row);
}
