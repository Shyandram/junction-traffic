// F4 narrow road: a single-lane section where the ego meets oncoming traffic.
import { corridorVehicleProfile } from "../../../research/corridor-world.mjs";
import { CONVERTERS } from "../conversion-probe.mjs";
import { defineTemplate } from "../template.mjs";

const SOURCE = "research/corridor-narrow-road-demo.mjs";
const GEOMETRY = "research/corridor-response-demo.mjs";

// Fix round 1: one oncoming car per seed, timed against the ego so that both want the single-lane section at once. Poisson
// background on both approaches stays on top. The window comes from the geometry and the source speeds:
//   lane lengths of west-in and east-in (GEOMETRY:25, :27), the section = movement eastbound/westbound (GEOMETRY:32-33),
//   entry fronts 39 m (the ego, mirroring `far`) and 49 m (`near`), desired 9 m/s for both (SOURCE:25-28), and the corridor
//   car length (research/corridor-world.mjs profile).
// The cars reach their section ends at entry + (lane length - entry front) / v. They contend for the section when the
// oncoming car arrives less than one section traversal (section length + car length) / v before or after the ego. The
// cruise speed 9 m/s stands in for the 8 m/s entry speed, a small approximation (assumed) that the window absorbs.
const { scenario, sourceDemand, ego } = CONVERTERS["corridor-narrow-road-demo"]();
const length = points => points.slice(1).reduce((sum, point, index) => sum + Math.hypot(...point.map((value, axis) =>
  value - points[index][axis])), 0);
const lane = id => scenario.map.lanes.find(row => row.id === id);
const section = length(scenario.map.movements.find(row => row.id === "eastbound").path_m);
const near = sourceDemand.rows.find(row => row.id === "near");
const v = near.desired_mps;
const stepS = scenario.manifest.step_ns / 1e9;
const egoToSectionS = (length(lane("west-in").centerline_m) - ego.entry_front_s_m) / ego.desired_mps;
const oncomingToSectionS = (length(lane("east-in").centerline_m) - near.entry_front_s_m) / v;
const traversalS = (section + corridorVehicleProfile("car").length) / v;
const centreTicks = (egoToSectionS - oncomingToSectionS) / stepS;
const halfTicks = traversalS / stepS;
export const MEETING_OFFSET_TICKS = [Math.ceil(centreTicks - halfTicks), Math.floor(centreTicks + halfTicks)];

export const template = defineTemplate({
  id: "narrow-road/meeting", family: "F4", title: "Narrow road, meeting oncoming traffic",
  sourceId: "corridor-narrow-road-demo", extraSources: [GEOMETRY],
  meetingActor: { like: "near", id: "oncoming", offsetTicks: MEETING_OFFSET_TICKS,
    reason: `oncoming entry tick minus ego entry tick, uniform in [${MEETING_OFFSET_TICKS}]: centre ${centreTicks.toFixed(1)} ` +
      `ticks (ego ${egoToSectionS.toFixed(2)} s and oncoming ${oncomingToSectionS.toFixed(2)} s from their section ends), ` +
      `half-width ${halfTicks.toFixed(1)} ticks (section ${section.toFixed(1)} m + car length, at ${v} m/s); lane geometry ` +
      `${GEOMETRY}:25-33, entry fronts and speeds ${SOURCE}:25-28; 9 m/s cruise in place of the 8 m/s entry speed is an ` +
      "approximation" },
  signalCycle: { ticks: null, source: `no signal groups (${SOURCE})` },
}, import.meta.url);
export const provenance = template.provenance;
