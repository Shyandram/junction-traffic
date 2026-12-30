// How the land of a place with heights looks close up and far off: grass beside the road as everywhere else, woods over the rest
// and rock where it is too steep for them. Which is which comes from the slope [assumed], the map's bare rock and, near the road, a canopy height map (hillside.js groundOf).
// GLSL of the realistic static shader, after SURFACE_GLSL (uses hash12, vnoise, wave, gFoot, sampleGround).
import { LAYER } from "./texture-load.js";

export const LAND_GLSL = `
// Crowns of a closed wood seen from above: domes of different sizes, the highest one at each point. xy: from its middle, z: how
// far out on it (0 middle, 1 rim), w: a number of the tree's own.
vec4 crowns(vec2 p) {
  p += (vec2(vnoise(p * 1.9), vnoise(p * 1.9 + 31.0)) - 0.5) * 0.55;
  vec2 cell = floor(p), f = fract(p);
  vec4 best = vec4(0.0, 0.0, 1.0, 0.5);
  float top = -9.0, ragged = (vnoise(p * 6.0) + 0.6 * vnoise(p * 13.0) - 0.8) * 0.5; // no crown has a round, sharp rim
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    float own = hash12(cell + g), r = 0.45 + 0.45 * hash12(cell + g + 23.0);
    vec2 d = f - g - 0.1 - 0.8 * vec2(own, hash12(cell + g + 57.0));
    float out_ = max(0.0, length(d) / r + ragged), h = r * (1.0 - out_ * out_);
    if (h > top) { top = h; best = vec4(d / r, min(out_, 1.0), own); }
  }
  return best;
}
// Noise on a face of any slope: read across each axis and weighed by which way the face looks.
float faceNoise(vec3 p, vec3 w, float k) {
  return w.x * wave(p.yz * k, k) + w.y * wave(p.xz * k, k) + w.z * wave(p.xy * k, k);
}
// The grain of a ground picture on a face of any slope: read across each axis and weighed like faceNoise.
vec3 faceGrain(int layer, vec3 p, vec3 w) {
  vec3 sum = vec3(0.0), dx = dFdx(p), dy = dFdy(p);
  if (w.z > 0.04) sum += w.z * sampleGround(layer, p.xy, dx.xy, dy.xy).colour;
  if (w.x > 0.04) sum += w.x * sampleGround(layer, p.yz, dx.yz, dy.yz).colour;
  if (w.y > 0.04) sum += w.y * sampleGround(layer, p.xz, dx.xz, dy.xz).colour;
  return sum;
}
// cover: hillside.js groundOf(). 0 the verge of a road, 0.3 open land, 0.8 wood by the slope alone, 1 wood by the canopy map, -1 rock.
void landSurface(vec3 world, vec3 up, float cover, float eyeDistance, inout vec3 n, inout vec3 albedo, inout float gloss, inout float occlusion) {
  gFoot = max(length(dFdx(world)), length(dFdy(world)));
  vec3 w = pow(abs(up), vec3(3.0));
  w /= w.x + w.y + w.z;
  float broad = faceNoise(world, w, 0.011), middle = faceNoise(world + 17.0, w, 0.06), small = faceNoise(world + 71.0, w, 0.21), fine = faceNoise(world + 5.0, w, 0.7), grit = faceNoise(world + 3.0, w, 3.1);
  float ragged = (middle - 0.5) * 0.5 + (small - 0.5) * 0.35;
  // Rock from about 53 degrees on, sooner on ribs and later in gullies, steeper where the canopy map shows a wood, and where the
  // map has it. The first metres beside a road are its own bank, grassed unless all but upright (assumed).
  float rock = max(smoothstep(0.66, 0.50, up.z + 0.25 * smoothstep(0.82, 0.96, cover) + 0.2 * (1.0 - smoothstep(0.08, 0.22, abs(cover))) + (broad - 0.5) * 0.3 + ragged * 0.4), smoothstep(-0.05, -0.45, cover + ragged * 0.8));

  // The grain of the grass picture, for what grows close by.
  vec3 grain = vec3(1.0);
  if (hasLayer(${LAYER.grass}) && gFoot < 0.25) {
    grain = vec3(mix(dot(faceGrain(${LAYER.grass}, world / 2.2, w), vec3(0.2126, 0.7152, 0.0722)), 1.0, smoothstep(0.08, 0.25, gFoot)));
  }
  // Open land: tall grass and bushes, not the mown verge.
  float bush = smoothstep(0.42, 0.62, small * 0.6 + fine * 0.4);
  vec3 scrub = mix(vec3(0.070, 0.078, 0.034), vec3(0.030, 0.045, 0.017), bush) * (0.65 + 0.7 * middle) * (0.6 + 0.8 * grit) * grain;

  // Woods: each crown a dome with its own green, dark between, with clumps of leaves on it; from far off only their mean.
  // On a steep face the crowns are laid out as seen from its side.
  bool side = up.z < 0.72;
  vec2 face = !side ? world.xy : abs(up.x) > abs(up.y) ? world.yz : world.xz;
  vec4 crown = crowns(face / 4.5);
  vec3 push = !side ? vec3(crown.xy, 0.0) : abs(up.x) > abs(up.y) ? vec3(0.0, crown.xy) : vec3(crown.x, 0.0, crown.y);
  float near = 1.0 - smoothstep(1.0, 5.0, gFoot), dome = 1.0 - crown.z * crown.z;
  vec3 leaf = mix(vec3(0.026, 0.044, 0.015), vec3(0.058, 0.076, 0.027), mix(0.5, crown.w, near) * 0.55 + broad * 0.45);
  leaf *= mix(0.72, 0.56 + 0.42 * dome, near) * (0.72 + 0.56 * middle) * mix(1.0, (0.5 + fine) * (0.6 + 0.8 * vnoise(face * 1.7)), near);
  // Close by the trees stand there themselves (scenery/canopy.js): between them undergrowth, not crowns.
  float floor_ = 1.0 - smoothstep(110.0, 230.0, eyeDistance);
  vec3 under = mix(vec3(0.022, 0.030, 0.012), vec3(0.052, 0.062, 0.024), bush * 0.5 + fine * 0.5) * (0.45 + 1.1 * grit) * grain;
  leaf = mix(leaf, under, floor_);
  dome = mix(dome, 0.7, floor_);
  near *= 1.0 - floor_;
  float wood = smoothstep(0.45, 0.75, cover + ragged * 0.7);
  vec3 bent = normalize(up + push * 0.5 * near + vec3((vec2(fine, grit) - 0.5) * 0.8, 0.0));

  // Rock: grey, jointed, stained, and green on every ledge and in every joint that holds soil.
  vec3 q = world + (vec3(small, middle, broad) - 0.5) * vec3(9.0, 9.0, 5.0);
  float beds = wave(vec2((q.x - q.y) * 0.05, (q.z + 0.35 * q.x) * 0.22), 0.25), joint = faceNoise(q * vec3(1.0, 1.0, 0.35) + 40.0, w, 0.16);
  vec3 stone = mix(vec3(0.075, 0.073, 0.068), vec3(0.205, 0.200, 0.188), 0.35 * beds + 0.35 * middle + 0.3 * joint);
  stone *= (1.0 - 0.35 * smoothstep(0.40, 0.30, joint)) * (0.72 + 0.56 * fine) * (0.8 + 0.4 * grit);
  float ledge = smoothstep(0.47, 0.60, faceNoise(world * vec3(1.0, 1.0, 1.6) + 91.0, w, 0.075) * 0.6 + small * 0.4 + (up.z - 0.45) * 0.35);
  stone = mix(stone, scrub * 0.9, 0.85 * ledge);
  if (hasLayer(${LAYER.soil}) && gFoot < 0.25) {
    // The grain of the soil picture, three times its size, and once more at its own size for a face close by.
    stone *= mix(vec3(1.0), faceGrain(${LAYER.soil}, q / 3.0, w), 0.6);
    if (gFoot < 0.06) stone *= mix(faceGrain(${LAYER.soil}, world.zxy / 0.9, w.zxy), vec3(1.0), 0.35 + 0.65 * smoothstep(0.02, 0.06, gFoot));
  }

  float open = 0.55 + 0.45 * smoothstep(0.08, 0.26, abs(cover) + ragged * 0.15), rough = 1.0 - smoothstep(0.5, 6.0, gFoot);
  albedo = mix(mix(mix(albedo, scrub, open), leaf, wood), stone, rock);
  vec3 loose = normalize(up + (vec3(fine, small, grit) - 0.5) * 0.7 * rough);
  n = normalize(mix(mix(mix(n, loose, open), bent, wood), normalize(up + (vec3(fine, joint, grit) - 0.5) * 1.2 * rough), rock));
  gloss = mix(gloss, 0.08, max(open, rock));
  occlusion = mix(occlusion, mix(0.8, 0.5 + 0.45 * dome, near), wood);
}
// The sea's surface: short waves near by, a long swell farther off, and level where a pixel covers many of them.
vec2 seaWaves(vec2 xy, float t) {
  float foot = max(length(dFdx(xy)), length(dFdy(xy)));
  vec2 chop = vec2(vnoise(xy * 0.35 + t * 0.35), vnoise(xy * 0.35 - t * 0.3 + 9.0)) - 0.5;
  vec2 swell = vec2(vnoise(xy * 0.045 + t * 0.05), vnoise(xy * 0.045 - t * 0.04 + 31.0)) - 0.5;
  return chop * 0.9 * (1.0 - smoothstep(0.8, 3.0, foot)) + swell * 1.1 * (1.0 - smoothstep(6.0, 25.0, foot));
}
`;
