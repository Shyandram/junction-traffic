import { readFile } from "node:fs/promises";
import { basename } from "node:path";

import { importAmitControls } from "./amit-controls.mjs";
import { readAmitFrames, scanAmitTracks } from "./amit-trajectories.mjs";
import { createDirectedLineObserver } from "./directed-line-observer.mjs";
import { ReplayWorld } from "./replay.mjs";
import { isId, requireValid } from "./road-map.mjs";

export async function loadAmitReplay(prefix, { release = "unspecified" } = {}) {
  const recording = basename(prefix);
  requireValid(/^A\d{2}-\d{2}$/.test(recording), "Expected an AMIT-SI prefix such as A03/A03-01");
  requireValid(isId(release), "Expected a release identifier");
  const path = `${prefix}_TRJ.csv`;
  const [profile, lines, signals] = await Promise.all([
    scanAmitTracks(path), readFile(`${prefix}_linemarking.csv`, "utf8"), readFile(`${prefix}_signal.csv`, "utf8"),
  ]);
  const { step_ns, duration_ticks, first_frame, last_frame, source_time_offset_s } = profile;
  const { map, signalIntervals, diagnostics } = importAmitControls(lines, signals, { step_ns, duration_ticks, source_time_offset_s });
  const manifest = {
    schema_version: "0.1", scenario_id: `amit-si-${recording}`, site_id: recording.slice(0, 3),
    coordinate_frame: map.coordinate_frame,
    step_ns, duration_ticks,
    source: { dataset: "AMIT-SI", release, recording_id: recording, doi: "10.57770/2SFJ2G", license: "CC-BY-NC-4.0",
      source_coordinate_convention: "image-local-x-right-y-down-metres", first_frame, last_frame, source_time_offset_s },
  };
  return { manifest, map, signalIntervals, diagnostics, profile, frames: () => readAmitFrames(path, profile) };
}

export async function measureAmitApproach(scenario, { approach, exit = null, inward_direction_xy } = {}) {
  requireValid(/^[A-D]$/.test(approach), "Expected an AMIT approach A, B, C or D");
  requireValid(exit === null || /^[A-D]O$/.test(exit), "Expected an AMIT exit AO, BO, CO or DO");
  const stopId = `stopline:${approach}`;
  const stop = scenario.map.stop_lines.find(line => line.id === stopId);
  requireValid(stop?.line_m.length === 2, `Missing AMIT stop line ${stopId}`);
  const entry = `${approach}I`;
  const groups = new Map(["car", "motorcycle"].map(type => [type, { labels: new Set(), crossings: 0 }]));
  const observer = createDirectedLineObserver([{ ...stop, direction_xy: inward_direction_xy }], {
    include(agent) {
      const group = groups.get(agent.type);
      if (!group || agent.source_entry_label !== entry || (exit !== null && agent.source_exit_label !== exit)) return false;
      group.labels.add(agent.source_track_id);
      return true;
    },
    identity: agent => `${agent.type}:${agent.source_track_id}`,
    front: agent => agent.source_front_xy_m?.length === 2
      ? [agent.source_front_xy_m[0], -agent.source_front_xy_m[1]]
      : null,
  });

  const world = new ReplayWorld();
  try {
    observer.observe(await world.reset(scenario));
    let result;
    do {
      result = await world.step();
      observer.observe(result.observation);
    } while (!result.done);
    for (const crossing of observer.result()) groups.get(crossing.type).crossings++;
    return {
      method: "amit-directed-stopline-front-v1", source: scenario.manifest.source, stop_line_id: stopId, entry, exit,
      inward_direction_xy, duration_seconds: result.observation.time_ns / 1e9, recording_rows: scenario.profile.row_count,
      by_type: Object.fromEntries([...groups].map(([type, { labels, crossings }]) =>
        [type, { labeled_tracks: labels.size, observed_stopline_crossings: crossings }])),
    };
  } finally {
    await world.close();
  }
}
