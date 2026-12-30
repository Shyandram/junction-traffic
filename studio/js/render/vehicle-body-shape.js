// Shape the existing body surface in unit-box coordinates. The recess planes come
// from the scene's native height bands. A short bevel closes each vertical edge.
import { splitPolygon as split, v3 } from "./math.js";

const STRIDE = 11;
const EPSILON = 1e-9;
// Keep a fraction of the original layer separation so coincident trim and body faces do not flicker.
const RETAINED_THICKNESS = 0.002;
const planeX = ([offset, lateral, vertical], vertex) => offset + lateral * vertex[1] + vertical * vertex[2];
const compressedX = (x, limit) => limit + Math.max(0, x - limit) * RETAINED_THICKNESS;

function recessCuts(profile, { length_m: length, width_m: width, height_m: height }, nose) {
  if (![length, width, height].every(value => Number.isFinite(value) && value > 0) ||
    !Array.isArray(profile?.height_bands) || profile.spatial_hull) return [];
  const cuts = [];
  let bottom = 0;
  for (const band of profile.height_bands) {
    const top = band?.upper_height_m;
    if (!Number.isFinite(top) || top <= bottom || top > height) return [];
    const shape = band.center_recess;
    if (shape) {
      const { inner_half_width_m: inner, mouth_half_width_m: mouth, depth_m: depth, lateral_offset_m: offset = 0 } = shape;
      const setback = band.nose_setback_m ?? 0;
      const inset = band.side_inset_m ?? 0;
      const rear = band.rear_setback_m ?? 0;
      const corner = band.corner_width_m;
      if (![inner, mouth, depth, offset, setback, inset, rear, corner].every(Number.isFinite) ||
        !(inner > 1e-6 && mouth > inner + 1e-6 && corner > 1e-6 && inset >= 0 &&
          mouth + Math.abs(offset) < width / 2 - inset - corner - 1e-6 &&
          setback >= 0 && rear >= 0 && depth > 1e-6 &&
          depth < Math.min(length / 2 - setback, (length - setback - rear) / 2))) return [];
      const fascia = 0.5 - setback / length;
      const floor = fascia - depth / length;
      const bevel = Math.min(0.025, (top - bottom) / 3) / height;
      const edgeLimits = deepest => {
        const slope = (nose - deepest) / bevel;
        return [[nose + slope * bottom / height, 0, -slope], [nose - slope * top / height, 0, slope]];
      };
      if (setback > 0) cuts.push([[fascia, 0, 0], ...edgeLimits(fascia)]);
      const slope = depth * width / ((mouth - inner) * length);
      const shoulder = fascia - slope * mouth / width;
      const shift = slope * offset / width;
      cuts.push([[floor, 0, 0], [shoulder - shift, slope, 0], [shoulder + shift, -slope, 0], ...edgeLimits(floor)]);
    }
    bottom = top;
  }
  return cuts;
}

function shapePolygon(polygon, cut, imprint) {
  // Retain all portions outside the cutter. The remaining region is projected
  // onto its nearest front plane, including intersections in large triangles.
  if (cut.some(plane => polygon.every(vertex => vertex[0] - planeX(plane, vertex) <= EPSILON))) return [polygon];
  const kept = [];
  let displaced = polygon;
  const faces = cut.map(plane => vertex => vertex[0] - planeX(plane, vertex));
  if (imprint) {
    const [right, left] = imprint.clip ?? [imprint.lateral[0], imprint.lateral[3]];
    faces.unshift(vertex => vertex[1] - right, vertex => left - vertex[1]);
  }
  for (const distance of faces) {
    const { inside, outside } = split(displaced, distance);
    if (outside.length >= 3) kept.push(outside);
    if (inside.length < 3) return [polygon];
    displaced = inside;
  }
  const origin = displaced[0];
  let area = 0;
  for (let i = 1; i + 1 < displaced.length; i++) {
    const a = displaced[i], b = displaced[i + 1];
    area += (a[1] - origin[1]) * (b[2] - origin[2]) - (a[2] - origin[2]) * (b[1] - origin[1]);
  }
  if (Math.abs(area) <= EPSILON) return kept;
  for (const plane of cut) {
    let surface = displaced;
    for (const other of cut) {
      if (other === plane) continue;
      surface = split(surface, vertex => planeX(plane, vertex) - planeX(other, vertex)).inside;
      if (surface.length < 3) break;
    }
    if (surface.length < 3) continue;
    if (imprint && surface[0][10] === 1) {
      kept.push(...formedSkin(surface, plane, Math.sign(area), imprint));
    } else {
      const normal = v3.normalize([1, -plane[1], -plane[2]]).map(value => value * Math.sign(area));
      kept.push(surface.map(vertex => [compressedX(vertex[0], planeX(plane, vertex)),
        vertex[1], vertex[2], ...normal, ...vertex.slice(6)]));
    }
  }
  return kept;
}

export function shapeFrontRecess(template, glow, profile, dimensions) {
  let nose = 0.5;
  for (const data of [template, glow ?? []]) {
    for (let i = 0; i < data.length; i += STRIDE) nose = Math.max(nose, data[i]);
  }
  return shapeFrontCuts(template, glow, recessCuts(profile, dimensions, nose));
}

function loftCuts(bands, height, span, setback) {
  if (!bands.some(band => band[setback] !== undefined && band[setback] !== 0)) return [];
  if (!(Number.isFinite(span) && span > 0)) return null;
  const limit = band => 0.5 - (band[setback] ?? 0) / span;
  const rings = [[0, limit(bands[0])]];
  for (const band of bands) {
    const z = band.upper_height_m / height, x = limit(band);
    if (!(z > rings.at(-1)[0] && z <= 1 && x > 0 && x <= 0.5)) return null;
    rings.push([z, x]);
  }
  if (rings.at(-1)[0] < 1) rings.push([1, rings.at(-1)[1]]);
  const slope = ([az, ax], [bz, bx]) => (bx - ax) / (bz - az);
  const outer = [];
  for (const ring of rings) {
    while (outer.length >= 2 && slope(outer.at(-2), outer.at(-1)) < slope(outer.at(-1), ring)) outer.pop();
    outer.push(ring);
  }
  return outer.slice(1).flatMap((ring, i) => {
    const start = outer[i];
    if (start[1] === 0.5 && ring[1] === 0.5) return [];
    const rate = slope(start, ring);
    return [[[start[1] - start[0] * rate, 0, rate]]];
  });
}

function rotateSections(data, turn, normals) {
  if (!data) return data;
  const rotated = data.slice();
  const pairs = normals ? [0, 3] : [0];
  for (let i = 0; i < rotated.length; i += STRIDE) {
    for (const offset of pairs) {
      const j = i + offset, x = data[j], y = data[j + 1];
      if (turn === 2) {
        rotated[j] = -x;
        rotated[j + 1] = -y;
      } else {
        rotated[j] = turn === 1 ? y : -y;
        rotated[j + 1] = turn === 1 ? -x : x;
      }
    }
  }
  return rotated;
}

function shapeRotatedCuts(template, glow, turn, cuts, imprint) {
  const current = shapeFrontCuts(rotateSections(template, turn, true), rotateSections(glow, turn, false), cuts, imprint);
  return { mesh: rotateSections(current.mesh, 4 - turn, true), glow: rotateSections(current.glow, 4 - turn, false) };
}

export function shapeFrontLoft(template, glow, profile, { length_m: length, width_m: width, height_m: height }) {
  const bands = profile?.height_bands;
  if (!profile?.spatial_hull || !(Number.isFinite(height) && height > 0) || !Array.isArray(bands) ||
    !bands.length || bands.some(band => !band)) return null;
  const front = loftCuts(bands, height, length, "nose_setback_m");
  const rear = loftCuts(bands, height, length, "rear_setback_m");
  const side = loftCuts(bands, height, width, "side_inset_m");
  if (!front || !rear || !side) return null;
  let shaped = shapeFrontCuts(template, glow, front);
  for (const [turn, cuts] of [[1, side], [2, rear], [3, side]]) {
    if (!cuts.length) continue;
    shaped = shapeRotatedCuts(shaped?.mesh ?? template, shaped?.glow ?? glow, turn, cuts);
  }
  return shaped;
}

function shapeFrontCuts(template, glow, cuts, imprint) {
  if (!cuts.length) return null;
  const triangles = [];
  for (let i = 0; i < template.length; i += STRIDE * 3) {
    if (template[i + 10] >= 9 && template[i + 10] <= 12) {
      triangles.push(...template.subarray(i, i + STRIDE * 3));
      continue;
    }
    const triangle = [0, 1, 2].map(j => Array.from(template.subarray(i + j * STRIDE, i + (j + 1) * STRIDE)));
    let surfaces = [triangle];
    for (const cut of cuts) surfaces = surfaces.flatMap(polygon => shapePolygon(polygon, cut, imprint));
    for (const polygon of surfaces) {
      const a = polygon[0];
      for (let j = 1; j + 1 < polygon.length; j++) {
        const b = polygon[j], c = polygon[j + 1];
        if (v3.length(v3.cross(v3.sub(b.slice(0, 3), a.slice(0, 3)), v3.sub(c.slice(0, 3), a.slice(0, 3)))) > EPSILON) {
          triangles.push(...a, ...b, ...c);
        }
      }
    }
  }
  const movedGlow = glow?.slice();
  const lateral = imprint && (imprint.clip ?? [imprint.lateral[0], imprint.lateral[3]]);
  for (let i = 0; i < (movedGlow?.length ?? 0); i += STRIDE) {
    const vertex = movedGlow.subarray(i, i + 3);
    if (lateral && (vertex[1] < lateral[0] || vertex[1] > lateral[1])) continue;
    for (const cut of cuts) {
      const limit = Math.max(...cut.map(plane => planeX(plane, vertex)));
      if (vertex[0] > limit) vertex[0] = compressedX(vertex[0], limit);
    }
  }
  return { mesh: new Float32Array(triangles), glow: movedGlow };
}

function spatialCrushCut(depth, [start, right, left, end]) {
  // In a lateral slice, the native hull keeps the original surface until it
  // crosses the plateau or one of the widening ramps of the crush plane.
  const cut = [[0.5 - depth, 0, 0]];
  if (right > start) {
    const slope = depth / (right - start);
    cut.push([0.5 + slope * start, -slope, 0]);
  }
  if (end > left) {
    const slope = depth / (end - left);
    cut.push([0.5 - slope * end, slope, 0]);
  }
  return [cut];
}

const creaseHeight = [0.31, 0.39, 0.42, 0.57];

function formedSkin(surface, plane, orientation, { depth, lateral: [start, , , end] }) {
  // Keep the bumper at the physical plane. Above it the pressed skin can fold
  // inward, with the fold fading to zero at the edge of the cut.
  const shoulder = Math.min(0.11, (end - start) * 0.20);
  const span = [start, start + shoulder, end - shoulder, end];
  let panels = subdivisions(span).reduce((rows, y) => splitBodySurfaces(rows, 1, y), [surface]);
  panels = subdivisions(creaseHeight).reduce((rows, z) => splitBodySurfaces(rows, 2, z), panels);
  const amplitude = Math.min(0.012, depth * 0.14);
  return panels.map(panel => panel.map(vertex => {
    const [x, y, z] = vertex;
    const limit = planeX(plane, vertex);
    const intrusion = Math.max(0, x - limit);
    const weight = intrusion / (intrusion + 0.022);
    const [wy, sy] = panelWeight(y, span), [wz, sz] = panelWeight(z, creaseHeight);
    const position = limit - amplitude * weight * wy * wz;
    const normal = v3.normalize([1, -plane[1] + amplitude * weight * sy * wz,
      -plane[2] + amplitude * weight * wy * sz]);
    return [position, y, z, ...normal.map(value => value * orientation), ...vertex.slice(6)];
  }));
}

function bevelHeightCut(cut, imprint, depth) {
  if (!imprint.heightCut || !(imprint.bevel > 0)) return [cut];
  const [low, high] = imprint.heightCut;
  const slope = depth / imprint.bevel;
  return (imprint.skinPlanes ?? [[0.5, 0, 0]]).map(([offset, y, z]) => {
    const limit = cut.map(([x, across, up]) => [x + offset - 0.5, across + y, up + z]);
    if (low > EPSILON) limit.push([offset + slope * low, y, z - slope]);
    if (high < 1 - EPSILON) limit.push([offset - slope * high, y, z + slope]);
    return limit;
  });
}

function visibleEndPlanes(mesh, [low, high], direction) {
  const stations = new Map();
  const add = (z, x) => stations.set(z, Math.max(stations.get(z) ?? -Infinity, direction * x));
  for (let i = 0; i < mesh.length; i += STRIDE * 3) {
    if (isWheel(mesh[i + 10])) continue;
    for (let j = 0; j < 3; j++) {
      const a = i + j * STRIDE, b = i + ((j + 1) % 3) * STRIDE;
      const z = mesh[a + 2], next = mesh[b + 2];
      if (z >= low && z <= high) add(z, mesh[a]);
      for (const edge of [low, high]) {
        if (Math.min(z, next) < edge && edge < Math.max(z, next)) add(edge, mesh[a] + (mesh[b] - mesh[a]) * (edge - z) / (next - z));
      }
    }
  }
  const tangent = ([z, x], [nextZ, nextX]) => (nextX - x) / (nextZ - z);
  const outline = [];
  for (const station of [...stations].sort(([a], [b]) => a - b)) {
    while (outline.length >= 2 && tangent(outline.at(-2), outline.at(-1)) < tangent(outline.at(-1), station)) outline.pop();
    outline.push(station);
  }
  const cuts = outline.slice(1).map((end, i) => {
    const rate = tangent(outline[i], end);
    return [end[1] - end[0] * rate, 0, rate];
  });
  return cuts.length ? cuts : undefined;
}

function shapeOneEnd(template, glow, imprint) {
  if (!imprint.profile) {
    const [cut] = spatialCrushCut(imprint.depth, imprint.lateral);
    return shapeFrontCuts(template, glow, bevelHeightCut(cut, imprint, imprint.depth), imprint);
  }
  let shaped = { mesh: template, glow };
  const profile = imprint.profile;
  for (let start = 0; start + 1 < profile.length;) {
    if (profile[start][1] === 0 && profile[start + 1][1] === 0) {
      start++;
      continue;
    }
    let end = start + 1;
    while (end + 1 < profile.length && profile[end][1] > 0) end++;
    const lateral = [profile[start][0], profile[start][0], profile[end][0], profile[end][0]];
    const depth = Math.max(...profile.slice(start, end + 1).map(knot => knot[1]));
    for (let i = start + 1; i <= end; i++) {
      const [right, a] = profile[i - 1], [left, b] = profile[i];
      const slope = (b - a) / (left - right);
      const plane = [0.5 - a + slope * right, -slope, 0];
      shaped = shapeFrontCuts(shaped.mesh, shaped.glow, bevelHeightCut([plane], imprint, depth),
        { depth, lateral, clip: [right, left] });
    }
    start = end;
  }
  return shaped;
}

function shapeCrushPlanes(template, glow, local) {
  let shaped = local?.front ? shapeOneEnd(template, glow, local.front) : { mesh: template, glow };
  if (local?.rear) {
    const { depth, lateral, profile } = local.rear;
    const reflected = profile ? { ...local.rear, profile: profile.map(([y, value]) => [-y, value]).reverse() } :
      { ...local.rear, depth, lateral: lateral.map(value => -value).reverse() };
    const current = shapeOneEnd(rotateSections(shaped.mesh, 2, true), rotateSections(shaped.glow, 2, false), reflected);
    shaped = { mesh: rotateSections(current.mesh, 2, true), glow: rotateSections(current.glow, 2, false) };
  }
  return shaped;
}

function endCompression(stock, limit, axle, featureDepth, wheelEdge) {
  if (!(stock > limit && limit > 0)) return null;
  const clearance = Math.min(0.015, limit * 0.15);
  const featureLimit = Number.isFinite(wheelEdge) ? Math.max(0.001, limit - wheelEdge - clearance) : Infinity;
  const retained = Math.min(featureDepth, limit * 0.6, featureLimit);
  const outer = stock - retained;
  const inner = Math.max(0, Math.min(wheelEdge ?? axle, limit - retained - clearance));
  return { outer, inner, retained, shift: stock - limit, slope: (limit - retained - inner) / (outer - inner) };
}

const isWheel = part => part >= 9 && part <= 12;

function frontFeatureDepth(profile, length) {
  const meters = value => Number.isFinite(value) ? value : 0;
  let span = meters(profile?.corner_setback_m);
  for (const band of Array.isArray(profile?.height_bands) ? profile.height_bands : []) {
    span = Math.max(span, meters(band?.nose_setback_m) +
      Math.max(meters(band?.corner_setback_m), meters(band?.center_recess?.depth_m)));
  }
  return Math.max(0.065, span / length);
}

const fascia = [0.12, 0.29, 0.43, 0.63];

function foldProfile(end, span, shortening) {
  if (!end || !span) return null;
  // Curve the translated outer panel, keeping the underlying compression transition monotonic.
  const depth = Math.min(0.18 * shortening, 0.3 * end.retained, 0.018);
  const [low, high] = span;
  const shoulder = Math.min((high - low) * 0.3, 0.12);
  return { depth, lateral: [low, low + shoulder, high - shoulder, high] };
}

function panelWeight(value, [low, first, last, high]) {
  if (value <= low || value >= high) return [0, 0];
  if (value >= first && value <= last) return [1, 0];
  const ramp = value < first ? 1 / (first - low) : -1 / (high - last);
  const u = (value - (value < first ? low : high)) * ramp;
  return [u * u * (3 - 2 * u), 6 * u * (1 - u) * ramp];
}

function lateralCrushWeight(y, [start, right, left, finish]) {
  if (y < right && start < right) return [Math.max(0, (y - start) / (right - start)), y >= start ? 1 / (right - start) : 0];
  if (y > left && finish > left) return [Math.max(0, (finish - y) / (finish - left)), y <= finish ? -1 / (finish - left) : 0];
  return [1, 0];
}

function transformBodyVertex(vertex, end, stretch, fold, local) {
  const [x, y, z, nx, ny, nz] = vertex;
  const direction = Math.sign(x);
  const distance = Math.abs(x);
  if (!end || distance < end.inner) return [...vertex.slice(0, 3), ...v3.normalize([nx, ny, nz]), ...vertex.slice(6)];
  const fraction = Math.min(1, (distance - end.inner) / (end.outer - end.inner));
  const [weight, slope] = local ? lateralCrushWeight(y, local.lateral) : [1, 0];
  let position = distance - weight * end.shift * fraction;
  let dx = 1 + weight * (stretch - 1), dy = -direction * slope * end.shift * fraction, dz = 0;
  if (fold && distance >= end.outer) {
    const [lateral, lateralSlope] = panelWeight(y, fold.lateral);
    const [vertical, verticalSlope] = panelWeight(z, fascia);
    const depth = fold.depth * lateral * vertical;
    const local = Math.min(1, (distance - end.outer) / end.retained);
    position -= depth * local;
    if (stretch === 1 && local < 1) dx -= depth / end.retained;
    dy = -direction * local * fold.depth * vertical * lateralSlope;
    dz = -direction * local * fold.depth * lateral * verticalSlope;
  }
  const normalX = nx / dx;
  return [direction * position, y, z, ...v3.normalize([normalX, ny - normalX * dy, nz - normalX * dz]), ...vertex.slice(6)];
}

function splitBodySurfaces(surfaces, axis, cut) {
  return surfaces.flatMap(polygon => {
    if (!polygon.some(vertex => vertex[axis] > cut) || !polygon.some(vertex => vertex[axis] < cut)) return [polygon];
    const { inside, outside } = split(polygon, vertex => vertex[axis] - cut);
    return [outside, inside];
  });
}

function subdivisions([low, first, last, high]) {
  return [low, (low + first) / 2, first, last, (last + high) / 2, high];
}

export function shapePermanentBody(template, glow, profile, length, bounds, spans, local, layers, wells) {
  const absolute = !profile || profile.spatial_hull;
  const crushPlanes = {
    front: absolute || local?.front?.profile ? local?.front : null,
    rear: absolute || local?.rear?.profile ? local?.rear : null,
  };
  local = { front: crushPlanes.front ? null : local?.front, rear: crushPlanes.rear ? null : local?.rear };
  let frontEnd = -Infinity, rearEnd = -Infinity;
  let frontWheelMin = Infinity, frontWheelMax = -Infinity;
  let rearWheelMin = Infinity, rearWheelMax = -Infinity;
  for (let i = 0; i < template.length; i += STRIDE) {
    const x = template[i], part = template[i + 10];
    if (isWheel(part)) {
      if (part <= 10) {
        frontWheelMin = Math.min(frontWheelMin, x);
        frontWheelMax = Math.max(frontWheelMax, x);
      } else {
        rearWheelMin = Math.min(rearWheelMin, -x);
        rearWheelMax = Math.max(rearWheelMax, -x);
      }
    } else {
      frontEnd = Math.max(frontEnd, x);
      rearEnd = Math.max(rearEnd, -x);
    }
  }
  const frontLimit = local?.front ? frontEnd - local.front.depth : bounds.front / length;
  const rearLimit = local?.rear ? rearEnd - local.rear.depth : -bounds.rear / length;
  const wheelEdge = direction => wells?.length ? Math.max(...wells.map(wheel => direction * wheel.x + wheel.radiusX + 0.015)) : undefined;
  const front = (local?.front || bounds.front < length / 2) && endCompression(frontEnd, frontLimit,
    Number.isFinite(frontWheelMin) ? (frontWheelMin + frontWheelMax) / 2 : 0.28,
    frontFeatureDepth(profile, length) + Math.max(0, frontEnd - 0.5), wheelEdge(1));
  const rear = (local?.rear || bounds.rear > -length / 2) && endCompression(rearEnd, rearLimit,
    Number.isFinite(rearWheelMin) ? (rearWheelMin + rearWheelMax) / 2 : 0.28, 0.065 + Math.max(0, rearEnd - 0.5), wheelEdge(-1));
  const seams = [];
  if (rear) seams.push(-rear.outer, -rear.inner);
  if (front) seams.push(front.inner, front.outer);
  const shapeLoss = (mesh, glows) => {
    let shaped = shapeCrushPlanes(mesh, glows, crushPlanes);
    for (const { front, rear } of layers ?? []) {
      shaped = shapeCrushPlanes(shaped.mesh, shaped.glow, {
        front: front && { ...front, skinPlanes: visibleEndPlanes(template, front.heightCut, 1) },
        rear: rear && { ...rear, skinPlanes: visibleEndPlanes(template, rear.heightCut, -1) },
      });
    }
    return shaped;
  };
  if (!seams.length) return shapeLoss(template, glow);

  const frontFold = local?.front ? null : foldProfile(front, spans?.front, 0.5 - bounds.front / length);
  const rearFold = local?.rear ? null : foldProfile(rear, spans?.rear, 0.5 + bounds.rear / length);
  const heightCuts = subdivisions(fascia);
  const mesh = [];
  for (let i = 0; i < template.length; i += STRIDE * 3) {
    if (isWheel(template[i + 10])) {
      mesh.push(...template.subarray(i, i + STRIDE * 3));
      continue;
    }
    const triangle = [0, 1, 2].map(j => Array.from(template.subarray(i + j * STRIDE, i + (j + 1) * STRIDE)));
    const surfaces = seams.reduce((polygons, seam) => splitBodySurfaces(polygons, 0, seam), [triangle]);
    for (const surface of surfaces) {
      const middle = surface.reduce((sum, vertex) => sum + vertex[0], 0) / surface.length;
      const end = middle < 0 ? rear : front, distance = Math.abs(middle);
      const stretch = end && distance > end.inner && distance < end.outer ? end.slope : 1;
      const fold = distance >= (end?.outer ?? Infinity) ? (middle < 0 ? rearFold : frontFold) : null;
      const localFace = distance >= (end?.inner ?? Infinity) ? (middle < 0 ? local?.rear : local?.front) : null;
      let panels = [surface];
      if (localFace) panels = localFace.lateral.reduce((polygons, cut) => splitBodySurfaces(polygons, 1, cut), panels);
      if (fold) {
        panels = subdivisions(fold.lateral).reduce((polygons, cut) => splitBodySurfaces(polygons, 1, cut), panels);
        panels = heightCuts.reduce((polygons, cut) => splitBodySurfaces(polygons, 2, cut), panels);
      }
      for (const panel of panels) {
        const mapped = panel.map(vertex => transformBodyVertex(vertex, end, stretch, fold, localFace));
        for (let j = 1; j + 1 < mapped.length; j++) mesh.push(...mapped[0], ...mapped[j], ...mapped[j + 1]);
      }
    }
  }
  const movedGlow = glow?.slice();
  for (let i = 0; i < (movedGlow?.length ?? 0); i += STRIDE) {
    const frontLight = movedGlow[i] >= 0;
    const vertex = movedGlow.subarray(i, i + STRIDE);
    movedGlow[i] = transformBodyVertex(vertex, frontLight ? front : rear, 1,
      frontLight ? frontFold : rearFold, frontLight ? local?.front : local?.rear)[0];
  }
  return shapeLoss(new Float32Array(mesh), movedGlow);
}
