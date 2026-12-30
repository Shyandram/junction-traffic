// Draws the traffic signs of a real place (scenery/street-signs.js says which, sign-places.js where): every face painted once
// onto one atlas, plates with a grey back on galvanised posts, one draw call. Faces send headlights back at night.
import { codesWith } from "../countries/index.js";
import { COMMON, REAL, program } from "./gl.js";
import { artwork } from "./sign-art.js";
import { placeSignsSteps } from "./sign-places.js";
import { drain, NEXT_FRAME } from "./deferred.js";
import { signsFor } from "../scenery/street-signs.js";

export const SIGN_COUNTRIES = codesWith("signs");
const ATLAS = 2048, PX_PER_M = 600, MAX_TILE = 512, PAD = 6;
const POST_M = 0.038, FACE_OUT = 0.05, FACE = 0, BACK = 1, METAL = 2, FLOATS = 9;

// Shelves of tiles, tallest first; the density halves until all fit. specs: Map(key -> { spec, w, h }).
export function packAtlas(specs, size = ATLAS) {
  for (let density = PX_PER_M; density > 20; density /= 1.25) {
    const tiles = [...specs].map(([key, { w, h }]) => { const px = Math.min(MAX_TILE, Math.round(w * density)); return { key, w: px, h: Math.max(8, Math.round(px * h / w)) }; })
      .sort((a, b) => b.h - a.h);
    let x = PAD, y = PAD, shelf = 0, fits = true;
    for (const tile of tiles) {
      if (x + tile.w + PAD > size) { x = PAD; y += shelf + PAD; shelf = 0; }
      if (y + tile.h + PAD > size || tile.w + 2 * PAD > size) { fits = false; break; }
      Object.assign(tile, { x, y });
      x += tile.w + PAD;
      shelf = Math.max(shelf, tile.h);
    }
    if (fits) return new Map(tiles.map(tile => [tile.key, tile]));
  }
  throw new Error("sign faces do not fit one atlas");
}

function paint(ctx, tile, { h, layers }) {
  const k = tile.w / 1000;
  for (const [colour, path, matrix, char, lang] of layers) {
    ctx.save();
    ctx.setTransform(k, 0, 0, tile.h / h, tile.x, tile.y);
    if (matrix) ctx.transform(...matrix);
    ctx.fillStyle = colour;
    if (path === null) { ctx.font = lang === "ja" ? "700 1000px 'Noto Sans CJK JP', 'Hiragino Sans', 'Yu Gothic', sans-serif" : "700 1000px sans-serif"; ctx.textBaseline = "alphabetic"; ctx.fillText(char, 0, 880); }
    else ctx.fill(new Path2D(path), layers.evenodd ? "evenodd" : "nonzero");
    ctx.restore();
  }
}

// The triangles of placeSigns() output, control signs first. tiles: packAtlas(). -> { data, control, count } (vertices).
export function signMesh({ posts, walls }, tiles, size = ATLAS) {
  const out = [];
  const vertex = (p, n, uv, kind) => out.push(p[0], p[1], p[2], n[0], n[1], n[2], uv[0], uv[1], kind);
  const quad = (p, n, uv, kind) => { for (const i of [0, 1, 2, 0, 2, 3]) vertex(p[i], n, uv[i], kind); };
  // A plate centred at c, read by traffic heading `yaw`, standing `out` metres towards it from c.
  const plate = (c, yaw, w, h, tile, offset, back) => {
    const forward = [Math.cos(yaw), Math.sin(yaw)], right = [forward[1], -forward[0]];
    const corner = (u, v, d) => [c[0] - forward[0] * d + right[0] * u * w / 2, c[1] - forward[1] * d + right[1] * u * w / 2, c[2] + v * h / 2];
    const uv = [[tile.x, tile.y + tile.h], [tile.x + tile.w, tile.y + tile.h], [tile.x + tile.w, tile.y], [tile.x, tile.y]].map(p => [p[0] / size, p[1] / size]);
    const ring = d => [corner(-1, -1, d), corner(1, -1, d), corner(1, 1, d), corner(-1, 1, d)];
    quad(ring(offset), [-forward[0], -forward[1], 0], uv, FACE);
    if (back) { const r = ring(offset - 0.004); quad([r[1], r[0], r[3], r[2]], [forward[0], forward[1], 0], [uv[1], uv[0], uv[3], uv[2]], BACK); }
  };
  const tube = (x, y, z0, z1, r, sides = 8) => {
    for (let i = 0; i < sides; i++) {
      const [a, b] = [i, i + 1].map(k => k / sides * Math.PI * 2), n = [Math.cos((a + b) / 2), Math.sin((a + b) / 2), 0];
      const p = (t, z) => [x + Math.cos(t) * r, y + Math.sin(t) * r, z];
      quad([p(a, z0), p(b, z0), p(b, z1), p(a, z1)], n, [[0, 0], [0, 0], [0, 0], [0, 0]], METAL);
      for (const q of [[x, y, z1], p(a, z1), p(b, z1)]) vertex(q, [0, 0, 1], [0, 0], METAL);
    }
  };
  let control = 0;
  for (const wanted of [true, false]) {
    for (const post of posts) {
      if (Boolean(post.control) !== wanted) continue;
      const [x, y, z] = post.base;
      // Blades stand on top of the post, which would otherwise show through their lettering; a short stem joins two of them.
      const blades = post.plates.filter(p => p.double).sort((a, b) => a.z - b.z);
      if (post.own) tube(x, y, z, z + (blades.length ? blades[0].z - blades[0].h / 2 + 0.01 : Math.max(...post.plates.map(p => p.z + p.h / 2)) - 0.02), POST_M);
      for (const [a, b] of blades.slice(1).map((b, i) => [blades[i], b])) tube(x, y, z + a.z + a.h / 2 - 0.01, z + b.z - b.h / 2 + 0.01, 0.012);
      for (const p of post.plates) {
        const c = [x, y, z + p.z], tile = tiles.get(JSON.stringify(p.spec));
        // On a mast arm's thicker pole the plate stands further out.
        const stand = post.own ? FACE_OUT : 0.14;
        if (p.double) for (const turn of [0, Math.PI]) plate(c, p.yaw + turn, p.w, p.h, tile, 0.006, false);
        else {
          plate(c, p.yaw, p.w, p.h, tile, stand, true);
          for (const dz of [-0.3, 0.3]) tube(x, y, c[2] + dz * p.h - 0.02, c[2] + dz * p.h + 0.02, post.own ? POST_M + 0.009 : 0.135);
        }
      }
    }
    if (wanted) control = out.length / FLOATS;
  }
  for (const wall of walls) plate(wall.position, wall.yaw, wall.w, wall.h, tiles.get(JSON.stringify(wall.spec)), 0.01, Boolean(wall.back));
  return { data: new Float32Array(out), control, count: out.length / FLOATS };
}

const VERTEX = `
in vec3 aPos;
in vec3 aNormal;
layout(location = 2) in vec2 aUv;
layout(location = 3) in float aKind;
uniform mat4 uViewProj;
uniform vec3 uEye;
out vec2 vUv;
out vec3 vNormal;
out vec3 vWorld;
out float vKind;
out float vDistance;
void main() {
  vUv = aUv; vNormal = aNormal; vWorld = aPos; vKind = aKind;
  vDistance = distance(aPos, uEye);
  gl_Position = uViewProj * vec4(aPos, 1.0);
}`;
const fragment = () => `
precision highp float;
in vec2 vUv;
in vec3 vNormal;
in vec3 vWorld;
in float vKind;
in float vDistance;
uniform sampler2D uMap;
uniform float uPlain; // the Studio's plain view has no sky light: flat shading, as its other models have
${COMMON}
${REAL}
out vec4 outColor;
void main() {
  vec4 t = texture(uMap, vUv);
  if (vKind < 1.5 && t.a < 0.5) discard;
  vec3 n = normalize(vNormal);
  vec3 albedo = vKind < 0.5 ? toLinear(t.rgb / max(t.a, 0.001)) : vKind < 1.5 ? vec3(0.22, 0.23, 0.235) : vec3(0.3, 0.32, 0.33);
  if (uPlain > 0.5) {
    outColor = vec4(pow(albedo, vec3(1.0 / 2.2)) * (0.68 + 0.32 * max(dot(n, uSunDir), 0.0)), 1.0);
    return;
  }
  vec3 color = lit(albedo, n, vWorld, vKind < 0.5 ? 0.45 : 0.3, vKind < 1.5 ? 0.02 : 0.2, 0.0, 1.0);
  if (vKind < 0.5 && uNight > 0.01) {
    // Retroreflective sheeting: a face turned towards a lamp sends its light back the way it came.
    float back = 0.0;
    for (int i = 0; i < uHeadCount; i++) {
      vec3 d = vWorld - uHeads[i].xyz, fwd = vec3(cos(uHeads[i].w), sin(uHeads[i].w), 0.0);
      float along = dot(d, fwd);
      if (along < 1.0 || along > 120.0) continue;
      float lateral = length(d - fwd * along);
      // Only an eye near the line from the lamp sees it: the return is narrow.
      float seen = smoothstep(0.9, 0.995, dot(normalize(uEye - vWorld), -normalize(d)));
      back += seen * (1.0 - smoothstep(3.0 + along * 0.2, 6.0 + along * 0.4, lateral)) * max(dot(n, -fwd), 0.0) * (1.0 - smoothstep(60.0, 120.0, along));
    }
    color += albedo * min(back, 1.0) * 0.6 * uNight;
  }
  outColor = vec4(tonemap(realFog(color, vWorld, vDistance)), 1.0);
}`;
const DEPTH = `
precision highp float;
in vec2 vUv;
in vec3 vNormal;
in vec3 vWorld;
in float vKind;
in float vDistance;
uniform sampler2D uMap;
out vec4 outColor;
void main() { if (vKind < 1.5 && texture(uMap, vUv).a < 0.5) discard; outColor = vec4(1.0); }`;

export class SignLayer {
  constructor(gl) {
    this.gl = gl;
    this.count = 0;
    this.control = 0;
    this.key = null;
    this.placed = { posts: [], walls: [], counts: {}, omitted: {} };
  }

  // key: redraw only when the scene or its surroundings changed. input: { map, scenery, country, built, blockers }.
  setData(key, input) {
    drain(this.setDataSteps(key, input));
  }

  // Takes away the signs of the scene before, ahead of placing the new ones in steps.
  clear() {
    this.key = null;
    this.count = this.control = 0;
    this.placed = { posts: [], walls: [], counts: {}, omitted: {} };
  }

  // setData with a pause after each sign placed; the key is taken only when they are up.
  *setDataSteps(key, { map, scenery, country, built, ...around }) {
    if (key === this.key) return;
    this.clear();
    if (SIGN_COUNTRIES.includes(country)) {
      const found = signsFor(map, scenery?.signs ?? null, country);
      const placed = yield* placeSignsSteps({ signs: found.signs, map, scenery, country, groundZ: built.groundZ, ...around,
        drawn: built.carriageway, arms: built.signalOverRoad, signalPosts: [...built.signalPosts ?? [], ...(built.twArms ?? []).map(arm => arm.column ?? arm.base)], armPosts: built.twPosts, pipes: built.twArms });
      for (const [why, n] of Object.entries(found.omitted)) placed.omitted[why] = (placed.omitted[why] ?? 0) + n;
      yield NEXT_FRAME; // the atlas and the mesh go to the graphics card in a frame of their own
      this.placed = placed;
      this.upload();
    }
    this.key = key;
  }

  upload() {
    const { gl } = this, { posts, walls } = this.placed;
    const specs = new Map();
    for (const item of [...posts.flatMap(post => post.plates), ...walls]) specs.set(JSON.stringify(item.spec), item);
    if (!specs.size) return;
    const tiles = packAtlas(specs), canvas = document.createElement("canvas");
    canvas.width = canvas.height = ATLAS;
    const ctx = canvas.getContext("2d");
    for (const [key, { spec }] of specs) paint(ctx, tiles.get(key), artwork(spec));
    const mesh = signMesh(this.placed, tiles);
    this.count = mesh.count;
    this.control = mesh.control;
    this.texture ??= gl.createTexture();
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true); // the mipmaps then average colours by their cover
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, canvas);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
    if (anisotropy) gl.texParameterf(gl.TEXTURE_2D, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT, 8);
    this.vao ??= gl.createVertexArray();
    this.buffer ??= gl.createBuffer();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, mesh.data, gl.STATIC_DRAW);
    this.layout = null; // the attribute slots are the program's
    gl.bindVertexArray(null);
  }

  attributes(handle) {
    const { gl } = this;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.buffer);
    for (const [location, size, offset] of [[gl.getAttribLocation(handle, "aPos"), 3, 0], [gl.getAttribLocation(handle, "aNormal"), 3, 12], [2, 2, 24], [3, 1, 32]]) {
      if (location < 0) continue;
      gl.enableVertexAttribArray(location);
      gl.vertexAttribPointer(location, size, gl.FLOAT, false, FLOATS * 4, offset);
    }
  }

  draw(shader, uniforms, all, plain = false) {
    const { gl } = this, count = all ? this.count : this.control;
    gl.bindVertexArray(this.vao);
    this.attributes(shader.handle);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    if (uniforms.uMap) gl.uniform1i(uniforms.uMap, 0);
    if (uniforms.uPlain) gl.uniform1f(uniforms.uPlain, plain ? 1 : 0);
    const culled = gl.isEnabled(gl.CULL_FACE);
    gl.enable(gl.CULL_FACE);
    gl.drawArrays(gl.TRIANGLES, 0, count);
    if (!culled) gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(null);
  }

  // apply(program) sets the frame's uniforms and uses it. all: the map's signs too, not only the simulated control's.
  drawLit(apply, all, plain) {
    if (!(all ? this.count : this.control)) return;
    this.program ??= program(this.gl, VERTEX, fragment());
    this.draw(this.program, apply(this.program), all, plain);
  }

  drawDepth(viewProj, all) {
    if (!(all ? this.count : this.control)) return;
    this.depth ??= program(this.gl, VERTEX, DEPTH);
    this.gl.useProgram(this.depth.handle);
    this.gl.uniformMatrix4fv(this.depth.uniforms.uViewProj, false, viewProj);
    this.draw(this.depth, this.depth.uniforms, all);
  }
}
