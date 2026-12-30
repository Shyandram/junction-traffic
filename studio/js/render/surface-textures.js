// Photographed ground materials for the realistic view: two texture arrays (colour; normal X, normal Y and roughness), sampled
// in world coordinates at true size by the material code. The files (studio/assets/textures, CC0, private: see CREDITS.md) are
// optional: without them, or while they load, the static shader draws its procedural surfaces.
import { countryData } from "../countries/index.js";
import { countryOf } from "./signal-styles.js";
import { LAYER, layerPictures, pacer } from "./texture-load.js";
import { WallTextures } from "./wall-textures.js";

export { LAYER };
export const SURFACE_UNITS = [2, 3]; // unit 0 is the default, unit 1 the sun shadow map
const COUNT = Object.keys(LAYER).length;

// Broad light and dark (weathering, stains) come from one small tiling picture of the shader's own four-octave noise: working it
// out per pixel cost more than the materials themselves (measured on an RTX 2080 Ti).
export const NOISE_UNIT = 8;
const NOISE_SIZE = 512, NOISE_PERIOD = 64; // texels, and noise cells of the first octave across the picture
export function noisePixels(size = NOISE_SIZE, period = NOISE_PERIOD) {
  const sum = new Float32Array(size * size);
  let state = 0x2545f491;
  const random = () => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  for (let octave = 0; octave < 4; octave++) {
    const cells = period << octave, amplitude = 0.5 / (1 << octave);
    const lattice = Float32Array.from({ length: cells * cells }, random);
    // Both axes share the cell and the smoothstep weight of a texel centre.
    const at = Array.from({ length: size }, (_, i) => {
      const x = (i + 0.5) / size * cells, k = Math.floor(x), f = x - k;
      return [k % cells, (k + 1) % cells, f * f * (3 - 2 * f)];
    });
    for (let j = 0; j < size; j++) {
      const [y0, y1, v] = at[j];
      for (let i = 0; i < size; i++) {
        const [x0, x1, u] = at[i];
        const low = lattice[y0 * cells + x0] * (1 - u) + lattice[y0 * cells + x1] * u;
        const high = lattice[y1 * cells + x0] * (1 - u) + lattice[y1 * cells + x1] * u;
        sum[j * size + i] += amplitude * (low * (1 - v) + high * v);
      }
    }
  }
  return Uint8Array.from(sum, value => Math.round(value * 255));
}

// What a flat ground or concrete vertex is, carried in the fraction of its material code (geometry.js). 0 is "not said".
// toned is paving that keeps its own colour; paved takes the one colour of unmapped ground.
export const SURFACE = { grass: 0.1, soil: 0.2, paved: 0.3, toned: 0.4 };      // MATERIAL.area
const DIRECTION = (angle, period) => (((angle % period) + period) % period) / period;
// Paving slabs laid along a footway: the direction, modulo a quarter turn.
export const pavingParam = angle => 0.05 + 0.9 * DIRECTION(angle, Math.PI / 2);
// Kerb stones along a kerb (MATERIAL.kerb): the direction, modulo a half turn.
export const kerbParam = angle => 0.05 + 0.9 * DIRECTION(angle, Math.PI);

// Land-cover kinds of scenery.js that have an ordinary surface here. Sand, rock and pitches keep their flat colour.
export const AREA_SURFACE = {
  grass: SURFACE.grass, forest: SURFACE.grass, scrub: SURFACE.grass, wetland: SURFACE.grass,
  bare: SURFACE.soil, farmland: SURFACE.soil, construction: SURFACE.soil, brownfield: SURFACE.soil,
  pitch: SURFACE.grass, court: SURFACE.paved,
  residential: SURFACE.paved, commercial: SURFACE.toned, industrial: SURFACE.toned,
  school: SURFACE.toned, civic: SURFACE.toned, religious: SURFACE.toned, market: SURFACE.toned, station: SURFACE.toned,
};

// Footway paving: square flags in Britain, plain concrete in the United States, rectangular concrete pavers elsewhere.
export const surfaceRegion = map => countryData(countryOf(map)).surfaceRegion;

export class SurfaceTextures {
  constructor(gl) {
    this.gl = gl;
    this.state = "idle"; // idle, loading, ready, absent
    this.layers = [];
    this.means = new Float32Array(COUNT * 3).fill(0.2);
    this.sizes = new Float32Array(COUNT).fill(2);
    this.region = 0;
    this.mask = 0; // bit k: layer k is loaded
    this.walls = new WallTextures(gl); // building materials, loaded after the ground's
    // One grey texel per layer keeps the samplers valid until the pictures are there.
    this.textures = [gl.SRGB8_ALPHA8, gl.RGBA8].map(format => this.allocate(format, 1, 1));
    this.noise = gl.createTexture(); // wraps by default
    gl.activeTexture(gl.TEXTURE0 + NOISE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, NOISE_SIZE, NOISE_SIZE, 0, gl.RED, gl.UNSIGNED_BYTE, noisePixels());
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.activeTexture(gl.TEXTURE0);
  }

  allocate(format, size, levels) {
    const { gl } = this;
    const texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + SURFACE_UNITS[0]);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
    gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, format, size, size, COUNT);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.activeTexture(gl.TEXTURE0);
    return texture;
  }

  // Fetches and decodes off the drawing path, then uploads a few milliseconds' worth per frame: the first picture does not wait.
  async load(base = "assets/textures") {
    if (this.state !== "idle") return;
    await this.loadGround(base);
    await this.walls.load(base);
  }

  async loadGround(base) {
    this.state = "loading";
    const started = performance.now(), pace = pacer();
    try {
      await pace();
      const response = await fetch(`${base}/index.json`);
      if (!response.ok) { this.state = "absent"; return; }
      const { layers } = await response.json();
      const found = (await Promise.all(Object.keys(LAYER).map(async name => {
        const info = layers.find(layer => layer.name === name), images = info && await layerPictures(base, name);
        return images ? { info, images, index: LAYER[name] } : null;
      }))).filter(Boolean);
      if (!found.length) { this.state = "absent"; return; }
      const { gl } = this;
      const sizes = found[0].images.map(image => image.width);
      const textures = [gl.SRGB8_ALPHA8, gl.RGBA8].map((format, k) => this.allocate(format, sizes[k], Math.log2(sizes[k]) + 1));
      let mask = 0;
      for (const { info, images, index } of found) {
        await pace();
        gl.activeTexture(gl.TEXTURE0 + SURFACE_UNITS[0]);
        for (const [k, image] of images.entries()) {
          gl.bindTexture(gl.TEXTURE_2D_ARRAY, textures[k]);
          gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, index, sizes[k], sizes[k], 1, gl.RGBA, gl.UNSIGNED_BYTE, image);
          image.close();
        }
        gl.activeTexture(gl.TEXTURE0);
        this.means.set(info.mean, index * 3);
        this.sizes[index] = info.size_m;
        mask |= 1 << index;
      }
      const anisotropy = gl.getExtension("EXT_texture_filter_anisotropic");
      for (const texture of textures) {
        await pace();
        gl.activeTexture(gl.TEXTURE0 + SURFACE_UNITS[0]);
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, texture);
        gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
        if (anisotropy) gl.texParameterf(gl.TEXTURE_2D_ARRAY, anisotropy.TEXTURE_MAX_ANISOTROPY_EXT,
          Math.min(8, gl.getParameter(anisotropy.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
        gl.activeTexture(gl.TEXTURE0);
      }
      for (const texture of this.textures) gl.deleteTexture(texture);
      this.textures = textures;
      this.mask = mask;
      this.state = "ready";
      this.ms = Math.round(performance.now() - started);
    } catch (error) {
      console.info("Surface textures unavailable, using the procedural surfaces:", error);
      this.state = "absent";
    }
  }

  // Set the static program's surface uniforms (no-op for programs without them).
  apply(uniforms) {
    if (!uniforms.uSurfaceColor) return;
    this.walls.apply(uniforms);
    const { gl } = this;
    for (const [k, unit] of SURFACE_UNITS.entries()) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, this.textures[k]);
    }
    gl.activeTexture(gl.TEXTURE0 + NOISE_UNIT);
    gl.bindTexture(gl.TEXTURE_2D, this.noise);
    gl.activeTexture(gl.TEXTURE0);
    if (uniforms.uNoise) gl.uniform1i(uniforms.uNoise, NOISE_UNIT);
    gl.uniform1i(uniforms.uSurfaceColor, SURFACE_UNITS[0]);
    gl.uniform1i(uniforms.uSurfaceRelief, SURFACE_UNITS[1]);
    if (uniforms.uSurfaceMask) gl.uniform1i(uniforms.uSurfaceMask, this.mask);
    if (uniforms.uSurfaceRegion) gl.uniform1i(uniforms.uSurfaceRegion, this.region);
    if (uniforms.uLayerMean) gl.uniform3fv(uniforms.uLayerMean, this.means);
    if (uniforms.uLayerSize) gl.uniform1fv(uniforms.uLayerSize, this.sizes);
  }
}

// GLSL of the realistic static shader, after COMMON and REAL (uses hash12, vnoise, toLinear, uSurface).
export const SURFACE_GLSL = `
precision highp sampler2DArray;
uniform sampler2DArray uSurfaceColor;
uniform sampler2DArray uSurfaceRelief; // normal x, normal y, roughness
uniform int uSurfaceMask;              // which layers are loaded
bool hasLayer(int layer) { return (uSurfaceMask >> layer & 1) != 0; }
uniform int uSurfaceRegion;            // footways: 0 rectangular pavers, 1 square flags (GB), 2 plain concrete (US)
uniform vec3 uLayerMean[${COUNT}];
uniform float uLayerSize[${COUNT}];

uniform sampler2D uNoise;              // four octaves of value noise, ${NOISE_PERIOD} cells across, tiling
float gFoot; // metres of surface under this pixel, set before any wave() below
// Four-octave noise at p (already scaled by k from metres), smoothed by the mipmaps where a pixel covers many cells.
float wave(vec2 p, float k) { return textureLod(uNoise, p / ${NOISE_PERIOD}.0, log2(max(gFoot * k * ${NOISE_SIZE / NOISE_PERIOD}.0, 1.0))).r; }
struct Ground { vec3 colour; vec2 slope; float rough; }; // colour divided by the layer's mean
// Integer hash: a float hash of whole numbers repeats in a visible lattice.
vec2 cellShift(vec2 v) {
  uvec2 q = uvec2(ivec2(v) + 32768) * uvec2(1597334673u, 3812015801u);
  uint a = (q.x ^ q.y) * 1597334673u, b = (a ^ (a >> 15)) * 2246822519u;
  return vec2(float(a >> 8), float(b >> 8)) / 16777216.0 * 7.0;
}
// Regular paving: each slab shows another slab of the photograph, moved by whole slabs, so joints stay joints and no group of
// slabs recurs every tile. The pictures hold 3 x 6 pavers in running bond (moved by two rows, to keep the bond) and 4 x 4 flags.
Ground samplePaving(int layer, vec2 p, vec2 dx, vec2 dy) {
  float size = uLayerSize[layer];
  vec2 uv = p / size;
  dx /= size; dy /= size;
  bool pavers = layer == ${LAYER.paving};
  vec2 slabs = pavers ? vec2(3.0, 6.0) : vec2(4.0, 4.0);
  vec2 step_ = pavers ? vec2(3.0, 3.0) : vec2(4.0, 4.0);
  float row = floor(uv.y * slabs.y);
  float column = floor(uv.x * slabs.x - (pavers ? 0.5 * mod(row, 2.0) : 0.0));
  vec2 pick = floor(cellShift(vec2(column, row)) / 7.0 * step_);
  vec2 moved = uv + pick / vec2(slabs.x, pavers ? 3.0 : slabs.y);
  float l = float(layer);
  vec3 c = textureGrad(uSurfaceColor, vec3(moved, l), dx, dy).rgb;
  vec3 r = textureGrad(uSurfaceRelief, vec3(moved, l), dx, dy).rgb;
  float shade = 0.93 + 0.14 * hash12(vec2(column, row));
  return Ground(c / uLayerMean[layer] * shade, r.xy * 2.0 - 1.0, r.z);
}
// Stochastic tiling: three shifted copies blended over a triangle grid, so no tile repeats in view. The colour blend keeps the
// contrast of one copy.
Ground sampleGround(int layer, vec2 p, vec2 dx, vec2 dy) {
  float size = uLayerSize[layer];
  vec2 uv = p / size;
  dx /= size; dy /= size;
  float l = float(layer);
  vec3 mean = uLayerMean[layer];
  // Seen from far the pictures are smoothed flat by their mipmaps and no repeat can be seen: one copy does, at a third of the cost.
  float far = smoothstep(0.008, 0.016, max(length(dx), length(dy)));
  vec3 plainC = far > 0.0 ? textureGrad(uSurfaceColor, vec3(uv, l), dx, dy).rgb : mean;
  vec3 plainR = far > 0.0 ? textureGrad(uSurfaceRelief, vec3(uv, l), dx, dy).rgb : vec3(0.5, 0.5, 0.8);
  if (far >= 1.0) return Ground(plainC / mean, plainR.xy * 2.0 - 1.0, plainR.z);
  vec2 grid = mat2(1.0, 0.0, -0.57735, 1.1547) * uv * 1.7;
  vec2 base = floor(grid);
  vec3 f = vec3(fract(grid), 0.0);
  f.z = 1.0 - f.x - f.y;
  vec2 v1, v2, v3; vec3 w;
  if (f.z > 0.0) { w = vec3(f.z, f.y, f.x); v1 = base; v2 = base + vec2(0.0, 1.0); v3 = base + vec2(1.0, 0.0); }
  else { w = vec3(-f.z, 1.0 - f.y, 1.0 - f.x); v1 = base + vec2(1.0); v2 = base + vec2(1.0, 0.0); v3 = base + vec2(0.0, 1.0); }
  w = w * w * w * w;
  w /= w.x + w.y + w.z;
  vec3 u1 = vec3(uv + cellShift(v1), l), u2 = vec3(uv + cellShift(v2), l), u3 = vec3(uv + cellShift(v3), l);
  vec3 c = w.x * textureGrad(uSurfaceColor, u1, dx, dy).rgb + w.y * textureGrad(uSurfaceColor, u2, dx, dy).rgb
    + w.z * textureGrad(uSurfaceColor, u3, dx, dy).rgb;
  c = max(mean + (c - mean) / length(w), 0.0);
  vec3 r = w.x * textureGrad(uSurfaceRelief, u1, dx, dy).rgb + w.y * textureGrad(uSurfaceRelief, u2, dx, dy).rgb
    + w.z * textureGrad(uSurfaceRelief, u3, dx, dy).rgb;
  c = mix(c, plainC, far);
  r = mix(r, plainR, far);
  return Ground(c / mean, r.xy * 2.0 - 1.0, r.z);
}
// Weathered concrete of yards and open lots.
const vec3 PAVED_GROUND = vec3(0.112, 0.106, 0.098);
// Broad light and dark of open ground: weathering over tens of metres, damp or dirt stains over a few.
float yardTone(vec2 xy, float broad, float patches) {
  float stain = smoothstep(0.42, 0.8, wave(xy * 0.37 + 2.5 * vec2(wave(xy * 0.9, 0.9), wave(xy * 0.9 + 31.0, 0.9)), 0.37));
  return (0.62 + 0.8 * broad) * (0.82 + 0.38 * patches) * (1.0 - 0.13 * stain) * (0.92 + 0.16 * vnoise(xy * 1.9));
}
bool surfacePaved(int material, float param) { return material == 9 && param > 0.25; }

// Albedo, normal and gloss of a textured ground material. False: the material has no picture (or none is loaded).
bool surfaceTextured(int material, float param, bool kerb, bool yard, vec3 vertexColour, vec3 world, float eyeDistance,
                     inout vec3 n, inout vec3 albedo, inout float gloss, inout float occlusion) {
  vec3 dpx = dFdx(world), dpy = dFdy(world);
  gFoot = max(length(dpx), length(dpy));
  if (uSurfaceMask == 0) return false;
  bool area = material == 9 && param > 0.05;
  if (!(material == 1 || material == 2 || material == 3 || material == 4 || material == 5 || area)) return false;

  // Surface coordinates: the ground plane for faces that look up, along-wall and height for steep ones.
  vec3 tangent = vec3(1.0, 0.0, 0.0), bitangent = vec3(0.0, 1.0, 0.0);
  if (abs(n.z) < 0.6) {
    tangent = normalize(vec3(-n.y, n.x, 0.0));
    bitangent = vec3(0.0, 0.0, 1.0);
  } else if (material == 5 && param > 0.02 && uSurfaceRegion != 2) {
    float a = (param - 0.05) / 0.9 * 1.5707963;
    tangent = vec3(cos(a), sin(a), 0.0);
    bitangent = vec3(-sin(a), cos(a), 0.0);
  }
  vec2 p = vec2(dot(world, tangent), dot(world, bitangent));
  vec2 dx = vec2(dot(dpx, tangent), dot(dpx, bitangent)), dy = vec2(dot(dpy, tangent), dot(dpy, bitangent));
  vec2 xy = world.xy;
  float broad = wave(xy * 0.021 + 13.0, 0.021), patches = wave(xy * 0.13, 0.13);
  vec3 vertex = toLinear(vertexColour);
  float wetFlat = 1.0 - 0.7 * min(uSurface.x, 1.0);
  float relief = (1.0 - smoothstep(12.0, 60.0, eyeDistance)) * wetFlat;

  Ground g;
  vec3 tone;
  float bumps = 1.0;
  if (material == 1 || material == 2) {
    if (!hasLayer(${LAYER.asphalt})) return false;
    g = sampleGround(${LAYER.asphalt}, p, dx, dy);
    if (material == 1) {
      // The road class's colour (ROAD_COLORS), half as blue, at the reflectance of worn asphalt.
      float grey = dot(vertex, vec3(0.2126, 0.7152, 0.0722));
      tone = mix(vertex, vec3(grey), 0.55) * 0.85 * pow(g.colour, vec3(1.5));
      tone *= (0.8 + 0.4 * broad) * (0.88 + 0.24 * patches);
      bumps = 0.45;
    } else {
      // Road paint: the marking's own colour and shape, thinner over the high stones of the asphalt under it.
      float stone = smoothstep(0.95, 1.4, g.colour.g);
      float worn = smoothstep(0.25, 0.7, vnoise(xy * 1.9) * 0.6 + vnoise(xy * 0.33) * 0.4);
      float fade = 1.0 - smoothstep(30.0, 120.0, eyeDistance);
      tone = vertex * 0.78 * (0.75 + 0.25 * clamp(g.colour.g, 0.5, 1.4)) * (0.82 + 0.18 * patches);
      tone = mix(tone, vec3(0.07), (0.16 + 0.62 * stone * fade) * worn);
      bumps = 0.25;
    }
  } else if (material == 5 && uSurfaceRegion != 2) {
    int layer = uSurfaceRegion == 1 ? ${LAYER.flags} : ${LAYER.paving};
    if (!hasLayer(layer)) return false;
    g = samplePaving(layer, p, dx, dy);
    // Neutral grey slabs at the footway's own lightness: the photograph gives the joints and the grain.
    float detail = dot(g.colour, vec3(0.2126, 0.7152, 0.0722));
    tone = vertex * 0.66 * pow(mix(vec3(detail), g.colour, 0.45), vec3(1.6)) * (0.88 + 0.24 * patches) * (0.9 + 0.2 * broad);
  } else if (material == 3 || material == 5) {
    // Concrete, and the poured footways of the United States.
    if (!hasLayer(${LAYER.concrete})) return false;
    g = sampleGround(${LAYER.concrete}, p, dx, dy);
    bumps = 0.5;
    tone = (yard ? PAVED_GROUND : vertex * (kerb ? 0.58 : material == 5 ? 0.75 : 0.85)) * g.colour;
    if (yard) tone *= yardTone(xy, broad, patches);
    else tone *= 0.9 + 0.2 * patches;
    if (material == 5 && param > 0.02) {
      // Contraction joints of a poured footway, a square grid along it, 1.5 m apart (assumed: the map has no joints).
      float a = (param - 0.05) / 0.9 * 1.5707963;
      vec2 slab = vec2(dot(xy, vec2(cos(a), sin(a))), dot(xy, vec2(-sin(a), cos(a)))) / 1.5;
      vec2 pixel = vec2(max(gFoot / 1.5, 0.004));
      vec2 line = 1.0 - smoothstep(vec2(0.006), 0.006 + pixel, abs(fract(slab) - 0.5)); // about 18 mm with the worn edges
      tone *= 1.0 - 0.5 * max(line.x * min(1.0, 0.018 / pixel.x), line.y * min(1.0, 0.018 / pixel.y));
    }
    if (kerb) {
      // Precast kerb stones, 900 mm (assumed): a joint between stones and a slightly different shade for each.
      float a = (param - 0.05) / 0.9 * 3.1415927;
      float along = dot(xy, vec2(cos(a), sin(a))) / 0.9;
      float pixel = max(fwidth(along), 0.008);
      float joint = 1.0 - smoothstep(0.008, 0.008 + pixel, abs(fract(along) - 0.5));
      tone *= (1.0 - 0.45 * joint * min(1.0, 0.016 / pixel)) * (0.9 + 0.2 * hash12(vec2(floor(along), a)));
    }
  } else {
    if (area && param > 0.25) {
      // Residential land says nothing about its surface: paved ground like the lots. A toned ground keeps its colour.
      if (!hasLayer(${LAYER.concrete})) return false;
      g = sampleGround(${LAYER.concrete}, p, dx, dy);
      bumps = 0.5;
      tone = (param > 0.35 ? vertex * 0.42 : PAVED_GROUND) * g.colour * yardTone(xy, broad, patches);
    } else if (area && param > 0.15) {
      if (!hasLayer(${LAYER.soil})) return false;
      g = sampleGround(${LAYER.soil}, p, dx, dy);
      tone = uLayerMean[${LAYER.soil}] * 0.5 * pow(g.colour, vec3(1.8)) * yardTone(xy, broad, patches) * (0.55 + 0.9 * wave(xy * 0.33 + 29.0, 0.33));
    } else {
      if (!hasLayer(${LAYER.grass})) return false;
      g = sampleGround(${LAYER.grass}, p, dx, dy);
      float wet = smoothstep(0.42, 0.72, wave(xy * 0.045, 0.045));
      vec3 grass = uLayerMean[${LAYER.grass}] * g.colour;
      grass = mix(grass, vec3(dot(grass, vec3(0.2126, 0.7152, 0.0722))), 0.14) * vec3(0.9, 1.0, 1.0); // less straw than the picture
      tone = grass * 0.8 * pow(g.colour, vec3(0.25)) * mix(vec3(1.0), vec3(1.08, 1.03, 0.95), wet) * (0.86 + 0.28 * broad) * (0.9 + 0.2 * patches)
        * (0.74 + 0.52 * wave(xy * 0.9 + 47.0, 0.9)) * (0.93 + 0.14 * vnoise(xy * 3.7));
      // Unmapped ground: bare patches in the grass, and soil on the steep faces of embankments.
      float bare = area ? 0.0 : max(smoothstep(0.62, 0.8, wave(xy * 0.09 + 7.0, 0.09)) * 0.8, smoothstep(0.6, 0.25, abs(n.z)));
      if (bare > 0.0 && hasLayer(${LAYER.soil})) {
        Ground soil = sampleGround(${LAYER.soil}, p, dx, dy);
        tone = mix(tone, uLayerMean[${LAYER.soil}] * 0.6 * soil.colour, bare);
        g.slope = mix(g.slope, soil.slope, bare);
      }
      occlusion = 0.92;
    }
  }
  albedo = tone;
  // Weathered ground is nearly matte when dry; wetness adds its shine after this.
  gloss = clamp(1.0 - g.rough, 0.04, 0.6) * (material == 1 ? 0.12 : 0.3);
  vec3 up = n;
  n = normalize(up + (tangent * g.slope.x + bitangent * g.slope.y) * bumps * relief);
  return true;
}
`;
