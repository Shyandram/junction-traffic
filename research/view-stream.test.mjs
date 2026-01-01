import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";

const initialScene = {
  type: "scene", protocol_version: 1,
  manifest: { scenario_id: "extension-replay", coordinate_frame: { axes: "ENU", origin: null } },
  map: {
    lanes: [{ id: "initial-lane", centerline_m: [[-10, 0, 0], [0, 0, 0]] }],
    movements: [], stop_lines: [],
  },
};
const extendedScene = {
  ...initialScene,
  scene_revision: 1,
  map: {
    ...initialScene.map,
    lanes: [...initialScene.map.lanes, { id: "extended-lane", centerline_m: [[0, 0, 0], [10, 0, 0]] }],
    stop_lines: [{ id: "extended-stop", line_m: [[2, 3, 0], [8, 3, 0]] }],
  },
};
const frame = (tick, revision, done = false) => ({
  type: "frame", events: [], applied_actions: {}, done, end_reason: done ? "duration_reached" : null,
  observation: { tick, time_ns: tick * 100_000_000, agents: [], signals: {}, scene_revision: revision },
});

function run(viewer, messages, ...args) {
  return spawnSync(process.execPath, [`research/${viewer}.mjs`, ...args], {
    encoding: "utf8", input: `${messages.map(message => JSON.stringify(message)).join("\n")}\n`,
  });
}

const viewers = [
  { viewer: "view-replay", geometry: /^ +={10,}$/m, tick: value => new RegExp(`^Tick ${value} \\|`, "m") },
  { viewer: "view-scene", geometry: /<title>extended-stop<\/title>/, tick: value => new RegExp(`data-tick="${value}"`) },
];

for (const { viewer, geometry, tick } of viewers) {
  test(`${viewer} renders each selected tick with the geometry from its scene`, () => {
    const messages = [initialScene, frame(0), extendedScene, frame(1, 1, true)];
    const original = run(viewer, messages, "--tick", "0");
    assert.equal(original.status, 0, original.stderr);
    assert.match(original.stdout, tick(0));
    assert.doesNotMatch(original.stdout, geometry);

    for (const args of [["--tick", "1"], []]) {
      const extended = run(viewer, messages, ...args);
      assert.equal(extended.status, 0, extended.stderr);
      assert.match(extended.stdout, tick(1));
      assert.match(extended.stdout, geometry);
    }
  });

  test(`${viewer} accepts legacy scene and frame messages without revisions`, () => {
    const legacy = run(viewer, [initialScene, frame(0), frame(1, undefined, true)]);
    assert.equal(legacy.status, 0, legacy.stderr);
    assert.match(legacy.stdout, tick(1));
    assert.doesNotMatch(legacy.stdout, geometry);
  });

  test(`${viewer} rejects frames whose scene revision was never published`, () => {
    const invalid = run(viewer, [initialScene, frame(0), frame(1, 1, true)]);
    assert.equal(invalid.status, 1);
    assert.match(invalid.stderr, /scene_revision/);
    assert.equal(invalid.stdout, "");
  });

  test(`${viewer} rejects a replacement with an invalid or repeated scene revision`, () => {
    for (const scene_revision of [null, "1", 0]) {
      const invalid = run(viewer, [initialScene, frame(0), { ...extendedScene, scene_revision }, frame(1, 1, true)]);
      assert.equal(invalid.status, 1);
      assert.match(invalid.stderr, /scene_revision/);
      assert.equal(invalid.stdout, "");
    }
  });
}

test("view-replay --follow displays a new scene within the current simulation second", () => {
  const messages = [{ ...initialScene, scene_revision: 0 }, frame(0, 0), extendedScene, frame(1, 1), frame(2, 1, true)];
  const followed = run("view-replay", messages, "--follow");
  assert.equal(followed.status, 0, followed.stderr);
  const rendered = followed.stdout.split(/(?=^Tick )/m);
  assert.equal(rendered.length, 3);
  assert.match(rendered[0], /^Tick 0 \|/);
  assert.doesNotMatch(rendered[0], /^ +={10,}$/m);
  assert.match(rendered[1], /^Tick 1 \|/);
  assert.match(rendered[1], /^ +={10,}$/m);
  assert.match(rendered[2], /^Tick 2 \|/);
  assert.match(rendered[2], /^ +={10,}$/m);
});
