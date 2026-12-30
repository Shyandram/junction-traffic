// The traffic-direction tool's pure helpers (director-tools.js), against worlds built in node.
import assert from "node:assert/strict";
import test from "node:test";

import { SandboxWorld } from "../../sandbox/engine.js";
import { SCENARIOS, settingsFor } from "../../sandbox/scenarios.js";
import { adjustPatch, batchOrder, POLICE_DISABLED_TEXT, POLICE_RELEASED, directorBands, directorMarkers, laneHeadings, nextUserId, paramRows, placementPatch, rejectionText,
  rejectionsIn, removeAllPatch, removePatch, revertPatch, statusText, BAND_GO, BAND_STOP, STOP_BAR } from "./director-tools.js";

function world(id, extra = {}) {
  const scene = SCENARIOS.find(item => item.id === id);
  // Police is built but not released (Task 12 ruling): these worlds opt in through the engine's internal argument.
  return new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0, ...extra }), { allowPolice: true });
}
const info = (id, extra = {}) => world(id, extra).rules.describe();
const sameColor = (a, b) => a.length === b.length && a.every((v, i) => Math.abs(v - b[i]) < 1e-9);

test("police is not released: no add-police marker by default, and the engine rejects a junction director", () => {
  assert.equal(POLICE_RELEASED, false);
  assert.deepEqual(directorMarkers(info("junction")).map(m => m.kind), []);
  // A world built the way the Studio builds it (no allowPolice): the placement is rejected, with a text for the toast.
  const scene = SCENARIOS.find(item => item.id === "junction");
  const w = new SandboxWorld(scene, settingsFor(scene, { seed: 7, maxFrames: 0 }));
  const before = structuredClone(w.rules.describe());
  const patch = placementPatch(directorMarkers(w.rules.describe(), { police: true })[0], "police");
  w.rules.apply(patch);
  const after = w.rules.describe();
  assert.deepEqual(rejectionsIn(after, patch), [{ id: "user-1", reason: "police_disabled" }]);
  assert.equal(rejectionText("police_disabled"), POLICE_DISABLED_TEXT);
  assert.equal(w.directors.policeAt("J1"), false);
  assert.deepEqual(directorMarkers(after), []); // a rejected entry gets no figure
  // The undo the toolbar sends (traffic-tools.js checkRejected) leaves no director entry.
  w.rules.apply(revertPatch(before, patch));
  assert.deepEqual(w.rules.describe().directors, []);
});

test("markers: one add-flagger per uncovered cluster, one add-police per junction (when released), one figure per director", () => {
  const o = info("obstacle", { trafficControl: "flagger" });
  assert.deepEqual(directorMarkers(o).map(m => m.kind).sort(), ["director"]);   // the merged zone covers both clusters
  assert.deepEqual(directorMarkers(info("obstacle")).map(m => m.kind), ["add-flagger", "add-flagger"]);
  assert.deepEqual(directorMarkers(info("junction"), { police: true }).map(m => m.kind), ["add-police"]);
});

test("markers: a junction with an officer has no add-police; a suppressed auto flagger leaves its clusters open", () => {
  const w = world("junction");
  w.rules.apply(placementPatch(directorMarkers(w.rules.describe(), { police: true })[0], "police"));
  const kinds = directorMarkers(w.rules.describe(), { police: true }).map(m => m.kind);
  assert.deepEqual(kinds, ["director"]);
  const o = world("obstacle", { trafficControl: "flagger" });
  o.rules.apply(removePatch(o.rules.describe().directors[0]));
  assert.deepEqual(directorMarkers(o.rules.describe()).map(m => m.kind), ["add-flagger", "add-flagger"]);
});

test("placement: user-<n> IDs (max + 1), a flagger becomes active and covers the obstruction", () => {
  const w = world("obstacle");
  const [first] = directorMarkers(w.rules.describe());
  const patch = placementPatch(first, "flagger");
  assert.deepEqual(Object.keys(patch.directors), ["user-1"]);
  assert.deepEqual(patch.directors["user-1"], { role: "flagger", kind: "segment", lane_id: first.lane_id, s_m: first.s_m });
  w.rules.apply(patch);
  const after = w.rules.describe();
  assert.equal(after.directors.find(d => d.id === "user-1").status, "active");
  assert.deepEqual(directorMarkers(after).map(m => m.kind), ["director"]);
  // IDs: one more than the largest user-<n> in the rules, whatever the gaps.
  w.rules.apply({ directors: { "user-7": { suppressed: true } } });
  assert.equal(nextUserId(w.rules.describe()), "user-8");
  // A police officer at a junction.
  const j = world("junction");
  const add = directorMarkers(j.rules.describe(), { police: true })[0];
  assert.deepEqual(placementPatch(add, "police").directors["user-1"], { role: "police", kind: "junction", junction_id: "J1" });
});

test("adjusting an auto flagger writes a user entry and suppresses the auto one", () => {
  const d = info("obstacle", { trafficControl: "flagger" }).directors[0];
  const patch = adjustPatch(d, { entry_shift_m: -5 });
  assert.deepEqual(patch.directors["auto-east-166"], { suppressed: true });
  assert.equal(Object.values(patch.directors).filter(v => v?.entry_shift_m === -5).length, 1);
});

test("adjust round trip: the new entry is active on the same zone, its entry line 5 m upstream; a second change keeps the first", () => {
  const w = world("obstacle", { trafficControl: "flagger" });
  const before = w.rules.describe();
  const auto = before.directors[0];
  w.rules.apply(adjustPatch(auto, { entry_shift_m: -5 }, before));
  const mid = w.rules.describe();
  const user = mid.directors.find(d => d.origin === "user");
  assert.equal(user.status, "active");
  assert.deepEqual(user.cluster_ids, auto.cluster_ids);
  assert.ok(Math.abs(user.a_entry_s - (auto.a_entry_s - 5)) < 1e-9, `${user.a_entry_s} vs ${auto.a_entry_s}`);
  assert.equal(mid.directors.find(d => d.id === auto.id).status, "suppressed");
  w.rules.apply(adjustPatch(user, { exit_shift_m: 3, params: { max_go_s: 60 } }, mid));
  const last = w.rules.describe();
  const again = last.directors.find(d => d.id === user.id);
  assert.equal(again.status, "active");
  assert.ok(Math.abs(again.a_entry_s - (auto.a_entry_s - 5)) < 1e-9);
  assert.ok(Math.abs(again.a_exit_s - (auto.a_exit_s + 3)) < 1e-9);
  assert.equal(last.rules.directors[user.id].params.max_go_s, 60);
  // A role change on a segment keeps the zone.
  w.rules.apply(adjustPatch(again, { role: "police" }, last));
  const police = w.rules.describe().directors.find(d => d.id === user.id);
  assert.deepEqual([police.role, police.kind, police.status], ["police", "segment", "active"]);
  // A parameter set back to null returns to the default.
  w.rules.apply(adjustPatch(police, { params: { max_go_s: null } }, w.rules.describe()));
  assert.equal(w.rules.describe().rules.directors[user.id].params?.max_go_s, undefined);
});

test("remove and remove-all", () => {
  const w = world("obstacle", { trafficControl: "flagger" });
  const auto = w.rules.describe().directors[0];
  assert.deepEqual(removePatch(auto), { directors: { [auto.id]: { suppressed: true } } });
  const j = world("junction");
  j.rules.apply(placementPatch(directorMarkers(j.rules.describe(), { police: true })[0], "police"));
  const officer = j.rules.describe().directors[0];
  assert.deepEqual(removePatch(officer), { directors: { [officer.id]: null } });
  // Remove all: users deleted (whatever their status), active automatic flaggers suppressed.
  w.rules.apply(adjustPatch(auto, { entry_shift_m: -2 }, w.rules.describe()));
  w.rules.apply({ directors: { "user-9": { role: "flagger", kind: "segment", lane_id: "east", s_m: 5 } } }); // rejected: no obstruction
  const all = removeAllPatch(w.rules.describe());
  assert.deepEqual(all, { directors: { "user-1": null, "user-9": null } });
  w.rules.apply(all);
  const left = w.rules.describe();
  assert.deepEqual(left.directors.map(d => [d.id, d.status]), [[auto.id, "suppressed"]]);
  const o = world("obstacle", { trafficControl: "flagger" });
  assert.deepEqual(removeAllPatch(o.rules.describe()), { directors: { [auto.id]: { suppressed: true } } });
});

test("a rejected placement is found and reverted to the rules before it", () => {
  const w = world("obstacle");
  const markers = directorMarkers(w.rules.describe());
  w.rules.apply(placementPatch(markers[0], "flagger"));
  const before = structuredClone(w.rules.describe()); // the Studio's copy arrives by postMessage; describe() shares rules
  const second = placementPatch({ ...markers[1], next_id: nextUserId(before) }, "flagger");
  w.rules.apply(second);
  const after = w.rules.describe();
  assert.deepEqual(rejectionsIn(after, second), [{ id: "user-2", reason: "overlap" }]);
  assert.deepEqual(revertPatch(before, second), { directors: { "user-2": null } });
  // Reverting an adjustment restores the previous entry whole.
  const user = before.directors.find(d => d.id === "user-1");
  const adjust = adjustPatch(user, { entry_shift_m: -1 }, before);
  assert.deepEqual(revertPatch(before, adjust), { directors: { "user-1": before.rules.directors["user-1"] } });
  assert.deepEqual(rejectionsIn(before, adjust), []);
});

test("assumed parameters are labelled", () => {
  const rows = paramRows(info("obstacle", { trafficControl: "flagger" }).directors[0]);
  assert.equal(rows.find(r => r.key === "max_go_s").basis, "assumed");
  assert.equal(rows.find(r => r.key === "gap_s").basis, "US");
  for (const row of rows) {
    assert.ok(row.min <= row.max && row.step > 0, row.key);
    assert.ok(row.value === null || (row.value >= row.min && row.value <= row.max), `${row.key} ${row.value}`);
  }
});

test("parameter rows follow the control kind: a police-role segment runs on the segment keys; police at a junction on its own", () => {
  const segmentKeys = paramRows({ role: "police", kind: "segment" }).map(r => r.key);
  assert.ok(segmentKeys.includes("max_go_s") && segmentKeys.includes("hold_setback_m") && !segmentKeys.includes("max_go_factor"));
  const policeKeys = paramRows({ role: "police", kind: "junction" }).map(r => r.key);
  assert.ok(policeKeys.includes("max_go_factor") && policeKeys.includes("min_go_s") && !policeKeys.includes("max_go_s"));
  // A stored value is shown instead of the default.
  assert.equal(paramRows({ role: "flagger", kind: "segment", params: { gap_s: 6 } }).find(r => r.key === "gap_s").value, 6);
});

test("rejection texts cover every engine reason", () => {
  for (const r of ["junction", "crosswalk", "overlap", "no_obstruction"]) assert.ok(rejectionText(r));
  assert.equal(rejectionText("junction"), "Cannot deploy a flagger across a junction");
  assert.equal(rejectionText("crosswalk"), "Cannot deploy a flagger across a crosswalk");
  assert.equal(rejectionText("overlap"), "Control zones overlap");
  assert.equal(rejectionText("no_obstruction"), "No obstruction requiring alternating traffic");
  for (const r of ["role", "no_junction", "unsupported", "something_new"]) assert.ok(rejectionText(r).length > 0, r);
  // G19 final review: zone validity, one-way roads, police not released. Each has its own text (not the fallback).
  for (const r of ["zone_inverted", "entry_past_obstruction", "exit_before_obstruction", "opposite_obstruction_outside", "no_opposite", "police_disabled"]) {
    assert.ok(!rejectionText(r).startsWith("Cannot deploy ("), r);
  }
});

test("bands: released lane green, held lane red, a stop bar per side", () => {
  const w = world("obstacle", { trafficControl: "flagger", eastRate: 0, westRate: 0 });
  const described = w.rules.describe();
  w.directors.get("auto-east-166").force("go", "B");
  const bands = directorBands(described, w.currentObservation().directors);
  const green = bands.filter(b => sameColor(b.rgba, BAND_GO));
  const red = bands.filter(b => sameColor(b.rgba, BAND_STOP));
  const bars = bands.filter(b => sameColor(b.rgba, STOP_BAR));
  assert.equal(green.length, 1);
  assert.equal(red.length, 1);
  assert.equal(bars.length, 2);
  // West (B, y > 0) is released; east (A, y < 0) held; both bands run inside the zone (x ∈ [-24.25, 70.225]).
  assert.ok(green[0].points.every(p => p[1] > 0 && p[0] >= -24.3 && p[0] <= 70.3));
  assert.ok(red[0].points.every(p => p[1] < 0 && p[0] >= -24.3 && p[0] <= 70.3));
  // Stop bars: hold_setback_m (1 m) short of each side's entry line, across its lane.
  const xs = bars.map(b => (b.points[0][0] + b.points[1][0]) / 2).sort((a, b) => a - b);
  assert.ok(Math.abs(xs[0] - (-24.25 - 1)) < 0.05 && Math.abs(xs[1] - (70.225 + 1)) < 0.05, xs.join());
  // No director, no bands.
  assert.deepEqual(directorBands(described, null), []);
});

test("bands: an officer's go approaches green, the others red, with a stop bar at each lane end", () => {
  const w = world("junction");
  w.rules.apply(placementPatch(directorMarkers(w.rules.describe(), { police: true })[0], "police"));
  for (let i = 0; i < 200; i++) w.step({ observe: false });
  const observed = w.currentObservation().directors;
  const described = w.rules.describe();
  const bands = directorBands(described, observed);
  const lanes = Object.entries(observed[0].states).filter(([id]) => described.lanes.some(lane => lane.id === id));
  assert.equal(bands.filter(b => sameColor(b.rgba, BAND_GO)).length, lanes.filter(([, s]) => s === "go").length);
  assert.equal(bands.filter(b => sameColor(b.rgba, STOP_BAR)).length, lanes.length);
  assert.ok(lanes.some(([, s]) => s === "go"), "a phase is released by 10 s");
});

test("status text: direction from the lane heading, batch order from the events", () => {
  const described = info("obstacle", { trafficControl: "flagger" });
  const names = laneHeadings(described);
  assert.equal(names.east, "Eastbound");
  assert.equal(names.west, "Westbound");
  const go = { kind: "segment", gesture: "go", facing: "east", states: { east: "go", west: "stop" } };
  assert.equal(statusText(go, { queue_max: 2, violations: 0 }, { names, served: 3 }), "Eastbound released, vehicle 3 / peak queue 2");
  assert.equal(statusText(go, null, { names }), "Eastbound released");
  assert.equal(statusText({ ...go, gesture: "stop", states: { east: "clearing", west: "stop" } }, null, { names }), "Eastbound clearing");
  assert.equal(statusText({ ...go, gesture: "all_stop", facing: null }, null, { names }), "Both ways stopped");
  const police = { kind: "junction", gesture: "go", phase: 1, states: { "north-in": "go", "south-in": "go", "east-in": "stop", "cross-east": "go" } };
  const j = laneHeadings(info("junction"));
  assert.equal(statusText(police, { violations: 1 }, { names: j }), `${j["north-in"]}, ${j["south-in"]} released (phase 2), violations 1`);
  assert.equal(statusText({ ...police, gesture: "all_stop" }, null, { names: j }), "Changing phase, all stopped");
  // Batch order: the last single_lane_enter of that director after its last phase change.
  const events = [
    { raw: { type: "single_lane_phase", director_id: "d" } }, { raw: { type: "single_lane_enter", director_id: "d", order: 1 } },
    { raw: { type: "single_lane_enter", director_id: "e", order: 5 } }, { raw: { type: "single_lane_enter", director_id: "d", order: 2 } },
  ];
  assert.equal(batchOrder(events, "d"), 2);
  assert.equal(batchOrder([...events, { raw: { type: "single_lane_phase", director_id: "d" } }], "d"), 0);
  assert.equal(batchOrder([], "d"), null);
});

test("one-way: no add-flagger marker for an obstruction on a lane without an opposite lane (crash scene)", () => {
  // G27 1b T1 (foreign pin: the wreck id comes from the seeded crash run; census-task-3.md mover 1).
  const w = world("crash", { behaviourLegacy: "pre-g27" });
  while (w.time < 50) w.step({ observe: false });
  const described = w.rules.describe();
  assert.ok(described.obstructions.some(item => item.id === "right-456" && item.needs_borrow));
  assert.deepEqual(directorMarkers(described).filter(m => m.kind === "add-flagger"), []);
});
