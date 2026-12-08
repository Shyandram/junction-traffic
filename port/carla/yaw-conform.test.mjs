// Regression for the heading deviations seen when a real OSM scene was loaded in CARLA 0.9.15: the replay yaw is the chord heading
// (it steps at a polyline vertex) while the exported lane turns smoothly through the tangent fillet. Synthetic map, no core binary.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { exportCarla } from "./export.mjs";
import { parseXodr, sampleLanes } from "./xodr-sample.mjs";

const wrapDeg = d => ((d + 540) % 360) - 180;
const lane = (id, pts, successors = []) => ({ id, centerline_m: pts, width_m: 3.25, allowed_types: ["car"], successors, source_road_id: id });
// a 92 degree OSM-like corner whose first chord is only 2.08 m long (fillet radius limited to ~1 m), and a 90 degree corner with 40 m legs (R = 5 m)
const SHORT = [[60.44, 47.99, 0], [60.574, 50.062, 0], [49.94, 50.729, 0]];
const LONG = [[0, 0, 0], [40, 0, 0], [40, 40, 0]];
const map = { lanes: [lane("short", SHORT), lane("long", LONG.map(([x, y, z]) => [x + 200, y, z]))], movements: [], stop_lines: [], signal_groups: [] };

const chordHeading = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
function walk(points, laneId, id, step = 0.05) {
  const rows = [];
  for (let k = 0; k + 1 < points.length; k++) {
    const a = points[k], b = points[k + 1], len = Math.hypot(b[0] - a[0], b[1] - a[1]), yaw = chordHeading(a, b);
    for (let d = 0; d < len; d += step) rows.push({ id, type: "car", lane_id: laneId, yaw_rad: yaw, position_m: [a[0] + (b[0] - a[0]) * d / len, a[1] + (b[1] - a[1]) * d / len, 0], velocity_mps: [5 * Math.cos(yaw), 5 * Math.sin(yaw), 0], length_m: 4.5, width_m: 1.8 });
  }
  return rows;
}

function replayWith(extraAgents) {
  const agents = [...walk(SHORT, "short", "a"), ...walk(LONG.map(([x, y, z]) => [x + 200, y, z]), "long", "b")];
  const lines = [JSON.stringify({ type: "scene", manifest: { step_ns: 100000000, scenario_id: "yaw-conform-test" }, map })];
  const ticks = Math.max(...[agents.filter(a => a.id === "a").length, agents.filter(a => a.id === "b").length]);
  const byId = id => agents.filter(a => a.id === id);
  for (let t = 0; t < ticks; t++) {
    const obs = [byId("a")[t], byId("b")[t]].filter(Boolean);
    obs.push(...extraAgents(t));
    lines.push(JSON.stringify({ type: "frame", observation: { tick: t, time_ns: t * 1e8, agents: obs } }));
  }
  return lines.join("\n");
}

async function exportWith(extra) {
  const dir = mkdtempSync(join(tmpdir(), "v08-yaw-conform-"));
  try {
    writeFileSync(join(dir, "replay.jsonl"), replayWith(extra));
    const manifest = await exportCarla({ replay: join(dir, "replay.jsonl"), out: join(dir, "out") });
    return { manifest, traj: JSON.parse(readFileSync(join(dir, "out", "trajectories.json"), "utf8")), xodr: readFileSync(join(dir, "out", "map.xodr"), "utf8") };
  } finally { if (dir.startsWith(tmpdir())) rmSync(dir, { recursive: true, force: true }); }
}

// heading difference (deg) between a sample and the exported lane direction at its nearest centre point
function headingDiffs(xodr, traj, id) {
  const lanes = sampleLanes(parseXodr(xodr), 0.02).filter(l => l.junction === "-1");
  const out = [];
  for (const t of traj.ticks) for (const r of t.a) {
    if (r[0] !== id) continue;
    let best = { d: Infinity };
    for (const l of lanes) for (const c of l.centre) { const d = Math.hypot(c.x - r[1], c.y - r[2]); if (d < best.d) best = { d, hdg: c.hdg + (l.lane > 0 ? Math.PI : 0) }; }
    out.push(Math.abs(wrapDeg((r[4] - best.hdg) * 180 / Math.PI)));
  }
  return out;
}

test("v08 carla yaw: chord-heading yaw inside a fillet is conformed to the exported lane (was up to 25 deg off, now within 15)", async () => {
  const { manifest, traj, xodr } = await exportWith(() => []);
  assert.ok(manifest.map.max_fillet_deviation_m > 0.4, "the short-leg corner is a strongly filleted one");
  for (const id of ["a", "b"]) {
    const worst = Math.max(...headingDiffs(xodr, traj, id));
    assert.ok(worst <= 15, `${id}: worst heading difference ${worst.toFixed(2)} deg`);
  }
  assert.ok(manifest.yaw_conform.samples_changed > 20, `${manifest.yaw_conform.samples_changed} samples conformed`);
  assert.ok(manifest.yaw_conform.max_change_deg > 15, "the unconformed replay would have failed the 15 degree check");
  // positions are untouched
  const first = traj.ticks[0].a.find(r => r[0] === "a");
  assert.deepEqual([first[1], first[2]], [60.44, 47.99]);
});

test("v08 carla yaw: yaw that is not a chord heading (collision spin, lane-change angle) is left alone", async () => {
  // agent c sits on lane "short" inside the fillet with a yaw 20 degrees away from either chord; it must keep that yaw
  const spinYaw = chordHeading(SHORT[0], SHORT[1]) + 0.35;
  const { traj } = await exportWith(t => (t % 5 === 0 ? [{ id: "c", type: "car", lane_id: "short", yaw_rad: spinYaw, position_m: [60.56, 49.6, 0], velocity_mps: [0, 1, 0] }] : []));
  const rows = traj.ticks.flatMap(tk => tk.a.filter(r => r[0] === "c"));
  assert.ok(rows.length > 3);
  for (const r of rows) assert.ok(Math.abs(r[4] - +spinYaw.toFixed(5)) < 1e-9, `spin yaw changed to ${r[4]}`);
});

test("v08 carla yaw: an agent that names no lane is not touched", async () => {
  const yaw = chordHeading(SHORT[0], SHORT[1]);
  const { traj } = await exportWith(t => (t % 5 === 0 ? [{ id: "d", type: "car", yaw_rad: yaw, position_m: [60.56, 49.6, 0], velocity_mps: [0, 1, 0] }] : []));
  for (const r of traj.ticks.flatMap(tk => tk.a.filter(x => x[0] === "d"))) assert.equal(r[4], +yaw.toFixed(5));
});
