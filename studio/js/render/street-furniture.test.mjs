import assert from "node:assert/strict";
import test from "node:test";
import { MeshBuilder, STRIDE } from "./geometry.js";
import { Renderer } from "./renderer.js";
import { buildScene } from "./scene-builder.js";

const vertices = mesh => Array.from({ length: mesh.length / STRIDE }, (_, i) => mesh.slice(i * STRIDE, (i + 1) * STRIDE));

function overlays(signalHeads, signals, timeNs, railHeads = [], railCrossings = []) {
  const opaque = new MeshBuilder();
  const renderer = Object.create(Renderer.prototype);
  renderer.built = { signalHeads, railHeads };
  renderer.buildStateOverlays({ signals, timeNs, railCrossings }, opaque, new MeshBuilder());
  return vertices(opaque.toArray());
}

test("the live vehicle signal has a circular lens that stays aligned inside its visor", () => {
  const scene = buildScene({ map: { lanes: [], signal_heads: [{ signal_group_id: "vehicle", position_m: [0, 0, 0] }] } });
  const lamps = overlays(scene.signalHeads, { vehicle: { state: "permissive_green" } }, 0);
  const lit = lamps.filter(p => p[9] > 1.5);
  assert(lit.length > 0);
  assert(lit.every(([x, y, z]) => x <= -0.253 && Math.hypot(y, z - 4.55) < 0.139));
  const rim = lit.filter(([x]) => Math.abs(x + 0.272) < 1e-5);
  assert.equal(new Set(rim.map(([, y, z]) => [Math.round(y * 1e4), Math.round(z * 1e4)].join(","))).size, 32);
});

test("the crossing signal displays a flashing walking figure on both approach faces", () => {
  const scene = buildScene({ map: { lanes: [], crosswalks: [{ signal_group_id: "walk", painted: false,
    polygon_m: [[8, -2, 0], [10, -2, 0], [10, 8, 0], [8, 8, 0]] }] } });
  assert.equal(scene.signalHeads.length, 2);
  const state = { walk: { state: "yellow" } };
  const lit = time => overlays(scene.signalHeads, state, time).filter(p => p[9] > 1.5);
  assert.equal(lit(0.75e9).length, 0);
  const green = lit(0.25e9);
  for (const head of scene.signalHeads) {
    const [x, y] = head.base;
    const local = green.filter(p => Math.hypot(p[0] - x, p[1] - y) < 0.3);
    const facing = p => (p[0] - x) * Math.cos(head.yaw) + (p[1] - y) * Math.sin(head.yaw);
    assert(local.some(p => facing(p) > 0.17));
    assert(local.some(p => facing(p) < -0.17));
    assert(local.every(p => p[2] > 2.55 && p[2] < 2.70));
  }
});

test("the rail gate keeps its striped arm dimensions in both positions", () => {
  const head = { base: [0, 0, 0], yaw: 0, width: 3.5, crossingId: "cross", path: [[0, 0, 0], [8, 0, 0]] };
  const open = overlays([], {}, 0, [head], []);
  const closed = overlays([], {}, 0, [head], [{ id: "cross", phase: "occupied" }]);
  assert(Math.abs(Math.max(...open.map(p => p[2])) - 4.95) < 1e-5);
  assert(Math.abs(Math.max(...closed.map(p => p[1])) - 3.90) < 1e-5);
  assert(closed.some(p => p[9] > 1.5 && p[2] > 2.35));
});

test("rail crossing grooves flank steel crowns at the deck height", () => {
  const map = {
    lanes: [{ id: "rail-road", width_m: 4, centerline_m: [[-10, 0, 3], [0, 0, 3]] }],
    movements: [{ id: "movement", incoming_lane_id: "rail-road", path_m: [[0, 0, 3], [8, 0, 3]] }],
    rail_crossings: [{ id: "crossing", movement_ids: ["movement"] }],
  };
  const mesh = vertices(buildScene({ map }).opaque);
  const atEnd = mesh.filter(([, y, z]) => Math.abs(y - 5) < 1e-5 && z > 3.03 && z < 3.051);
  for (const center of [4 - 0.72, 4 + 0.72]) {
    const hasEdge = (offset, height) => atEnd.some(([x, , z]) => Math.abs(x - center - offset) < 1e-5 && Math.abs(z - height) < 1e-5);
    assert(hasEdge(-0.078, 3.034) && hasEdge(0.078, 3.034));
    assert(hasEdge(-0.024, 3.05) && hasEdge(0.024, 3.05));
    assert(atEnd.some(([x, , z, nx, , nz]) => Math.abs(x - center) < 0.045 && Math.abs(nx) > 1 && nz > 4
      && Math.abs(z - 3.046) < 1e-5), "beveled steel surface faces upward");
  }
});

test("continuous chamfered portals leave the tunnel opening clear with or without the cutaway", () => {
  const lane = { id: "tunnel", road_class: "tunnel", width_m: 4, centerline_m: [[0, 0, -6], [36, 0, -6]] };
  const make = tunnelCutaway => buildScene({ map: { lanes: [lane] } }, { tunnelCutaway, showGuides: false });
  const cutaway = make(true), enclosing = make(false);
  const portal = scene => vertices(scene.opaque).filter(([x]) => x < -0.3 && x > -0.45);
  assert.deepEqual(portal(cutaway), portal(enclosing));
  assert(cutaway.transparent.length > enclosing.transparent.length);
  const front = portal(cutaway).filter(([x]) => Math.abs(x + 0.43) < 1e-5);
  assert(front.length > 16 * 3);
  assert(front.every(([, y, z]) => Math.hypot(y / 3.3, (z + 5.8) / 2.805) > 0.9999));
  assert(front.some(p => p[3] < -3.9));
});
