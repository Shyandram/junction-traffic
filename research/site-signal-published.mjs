// Signal plans a city publishes for a junction of an imported place. Where one matches, it replaces the computed plan.
//
// Taipei: 臺北市政府交通局 「臺北市路口號誌時制計畫」(data.gov.tw/dataset/145720, 政府資料開放授權條款第1版), files timing_plan.json and
// timing_plan_table.json read 2026-12-24, and the junction's diagram (ttcx.dot.gov.taipei/cpt/api/TimingPlan/pdf/SN5JX10).
// Weekdays only. Offsets and pedestrian flashing times are not used.
export const PUBLISHED_PLANS = [{
  id: "taipei-SN5JX10", name: "民生東路二段/松江路", lat: 25.05795, lon: 121.533134,
  // phase order 6A: the compass direction each phase lets travel in
  phases: [["E"], ["W"], ["N", "S"], ["S"]],
  // weekday time of day -> [cycle, [green, yellow, all-red] per phase], seconds
  hours: [
    { from: 7, plan: 9, cycle: 200, times: [[72, 3, 3], [43, 3, 4], [54, 3, 4], [6, 3, 2]] },
    { from: 9, plan: 4, cycle: 200, times: [[70, 3, 2], [43, 3, 4], [56, 3, 4], [7, 3, 2]] },
    { from: 11, plan: 34, cycle: 150, times: [[40, 3, 2], [36, 3, 4], [44, 3, 4], [6, 3, 2]] },
    { from: 13, plan: 35, cycle: 150, times: [[40, 3, 2], [36, 3, 4], [44, 3, 4], [6, 3, 2]] },
    { from: 14, plan: 2, cycle: 200, times: [[63, 3, 2], [45, 3, 4], [61, 3, 4], [6, 3, 3]] },
    { from: 16.5, plan: 10, cycle: 200, times: [[60, 3, 3], [53, 3, 4], [56, 3, 4], [6, 3, 2]] },
    { from: 19, plan: 8, cycle: 180, times: [[51, 3, 2], [49, 3, 4], [50, 3, 4], [6, 3, 2]] },
  ],
}];
// Tokyo: cycle and splits as the police run them, 「交差点制御情報」 of 公益財団法人日本道路交通情報センター (JARTIC,
// https://www.jartic.or.jp/service/opendata/, terms compatible with CC BY 4.0), October 2026, read 2026-12-27 and edited: medians over the
// weekdays by hour (research/jartic-signal-hours.py; spread and definitions in fixtures/place-tokyo-ginza/signals.json).
// Which number is which junction: 222 and 223 are the only ones within 200 m of 銀座四丁目 and 三原橋 on the search map the file's maker
// refers to (tmt.or.jp/research/index10_13.html), and the detectors on their links are named after the same junctions.
// The file has no yellow, no all-red and no offsets: the first two stay this project's and come out of the split; an arrow follows the
// yellow of its own road at once (丁規発第50号 4(1)ア). At 222 two splits in a row let the same traffic go; they are one here.
export const PUBLISHED_SPLITS = [{
  id: "tokyo-222", name: "銀座四丁目", lat: 35.6712011, lon: 139.7649681,
  // the direction of the road each split lets go, degrees from east, both ways; arrow: only its right turns
  stages: [{ axis: 136 }, { axis: 136, arrow: true }, { axis: 49 }, { axis: 49, arrow: true }],
  hours: [ // 0:00 to 23:00: cycle in seconds, splits in %
    [138, 48, 11, 36, 5], [138, 48, 11, 36, 5], [126, 47, 6, 41, 6], [126, 47, 6, 41, 6], [126, 47, 6, 41, 6], [126, 47, 6, 41, 6],
    [126, 47, 6, 41, 6], [126, 47, 6, 41, 6], [144, 47, 9, 39, 5], [144, 47, 9, 39, 5], [144, 47, 9, 39, 5], [144, 47, 9, 39, 5],
    [144, 47, 9, 39, 5], [144, 47, 9, 39, 5], [144, 44.5, 9, 41.5, 5], [144, 44, 9, 42, 5], [144, 40.5, 9, 45.5, 5], [150, 40, 8, 46, 6],
    [150, 42, 8, 44, 6], [144, 38, 9, 48, 5], [144, 38.5, 9, 47, 5], [144, 42, 9, 45.5, 5], [138, 45, 9, 46, 5], [138, 48, 11, 36, 5],
  ],
}, {
  id: "tokyo-223", name: "三原橋", lat: 35.6696354, lon: 139.7669344,
  stages: [{ axis: 130 }, { axis: 130, arrow: true }, { axis: 47 }, { axis: 47, arrow: true }],
  hours: [
    [120, 42, 11, 37, 10], [120, 42, 11, 37, 10], [120, 42, 11, 37, 10], [120, 44, 10, 35, 11], [120, 44, 10, 35, 11], [120, 44, 10, 35, 11],
    [120, 44, 10, 35, 11], [160, 44, 10, 35, 11], [160, 44, 10, 35, 11], [160, 44, 11, 35, 10], [160, 42, 11, 37, 10], [160, 42, 11, 37, 10],
    [160, 42, 11, 37, 10], [160, 42, 11, 37, 10], [160, 42, 11, 37, 10], [160, 42, 11, 37, 10], [160, 42, 11, 37, 10], [160, 44, 11, 35, 10],
    [160, 42, 11, 37, 10], [160, 42, 11, 37, 10], [160, 42, 11, 37, 10], [160, 44, 11, 35, 10], [130, 42, 11, 37, 10], [120, 42, 11, 37, 10],
  ],
}];
const MATCH_M = 40;
const COMPASS = { E: 0, N: Math.PI / 2, W: Math.PI, S: -Math.PI / 2 };

/** groups: the vehicle groups of one signalled node; hour: of the run. Returns { cycle_s, source, phases: [{ group, start_s,
 *  end_s, yellow_s }] } from the city's plan, or null where none matches the node, the hour or every approach. */
export function publishedJunction(map, groups, hour) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const movements = new Map(map.movements.map(movement => [movement.id, movement]));
  const origin = map.import_metadata.area.origin;
  const approaches = groups.map(group => {
    const line = lanes.get(movements.get(group.movement_ids[0]).incoming_lane_id).centerline_m;
    const [a, b] = line.slice(-2);
    return { group, end: b, heading: Math.atan2(b[1] - a[1], b[0] - a[0]) };
  });
  const centre = [0, 1].map(axis => approaches.reduce((sum, row) => sum + row.end[axis], 0) / approaches.length);
  for (const plan of PUBLISHED_PLANS) {
    const at = [(plan.lon - origin.lon) * 111320 * Math.cos(origin.lat * Math.PI / 180), (plan.lat - origin.lat) * 110750];
    const row = plan.hours.findLast(entry => entry.from <= hour);
    if (!row || Math.hypot(centre[0] - at[0], centre[1] - at[1]) > MATCH_M) continue;
    const starts = row.times.reduce((list, [green, yellow, red]) => [...list, list.at(-1) + green + yellow + red], [0]);
    const phases = approaches.map(({ group, heading }) => {
      const served = plan.phases.flatMap((directions, index) => directions.some(key =>
        Math.abs(Math.atan2(Math.sin(heading - COMPASS[key]), Math.cos(heading - COMPASS[key]))) < Math.PI / 4) ? [index] : []);
      if (!served.length) return null;
      const last = served.at(-1); // a direction in two phases running stays green between them
      return { group, start_s: starts[served[0]], end_s: starts[last] + row.times[last][0], yellow_s: row.times[last][1] };
    });
    if (phases.every(Boolean)) return { cycle_s: row.cycle, source: `published-${plan.id}-plan-${row.plan}`, phases };
  }
  return null;
}

/** The published splits of the junction whose first stop lines are `ends`, or undefined. */
export function splitsAt(map, ends) {
  const { origin } = map.import_metadata.area;
  const centre = [0, 1].map(axis => ends.reduce((sum, end) => sum + end[axis], 0) / ends.length);
  return PUBLISHED_SPLITS.find(row => Math.hypot(centre[0] - (row.lon - origin.lon) * 111320 * Math.cos(origin.lat * Math.PI / 180),
    centre[1] - (row.lat - origin.lat) * 110950) < MATCH_M);
}

/** stages: of signalStages, as [{ groups, heading, arrow }]; changes: { yellow, allRed } of each, seconds. The lanes of an arrow have the
 *  round green of their road too, giving way, and keep it until the arrow ends. Null where a stage has no split. */
export function splitPhases(plan, stages, changes, hour) {
  const [cycle_s, ...splits] = plan.hours[Math.floor(hour)], whole = splits.reduce((sum, value) => sum + value, 0);
  const starts = splits.reduce((list, value) => [...list, list.at(-1) + value / whole * cycle_s], [0]);
  const phases = stages.map(({ groups, heading, arrow }, i) => {
    const at = plan.stages.findIndex(row => Boolean(row.arrow) === arrow &&
      Math.abs(Math.sin(heading - row.axis * Math.PI / 180)) < Math.sin(Math.PI / 6));
    if (at < 0) return null;
    const { yellow, allRed } = changes[i], followed = !arrow && plan.stages[at + 1]?.arrow;
    return groups.map(group => ({ group, start_s: starts[arrow ? at - 1 : at], end_s: starts[at + 1] - yellow - (followed ? 0 : allRed), yellow_s: yellow }));
  });
  return phases.every(Boolean) && stages.length === plan.stages.length ?
    { cycle_s, source: `published-${plan.id}-splits`, phases: phases.flat() } : null;
}
