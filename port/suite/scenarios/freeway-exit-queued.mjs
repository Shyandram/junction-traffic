// F11 freeway exit (synthetic): the ego changes two lanes to the ramp past a stopped queue on the outer lane.
import { existsSync, readdirSync, readFileSync } from "node:fs";

import { parseFreewayVdLive } from "../../../research/freeway-vd.mjs";
import { defineTemplate } from "../template.mjs";

const SOURCE = "research/corridor-freeway-exit-demo.mjs";
// Fix round 1: seeded mainline demand from field data. Detector "upstream-reference" (N3 southbound 30K+120, three mainline
// lanes, research/fixtures/ankeng-vd/study.json:8), free-flowing on 2025-03-17 07:58-08:19 (Freeway Bureau VD open data,
// research/fixtures/ankeng-vd/sources.json). Snapshots that repeat a DataCollectTime are counted once.
const FIXTURE = "research/fixtures/ankeng-vd";
const DETECTOR = "VD-N3-S-30.120-M-RS";
const directory = new URL(`../../../${FIXTURE}/`, import.meta.url);
// The public copy does not carry the field files. Without them this one scenario is left out and the rest of the port loads.
export const missing = existsSync(directory) ? null : `freeway/exit-queued needs the field data in ${FIXTURE}, which this copy does not have`;
const files = missing ? [] : readdirSync(directory).filter(name => /^VDLive_\d{4}\.xml$/.test(name)).sort();
const minutes = new Map();
for (const name of files) {
  const row = parseFreewayVdLive(readFileSync(new URL(name, directory), "utf8")).detectors.find(item => item.id === DETECTOR);
  if (!row || row.status !== 0) throw new Error(`${FIXTURE}/${name}: ${DETECTOR} missing or not normal`);
  if (!minutes.has(row.collected_at)) minutes.set(row.collected_at, row);
}
// Small vehicles (class S) only: the synthetic freeway lanes admit cars only (SOURCE:14-15). Per lane: mean S volume per
// minute over the unique minutes and the three lanes; speed: S-volume-weighted mean of the S speeds.
const small = [...minutes.values()].flatMap(row => row.lanes.map(lane => lane.vehicle_classes.find(item => item.type === "S")));
const laneMinutes = small.length;
const volume = small.reduce((sum, item) => sum + item.count, 0);
export const FIELD_RATE_VEH_PER_H_PER_LANE = volume / laneMinutes * 60;
export const FIELD_SPEED_MPS = small.reduce((sum, item) => sum + item.count * item.speed_kph, 0) / volume / 3.6;
const FIELD_TEXT = `${FIXTURE}/VDLive_0800-0820.xml, ${DETECTOR} (study.json:8), ${minutes.size} unique minutes x 3 lanes, ` +
  `class S`;

// Through traffic on inner and middle only: the outer lane holds the stopped queue at 300, 365 and 430 m (SOURCE:29-30), so
// through cars entered there would only lengthen it. The field detector's lane numbers are not mapped onto the synthetic lanes;
// both lanes take the mean over the three field lanes.
const LANES = ["inner", "middle"];
const fieldEntrances = LANES.map(lane => ({
  entrance: { id: `bg:${lane}>next:car:field`, start_lane_id: lane, end_lane_ids: ["next"],
    rate_veh_per_h: FIELD_RATE_VEH_PER_H_PER_LANE, class_shares: { car: 1 }, desired_mps: FIELD_SPEED_MPS },
  cites: {
    rate_veh_per_h: ["source", `field: mean class-S volume per lane, ${volume} vehicles over ${laneMinutes} lane-minutes (${FIELD_TEXT}); ` +
      "field rate on synthetic geometry"],
    class_shares: ["source", `cars only: the synthetic lanes admit only cars (${SOURCE}:14-15); field classes L and T are dropped`],
    desired_mps: ["source", `field: class-S volume-weighted mean speed (${FIELD_TEXT})`],
    end_lane_ids: ["assumed", `through traffic to \`next\` on ${LANES.join(" and ")}: the outer lane holds the stopped queue ` +
      `(${SOURCE}:29-30), and the field lane numbering is not mapped onto the synthetic lanes`],
  },
  // The detector sees moving traffic, so arrivals enter at the field speed rather than from rest; from rest, 996 veh/h per lane
  // queued at the entrance and held the ego back (dev seeds 186 and 493 missed the exit and ran out of time on `next`).
  entry: { value: { entry_speed_mps: FIELD_SPEED_MPS }, kind: "source",
    text: `field: class-S volume-weighted mean speed (${FIELD_TEXT}); entry front stays the core default (vehicle length)` },
}));

export const template = missing ? null : defineTemplate({
  id: "freeway/exit-queued", family: "F11", title: "Freeway exit past a stopped queue",
  sourceId: "corridor-freeway-exit-demo", extraSources: [`${FIXTURE}/study.json`],
  // Task 1 concern 2: the only stripped row is the source's own ego; replaying it would clash with the injected ego.
  excludeRows: { ego: `the source's own exiting car (${SOURCE}:31), which the injected ego mirrors; never replayed` },
  fieldEntrances,
  signalCycle: { ticks: null, source: `no signal groups (${SOURCE})` },
}, import.meta.url);
export const provenance = template?.provenance ?? null;
