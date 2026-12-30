// Plain-language names for the ids the built-in sandbox scenes use for signal groups and crosswalks. Anything not in the
// table (a replay's own ids, an imported map) keeps its raw id, so nothing is ever hidden or mis-named. The raw id stays
// available as a tooltip wherever a label is shown.
const SIGNAL_GROUPS = {
  ns: "North–south traffic",
  ew: "East–west traffic",
  "walk-ns": "North–south pedestrians",
  "walk-ew": "East–west pedestrians",
};
const SIDES = { north: "North", south: "South", east: "East", west: "West" };

export function readableSignalGroup(id) {
  return SIGNAL_GROUPS[id] ?? id;
}

export function readableCrossing(id) {
  const side = /^cross-(north|south|east|west)$/u.exec(String(id ?? ""))?.[1];
  return side ? `${SIDES[side]} crosswalk` : id;
}

// A crossing's pedestrian signal: "East–west walk" reads as the light that crosses with the east-west flow.
export function readablePedestrianLight(id) {
  const label = SIGNAL_GROUPS[id];
  return label && id.startsWith("walk-") ? `${label} · Walk` : id;
}

// 「北側 crosswalk（原名 cross-north）」 for tooltips.
export function withRawId(label, id) {
  return label === id ? id : `${label}（${id}）`;
}
