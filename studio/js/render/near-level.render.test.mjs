// The near level on a real WebGL2: that close agents are drawn from it, and that the shader moves points as mesh-v2.js says it
// does. Uses headless Chromium (CHROME or the Playwright cache) and the local Studio fleet.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

const cache = join(homedir(), ".cache", "ms-playwright");
const chrome = (process.env.CHROME && existsSync(process.env.CHROME)) || (existsSync(cache) && readdirSync(cache).some(name => name.startsWith("chromium_headless_shell-")));
const skip = !chrome ? "no headless Chromium" : !existsSync(new URL("../../assets/meshes/index.json", import.meta.url)) ? "no meshes" : false;

const agent = (id, type, [length_m, width_m, height_m], x, y, speed) => ({ id, type, valid: true, length_m, width_m, height_m, position_m: [x, y, 0], yaw_rad: 0, velocity_mps: [speed, 0, 0] });

function replay() {
  const coordinate_frame = { axes: "ENU", origin: { lat: 25, lon: 121, elevation_m: 0 }, projection: "WGS84-ECEF-ENU-local-layout-height" };
  const scene = { type: "scene", protocol_version: 1, manifest: { schema_version: "0.1", scenario_id: "near-level", site_id: "near-level", coordinate_frame, step_ns: 100000000, duration_ticks: 20 },
    map: { topology_version: "1", coordinate_frame, lanes: [], movements: [], stop_lines: [], signal_groups: [] } };
  const frames = Array.from({ length: 20 }, (_, tick) => ({ type: "frame", observation: { tick, time_ns: tick * 100000000, signals: {},
    agents: [agent("car-1", "car", [4.6, 1.8, 1.45], 0, 0, 0), agent("ped-1", "pedestrian", [0.5, 0.6, 1.72], 2, 2 + tick * 0.01, 1),
      agent("lorry-1", "articulated_vehicle", [16.5, 2.55, 4], -4, -6, 0)] } }));
  return [scene, ...frames].map(line => JSON.stringify(line)).join("\n") + "\n";
}

// Runs in the page: draws given vertices through the MESH2 vertex shader and reads where they land (world = model metres).
async function shaderPoints(cases) {
  const { AGENT_VS, LOC } = await import(new URL("js/render/gl.js", location.href));
  const gl = document.createElement("canvas").getContext("webgl2");
  const make = (type, source) => { const s = gl.createShader(type); gl.shaderSource(s, source); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
  const program = gl.createProgram();
  gl.attachShader(program, make(gl.VERTEX_SHADER, "#version 300 es\n#define MESH2\n" + AGENT_VS));
  gl.attachShader(program, make(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;\nout vec4 c;\nvoid main() { c = vec4(1.0); }"));
  for (const [name, at] of Object.entries(LOC)) gl.bindAttribLocation(program, at, name);
  gl.transformFeedbackVaryings(program, ["vWorld"], gl.INTERLEAVED_ATTRIBS);
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program));
  gl.useProgram(program);
  const uniform = name => gl.getUniformLocation(program, name);
  gl.uniformMatrix4fv(uniform("uViewProj"), false, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  gl.uniform3f(uniform("uSize"), 1, 1, 1);
  gl.uniform1i(uniform("uJoints"), 0);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  return cases.map(({ point, node = 0, share = 0, joints = [0, 0, 0, 0], weights = [0, 0, 0, 0], matrices = null, pivots, rolled = 0, steer = 0, axis = null }) => {
    if (pivots) gl.uniform4fv(uniform("uPivot"), pivots);
    gl.uniform3fv(uniform("uSteerAt"), axis?.at ?? [0, 0, 0]);
    gl.uniform3fv(uniform("uSteerAxis"), axis?.axis ?? [0, 0, 0]);
    gl.uniform1f(uniform("uSkinned"), matrices ? 1 : 0);
    if (matrices) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, matrices.length / 4, 1, 0, gl.RGBA, gl.FLOAT, new Float32Array(matrices));
    for (const [name, value] of [["a2Pos", point], ["a2Normal", [0, 0, 1]], ["a2Uv", [0, 0]], ["a2Ids", [0, 0, node, share * 255]], ["a2Joints", joints], ["a2Weights", weights],
      ["iPose", [0, 0, 0, 0]], ["iDims", [1, 1, 1, 0]], ["iColor", [1, 1, 1, 0]], ["iExtra", [0, 0, 0, 0]], ["iParts", [rolled, steer, 0, 0]]]) {
      gl.vertexAttrib4f(LOC[name], value[0] ?? 0, value[1] ?? 0, value[2] ?? 0, value[3] ?? 0);
    }
    const out = gl.createBuffer();
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, out);
    gl.bufferData(gl.TRANSFORM_FEEDBACK_BUFFER, 12, gl.STATIC_READ);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, out);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.beginTransformFeedback(gl.POINTS);
    gl.drawArrays(gl.POINTS, 0, 1);
    gl.endTransformFeedback();
    gl.disable(gl.RASTERIZER_DISCARD);
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null);
    const read = new Float32Array(3);
    gl.bindBuffer(gl.TRANSFORM_FEEDBACK_BUFFER, out);
    gl.getBufferSubData(gl.TRANSFORM_FEEDBACK_BUFFER, 0, read);
    return [...read];
  });
}

test("the near level is drawn for close agents and its shader agrees with mesh-v2.js", { skip, timeout: 600_000 }, async () => {
  const { launch, until } = await import("../../../scripts/demo-cdp.mjs");
  const { partPoint, skinMatrices } = await import("./mesh-v2.js");
  const scratch = await mkdtemp(join(tmpdir(), "junction-near-"));
  const file = join(scratch, "replay.jsonl");
  await writeFile(file, replay());
  const browser = await launch({ port: 0, width: 1280, height: 900 });
  try {
    const { send, evaluate } = browser;
    await browser.goto();

    // ---- the shader against the JavaScript it mirrors ----
    const car = [{ radius: 0, pivot: [0, 0, 0] }, { radius: 0.33, pivot: [1.3, 0.8, 0.33] }];
    const pivots = [0, 0, 0, 0, 1.3, 0.8, 0.33, 0.33, ...new Array(40).fill(0)];
    const axis = { at: [0.37, 0, 0.95], axis: [-Math.sin(0.45), 0, Math.cos(0.45)] };
    const joints = [{ parent: -1, bind: [0, 0, 1] }, { parent: 0, bind: [0, 0, 1.4] }];
    const half = Math.SQRT1_2;
    const matrices = [...skinMatrices(joints, { root: [0.1, 0.2, 0.9], turn: [[0, 0, half, half], [half, 0, 0, half]] }, new Float32Array(24))];
    const point = [1.5, 0.85, 0.6];
    const skinned = [0.1, 0.2, 1.5];
    const cases = [
      { point, node: 1, pivots, rolled: 0.3, steer: 0 },
      { point, node: 1, pivots, rolled: 0.3, steer: 0.4 },
      { point: [0.25, 0.27, 1.05], node: 0, share: 0.6, pivots, steer: 0.5, axis },
      { point, node: 1, share: 1, pivots, rolled: 0.3, steer: 0.5, axis },
      { point: skinned, pivots, matrices, joints: [0, 1, 0, 0], weights: [0.25, 0.75, 0, 0] },
    ];
    // A whole body from the core (iParts.y 1): no skin under the road at iParts.x; what is above it stays.
    const still = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0], rides = z => ({ point: [0.2, 0.3, z], matrices: still, weights: [1, 0, 0, 0], rolled: 0.3, steer: 1 });
    cases.push(rides(0.1), rides(0.7));
    const found = await evaluate(shaderPoints, cases);
    const posed = [0, 1, 2].map(row => [0.25, 0.75].reduce((sum, weight, j) => sum + weight * (matrices.slice(j * 12 + row * 4, j * 12 + row * 4 + 3)
      .reduce((s, value, a) => s + value * skinned[a], matrices[j * 12 + row * 4 + 3])), 0));
    const wanted = [partPoint(car, 1, point, 0.3, 0), partPoint(car, 1, point, 0.3, 0.4), partPoint(car, 0, [0.25, 0.27, 1.05], 0, 0.5, axis, 0.6),
      partPoint(car, 1, point, 0.3, 0.5, axis, 1), posed, [0.2, 0.3, 0.305], [0.2, 0.3, 0.7]];
    wanted.forEach((at, i) => at.forEach((value, a) => assert.ok(Math.abs(found[i][a] - value) < 2e-3, `case ${i}: shader ${found[i]} and script ${at}`)));

    // ---- close agents are drawn from the near level ----
    await evaluate(() => {
      globalThis.__near = [];
      const proto = WebGL2RenderingContext.prototype, draw = proto.drawElementsInstanced;
      proto.drawElementsInstanced = function (mode, count, type, offset, instances) {
        globalThis.__near.push([count, instances, this.getParameter(this.DEPTH_WRITEMASK) && this.isEnabled(this.BLEND)]);
        return draw.call(this, mode, count, type, offset, instances);
      };
    });
    const { root } = await send("DOM.getDocument", { depth: 1 });
    const { nodeId } = await send("DOM.querySelector", { nodeId: root.nodeId, selector: "#fileInput" });
    await send("DOM.setFileInputFiles", { nodeId, files: [file] });
    await until(() => evaluate(() => document.querySelector("#sourceKind")?.textContent === "重播"), "replay opened", 60_000);
    await evaluate(() => {
      if (document.querySelector("#playButton")?.getAttribute("aria-label") === "暫停") document.querySelector("#playButton").click();
      const realism = document.querySelector('input[data-toggle="realism"]');
      if (!realism.checked) realism.click();
      const camera = globalThis.junctionStudioProbe.camera();
      camera.setMode("orbit");
      globalThis.__close = () => Object.assign(camera, { target: [0, 0, 0.7], distance: 7, yaw: 0.8, pitch: 0.3 });
    });
    const ranges = await evaluate(async () => {
      const { loadStudioMeshes } = await import(new URL("js/render/mesh-assets.js", location.href));
      return (await (await loadStudioMeshes()).loadAll(e => e.kind === "pedestrian" || e.kind === "vehicle" &&
        e.draws?.some(d => ["car","tractor","trailer"].includes(d)))).filter(a => a.near && !a.key.endsWith("_bare")).map(a => ({ key: a.key, kind: a.kind, all: a.near.indices, glass: a.near.glass_indices ?? 0 }));
    });
    const vehicles = ranges.filter(r => r.kind === "vehicle"), people = ranges.filter(r => r.kind === "pedestrian");
    const drawn = (list, pick) => list.some(([count, instances]) => instances === 1 && pick.includes(count));
    // The lorry's two halves are meshes of their own.
    const halves = ["tractor", "trailer"].map(name => ranges.filter(r => r.key.startsWith(name) || r.key === "studio_"+name).map(r => r.all - r.glass));
    assert.ok(halves.every(half => half.length), "a tractor and a trailer mesh are shipped");
    const list = [];   // over all frames: each mesh appears once its file has arrived
    const calls = await until(async () => {
      // Every time: the first frame of a scene frames it whole, and on a slow machine comes after the scene's label.
      list.push(...await evaluate(() => { globalThis.__close(); return globalThis.__near.splice(0); }));
      return drawn(list, vehicles.map(r => r.all - r.glass)) && drawn(list, vehicles.map(r => r.glass)) && drawn(list, people.map(r => r.all)) && halves.every(half => drawn(list, half)) ? list : null;
    }, "the car's opaque and glass ranges and the pedestrian drawn from their near levels", 30_000);
    assert.ok(calls.length >= 3);
    // Windows are drawn blended and still write depth, so that a pane's inner face never covers its outer one.
    const panes = calls.filter(([count]) => vehicles.some(r => r.glass === count));
    assert.ok(panes.length && panes.every(([, , written]) => written), "the glass pass writes depth");
  } finally {
    await browser.close();
    await rm(scratch, { recursive: true, force: true });
  }
});
