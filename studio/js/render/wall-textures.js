// Walls and roofs of mapped buildings in the realistic view: photographed wall materials, photographed facades, and window
// openings set into the walls. What a building gets is chosen in wall-looks.js (typical for its kind, not the real one). The
// layout travels in a second vertex buffer beside the scenery solids. The pictures (studio/assets/textures, CC0, private) are
// optional: without them the walls are plain painted surfaces with the same openings.
import { LAYER, layerPictures, pacer } from "./texture-load.js";
import { CITY_BASE } from "./city-fronts.js";
import { CITY_GLSL } from "./city-fronts-glsl.js";
import { SCHEME, SCHEME_STEP } from "./wall-scheme.js";
import { BLINDS, BLIND_SHARE, DARK_KEYS, STONE_BASE, DOOR_HEAD, DRESS, DRESS_STEP, FACADE_BASE, FLAT_ROOF, GROUND, SHOP_HEAD, SHOP_LOOKS, WALL_FACADES, WALL_MATERIALS, WINDOWS } from "./wall-looks.js";

export const WALL_LOC = { aWall: 8, aLook: 9 };
export const WALL_UNITS = [4, 5, 6, 7]; // materials colour and relief, facades colour and relief (ground uses 2 and 3)
const SETS = [["materials", WALL_MATERIALS], ["facades", WALL_FACADES]];

// Attach the per-vertex wall data (two vec4) to a static mesh's vertex array.
export function attachWalls(mesh, data) {
  const { gl } = mesh;
  gl.bindVertexArray(mesh.vao);
  mesh.wallBuffer ??= gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, mesh.wallBuffer);
  gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
  for (const [location, offset] of [[WALL_LOC.aWall, 0], [WALL_LOC.aLook, 16]]) {
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, 4, gl.FLOAT, false, 32, offset);
  }
  gl.bindVertexArray(null);
}

export class WallTextures {
  constructor(gl) {
    this.gl = gl;
    this.state = "idle";
    this.mask = 0; // bit k: material k; then the facades
    this.materials = new Float32Array(WALL_MATERIALS.length * 4).fill(0.2);
    this.facades = new Float32Array(WALL_FACADES.length * 4).fill(1);
    this.textures = SETS.flatMap(([, names]) => [gl.SRGB8_ALPHA8, gl.RGBA8].map(format => this.allocate(format, 1, 1, names.length)));
  }

  allocate(format, size, levels, layers) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + WALL_UNITS[0]);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, format, size, size, layers);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  // Materials first (most walls), then the photographed facades; each set is shown as soon as it is up.
  async load(base = "assets/textures") {
    if (this.state !== "idle") return;
    this.state = "loading";
    const started = performance.now(), pace = pacer();
    try {
      await pace();
      const response = await fetch(`${base}/walls.json`);
      if (!response.ok) { this.state = "absent"; return; }
      const index = await response.json();
      const { gl } = this;
      const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
      let first = 0; // bit of the set's first layer
      for (const [s, [set, names]] of SETS.entries()) {
        const found = (await Promise.all(names.map(async (name, layer) => {
          const info = index[set]?.find(entry => entry.name === name), images = info && await layerPictures(base, name);
          return images ? { info, images, layer } : null;
        }))).filter(Boolean);
        const bit = first;
        first += names.length;
        if (!found.length) continue;
        const sizes = found[0].images.map(image => image.width);
        const pair = [gl.SRGB8_ALPHA8, gl.RGBA8].map((format, k) => this.allocate(format, sizes[k], Math.log2(sizes[k]) + 1, names.length));
        let mask = 0;
        for (const { info, images, layer } of found) {
          await pace();
          gl.activeTexture(gl.TEXTURE0 + WALL_UNITS[0]);
          for (const [k, image] of images.entries()) {
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, pair[k]);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, sizes[k], sizes[k], 1, gl.RGBA, gl.UNSIGNED_BYTE, image);
            image.close();
          }
          gl.activeTexture(gl.TEXTURE0);
          if (set === "materials") this.materials.set([...info.mean, info.size_m], layer * 4);
          else this.facades.set([info.cols, info.rows, ...info.phase], layer * 4);
          mask |= 1 << bit + layer;
        }
        for (const texture of pair) {
          await pace();
          gl.activeTexture(gl.TEXTURE0 + WALL_UNITS[0]);
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
          gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
          if (anisotropy) gl.texParameterf(gl.TEXTURE_2D_ARRAY, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
            Math.min(8, gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
          gl.activeTexture(gl.TEXTURE0);
        }
        for (const k of [0, 1]) { gl.deleteTexture(this.textures[2 * s + k]); this.textures[2 * s + k] = pair[k]; }
        this.mask |= mask;
      }
      this.state = this.mask ? "ready" : "absent";
      this.ms = Math.round(performance.now() - started);
    } catch (error) {
      console.info("Wall textures unavailable, using plain walls:", error);
      this.state = "absent";
    }
  }

  apply(uniforms) {
    if (!uniforms.uWallColor) return;
    const { gl } = this;
    for (const [k, unit] of WALL_UNITS.entries()) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textures[k]);
    }
    gl.activeTexture(gl.TEXTURE0);
    for (const [k, name] of ["uWallColor", "uWallRelief", "uFacadeColor", "uFacadeRelief"].entries())
      if (uniforms[name]) gl.uniform1i(uniforms[name], WALL_UNITS[k]);
    if (uniforms.uWallMask) gl.uniform1i(uniforms.uWallMask, this.mask);
    if (uniforms.uWallInfo) gl.uniform4fv(uniforms.uWallInfo, this.materials);
    if (uniforms.uFacadeInfo) gl.uniform4fv(uniforms.uFacadeInfo, this.facades);
  }
}

// GLSL of the realistic static shader, after SURFACE_GLSL (uses sampleGround, wave and gFoot).
export const WALL_GLSL = `
in vec4 vWall;       // metres along the face, metres above the building's base, bay width, storey height
flat in vec4 vLook;  // material layer, opening + 8 * ground floor, building seed, storeys (+ 1024: paint the vertex colour; + 2048 * dress; + 32768 * scheme)
uniform sampler2DArray uWallColor;
uniform sampler2DArray uWallRelief;
uniform sampler2DArray uFacadeColor;
uniform sampler2DArray uFacadeRelief; // normal x, normal y, roughness (glass is smooth)
uniform int uWallMask;                              // which materials, then facades, are loaded
bool hasWall(int bit) { return (uWallMask >> bit & 1) != 0; }
uniform vec4 uWallInfo[${WALL_MATERIALS.length}];   // linear mean colour, metres per tile
uniform vec4 uFacadeInfo[${WALL_FACADES.length}]; // photographed bays and storeys, and where the first one starts

// Share of a pixel (half width px) that falls inside a rectangle.
float boxCover(vec2 p, vec2 lo, vec2 hi, vec2 px) {
  vec2 c = clamp((min(p + px, hi) - max(p - px, lo)) / (2.0 * px), 0.0, 1.0);
  return c.x * c.y;
}
// A wall material at true size: colour divided by the layer's mean, and normal x, y and roughness.
vec3 wallTexel(int layer, vec2 p, vec2 dx, vec2 dy, out vec3 relief) {
  relief = vec3(0.5, 0.5, 0.8);
  if (!hasWall(layer)) return vec3(1.0);
  float size = uWallInfo[layer].w;
  vec3 uv = vec3(p / size, float(layer));
  relief = textureGrad(uWallRelief, uv, dx / size, dy / size).rgb;
  return textureGrad(uWallColor, uv, dx / size, dy / size).rgb / max(uWallInfo[layer].rgb, vec3(0.01));
}
vec3 roomLight(vec2 cell, float seed, float up) { // up: 0 at the foot of the window, 1 at its head
  float h = hash12(cell + seed * 97.0);
  float room = 0.55 + 0.45 * smoothstep(-0.2, 1.0, up); // brighter towards the ceiling
  return mix(vec3(1.0, 0.66, 0.34), vec3(0.82, 0.88, 0.95), step(0.22, h)) * (0.12 + 0.9 * h) * room * uNight * (1.0 - step(0.3, h));
}

// What a pane mirrors: the sky above the roofs, and darker walls and street lower down. Panes are never quite coplanar.
vec3 glassReflection(vec3 view, vec3 face, vec2 pane, float seed) {
  vec3 tilted = normalize(face + 0.035 * vec3(hash12(pane + seed) - 0.5, hash12(pane + seed + 7.0) - 0.5, hash12(pane + seed + 3.0) - 0.5));
  vec3 r = reflect(-view, tilted);
  float skyline = 0.14 + 0.22 * vnoise(vec2(atan(r.y, r.x) * 5.0, seed * 9.0));
  vec3 below = uGroundHaze * (0.16 + 0.2 * vnoise(vec2(atan(r.y, r.x) * 23.0 + seed, r.z * 17.0)));
  vec3 seen = mix(below, skyColor(vec3(r.xy, max(r.z, 0.0))), smoothstep(skyline - 0.04, skyline + 0.04, r.z + 0.03 * (vnoise(r.xy * 31.0) - 0.5)));
  float fresnel = 0.11 + 0.89 * pow(1.0 - max(dot(tilted, view), 0.0), 5.0);
  return seen * fresnel;
}

// A shallow room behind a shop's opening, traced in the shader (no meshes): back and side walls, floor and ceiling with
// lights, and by look shelves of goods, tables, a counter or rails of clothes. Depth, paint, lights and where things stand
// differ from shop to shop (all assumed). o: where the eye's ray crosses the opening, d: its way on (x along the wall, y up,
// z inwards). One shop's bays share the sixteenth of the seed that says its paint, depth, floor and lights; what stands
// in each differs. -> the colour there; lamp: how brightly the lights fall on it (1 on a tube).
// The distance along the ray from o (inv: one over its direction) to the box a-b, or 1e9.
float boxHit(vec3 o, vec3 inv, vec3 a, vec3 b) {
  vec3 t0 = (a - o) * inv, t1 = (b - o) * inv, near = min(t0, t1), far = max(t0, t1);
  float enter = max(max(near.x, near.y), near.z), leave = min(min(far.x, far.y), far.z);
  return enter < leave && enter > 0.0 ? enter : 1e9;
}
vec3 shopRoom(vec2 o, vec3 d, vec2 lo, vec2 hi, int look, float seed, float detail, out float lamp) {
  float own = seed, key = floor(clamp((fract(seed * ${SHOP_LOOKS}.0) - 0.02) / 0.96, 0.0, 0.999) * 16.0);
  float deep = 2.0 + 2.8 * hash12(vec2(key, 1.0));
  float ceil_ = hi.y + 0.2, x0 = lo.x - 0.1, x1 = hi.x + 0.1;
  float tx = abs(d.x) < 1e-4 ? 1e4 : ((d.x > 0.0 ? x1 : x0) - o.x) / d.x;
  float ty = abs(d.y) < 1e-4 ? 1e4 : ((d.y > 0.0 ? ceil_ : 0.0) - o.y) / d.y;
  float tz = deep / max(d.z, 1e-3);
  float best = min(tz, min(tx, max(ty, 0.0)));
  vec3 p = vec3(o, 0.0) + d * best;
  float tone = hash12(vec2(key, 2.0));
  const vec3 PAINT[6] = vec3[6](vec3(0.55, 0.54, 0.5), vec3(0.5, 0.38, 0.2), vec3(0.17, 0.27, 0.17), vec3(0.09, 0.15, 0.25),
                                vec3(0.22, 0.11, 0.08), vec3(0.1, 0.055, 0.03));
  int coat = int(hash12(vec2(key, 3.0)) * 6.0);
  vec3 wallColour = PAINT[coat];
  vec3 colour = wallColour;
  lamp = 0.45 + 0.55 * smoothstep(0.0, ceil_, p.y);
  if (best == tz || best == tx) {
    float along = best == tz ? p.x + 7.0 : p.z;
    bool shelves = look == 0 && (best == tx || fract(own * 71.9) < 0.7); // else a bare back wall with a door
    float door = fract(own * 17.9) < 0.3 ? 99.0 : (fract(own * 43.1) - 0.5) * 1.6;
    if (shelves && p.y > 0.15 && p.y < ceil_ - 0.3 - 0.6 * hash12(vec2(key, 4.0))) { // shelves of goods, small packs in many colours
      float pitch = 0.34 + 0.22 * hash12(vec2(key, 5.0)), wide = 0.12 + 0.16 * hash12(vec2(key, 6.0));
      float shelf = fract(p.y / pitch);
      vec2 pack = vec2(floor(along / wide), floor(p.y / pitch));
      float h = hash12(pack + own * 31.0);
      vec3 goods = 0.12 + 0.45 * vec3(hash12(pack + 1.3), hash12(pack + 2.9), hash12(pack + 5.1));
      vec3 shelved = shelf < 0.12 ? vec3(0.55) : shelf > 0.45 + 0.4 * h ? wallColour * 0.2 : goods;
      colour = mix(vec3(0.22, 0.2, 0.18), shelved, detail);
    } else if (look == 3 && p.y > 0.75 && p.y < 1.85) { // clothes hanging from a rail
      float item = floor(along / 0.11), h = hash12(vec2(item, own * 53.0));
      vec3 cloth = 0.05 + 0.4 * vec3(hash12(vec2(item, 1.7)), hash12(vec2(item, 4.2)), hash12(vec2(item, 8.9)));
      colour = p.y > 1.76 ? vec3(0.5) : mix(wallColour, p.y > 0.75 + 0.4 * h && p.y < 1.72 ? cloth : wallColour, detail);
    } else if (look == 1 && p.y > 1.7 && p.y < 2.25 && best == tz && abs(p.x) < 0.7 && fract(own * 91.0) < 0.5) {
      colour = vec3(0.022, 0.026, 0.024); // a plain dark menu board: nothing is written on it
    } else if (best == tz && abs(p.x - door) < 0.45 && p.y < 2.1 && (look == 2 || look == 0)) colour = vec3(0.1, 0.07, 0.05); // a door to the back
    else if (look != 0 && fract(own * 29.0) < 0.55 && p.y > 1.35 && p.y < 1.95 && abs(fract(along / (1.6 + fract(own * 83.0)) + own * 7.0) - 0.5) < 0.13) { // a few pictures or notices, in some shops
      float h = hash12(vec2(floor(along / 1.3), own * 19.0));
      colour = p.y < 1.39 || p.y > 1.91 ? vec3(0.02) : mix(vec3(0.05, 0.09, 0.11), vec3(0.3, 0.2, 0.12), h); // darker than a window
    } else if (p.y < 1.0 && look != 0) colour = wallColour * 0.55; // a dado
  } else if (d.y < 0.0) { // floor: tiles or boards
    vec2 tile = hash12(vec2(key, 7.0)) < 0.5 ? vec2(p.x, p.z) / 0.6 : vec2(p.x / 0.14, p.z / 1.2);
    colour = (hash12(vec2(key, 7.0)) < 0.5 ? vec3(0.2, 0.19, 0.17) : vec3(0.19, 0.11, 0.05)) * (0.8 + 0.4 * hash12(floor(tile)));
    lamp = 0.6;
  } else { // ceiling with rows of tubes, or hung round lamps
    bool tubes = hash12(vec2(key, 8.0)) < 0.6;
    float light_ = tubes ? step(abs(fract(p.z / 1.1) - 0.5), 0.06) * step(abs(fract(p.x / 1.5 + key * 0.3) - 0.5), 0.3)
      : step(length(fract(vec2(p.x, p.z) / 1.1 + key * 0.3) - 0.5), 0.14);
    colour = mix(vec3(0.55), vec3(1.0), light_);
    lamp = mix(0.8, 3.0, light_ * max(detail, 0.3));
  }
  // What stands in the room: a counter across part of it, table tops with their legs, or a dressed figure.
  float side = step(0.5, fract(own * 3.3)) * 2.0 - 1.0;
  if (look == 0 || look == 2) {
    float zc = 0.9 + 1.0 * fract(own * 47.0), t = zc / max(d.z, 1e-3);
    vec2 q = o + d.xy * t;
    if (t < best && q.y < (look == 2 ? 1.05 : 0.9) && q.x * side > (look == 2 ? -0.3 : 0.5)) {
      colour = q.y > (look == 2 ? 0.98 : 0.83) ? vec3(0.5, 0.5, 0.48) : mix(vec3(0.2, 0.11, 0.05), PAINT[(coat + 3) % 6], step(0.5, tone)) * (0.8 + 0.4 * tone);
      lamp = 0.6 + 0.4 * q.y;
    }
  } else if (look == 1) { // tables with chairs seen from the side, laid out by shop: two or three across, one or two deep
    vec3 from = vec3(o, 0.0), inv = 1.0 / vec3(abs(d.x) < 1e-4 ? 1e-4 : d.x, abs(d.y) < 1e-4 ? 1e-4 : d.y, max(d.z, 1e-3));
    int across = clamp(int((x1 - x0) / (1.7 + 0.4 * hash12(vec2(key, 14.0)))), 1, 3);
    float wide = (x1 - x0) / float(across);
    vec3 wood = mix(vec3(0.16, 0.08, 0.035), vec3(0.42, 0.3, 0.17), hash12(vec2(key, 15.0)));
    vec3 seats = hash12(vec2(key, 16.0)) < 0.5 ? wood * 0.55 : vec3(0.035, 0.035, 0.04);
    for (int row = 0; row < 2; row++) for (int i = 0; i < across; i++) {
      float pickT = hash12(vec2(float(i) + 3.0 * float(row), key + 17.0));
      if (row == 1 && (pickT < 0.35 || deep < 3.0)) continue;
      vec3 c = vec3(x0 + wide * (float(i) + 0.5) + (pickT - 0.5) * 0.3 + float(row) * 0.35, 0.0, 0.75 + 1.3 * float(row) + 0.5 * hash12(vec2(key, 18.0)));
      if (boxHit(from, inv, c - vec3(0.8, 0.0, 0.25), c + vec3(0.8, 0.95, 0.25)) > best) continue;
      // Top, stem and foot; then a seat, a back and two legs to each chair.
      float t = boxHit(from, inv, c + vec3(-0.32, 0.71, -0.22), c + vec3(0.32, 0.77, 0.22));
      vec3 hit = wood;
      float s = min(boxHit(from, inv, c + vec3(-0.035, 0.03, -0.035), c + vec3(0.035, 0.71, 0.035)), boxHit(from, inv, c + vec3(-0.2, 0.0, -0.15), c + vec3(0.2, 0.03, 0.15)));
      if (s < t) { t = s; hit = vec3(0.04); }
      for (int k = 0; k < 2; k++) {
        float side_ = k == 0 ? -1.0 : 1.0;
        if (k == 1 && pickT > 0.75) continue;
        vec3 m = c + vec3(side_ * 0.54, 0.0, 0.0);
        s = min(boxHit(from, inv, m + vec3(-0.19, 0.43, -0.19), m + vec3(0.19, 0.49, 0.19)),
          boxHit(from, inv, m + vec3(side_ * 0.165 - 0.025, 0.49, -0.19), m + vec3(side_ * 0.165 + 0.025, 0.92, 0.19)));
        for (int l = 0; l < 2; l++) {
          float x = l == 0 ? -0.165 : 0.165;
          s = min(s, boxHit(from, inv, m + vec3(x - 0.022, 0.0, -0.022), m + vec3(x + 0.022, 0.43, 0.022)));
        }
        if (s < t) { t = s; hit = seats; }
      }
      if (t < best) {
        best = t;
        vec3 q = from + d * t - c;
        bool top = hit == wood && q.y > 0.765; // lit from above; the edge under it reads as the top's thickness
        colour = top ? hit * 1.5 + 0.05 : hit;
        lamp = top ? 1.0 : 0.6;
      }
    }
  } else {
    float s = 0.6 / max(d.z, 1e-3);
    vec2 r = o + d.xy * s - vec2(side * 0.55, 0.0);
    bool head = length((r - vec2(0.0, 1.66)) * vec2(1.3, 1.0)) < 0.12;
    bool body = r.y > 0.75 && r.y < 1.52 && abs(r.x) < 0.14 + 0.09 * smoothstep(1.0, 1.45, r.y);
    bool stand = r.y <= 0.75 && r.y > 0.0 && abs(r.x) < (r.y < 0.05 ? 0.2 : 0.025);
    if (s < best && (head || body || stand)) { colour = body ? PAINT[(coat + 2) % 6] * 1.3 : vec3(head ? 0.45 : 0.05); lamp = 0.75; }
  }
  return colour;
}

${CITY_GLSL}
bool buildingSurface(vec3 vertexColour, vec3 world, float eyeDistance, inout vec3 n, inout vec3 albedo, inout float gloss,
                     inout float specK, inout float reflectK, inout float occlusion, inout vec3 light) {
  vec2 dx = dFdx(vWall.xy), dy = dFdy(vWall.xy);
  if (vWall.z <= 0.0) return false;
  gFoot = max(length(dx), length(dy));
  vec2 px = max((abs(dx) + abs(dy)) * 0.6, vec2(0.002));
  int layer = int(vLook.x + 0.5), kinds = int(vLook.y + 0.5), facts = int(vLook.w + 0.5);
  int shape = kinds & 7, ground = kinds >> 3;
  float seed = vLook.z, storeys = float(facts & 1023);
  bool tint = (facts & 1024) != 0;
  int dress = facts / ${DRESS_STEP} % ${SCHEME_STEP / DRESS_STEP};
  int scheme = facts / ${SCHEME_STEP}, rhythm = scheme & ${SCHEME.rhythm}; // wall-scheme.js
  float u = vWall.x, h = vWall.y, bayW = vWall.z, floorH = vWall.w;
  vec2 p = vWall.xy;
  vec3 paint = toLinear(vertexColour);
  if (layer >= ${CITY_BASE}) return citySurface(vertexColour, world, eyeDistance, n, albedo, gloss, specK, light);

  if (layer == ${FLAT_ROOF}) { // flat roof: weathered roofing over concrete
    albedo = paint * (0.45 + 0.75 * fract(seed * 5.31));
    if (hasLayer(${LAYER.concrete})) albedo *= pow(sampleGround(${LAYER.concrete}, p, dx, dy).colour, vec3(1.4));
    float stain = smoothstep(0.45, 0.72, wave(p * 0.27 + seed * 11.0 + 2.0 * wave(p * 0.8, 0.8), 0.27));
    if (vLook.y > 0.5) { // British and American roofs: patches of newer and older membrane, and the seams of its strips
      float far = 1.0 - smoothstep(0.15, 0.6, max(px.x, px.y));
      albedo *= 0.8 + 0.42 * hash12(floor(p / vec2(9.0, 6.0) + seed * 13.0));
      float seam = 1.0 - smoothstep(0.04, 0.04 + px.y, abs(fract(p.y / 2.0) - 0.5) * 2.0);
      albedo *= 1.0 - 0.3 * seam * far;
    }
    albedo *= (0.75 + 0.5 * wave(p * 0.14 + seed * 40.0, 0.14)) * (0.92 + 0.16 * wave(p * 0.9 + seed * 17.0, 0.9)) * (1.0 - 0.18 * stain);
    gloss = 0.1;
    return true;
  }

  vec2 cell = vec2(u / bayW, h / floorH);
  bool storeyed = h >= 0.0 && h < storeys * floorH - 0.002;
  bool groundFloor = storeyed && h < floorH && ground != 0;
  float nearness = 1.0 - smoothstep(20.0, 90.0, eyeDistance);
  vec3 t = normalize(vec3(-n.y, n.x, 0.0)), b = normalize(cross(n, t));
  vec3 face = n;

  if (layer >= ${FACADE_BASE} && storeyed && !groundFloor && hasWall(layer - ${FACADE_BASE} + ${WALL_MATERIALS.length})) { // a photographed facade: whole bays and storeys
    int f = layer - ${FACADE_BASE};
    vec4 info = uFacadeInfo[f];
    vec2 shift = floor(vec2(fract(seed * 7.13), fract(seed * 13.7)) * info.xy);
    vec3 uv = vec3((cell + shift) / info.xy + info.zw, float(f));
    vec2 metres = vec2(bayW, floorH) * info.xy;
    vec3 c = textureGrad(uFacadeColor, uv, dx / metres, dy / metres).rgb;
    vec3 m = textureGrad(uFacadeRelief, uv, dx / metres, dy / metres).rgb;
    float glass = 1.0 - smoothstep(0.17, 0.23, m.z); // panes are smooth, piers and bands are not
    albedo = c * (0.88 + 0.26 * fract(seed * 3.7)) * mix(1.0, 0.8, glass);
    gloss = mix(0.2, 0.92, glass); specK = mix(0.03, 0.05, glass); reflectK = 0.0;
    light = (roomLight(floor(cell), seed, fract(cell.y)) + glassReflection(normalize(uEye - world), face, floor(cell), seed)) * glass;
    vec2 slope = (m.xy * 2.0 - 1.0) * nearness;
    n = normalize(face + t * slope.x + b * slope.y);
    return true;
  }

  int plain = layer >= ${FACADE_BASE} ? ${WALL_MATERIALS.indexOf("bare_concrete")} : layer; // concrete at the parapet and roof band of a photographed facade
  vec3 relief;
  vec3 ratio = wallTexel(plain, p, dx, dy, relief);
  vec3 wall = tint || !hasWall(plain) || layer >= ${FACADE_BASE} ? paint * ratio : uWallInfo[plain].rgb * ratio;
  if (plain == ${WALL_MATERIALS.indexOf("roof_tile")}) wall = paint * pow(ratio, vec3(0.6)); // calmer: its patches repeat every 3 m
  wall *= 0.9 + 0.2 * vnoise(p * 0.23 + seed * 71.0);
  albedo = wall;
  gloss = clamp(1.0 - relief.z, 0.05, 0.6) * 0.4;
  vec2 slope = (relief.xy * 2.0 - 1.0) * nearness;
  n = normalize(face + t * slope.x + b * slope.y);
  if (plain == ${WALL_MATERIALS.indexOf("roof_tile")}) return true;

  // Rain streaks under the roof line and dirt at the foot of the wall.
  float under = smoothstep(2.5, 0.0, storeys * floorH + 0.9 - h);
  albedo *= 1.0 - 0.14 * under * smoothstep(0.45, 0.8, vnoise(vec2(u * 2.3 + seed * 31.0, h * 0.25)));
  albedo *= mix(0.78, 1.0, smoothstep(0.0, 0.8, h + 0.35 * vnoise(vec2(u * 1.7, seed))));
  // Floor slab edges of painted and tiled walls.
  if (plain <= ${WALL_MATERIALS.indexOf("bare_concrete")} && storeyed && h > 0.5 * floorH) {
    float band = 1.0 - smoothstep(0.09 - px.y, 0.09 + px.y, abs(fract(h / floorH + 0.5) - 0.5) * floorH);
    albedo *= 1.0 - 0.13 * band;
  }

  // Lap boards: the shadow under each. A timber frame over the ground floor: posts, rails, a brace in some fields.
  if (dress == ${DRESS.laps}) {
    float soft = px.y / 0.13 * 1.5, seen = 1.0 - smoothstep(0.25, 0.6, soft);
    float line_ = 1.0 - smoothstep(0.1 - soft, 0.1 + soft, abs(fract(h / 0.13 + 0.5) - 0.5));
    albedo *= mix(0.92, 1.0 - 0.38 * line_, seen);
  } else if (dress == ${DRESS.timber} && h > floorH - 0.12) {
    const float FIELD = 0.95;
    vec2 f = vec2(fract(u / FIELD), h / floorH);
    float width_ = 0.075 / FIELD, soft = px.x / FIELD;
    float post = 1.0 - smoothstep(width_ - soft, width_ + soft, min(f.x, 1.0 - f.x));
    float rail = 1.0 - smoothstep(0.09 - px.y, 0.09 + px.y, abs(fract(f.y + 0.5) - 0.5) * floorH);
    float odd = hash12(floor(vec2(u / FIELD, f.y)) + seed * 7.0);
    float brace = odd < 0.3 ? 1.0 - smoothstep(0.07 - px.x, 0.07 + px.x, abs((odd < 0.15 ? f.x : 1.0 - f.x) * FIELD - fract(f.y) * floorH * 0.45)) : 0.0;
    albedo = mix(albedo, vec3(0.045, 0.034, 0.027), max(max(post, rail), brace));
  }

  // The composition of a large wall (wall-scheme.js): the same scheme on every face of one building.
  float every = 3.0 + floor(fract(seed * 7.31) * 3.0); // bays to a pilaster or a blank bay
  bool blankBay = storeyed && rhythm == 2 && mod(floor(cell.x), every) == 1.0;
  if (scheme != 0 && storeyed) {
    vec3 stone = vec3(0.46, 0.42, 0.34), base = vec3(${STONE_BASE.join(", ")});
    float top = storeys * floorH;
    if ((scheme & ${SCHEME.base}) != 0 && h < floorH && (ground == 0 || ground == ${GROUND.blank})) { // a stone or rendered ground storey, its joints cut deep
      float joint = 1.0 - smoothstep(0.018, 0.018 + px.y, abs(fract(h / 0.42) - 0.5) * 0.42);
      albedo = mix(base * (0.85 + 0.3 * fract(seed * 11.0)), albedo, 0.08) * (1.0 - 0.35 * joint * (1.0 - smoothstep(0.02, 0.08, px.y)));
      n = face; // smooth: the brick's relief under it read as whitewash
    }
    if ((scheme & ${SCHEME.pilasters}) != 0 && h > floorH) { // flat piers from the first floor up
      float m = abs(fract(cell.x / every + 0.5) - 0.5) * every * bayW;
      float pier = 1.0 - smoothstep(0.3 - px.x, 0.3 + px.x, m);
      float shade = smoothstep(0.3 - px.x, 0.3 + px.x, m) * (1.0 - smoothstep(0.42 - px.x, 0.42 + px.x, m));
      albedo = mix(albedo * (1.0 - 0.5 * shade), albedo * 1.4 + 0.03, pier);
    }
    if ((scheme & ${SCHEME.courses}) != 0) { // a string course over the ground storey and a cornice band under the roof
      float course = max(boxCover(p, vec2(-1e4, floorH - 0.16), vec2(1e4, floorH + 0.1), px), boxCover(p, vec2(-1e4, top - 0.34), vec2(1e4, top), px));
      float under = max(boxCover(p, vec2(-1e4, floorH - 0.24), vec2(1e4, floorH - 0.16), px), boxCover(p, vec2(-1e4, top - 0.44), vec2(1e4, top - 0.34), px));
      albedo = mix(albedo * (1.0 - 0.4 * under), stone * 1.15, course);
    }
  }

  // An opening in this bay and storey, set back into the wall.
  bool open_ = groundFloor && ground == ${GROUND.open}, door = groundFloor && ground == ${GROUND.door};
  bool house = groundFloor && ground == ${GROUND.house};
  bool lobby = groundFloor && ground == ${GROUND.lobby};
  bool shop = groundFloor && (ground == ${GROUND.shutter} || ground == ${GROUND.glazing} || open_ || lobby);
  // A service door at the foot of a front's first blank bay, and on a long front of its fourth: no more.
  bool service = blankBay && h < floorH && ground == 0 && (floor(cell.x) == 1.0 || floor(cell.x) == 1.0 + 3.0 * every);
  if (service) door = true;
  else if (blankBay && !shop && !house && !door) return true;
  vec2 lo, hi;
  if (house) {
    float half_ = min(0.52, 0.5 * bayW - 0.1);
    lo = vec2(-half_, -0.2); hi = vec2(half_, min(floorH - 0.25, 2.75));
  } else if (shop) {
    float half_ = 0.5 * bayW - 0.22;
    lo = vec2(-half_, -0.2); hi = vec2(half_, min(floorH - ${SHOP_HEAD.below}, ${SHOP_HEAD.most.toFixed(1)}));
  } else if (door) {
    float half_ = min(service ? 0.48 : 0.65, 0.5 * bayW - 0.2);
    lo = vec2(-half_, -0.2); hi = vec2(half_, min(floorH - ${DOOR_HEAD.below}, ${DOOR_HEAD.most.toFixed(1)}));
  } else {
    float up = floor(cell.y);
    vec3 size = shape == 5 ? (up < 0.5 ? vec3(${WINDOWS[5].join(", ")}) : up < 1.5 ? vec3(1.15, 2.25, 0.3) : up < 2.5 ? vec3(1.1, 1.6, 0.75) : vec3(1.05, 1.15, 0.8))
      : shape == 6 ? vec3(${WINDOWS[6].join(", ")}) : shape == 1 ? vec3(${WINDOWS[1].join(", ")}) : shape == 2 ? vec3(${WINDOWS[2].join(", ")}) : shape == 3 ? vec3(${WINDOWS[3].join(", ")})
      : vec3(1.6, 0.8, max(floorH - 1.25, 1.0));
    float half_ = 0.5 * min(size.x, bayW - 0.5);
    lo = vec2(-half_, size.z); hi = vec2(half_, min(size.z + size.y, floorH - 0.3));
    if (rhythm == 3) { lo = vec2(-0.7 * half_, max(size.z - 0.45, 0.15)); hi = vec2(0.7 * half_, floorH - 0.32); }
    if (rhythm == 1 && bayW > 2.2) { float narrow = min(0.45, 0.2 * bayW - 0.1); lo.x = -narrow; hi.x = narrow; }
    if ((scheme & ${SCHEME.attic}) != 0 && up > 0.5 && up > storeys - 1.5) hi.y = lo.y + 0.62 * (hi.y - lo.y); // a low top storey
  }
  if (!storeyed || (groundFloor && ground == ${GROUND.blank}) || (!shop && !door && !house && shape == 0) || hi.x - lo.x < 0.35 || hi.y - lo.y < 0.3) return true;

  vec2 q = vec2((fract(cell.x) - 0.5) * bayW, fract(cell.y) * floorH);
  bool paired = rhythm == 1 && bayW > 2.2 && !shop && !house && !door;
  if (paired) q.x = abs(q.x) - 0.23 * bayW; // two windows to the bay
  float detail = 1.0 - smoothstep(0.25, 0.7, max(px.x, px.y)); // far away the openings keep their share of the wall only
  float share = (paired ? 2.0 : 1.0) * (hi.x - lo.x) * max(hi.y - max(lo.y, 0.0), 0.0) / (bayW * floorH);
  vec3 view = normalize(uEye - world);
  float depth = shop || house ? 0.22 : 0.16;
  vec2 back = q - depth * vec2(dot(view, t), view.z) / max(dot(view, face), 0.2);
  float opening = boxCover(q, lo, hi, px);
  float through = boxCover(back, lo, hi, px);
  float pane = mix(share, opening * through, detail);
  float reveal = opening * (1.0 - through) * detail;

  if (!shop && !door && !house) { // rain marks under the sill, then the projecting sill with its shadow
    float run = smoothstep(lo.y - 0.9, lo.y, q.y) * (1.0 - smoothstep(lo.y - px.y, lo.y, q.y));
    float drips = smoothstep(0.42, 0.75, vnoise(vec2(u * 11.0, h * 0.8 + seed * 5.0))) * (1.0 - smoothstep(0.0, 0.1, abs(q.x) - hi.x));
    albedo *= 1.0 - 0.16 * run * drips * detail * hash12(floor(cell) + seed * 29.0);
    float sill = boxCover(q, vec2(lo.x - 0.08, lo.y - 0.07), vec2(hi.x + 0.08, lo.y), px) * detail;
    float below = boxCover(q, vec2(lo.x - 0.06, lo.y - 0.13), vec2(hi.x + 0.06, lo.y - 0.07), px) * detail;
    albedo = mix(albedo * (1.0 - 0.35 * below), vec3(0.34, 0.33, 0.31), sill);
  }
  if (dress > 1 && !shop && !house && !door) { // stone or brick round the opening
    vec3 pale = vec3(0.46, 0.42, 0.34);
    if (dress == ${DRESS.lintels}) albedo = mix(albedo, pale, boxCover(q, vec2(lo.x - 0.14, hi.y), vec2(hi.x + 0.14, hi.y + 0.2), px));
    else if (dress == ${DRESS.bands}) albedo = mix(albedo, pale, max(boxCover(q, vec2(-bayW, lo.y - 0.2), vec2(bayW, lo.y - 0.02), px), boxCover(q, vec2(-bayW, hi.y), vec2(bayW, hi.y + 0.16), px)));
    else if (dress == ${DRESS.stripes}) {
      float band = abs(fract(h / 1.03) - 0.5) * 1.03;
      albedo = mix(albedo, pale * 1.15, max(1.0 - smoothstep(0.1 - px.y, 0.1 + px.y, band), boxCover(q, vec2(lo.x - 0.16, hi.y), vec2(hi.x + 0.16, hi.y + 0.22), px)));
    } else if (dress == ${DRESS.surrounds}) albedo = mix(albedo, pale * 1.2, boxCover(q, lo - vec2(0.13, 0.05), hi + 0.13, px));
    else if (dress == ${DRESS.arches}) albedo = mix(albedo, albedo * vec3(1.15, 0.84, 0.74), boxCover(q, vec2(lo.x - 0.08, hi.y), vec2(hi.x + 0.08, hi.y + 0.2), px));
  }
  vec3 jamb = back.y > hi.y ? wall * 0.3 : back.y < lo.y ? wall * 0.85 + 0.03 : wall * 0.5;
  albedo = mix(albedo, jamb, reveal);

  vec2 index = floor(cell);
  float pick = hash12(index + seed * 53.0);
  vec3 inside; float glass = 0.0, drawn = 0.0;
  vec3 glow = vec3(0.0); // light from within a shop
  if (house) { // one painted leaf with two panels, a white frame and a fanlight
    float which = fract(seed * 7.77); // each door's face has its own seed
    vec3 leaf = which < 0.3 ? vec3(0.012, 0.012, 0.014) : which < 0.5 ? vec3(0.016, 0.035, 0.09) : which < 0.7 ? vec3(0.11, 0.012, 0.012)
      : which < 0.85 ? vec3(0.015, 0.06, 0.035) : vec3(0.6, 0.6, 0.57);
    float fan = boxCover(back, vec2(lo.x + 0.09, hi.y - 0.45), vec2(hi.x - 0.09, hi.y - 0.09), px);
    float panel = boxCover(back, vec2(lo.x + 0.18, 0.25), vec2(hi.x - 0.18, 0.95), px) + boxCover(back, vec2(lo.x + 0.18, 1.15), vec2(hi.x - 0.18, hi.y - 0.75), px);
    inside = mix(leaf * (1.0 - 0.25 * panel * detail), vec3(0.03, 0.035, 0.045), fan);
    inside = mix(vec3(0.62, 0.61, 0.57), inside, boxCover(back, vec2(lo.x + 0.08, -0.2), vec2(hi.x - 0.08, hi.y - 0.08), px));
    inside = mix(inside, vec3(0.62, 0.61, 0.57), boxCover(back, vec2(lo.x, hi.y - 0.55), vec2(hi.x, hi.y - 0.46), px) * detail);
    gloss = mix(gloss, 0.4, pane);
    drawn = 1.0;
  } else if (service) { // one plain painted leaf, the same paint along one building
    float which = fract(seed * 5.71);
    vec3 leaf = which < 0.35 ? vec3(0.025, 0.05, 0.035) : which < 0.6 ? vec3(0.025, 0.04, 0.085) : which < 0.8 ? vec3(0.02, 0.02, 0.022) : vec3(0.13, 0.135, 0.135);
    float knob = boxCover(back, vec2(hi.x - 0.2, 0.98), vec2(hi.x - 0.14, 1.08), px);
    inside = mix(vec3(0.05), mix(leaf, vec3(0.5, 0.45, 0.3), knob * detail), boxCover(back, lo + 0.06, hi - 0.06, px));
    gloss = mix(gloss, 0.45, pane);
  } else if (door) { // a stair or house door: two leaves of stainless or painted steel with a small light
    float painted = step(0.55, hash12(vec2(index.x, seed * 19.0)));
    vec3 leaf = mix(vec3(0.3, 0.31, 0.32), vec3(0.16, 0.035, 0.025), painted);
    float split_ = 1.0 - smoothstep(0.012, 0.012 + px.x, abs(back.x));
    float ribs = 0.85 + 0.15 * smoothstep(-0.2, 0.2, sin(back.x * 52.0));
    float light_ = boxCover(back, vec2(lo.x + 0.14, 1.35), vec2(-0.12, 2.05), px);
    inside = mix(leaf * mix(ribs, 1.0, 1.0 - detail), vec3(0.02), max(split_ * detail, light_));
    inside = mix(vec3(0.08), inside, boxCover(back, lo + 0.07, hi - 0.07, px));
    gloss = mix(gloss, 0.45, pane);
  } else if (shop && ground == ${GROUND.shutter}) { // closed roller shutter
    vec3 r;
    vec3 slats = wallTexel(${WALL_MATERIALS.indexOf("shutter")}, p, dx, dy, r);
    float grey = 0.2 + 0.22 * hash12(vec2(index.x, seed * 11.0));
    inside = vec3(grey) * pow(slats, vec3(1.4));
    float box = smoothstep(hi.y - 0.3 - px.y, hi.y - 0.3 + px.y, back.y);
    inside = mix(inside, vec3(grey * 0.5), box);
    gloss = mix(gloss, 0.25, pane);
  } else if (open_ || lobby) { // an inferred shop or lobby (building-grounds.js): a room behind the opening
    vec3 ray = vec3(-dot(view, t), -view.z, max(dot(view, face), 0.08));
    int look = int(clamp(seed * ${SHOP_LOOKS}.0, 0.0, ${SHOP_LOOKS - 1}.0));
    float lamp;
    vec3 room = shopRoom(back, ray, lo, hi, look, seed, detail, lamp);
    // An open shop is lit at night; behind glass some are dark.
    // Along a British or American row each bay has its own brightness, and some are dark.
    bool abroad = shape == 7;
    float key = floor(clamp((fract(seed * ${SHOP_LOOKS}.0) - 0.02) / 0.96, 0.0, 0.999) * 16.0); // one for all bays of a shop
    bool on = open_ || (abroad ? key >= ${DARK_KEYS}.0 : hash12(index + seed * 17.0) < 0.6);
    float bright = abroad ? 0.4 + 0.6 * hash12(vec2(key, 9.0)) : 1.0;
    vec3 tubes = hash12(vec2(key, 10.0)) < 0.6 ? vec3(0.95, 0.98, 1.0) : vec3(1.0, 0.82, 0.55);
    glow = room * tubes * lamp * (on ? 0.62 * bright * uNight : 0.0) + room * lamp * 0.05 * (1.0 - uNight);
    // A roller blind drawn part of the way down behind some shop windows (assumed): lit cloth at night.
    if (lobby && hash12(vec2(key, 11.0)) < ${BLIND_SHARE} && fract(seed * 57.0) < 0.7) { // not every bay, nor at one drop
      float drawnTo = hi.y - (hi.y - max(lo.y, 0.0)) * (0.1 + 0.35 * fract(seed * 19.7));
      float blind = smoothstep(drawnTo - px.y, drawnTo + px.y, back.y);
      float h = hash12(vec2(key, 13.0));
      vec3 cloth = ${BLINDS.map((tone, i) => i < BLINDS.length - 1 ? `h < ${((i + 1) / BLINDS.length).toFixed(3)} ? vec3(${tone.join(", ")}) : ` : `vec3(${tone.join(", ")})`).join("")};
      room = mix(room, cloth * 3.0, blind); // the pane shows 0.22 of it
      glow = mix(glow, cloth * (on ? 0.14 * uNight : 0.0), blind);
    }
    // The opening's frame: door posts and a transom; a glazed front also closes its doorway.
    float post = max(step(abs(abs(back.x) - (hi.x - lo.x) / 6.0), 0.035), step(min(back.x - lo.x, hi.x - back.x), 0.07));
    float transom = step(abs(back.y - 2.35), 0.04) * step(2.35, hi.y - 0.35);
    float frame_ = (open_ ? step(min(back.x - lo.x, hi.x - back.x), 0.07) : max(post, transom)) * detail;
    // The rolled shutter of an open shop.
    float box = open_ ? smoothstep(hi.y - 0.28 - px.y, hi.y - 0.28 + px.y, back.y) : 0.0;
    float solid = max(frame_, box);
    inside = mix(room * 0.22, vec3(0.12), solid);
    glow *= 1.0 - solid;
    glass = open_ ? 0.0 : (1.0 - solid) * detail + (1.0 - detail) * 0.7;
  } else {
    float frameW = shop ? 0.09 : 0.07;
    float clear_ = boxCover(back, lo + frameW, hi - frameW, px);
    vec2 mid = 0.5 * (lo + hi);
    bool sash = shape == 2 || shape == 5;
    float bar = sash && !shop ? (shape == 5 ? min(abs(back.y - mid.y), abs(abs(back.x) - (hi.x - lo.x) / 6.0) + 0.008) : abs(back.y - mid.y)) : shape == 3 || shop ? abs(abs(back.x) - (hi.x - lo.x) / 6.0) : abs(back.x);
    clear_ *= smoothstep(0.025 - px.x, 0.025 + px.x, bar);
    vec3 frameColour = shop ? vec3(0.07) : sash || shape == 6 ? vec3(0.55, 0.54, 0.5) : shape == 3 ? vec3(0.09) : vec3(0.27, 0.28, 0.29);
    // Curtain or blind drawn part of the way down in some windows.
    drawn = !shop && pick < 0.45 ? smoothstep(-px.y, px.y, back.y - (hi.y - (hi.y - lo.y) * (0.2 + 1.6 * pick))) : 0.0;
    vec3 room = mix(vec3(0.012, 0.016, 0.02), vec3(0.11, 0.1, 0.085) * (0.6 + 1.2 * fract(pick * 9.0)), drawn);
    // The head of the opening shades the top of the pane.
    room *= mix(1.0, 0.5, smoothstep(hi.y - 0.35, hi.y, back.y));
    inside = mix(frameColour, room, clear_);
    glass = clear_ * detail + (1.0 - detail) * 0.7;
  }
  albedo = mix(albedo, inside, pane);
  float shine = pane * glass;
  gloss = mix(gloss, 0.93, shine); specK = mix(specK, 0.05, shine);
  n = normalize(mix(n, face, pane + reveal));
  bool roomed = open_ || lobby;
  light = ((roomed ? vec3(0.0) : roomLight(index, seed, (back.y - lo.y) / (hi.y - lo.y)) * (drawn > 0.5 ? 0.6 : 1.0)) + glassReflection(view, face, index, seed)) * shine
    + glow * pane;
  return true;
}
`;
