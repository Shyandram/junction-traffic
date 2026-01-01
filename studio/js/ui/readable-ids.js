// Plain-language names for the ids the built-in sandbox scenes use for signal groups and crosswalks. Anything not in the
// table (a replay's own ids, an imported map) keeps its raw id, so nothing is ever hidden or mis-named. The raw id stays
// available as a tooltip wherever a label is shown.
const SIGNAL_GROUPS = {
  ns: "南北向車流",
  ew: "東西向車流",
  "walk-ns": "南北向行人",
  "walk-ew": "東西向行人",
};
const SIDES = { north: "北側", south: "南側", east: "東側", west: "西側" };

export function readableSignalGroup(id) {
  return SIGNAL_GROUPS[id] ?? id;
}

export function readableCrossing(id) {
  const side = /^cross-(north|south|east|west)$/u.exec(String(id ?? ""))?.[1];
  return side ? `${SIDES[side]}行穿線` : id;
}

// A crossing's pedestrian signal: "東西向行人綠燈" reads as the light that crosses with the east-west flow.
export function readablePedestrianLight(id) {
  const label = SIGNAL_GROUPS[id];
  return label && id.startsWith("walk-") ? `${label}綠燈` : id;
}

// 「北側行穿線（原名 cross-north）」 for tooltips.
export function withRawId(label, id) {
  return label === id ? id : `${label}（${id}）`;
}
