// The shader of city-fronts.js: every front is worked out per pixel, no triangles and no pictures of its own. Put into WALL_GLSL
// (wall-textures.js) after its helpers. What a building's seed decides here (bar colours, sills, depths, lit storeys) is ASSUMED.
import { CITY, CITY_BASE, MATERIAL_STEP } from "./city-fronts.js";
import { GROUND, WALL_MATERIALS } from "./wall-looks.js";

export const CITY_GLSL = `
// How much of a pixel (half width soft) a stripe of half width half_ covers, d from its middle.
float stripe(float d, float half_, float soft) { return clamp((half_ - d + soft) / (2.0 * soft), 0.0, min(1.0, half_ / soft)); }
float seams(float x, float pitch, float wide, float soft) { return stripe(abs(fract(x / pitch + 0.5) - 0.5) * pitch, wide * 0.5, soft); }

// What is seen through an upper window: ceiling with its lamps, floor or back wall of a plain room, or a blind. -> the colour in
// the pane; shine: the light it sends out by night and what the glass mirrors.
vec3 cityPane(vec3 view, vec3 t, vec3 face, vec2 cell, float seed, vec2 q, vec2 lo, vec2 hi, float on, vec3 tone, float detail, out vec3 shine) {
  vec3 d = vec3(-dot(view, t), -view.z, max(dot(view, face), 0.06));
  float to = (d.y > 0.0 ? hi.y + 0.15 : 0.0) - q.y, s = abs(d.y) < 1e-3 ? 1e3 : to / d.y, back = 5.0 / d.z;
  vec3 p = vec3(q, 0.0) + d * min(s, back);
  float h = hash12(cell + seed * 37.0);
  vec3 room; float lamp;
  if (s < back) {
    float tube = step(abs(fract(p.z / 2.2 + 0.3) - 0.5), 0.05) * step(abs(fract(p.x / 1.8) - 0.5), 0.38);
    room = d.y > 0.0 ? vec3(0.55) : vec3(0.16, 0.14, 0.12);
    lamp = d.y > 0.0 ? mix(0.6, 0.5 + 2.6 * tube, detail) : 0.35;
  } else {
    room = mix(vec3(0.42, 0.4, 0.36), vec3(0.2, 0.17, 0.14), step(0.6, hash12(vec2(floor(p.x / 1.6), cell.y + seed))) * detail);
    lamp = 0.45 + 0.1 * p.y;
  }
  float drop = h < 0.42 ? 0.15 + 1.4 * h : 0.0; // a blind, some way down
  float blind = drop * smoothstep(-0.02, 0.02, q.y - (hi.y - drop * (hi.y - lo.y))) / max(drop, 1e-3);
  room = mix(room, vec3(0.5, 0.49, 0.45) * (0.9 + 0.1 * step(0.5, fract(q.y / 0.05)) * detail), blind);
  lamp = mix(lamp, 0.5, blind);
  shine = glassReflection(view, face, cell, seed) * 0.85 + room * lamp * (tone * on * 0.5 * uNight + 0.02 * (1.0 - uNight));
  return room * mix(0.09, 0.4, blind) * mix(1.0, 0.55, smoothstep(hi.y - 0.4, hi.y, q.y));
}

bool citySurface(vec3 vertexColour, vec3 world, float eyeDistance, inout vec3 n, inout vec3 albedo, inout float gloss, inout float specK, inout vec3 light) {
  vec2 p = vWall.xy, dx = dFdx(p), dy = dFdy(p), px = max((abs(dx) + abs(dy)) * 0.6, vec2(0.002));
  int kind = int(vLook.x + 0.5) - ${CITY_BASE}, kinds = int(vLook.y + 0.5), facts = int(vLook.w + 0.5), mat = facts / ${MATERIAL_STEP};
  bool shops = kinds >> 3 == ${GROUND.lobby}, two = (kinds & 1) == 1 && shops, smooth_ = mat == ${WALL_MATERIALS.indexOf("plaster")};
  float seed = vLook.z, storeys = float(facts & 1023), u = p.x, h = p.y, bayW = vWall.z, floorH = vWall.w, top = storeys * floorH;
  vec3 face = n, t = normalize(vec3(-n.y, n.x, 0.0)), b = normalize(cross(n, t)), view = normalize(uEye - world), paint = toLinear(vertexColour);
  float facing = max(dot(view, face), 0.15), detail = 1.0 - smoothstep(0.25, 0.7, max(px.x, px.y));
  float s1 = fract(seed * 7.31), s2 = fract(seed * 13.7), s3 = fract(seed * 29.3), s4 = fract(seed * 53.9);
  float level = floor(h / floorH), y = h - level * floorH;

  // The solid part: tiles or stone from their pictures, or smooth panels with open joints.
  vec3 relief = vec3(0.5, 0.5, 0.75), wall = paint;
  if (!smooth_) wall *= mix(1.0, min(dot(wallTexel(mat, p, dx, dy, relief), vec3(0.2126, 0.7152, 0.0722)), 1.6), 0.7); // its grain, not its hue
  bool metal = kind == ${CITY.curtain} || kind == ${CITY.fins};
  float jointW = kind == ${CITY.side} ? 0.6 : kind == ${CITY.solid} ? bayW / 3.0 : bayW / max(1.0, floor(bayW / 1.4 + 0.5)), jointH = kind == ${CITY.side} ? floorH : floorH / (kind == ${CITY.solid} ? 4.0 : 2.0);
  if (smooth_ || kind == ${CITY.solid}) wall *= 1.0 - 0.45 * max(seams(u, jointW, 0.018, px.x), seams(h, jointH, 0.018, px.y));
  wall *= 0.93 + 0.14 * vnoise(p * 0.17 + seed * 71.0);
  wall *= 1.0 - (kind == ${CITY.side} ? 0.24 : 0.1) * smoothstep(0.5, 0.85, vnoise(vec2(u * 1.9 + seed * 31.0, h * 0.12))); // rain marks
  wall *= mix(0.82, 1.0, smoothstep(0.0, 0.5, h));
  albedo = wall;
  gloss = metal ? 0.5 : smooth_ ? 0.3 : clamp(1.0 - relief.z, 0.05, 0.6) * 0.5;
  vec2 slope = smooth_ ? vec2(0.0) : (relief.xy * 2.0 - 1.0) * (1.0 - smoothstep(20.0, 90.0, eyeDistance));
  n = normalize(face + t * slope.x + b * slope.y);
  if (h < 0.0 || h >= top - 0.002) { // the parapet, with its metal coping where a storey line would be
    albedo *= 1.0 - 0.5 * stripe(abs(h - top - 0.05), 0.05, px.y);
    return true;
  }

  vec3 bars = s1 < 0.45 ? vec3(0.035) : s1 < 0.75 ? vec3(0.42, 0.43, 0.43) : s1 < 0.9 ? vec3(0.12, 0.085, 0.055) : vec3(0.62); // black, plain, bronze, white
  vec3 warm = vec3(1.0, 0.74, 0.45), cool = vec3(0.9, 0.96, 1.0);
  float ground = two ? 2.0 * floorH : floorH;

  if (shops && h < ground) { // the shops: glass between piers, a board over it, one bay of the door to the storeys above
    float gw = bayW * max(1.0, floor(4.4 / bayW + 0.5)), g = floor(u / gw), own = hash12(vec2(g, seed * 91.0)), firm = hash12(vec2(floor(g / 2.0 + 0.5 * step(0.5, s2)), seed * 47.0));
    vec2 q = vec2((fract(u / gw) - 0.5) * gw, h);
    bool entry = mod(g, 4.0) == floor(s3 * 4.0) && gw > 2.4 && gw < 5.5; // in a wider bay it would leave a blank wall
    float pier = entry ? max(0.3, 0.5 * gw - 1.1) : 0.12 + 0.3 * s4, head = min(floorH - 0.6, entry ? 2.7 : 3.1), depth = entry ? 0.7 : 0.18;
    vec2 lo = vec2(pier - 0.5 * gw, -0.3), hi = vec2(0.5 * gw - pier, head);
    bool above = two && h > floorH - 0.45; // the second storey of a tall front
    if (above) { lo.y = floorH - 0.35; hi.y = ground - 0.75; }
    // Piers and beam at street level are most often a stone or metal of their own.
    vec3 stone = s2 < 0.3 ? wall : s2 < 0.55 ? vec3(0.045, 0.045, 0.048) : s2 < 0.75 ? vec3(0.42, 0.4, 0.36) : s2 < 0.9 ? vec3(0.19, 0.18, 0.17) : vec3(0.62, 0.6, 0.56);
    if (s2 >= 0.3) { stone *= (1.0 - 0.4 * seams(h, 0.9, 0.012, px.y)) * (0.94 + 0.12 * vnoise(p * 3.1)); n = face; gloss = 0.45; }
    albedo = stone;
    if (!above && !entry) { // the board
      vec3 board = firm < 0.25 ? vec3(0.03) : firm < 0.5 ? vec3(0.6, 0.59, 0.56) : firm < 0.62 ? vec3(0.2, 0.11, 0.06) : firm < 0.7 ? vec3(0.02, 0.035, 0.07) : firm < 0.76 ? vec3(0.13, 0.022, 0.022) : stone;
      vec2 b0 = vec2(lo.x - 0.05, head + 0.06), b1 = vec2(hi.x + 0.05, min(head + 0.62, floorH - 0.08));
      albedo = mix(albedo * (1.0 - 0.5 * boxCover(q, b0 - vec2(0.0, 0.07), b1, px)), board, boxCover(q, b0, b1, px));
    }
    vec2 back = q - depth * vec2(dot(view, t), view.z) / facing;
    float opening = boxCover(q, lo, hi, px), pane = opening * boxCover(back, lo, hi, px);
    albedo = mix(albedo, stone * (back.y > hi.y ? 0.3 : 0.55), opening - pane);
    vec3 inside, shine = vec3(0.0);
    float lamp;
    if (entry) { // stone walls and the lift's steel doors, lit
      float door = boxCover(back, vec2(-0.45, 0.0), vec2(0.45, 2.1), px), side_ = smoothstep(0.85, 0.95, abs(back.x));
      inside = mix(vec3(0.4, 0.36, 0.3) * (1.0 - 0.25 * seams(back.y, 0.6, 0.012, px.y)), vec3(0.32, 0.33, 0.34) * (0.8 + 0.2 * step(0.012, abs(back.x))), door);
      inside = mix(inside, bars, boxCover(back, vec2(-5.0, 2.32), vec2(5.0, 2.38), px));
      shine = inside * warm * (0.45 * uNight + 0.03) * (0.5 + 0.25 * back.y);
      inside *= 0.5;
    } else {
      vec2 lights = vec2(0.0);
      float each = (hi.x - lo.x) / max(1.0, floor((hi.x - lo.x) / 1.3 + 0.5)), post = max(seams(back.x - lo.x, each, 0.05, px.x), above ? 0.0 : stripe(abs(back.y - 2.35), 0.03, px.y) * step(3.0, hi.y));
      post = max(post, 1.0 - boxCover(back, lo + vec2(0.05, -1.0), hi - 0.06, px));
      if (above) inside = cityPane(view, t, face, vec2(g, 1.0), seed, vec2(back.x, y), vec2(lo.x, 0.1), vec2(hi.x, floorH - 0.75), step(0.2, firm), warm, detail, shine);
      else {
        float key = floor(hash12(vec2(firm, 3.0)) * 16.0), pick_ = hash12(vec2(firm, 5.0)), look = pick_ < 0.42 ? 3.0 : pick_ < 0.74 ? 2.0 : 1.0; // clothes, a counter, tables
        float room = (look + 0.02 + 0.96 * (key + 0.05 + 0.9 * own) / 16.0) / 4.0;
        vec3 ray = vec3(-dot(view, t), -view.z, max(dot(view, face), 0.08));
        inside = shopRoom(back, ray, vec2(lo.x, 0.0), hi, int(look), room, detail, lamp);
        inside = mix(vec3(dot(inside, vec3(0.3, 0.59, 0.11))), inside, 0.45); // goods in quiet colours
        shine = inside * (firm < 0.55 ? warm : cool) * lamp * (step(1.0, key) * 0.75 * uNight + 0.08 * (1.0 - uNight)) + glassReflection(view, face, vec2(g, 0.0), seed) * 0.8;
        inside *= 0.25;
      }
      inside = mix(inside, bars, post);
      shine *= 1.0 - post;
      gloss = mix(gloss, 0.92, pane * (1.0 - post)); specK = mix(specK, 0.05, pane * (1.0 - post));
    }
    n = normalize(mix(n, face, opening));
    albedo = mix(albedo, inside, pane);
    light = shine * pane;
    return true;
  }

  // The storeys above. A storey is let as a whole: lit warm (a restaurant, a bar), lit white (an office) or dark.
  float let_ = hash12(vec2(level, seed * 61.0)), bay = floor(u / bayW);
  float on = let_ < 0.5 ? step(hash12(vec2(floor(bay / 2.0), level + seed * 17.0)), 0.85) : let_ < 0.72 ? step(hash12(vec2(bay, level + seed * 23.0)), 0.3) : 0.0;
  vec3 tone = let_ < 0.26 ? warm : cool, shine;
  vec2 cell = vec2(bay, level), q = vec2((fract(u / bayW) - 0.5) * bayW, y);

  if (kind == ${CITY.fins}) { // blades standing out from the glass: their fronts, the side the eye sees, and what is behind
    float pitch = bayW / floor(bayW / (0.3 + 0.35 * s2) + 0.5), wide = 0.07 + 0.08 * s3, deep = 0.18 + 0.2 * s4, run = dot(view, t) / facing * deep;
    float gap = pitch - wide, x = fract(u / pitch + 0.5) * pitch - 0.5 * wide, near = 1.0 - smoothstep(0.1, 0.35, px.x / pitch);
    float side_ = clamp(abs(run) / gap, 0.0, 1.0), frontF = mix(wide / pitch, x < 0.0 || x > gap ? 1.0 : 0.0, near);
    float hit = mix(side_, x - run < 0.0 || x - run > gap ? 1.0 : 0.0, near);
    float line_ = seams(h, floorH, 0.05, px.y);
    vec2 lo = vec2(-0.5 * bayW, 0.55), hi = vec2(0.5 * bayW, floorH - 0.1);
    vec3 behind = cityPane(view, t, face, cell, seed, q, lo, hi, on, tone, detail, shine);
    float slab = 1.0 - boxCover(q, lo, hi, px);
    behind = mix(behind, paint * 0.3, slab); shine *= (1.0 - slab) * 0.75;
    float sunny = 0.4 + 0.25 * s1;
    albedo = mix(mix(behind, wall * sunny, hit), wall * (1.0 - 0.5 * line_), frontF);
    light = shine * (1.0 - hit) * (1.0 - frontF);
    gloss = mix(0.9, 0.4, max(hit, frontF)); specK = mix(0.05, 0.03, max(hit, frontF));
    n = face;
    return true;
  }

  vec2 lo, hi; float depth = 0.14, split_ = 0.0, frame = 0.05; bool paired = false;
  if (kind == ${CITY.curtain}) {
    lo = vec2(0.03 - 0.5 * bayW, s2 < 0.35 ? 0.1 : s2 < 0.7 ? 0.5 : 0.95); hi = vec2(0.5 * bayW - 0.03, floorH - 0.03); depth = 0.05; frame = 0.02;
    albedo = mix(wall, bars, max(seams(u, bayW, 0.07, px.x), seams(h, floorH, 0.06, px.y)));
  } else if (kind == ${CITY.ribbon}) {
    lo = vec2(-0.5 * bayW, 0.75 + 0.35 * s2); hi = vec2(0.5 * bayW, min(lo.y + 1.5 + 0.5 * s3, floorH - 0.45)); frame = 0.03; depth = 0.18;
  } else if (kind == ${CITY.bays}) {
    float pier = 0.18 + 0.28 * s2;
    lo = vec2(pier - 0.5 * bayW, s3 < 0.4 ? 0.12 : 0.55 + 0.35 * s3); hi = vec2(0.5 * bayW - pier, floorH - 0.42 - 0.2 * s4); depth = 0.12 + 0.2 * s4;
    split_ = (hi.x - lo.x) / max(1.0, floor((hi.x - lo.x) / (1.0 + 0.6 * s1) + 0.5));
  } else if (kind == ${CITY.solid}) {
    bool slit = hash12(vec2(bay, seed * 5.0)) < 0.45;
    lo = vec2(slit ? -0.28 : 0.0, 0.0); hi = vec2(slit ? 0.28 : 0.0, floorH); frame = 0.03; depth = 0.22;
  } else if (kind == ${CITY.punched}) {
    paired = bayW > 2.6; q.x = paired ? abs(q.x) - 0.23 * bayW : q.x;
    lo = vec2(-0.55, 0.8 + 0.1 * s2); hi = vec2(0.55, lo.y + 1.35 + 0.25 * s3);
  } else { // a plain side: a small window here and there, the same column all the way up
    bool any_ = (kinds & 1) == 0 && hash12(vec2(bay, seed * 3.0)) < 0.3;
    lo = vec2(any_ ? -0.4 : 0.0, 1.1); hi = vec2(any_ ? 0.4 : 0.0, 2.0); on *= 0.4;
  }
  if (hi.x - lo.x < 0.1 || hi.y - lo.y < 0.2) return true;
  float share = (paired ? 2.0 : 1.0) * (hi.x - lo.x) * (hi.y - lo.y) / (bayW * floorH);
  vec2 back = q - depth * vec2(kind == ${CITY.ribbon} ? 0.0 : dot(view, t), view.z) / facing;
  float opening = boxCover(q, lo, hi, px), through = boxCover(back, lo, hi, px), pane = mix(share, opening * through, detail);
  albedo = mix(albedo, back.y > hi.y ? wall * 0.28 : back.y < lo.y ? wall * 0.9 : wall * 0.5, opening * (1.0 - through) * detail);
  vec3 inside = cityPane(view, t, face, cell, seed, back, lo, hi, on, tone, detail, shine);
  float bar = kind == ${CITY.ribbon} ? seams(u, bayW, 0.05, px.x) : split_ > 0.0 ? seams(back.x - lo.x, split_, 0.05, px.x) : 0.0;
  bar = max(bar, 1.0 - boxCover(back, lo + vec2(kind == ${CITY.ribbon} ? -9.0 : frame, frame), hi - vec2(kind == ${CITY.ribbon} ? -9.0 : frame, frame), px)) * detail;
  if (kind == ${CITY.bays} && s4 > 0.5) bar = max(bar, stripe(abs(back.y - lo.y - 0.7), 0.025, px.y) * detail);
  albedo = mix(albedo, mix(inside, bars, bar), pane);
  float glass = pane * (1.0 - bar);
  light = shine * glass;
  gloss = mix(gloss, 0.93, glass); specK = mix(specK, 0.05, glass);
  n = normalize(mix(n, face, max(opening * detail, pane)));
  return true;
}
`;
