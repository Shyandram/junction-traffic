import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { addVia, deleteSelection, drawRoad, moveNode, removeEntry, setControlType, setCornerRadius, setEntry, setLaneTurns, setRoad, setSignalTiming, splitRoad } from "./builder-edit.js";
import { createHistory } from "./builder-history.js";
import { canonical, newScenario } from "./builder-model.js";
import { snapPoint } from "./builder-snap.js";

const sha = doc => createHash("sha256").update(canonical(doc)).digest("hex");

// Small deterministic generator (mulberry32) so a failing sequence can be replayed.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomEdit(doc, rand) {
  const pick = list => list[Math.floor(rand() * list.length)];
  const kinds = doc.roads.length ? ["draw", "draw", "move", "split", "via", "delete", "road", "turns", "control", "radius", "timing", "entry"] : ["draw"];
  const kind = pick(kinds);
  const coord = () => Math.round((rand() * 300 - 150) * 2) / 2;
  const node = () => pick(doc.nodes);
  const road = () => pick(doc.roads);
  switch (kind) {
    case "draw": {
      const points = [[coord(), coord()], [coord(), coord()]];
      return [`draw`, d => drawRoad(d, points.map(p => snapPoint(d, p, { scale: 4, gridM: rand() < 0.5 ? 5 : 0 })))];
    }
    case "move": { const n = node(), x = coord(), y = coord(); return ["move", d => moveNode(d, n.id, x, y)]; }
    case "split": { const r = road(), at = [coord(), coord()]; return ["split", d => splitRoad(d, r.id, at)]; }
    case "via": { const r = road(), at = [coord(), coord()]; return ["via", d => addVia(d, r.id, at)]; }
    case "delete": { const r = road(), n = node(), byNode = rand() < 0.3; return ["delete", d => deleteSelection(d, byNode ? { nodes: [n.id] } : { roads: [r.id] })]; }
    case "road": { const r = road(), f = 1 + Math.floor(rand() * 3), b = Math.floor(rand() * 3); return ["road", d => setRoad(d, r.id, { lanes: { forward: f, backward: b || 1 } })]; }
    case "turns": { const r = road(); return ["turns", d => setLaneTurns(d, r.id, "forward", 0, pick([["left"], ["through", "right"], ["right"]]))]; }
    case "control": { const n = node(), type = pick(["none", "priority", "yield", "stop", "all_way_stop", "signal"]); return ["control", d => setControlType(d, n.id, type)]; }
    case "radius": { const n = node(), v = 3 + Math.floor(rand() * 20); return ["radius", d => setCornerRadius(d, n.id, v)]; }
    case "timing": { const n = node(), v = 5 + Math.floor(rand() * 40); return ["timing", d => setSignalTiming(d, n.id, { green_s: v })]; }
    default: { const n = node(); return ["entry", d => (rand() < 0.7 ? setEntry(d, n.id, { vehicles_per_hour: 100 }) : removeEntry(d, n.id))]; }
  }
}

test("any sequence of edits, fully undone, gives back the starting file (same hash); redo gives the final one", () => {
  for (const seed of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const rand = random(seed);
    const history = createHistory(newScenario({ id: "undo-test" }));
    const start = sha(history.doc);
    let applied = 0;
    const checkpoints = [start];
    for (let i = 0; i < 60; i++) {
      const [label, edit] = randomEdit(history.doc, rand);
      const before = history.size;
      history.execute(label, edit);
      if (history.size > before) { applied++; checkpoints.push(sha(history.doc)); }
    }
    assert.ok(applied >= 10, `seed ${seed}: ${applied} edits applied`);
    const final = sha(history.doc);
    assert.equal(final, checkpoints.at(-1));
    for (let i = applied; i > 0; i--) {
      assert.ok(history.undo());
      assert.equal(sha(history.doc), checkpoints[i - 1], `seed ${seed}: undo step ${i}`);
    }
    assert.equal(sha(history.doc), start, `seed ${seed}: back to the start`);
    assert.equal(history.canUndo, false);
    for (let i = 0; i < applied; i++) assert.ok(history.redo());
    assert.equal(sha(history.doc), final, `seed ${seed}: redo reaches the same file`);
    assert.equal(history.canRedo, false);
  }
});

test("a new edit after an undo drops the redo branch; failed and unchanged edits leave no entry", () => {
  const history = createHistory(newScenario());
  const draw = (...points) => history.execute("draw", d => drawRoad(d, points.map(p => snapPoint(d, p, { scale: 4 }))));
  draw([0, 0], [100, 0]);
  draw([0, 50], [100, 50]);
  assert.equal(history.size, 2);
  history.undo();
  assert.equal(history.canRedo, true);
  draw([0, -50], [100, -50]);
  assert.equal(history.canRedo, false);
  assert.equal(history.size, 2);
  const failed = history.execute("bad", d => setRoad(d, d.roads[0].id, { lanes: { forward: 9 } }));
  assert.equal(failed.ok, false);
  assert.equal(history.size, 2);
  const same = history.execute("same", d => setRoad(d, d.roads[0].id, { lanes: { forward: 1 } }));
  assert.equal(same.unchanged, true);
  assert.equal(history.size, 2);
  assert.equal(history.undoLabel, "draw");
});

test("a drag collapses into one undo step; seal() ends the gesture", () => {
  const history = createHistory(newScenario());
  history.execute("draw", d => drawRoad(d, [{ x: 0, y: 0, kind: "free" }, { x: 100, y: 0, kind: "free" }]));
  const start = sha(history.doc);
  const node = history.doc.nodes[1].id;
  for (const x of [101, 105, 110, 120]) history.execute("move", d => moveNode(d, node, x, 0), { merge: `move:${node}` });
  assert.equal(history.size, 2);
  history.seal();
  history.execute("move", d => moveNode(d, node, 130, 0), { merge: `move:${node}` });
  assert.equal(history.size, 3, "a new gesture is a new step");
  history.undo();
  assert.equal(history.doc.nodes[1].x, 120);
  history.undo();
  assert.equal(history.doc.nodes[1].x, 100);
  assert.notEqual(start, undefined);
});

test("the stack is limited to 200 steps", () => {
  const history = createHistory(newScenario());
  history.execute("draw", d => drawRoad(d, [{ x: 0, y: 0, kind: "free" }, { x: 100, y: 0, kind: "free" }]));
  const id = history.doc.roads[0].id;
  for (let i = 0; i < 250; i++) history.execute("width", d => setRoad(d, id, { lane_width_m: 3 + (i % 2 ? 0.5 : 0.25) + i / 1000 }));
  assert.equal(history.size, 200);
  let undone = 0;
  while (history.undo()) undone++;
  assert.equal(undone, 200);
});

test("reset replaces the file and clears the stacks; the change callback sees each document", () => {
  const seen = [];
  const history = createHistory(newScenario(), { onChange: doc => seen.push(doc.roads.length) });
  history.execute("draw", d => drawRoad(d, [{ x: 0, y: 0, kind: "free" }, { x: 50, y: 0, kind: "free" }]));
  history.undo();
  history.redo();
  history.reset(newScenario({ id: "other" }));
  assert.deepEqual(seen, [1, 0, 1, 0]);
  assert.equal(history.canUndo, false);
  assert.equal(history.doc.id, "other");
});
