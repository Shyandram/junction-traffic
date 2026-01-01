import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";

const isTick = value => Number.isSafeInteger(value) && value >= 0;
const isNonnegative = value => Number.isFinite(value) && value >= 0;
const isGripScale = value => Number.isFinite(value) && value > 0 && value <= 1;
const visibilityDepth = Math.log(20);
const driverEyeHeightM = 1.2;
const footprintTolerance = 1e-10;
const ambientFields = {
  condition: isId, surface: isId, rain_mm_h: isNonnegative, snow_mm_h: isNonnegative,
  wind_mps: isNonnegative, wind_from_rad: Number.isFinite, temperature_c: Number.isFinite,
  cloud_cover: value => isNonnegative(value) && value <= 1,
  time_of_day_h: value => isNonnegative(value) && value < 24,
  water_film_mm: isNonnegative, snow_mm: isNonnegative, grip_scale: isGripScale,
  visibility_m: value => Number.isFinite(value) && value > 0 && Number.isFinite(visibilityDepth / value),
};

export function contains(volume, point) {
  return point.every((value, axis) => volume.min_m[axis] <= value && value < volume.max_m[axis]);
}

export function clippedSegmentInterval(volume, from, displacement) {
  let start = 0;
  let end = 1;
  for (let axis = 0; axis < 3; axis++) {
    const origin = from[axis];
    const delta = displacement[axis];
    const minimum = volume.min_m[axis];
    const maximum = volume.max_m[axis];
    if (delta === 0) {
      if (origin < minimum || origin >= maximum) return undefined;
      continue;
    }
    const minimumTime = (minimum - origin) / delta;
    const maximumTime = (maximum - origin) / delta;
    start = Math.max(start, Math.min(minimumTime, maximumTime));
    end = Math.min(end, Math.max(minimumTime, maximumTime));
    if (start >= end) return undefined;
  }
  return [start, end];
}

function triangleGeometry(id, floor, height) {
  requireValid(Array.isArray(floor) && floor.length === 3 && floor.every(point => isVector(point)) &&
    Number.isFinite(height) && height > 0, `Weather volume ${id} needs a floor triangle and positive height_m`);
  const [[x, y, z], b, c] = floor;
  const [bx, by, bz] = [b[0] - x, b[1] - y, b[2] - z];
  const [cx, cy, cz] = [c[0] - x, c[1] - y, c[2] - z];
  const determinant = bx * cy - by * cx;
  requireValid(Number.isFinite(determinant) && Math.abs(determinant) > 1e-10,
    `Weather volume ${id} needs a nondegenerate floor triangle`);
  const minimum = [0, 1, 2].map(axis => Math.min(...floor.map(point => point[axis])));
  const maximum = [0, 1, 2].map(axis => Math.max(...floor.map(point => point[axis])));
  maximum[2] += height;
  requireValid(maximum.every(Number.isFinite), `Weather volume ${id} needs finite ENU bounds`);
  function coordinates(dx, dy, dz) {
    const u = (cy * dx - cx * dy) / determinant;
    const v = (bx * dy - by * dx) / determinant;
    return [u, v, dz - bz * u - cz * v];
  }
  function includes(point) {
    if (point.some((value, axis) => value < minimum[axis] || value > maximum[axis])) return false;
    const [u, v, above] = coordinates(point[0] - x, point[1] - y, point[2] - z);
    return u >= -footprintTolerance && v >= -footprintTolerance && u + v <= 1 + footprintTolerance && above >= 0 && above < height;
  }
  function interval(from, displacement) {
    if (from.some((value, axis) => {
      const end = value + displacement[axis];
      return Math.max(value, end) < minimum[axis] || Math.min(value, end) > maximum[axis];
    })) return undefined;
    const [u, v, above] = coordinates(from[0] - x, from[1] - y, from[2] - z);
    const [du, dv, dz] = coordinates(...displacement);
    const values = [u, v, 1 - u - v, above, height - above];
    const changes = [du, dv, -du - dv, dz, -dz];
    let start = 0;
    let end = 1;
    for (let i = 0; i < values.length; i++) {
      const delta = changes[i], origin = values[i];
      if (i < 3 && Math.abs(delta) <= footprintTolerance && Math.abs(origin) <= footprintTolerance) continue;
      if (delta > 0) start = Math.max(start, -origin / delta);
      else if (delta < 0) end = Math.min(end, -origin / delta);
      else if (origin < 0 || (i === 4 && origin === 0)) return undefined;
      if (start >= end) return undefined;
    }
    return [start, end];
  }
  return { min_m: minimum, max_m: maximum, includes, interval };
}

function exposedFraction(sheltered) {
  if (!sheltered) return 1;
  sheltered.sort(([a], [b]) => a - b);
  let covered = 0;
  let through = 0;
  for (const [start, end] of sheltered) {
    if (end <= through) continue;
    covered += end - Math.max(start, through);
    through = end;
  }
  return Math.max(0, 1 - covered);
}

function ambientState(state) {
  requireValid(isRecord(state) && Object.keys(state).length > 0, "Expected an ambient weather state");
  for (const [key, value] of Object.entries(state)) {
    requireValid(Object.hasOwn(ambientFields, key) && ambientFields[key](value), `Invalid ambient weather ${key}`);
  }
  return { state: { ...state }, extinction: state.visibility_m === undefined ? 0 : visibilityDepth / state.visibility_m };
}

function ambientPeriods(input) {
  if (input === undefined) return [];
  if (!Array.isArray(input)) return [{ ...ambientState(input), tick: 0, until_tick: Infinity }];
  requireValid(input.length > 0, "Expected at least one ambient weather period");
  let previousEnd = 0;
  return Array.from(input, period => {
    requireValid(isRecord(period), "Expected an ambient weather period");
    const { tick, until_tick, ...state } = period;
    requireValid(isTick(tick) && isTick(until_tick) && previousEnd <= tick && tick < until_tick,
      "Ambient weather periods must be ordered and nonoverlapping");
    previousEnd = until_tick;
    return { ...ambientState(state), tick, until_tick };
  });
}

function compileSurfaceDrying(settings, periods) {
  if (settings === undefined) return undefined;
  requireValid(isRecord(settings), "Expected a surface_drying configuration");
  const { tick, until_tick, initial_water_film_mm: initial, drainage_time_ticks: drainage,
    evaporation_mm_per_tick: evaporation = 0, wet_grip_scale: wetGrip, ...extra } = settings;
  requireValid(Object.keys(extra).length === 0 && isTick(tick) &&
    (until_tick === undefined || (isTick(until_tick) && tick < until_tick)) &&
    isNonnegative(initial) && Number.isFinite(drainage) && drainage > 0 && isNonnegative(evaporation) && isGripScale(wetGrip),
    "Invalid surface_drying window, film, drainage, evaporation or grip");
  const until = until_tick ?? Infinity;
  requireValid(!periods.some(period => period.tick < until && period.until_tick > tick &&
    (period.state.rain_mm_h > 0 || period.state.snow_mm_h > 0)), "surface_drying overlaps ambient precipitation");

  return now => {
    if (now < tick || now >= until) return undefined;
    const elapsed = -(now - tick) / drainage;
    // Integrate runoff and constant evaporation analytically from the declared wet state.
    const drainedTime = -drainage * Math.expm1(elapsed);
    const water_film_mm = Math.max(0, initial * Math.exp(elapsed) - evaporation * drainedTime);
    const wetFraction = initial > 0 ? water_film_mm / initial : 0;
    return { water_film_mm, grip_scale: wetGrip * wetFraction + (1 - wetFraction) };
  };
}

function normalizeVolume(row) {
  const { id, min_m, max_m, tick, until_tick, optical_extinction_per_m = 0, grip_scale = 1, rain_mm_h = 0,
    shelter_from_ambient = false, floor_triangle_m, height_m } = row;
  const geometry = floor_triangle_m === undefined ? undefined : triangleGeometry(id, floor_triangle_m, height_m);
  requireValid(geometry || height_m === undefined && isVector(min_m) && isVector(max_m) && min_m.every((value, axis) => value < max_m[axis]),
    `Weather volume ${id} needs ENU bounds with positive extent`);
  requireValid(isTick(tick) && isTick(until_tick) && tick < until_tick,
    `Weather volume ${id} needs 0 <= tick < until_tick with safe integer ticks`);
  requireValid(isNonnegative(optical_extinction_per_m), `Invalid optical_extinction_per_m for weather volume ${id}`);
  requireValid(isGripScale(grip_scale), `Invalid grip_scale for weather volume ${id}`);
  requireValid(isNonnegative(rain_mm_h), `Invalid rain_mm_h for weather volume ${id}`);
  requireValid(typeof shelter_from_ambient === "boolean", `Invalid shelter_from_ambient for weather volume ${id}`);
  const snapshot = { id, min_m: [...(geometry?.min_m ?? min_m)], max_m: [...(geometry?.max_m ?? max_m)],
    tick, until_tick, optical_extinction_per_m, grip_scale, rain_mm_h, ...(shelter_from_ambient && { shelter_from_ambient }),
    ...(geometry && { floor_triangle_m: floor_triangle_m.map(point => [...point]), height_m }) };
  return { ...snapshot, geometry };
}

function weatherSegmentInterval(volume, from, displacement) {
  return volume.geometry ? volume.geometry.interval(from, displacement) : clippedSegmentInterval(volume, from, displacement);
}

// Each ENU axis and tick interval includes its lower bound and excludes its upper bound.
// Overlap adds optical extinction, selects the smallest grip and selects the largest rainfall rate.
export function compileWeather(config = { volumes: [] }) {
  requireValid(isRecord(config), "Expected weather configuration");
  const { ambient: background, surface_drying: drying,
    volumes: rows = background === undefined && drying === undefined ? undefined : [] } = config;
  indexIds(rows, "weather volume");
  const volumes = rows.map(normalizeVolume);
  const periods = ambientPeriods(background);
  const dryingAt = compileSurfaceDrying(drying, periods);
  let previousTick;
  let activeVolumes = [];
  let precipitationVolumes;
  let ambient;
  let surface;

  function updateAt(tick) {
    requireValid(isTick(tick), "Weather tick must be a nonnegative safe integer");
    if (tick !== previousTick) {
      activeVolumes = volumes.filter(volume => volume.tick <= tick && tick < volume.until_tick);
      precipitationVolumes = undefined;
      ambient = periods.find(period => period.tick <= tick && tick < period.until_tick);
      surface = dryingAt?.(tick);
      previousTick = tick;
    }
  }

  function at(tick) {
    updateAt(tick);
    const state = (ambient || surface) && { ...ambient?.state };
    if (surface) {
      state.water_film_mm = surface.water_film_mm;
      state.grip_scale = Math.min(state.grip_scale ?? 1, surface.grip_scale);
    }
    return { volumes: activeVolumes.map(({ geometry, floor_triangle_m, ...volume }) =>
      ({ ...volume, min_m: [...volume.min_m], max_m: [...volume.max_m],
        ...(geometry && { floor_triangle_m: floor_triangle_m.map(point => [...point]) }) })),
      ...(state && { ambient: state }) };
  }

  function conditionsAt(point, tick) {
    requireValid(isVector(point), "Weather point must have three finite ENU coordinates");
    updateAt(tick);
    let extinction = 0;
    let grip = 1;
    let rain = 0;
    let sheltered = false;
    for (const volume of activeVolumes) {
      if (!(volume.geometry ? volume.geometry.includes(point) : contains(volume, point))) continue;
      extinction += volume.optical_extinction_per_m;
      grip = Math.min(grip, volume.grip_scale);
      rain = Math.max(rain, volume.rain_mm_h);
      sheltered ||= volume.shelter_from_ambient === true;
    }
    if (ambient && !sheltered) {
      extinction += ambient.extinction;
      grip = Math.min(grip, ambient.state.grip_scale ?? 1);
      rain = Math.max(rain, ambient.state.rain_mm_h ?? 0);
    }
    if (surface && !sheltered) grip = Math.min(grip, surface.grip_scale);
    return { optical_extinction_per_m: extinction, grip_scale: grip, rain_mm_h: rain,
      ...(surface && { water_film_mm: sheltered ? 0 : surface.water_film_mm }) };
  }

  function driverConditionsAt(point, tick) {
    const { grip_scale } = conditionsAt(point, tick);
    // Visibility-dependent driving is enabled by an explicit ambient optical range.
    if (!(ambient?.extinction > 0)) return { grip_scale, sight_distance_m: Infinity };
    const [x, y, z] = point;
    const { optical_extinction_per_m: extinction } = conditionsAt([x, y, z + driverEyeHeightM], tick);
    return { grip_scale, sight_distance_m: extinction > 0 ? visibilityDepth / extinction : Infinity };
  }

  function opticalTransmission(from, to, tick) {
    requireValid(isVector(from) && isVector(to), "Weather ray endpoints must have three finite ENU coordinates");
    updateAt(tick);
    const extinction = ambient?.extinction ?? 0;
    if (activeVolumes.length === 0 && extinction === 0) return 1;
    const displacement = to.map((value, axis) => value - from[axis]);
    const length = Math.hypot(...displacement);
    requireValid(Number.isFinite(length), "Weather ray endpoint distance must be finite");
    if (length === 0) return 1;
    // Beer–Lambert optical depth is the integral of local extinction along the segment.
    let depth = 0;
    let sheltered;
    for (const volume of activeVolumes) {
      const blocksAmbient = extinction > 0 && volume.shelter_from_ambient;
      if (!blocksAmbient && volume.optical_extinction_per_m === 0) continue;
      const interval = weatherSegmentInterval(volume, from, displacement);
      if (!interval) continue;
      if (blocksAmbient) (sheltered ??= []).push(interval);
      const [start, end] = interval;
      depth += (end - start) * length * volume.optical_extinction_per_m;
    }
    depth += exposedFraction(sheltered) * length * extinction;
    return Math.exp(-depth);
  }

  function rainExposure(from, to, tick) {
    requireValid(isVector(from) && isVector(to), "Rain ray endpoints must have three finite ENU coordinates");
    updateAt(tick);
    const displacement = to.map((value, axis) => value - from[axis]);
    const length = Math.hypot(...displacement);
    requireValid(Number.isFinite(length), "Rain ray endpoint distance must be finite");
    if (length === 0) return [];
    const background = ambient?.state.rain_mm_h ?? 0;
    precipitationVolumes ??= activeVolumes.filter(volume => volume.rain_mm_h > 0 || background > 0 && volume.shelter_from_ambient);
    const edges = [];
    for (const volume of precipitationVolumes) {
      const interval = weatherSegmentInterval(volume, from, displacement);
      if (!interval) continue;
      const [start, end] = interval;
      const { rain_mm_h: rate, shelter_from_ambient: shelter } = volume;
      edges.push({ fraction: start, rate, shelter, delta: 1 }, { fraction: end, rate, shelter, delta: -1 });
    }
    if (!edges.length) return background > 0 ? [{ rain_mm_h: background, distance_m: length }] : [];
    edges.sort((a, b) => a.fraction - b.fraction);
    const activeRates = new Map();
    const exposure = new Map();
    let localMaximum = 0;
    let shelters = 0;
    let previous = 0;
    function record(fraction) {
      const rate = Math.max(localMaximum, shelters === 0 ? background : 0);
      if (fraction > previous && rate > 0) exposure.set(rate, (exposure.get(rate) ?? 0) + (fraction - previous));
      previous = fraction;
    }
    for (const { fraction, rate, shelter, delta } of edges) {
      record(fraction);
      if (shelter) shelters += delta;
      if (rate === 0) continue;
      const count = (activeRates.get(rate) ?? 0) + delta;
      if (count > 0) {
        activeRates.set(rate, count);
        localMaximum = Math.max(localMaximum, rate);
      } else {
        activeRates.delete(rate);
        if (rate === localMaximum) {
          localMaximum = 0;
          for (const present of activeRates.keys()) localMaximum = Math.max(localMaximum, present);
        }
      }
    }
    record(1);
    return [...exposure].sort(([a], [b]) => a - b).map(([rain_mm_h, fraction]) => ({ rain_mm_h, distance_m: fraction * length }));
  }

  return { at, conditionsAt, driverConditionsAt, gripAt: (point, tick) => conditionsAt(point, tick).grip_scale, opticalTransmission, rainExposure };
}
