// N2: an oncoming body in the adjacent lane drifts toward the ego's lane by a small offset and back (probe intrusion, the oncoming
// variant). A traffic car cannot be driven against its lane, so the body is a scripted physics.moving pose stream with the G32 phase
// A smoothstep excursion (ramp 1.5 s, hold 3 s, return 1.5 s) centred on the pass; the interaction switch stays absent (no lateral
// command). The ego and a faster main-lane car behind it are the observers.
import { defineCell, excursionBodyPoses, vehicle } from "../matrix.mjs";
import { DEFAULT_NUDGE_M, offsetTag } from "../nudge.mjs";

const assumed = "N2 layout: the probe has no oncoming nudge; the body starts 450 m out at 15 m/s toward the ego (closing 30 m/s) and starts its excursion 2.2 s before the pass; ramp 1.5 s, hold 3 s, return 1.5 s";
export const DURATION_TICKS = 150;
export const make = (offsetM = DEFAULT_NUDGE_M) => {
  const poses = excursionBodyPoses({ id: "body", spawnTick: 2, front: 450, speed: -15, baseY: 3.5, offsetM: -offsetM, startTick: 85,
    rampS: 1.5, holdS: 3, backS: 1.5, untilTick: DURATION_TICKS });
  return defineCell({
    id: `v1/n2-oncoming-nudge${offsetTag(offsetM)}`, cell: "N2", title: `Oncoming body drifts ${offsetM} m toward the ego lane`, probe: "intrusion-1",
    durationTicks: DURATION_TICKS, params: { offset_m: offsetM },
    vehicles: [vehicle("ego", 1, "main", 130, 15, { note: "probe intrusion-1 agent nudger (here the ego, unnudged)" }),
      vehicle("rear", 2, "main", 85, 17, { assumed: "the main-lane follower starts 45 m behind the ego (the probe has 25 m: at 25 m the core admits it at a reduced entry speed, which would read as a reaction)" }), vehicle("body", 2, "adjacent", 450, 15, { assumed })],
    inputs: poses.map(({ tick, row }) => ({ tick, physics: { moving: [row] }, assumed })),
    roles: { nudger: "body", observer_a: "ego", observer_b: "rear", reacts: ["ego"] },
  }, import.meta.url);
};
export const template = make();
export const provenance = template.provenance;
