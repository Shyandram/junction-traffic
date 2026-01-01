import { createHash } from "node:crypto";
import { indexIds, isId, isRecord, isVector, requireValid } from "./road-map.mjs";
import { compileRadarRainModel } from "./radar-rain-attenuation.mjs";
import { bodyBoundsFor } from "./vehicle-body-bounds.mjs";

const positive = value => Number.isFinite(value) && value > 0;
const nonNegative = value => Number.isFinite(value) && value >= 0;
const nonNegativeInteger = value => Number.isSafeInteger(value) && value >= 0;
const probability = value => Number.isFinite(value) && value >= 0 && value <= 1;
const actorHeights = new Map([["motorcycle", 1.65], ["pedestrian", 1.7]]);
const ZERO = [0, 0, 0];
const IDENTITY = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
const maxFogBinsPerBeam = 4096;
const maxClutterTrialsPerScan = 4096;
const validPitch = value => Number.isFinite(value) && Math.abs(value) <= Math.PI / 2;
const dot = ([x, y, z], b) => x * b[0] + y * b[1] + z * b[2];

// Basis vectors express local forward, left and up in the enclosing coordinate frame.
export function basisFor(yaw, pitch, roll) {
  const cy = Math.cos(yaw), sy = Math.sin(yaw), cp = Math.cos(pitch), sp = Math.sin(pitch);
  const cr = Math.cos(roll), sr = Math.sin(roll);
  const forward = [cy * cp, sy * cp, sp];
  const horizontalLeft = [-sy, cy, 0];
  const pitchedUp = [-cy * sp, -sy * sp, cp];
  const left = horizontalLeft.map((value, axis) => value * cr + pitchedUp[axis] * sr);
  const up = pitchedUp.map((value, axis) => value * cr - horizontalLeft[axis] * sr);
  return [forward, left, up].map(vector => vector.map(value => value === 0 ? 0 : value));
}

function rotate(basis, [forward, left, up]) {
  return basis[0].map((value, axis) => forward * value + left * basis[1][axis] + up * basis[2][axis]);
}

function compilePose(definition) {
  const { id, mount } = definition;
  const attached = mount !== undefined;
  const error = `Invalid sensor pose: ${id}`;
  requireValid(!attached || (isRecord(mount) && isId(mount.agent_id) &&
    (mount.component_id === undefined || isId(mount.component_id)) &&
    !["position_m", "yaw_rad", "pitch_rad", "roll_rad"].some(field => definition[field] !== undefined)), error);
  const { position_m, yaw_rad = attached ? 0 : undefined, pitch_rad = 0, roll_rad = 0 } = attached ? mount : definition;
  requireValid(isVector(position_m) && Number.isFinite(yaw_rad) && validPitch(pitch_rad) && Number.isFinite(roll_rad), error);
  return { origin: [...position_m], basis: basisFor(yaw_rad, pitch_rad, roll_rad),
    mountId: attached ? mount.agent_id : undefined, componentId: mount?.component_id,
    includePose: attached || pitch_rad !== 0 || roll_rad !== 0 };
}

function compileSensor(definition) {
  const { id, type, period_ticks, range_m, latency_ticks: latency } = definition;
  const phase = definition.phase_tick === undefined ? 0 : definition.phase_tick;
  requireValid(type === "lidar" || type === "radar", `Invalid sensor type: ${id}`);
  requireValid(nonNegativeInteger(period_ticks) && period_ticks > 0, `Invalid sensor period: ${id}`);
  requireValid(nonNegativeInteger(phase) && phase < period_ticks, `Invalid sensor phase: ${id}`);
  requireValid(latency === undefined || nonNegativeInteger(latency), `Invalid sensor latency: ${id}`);
  requireValid(positive(range_m), `Invalid sensor range: ${id}`);
  const sensor = { id, type, ...compilePose(definition), period: period_ticks, phase, range: range_m, latency };

  if (type === "lidar") {
    requireValid(definition.rain_attenuation === undefined, `Rain attenuation settings require radar: ${id}`);
    requireValid(definition.rain_clutter === undefined, `Rain clutter settings require radar: ${id}`);
    requireValid(definition.measurement_error === undefined, `Measurement error settings require radar: ${id}`);
    const { azimuths_rad, elevations_rad = [0], min_return_intensity = 0 } = definition;
    requireValid(Array.isArray(azimuths_rad) && azimuths_rad.length > 0 && [...azimuths_rad].every(Number.isFinite),
      `Invalid LiDAR azimuths: ${id}`);
    requireValid(probability(min_return_intensity), `Invalid LiDAR intensity threshold: ${id}`);
    requireValid(Array.isArray(elevations_rad) && elevations_rad.length > 0 && [...elevations_rad].every(validPitch),
      `Invalid LiDAR elevations: ${id}`);
    const beams = elevations_rad.flatMap(elevation => azimuths_rad.map(azimuth => [
      Math.cos(elevation) * Math.cos(azimuth), Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation),
    ]));
    const fog = compileLidarFog(definition.fog_backscatter, range_m, id);
    return { ...sensor, beams, minIntensity: min_return_intensity, fog, hasVerticalGeometry: definition.elevations_rad !== undefined };
  }

  requireValid(definition.fog_backscatter === undefined, `Fog backscatter settings require LiDAR: ${id}`);
  const { half_fov_rad = Math.PI, half_vertical_fov_rad = Math.PI / 2, rain_attenuation } = definition;
  requireValid(Number.isFinite(half_fov_rad) && half_fov_rad >= 0 && half_fov_rad <= Math.PI,
    `Invalid radar horizontal half field of view: ${id}`);
  requireValid(validPitch(half_vertical_fov_rad) && half_vertical_fov_rad >= 0, `Invalid radar vertical half field of view: ${id}`);
  return { ...sensor, halfFov: half_fov_rad, halfVerticalFov: half_vertical_fov_rad,
    hasVerticalGeometry: definition.half_vertical_fov_rad !== undefined,
    rainClutter: compileRadarClutter(definition.rain_clutter, id),
    measurementError: compileRadarMeasurementError(definition.measurement_error, range_m, id),
    rainLoss: rain_attenuation === undefined ? null : compileRadarRainModel(rain_attenuation) };
}

function compileRadarClutter(config, id) {
  if (config === undefined) return null;
  const error = `Invalid radar rain clutter: ${id}`;
  requireValid(isRecord(config) && Object.keys(config).every(key =>
    ["seed", "trials_per_scan", "reference_rain_mm_h", "probability_at_reference", "fall_speed_mps"].includes(key)), error);
  const { seed, trials_per_scan: trials, reference_rain_mm_h: reference, probability_at_reference: chance,
    fall_speed_mps: fallSpeed = 0 } = config;
  requireValid(nonNegativeInteger(seed) && nonNegativeInteger(trials) && trials <= maxClutterTrialsPerScan &&
    positive(reference) && probability(chance) && nonNegative(fallSpeed), error);
  return trials > 0 && chance > 0 ? { seed, trials, reference, chance, fallSpeed } : null;
}

function compileRadarMeasurementError(config, range, id) {
  if (config === undefined) return null;
  const error = `Invalid radar measurement error: ${id}`;
  requireValid(isRecord(config) && Object.keys(config).every(key =>
    ["seed", "range_half_width_m", "radial_speed_half_width_mps"].includes(key)), error);
  const { seed, range_half_width_m: rangeWidth = 0, radial_speed_half_width_mps: speedWidth = 0 } = config;
  requireValid(nonNegativeInteger(seed) && nonNegative(rangeWidth) && rangeWidth <= range && nonNegative(speedWidth), error);
  return rangeWidth > 0 || speedWidth > 0 ? { seed, rangeWidth, speedWidth } : null;
}

function compileLidarFog(config, range, id) {
  if (config === undefined) return null;
  const error = `Invalid LiDAR fog backscatter: ${id}`;
  requireValid(isRecord(config), error);
  const { range_bin_m: width, backscatter_fraction: fraction } = config;
  requireValid(positive(width) && range / width <= maxFogBinsPerBeam && probability(fraction), error);
  return fraction > 0 ? { width, fraction } : null;
}

export function compileObstacle({ id, min_m, max_m }) {
  requireValid(isVector(min_m) && isVector(max_m), `Invalid obstacle bounds: ${id}`);
  const extent = max_m.map((value, axis) => value - min_m[axis]);
  requireValid(extent.every(positive), `Invalid obstacle bounds: ${id}`);
  return { origin: [...min_m], basis: IDENTITY, min: [0, 0, 0], max: extent };
}

export function actorBody(actor) {
  const { id, type, position_m, yaw_rad, pitch_rad = 0, roll_rad = 0, length_m, width_m, velocity_mps } = actor;
  const height = actor.height_m === undefined ? (actorHeights.get(type) ?? 1.5) : actor.height_m;
  requireValid(isVector(position_m) && Number.isFinite(yaw_rad) && validPitch(pitch_rad) && Number.isFinite(roll_rad) && isVector(velocity_mps),
    `Invalid range sensor actor pose or velocity: ${id}`);
  requireValid(positive(length_m) && positive(width_m) && positive(height),
    `Invalid range sensor actor body: ${id}`);
  const basis = basisFor(yaw_rad, pitch_rad, roll_rad);
  const { min, max } = bodyBoundsFor(actor, height);
  const center = min.map((value, axis) => value + (max[axis] - value) / 2);
  const offset = rotate(basis, center);
  return {
    id,
    origin: position_m,
    basis,
    min, max,
    velocity: velocity_mps,
    center: position_m.map((value, axis) => value + offset[axis]),
    components: actor.damage?.components,
  };
}

function localVector({ basis }, world) {
  return basis.map(direction => dot(direction, world));
}

export function firstSurface(body, origin, direction, includeInterior = false) {
  const start = localVector(body, origin.map((value, axis) => value - body.origin[axis]));
  const travel = localVector(body, direction);
  let near = -Infinity;
  let far = Infinity;
  for (let axis = 0; axis < 3; axis++) {
    if (travel[axis] === 0) {
      if (start[axis] < body.min[axis] || start[axis] > body.max[axis]) return Infinity;
      continue;
    }
    const a = (body.min[axis] - start[axis]) / travel[axis];
    const b = (body.max[axis] - start[axis]) / travel[axis];
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return Infinity;
  }
  if (far <= 0) return Infinity;
  return near > 0 ? near : includeInterior ? 0 : far;
}

function transmissionAt(environment, origin, direction, range, tick) {
  if (environment?.opticalTransmission === undefined) return 1;
  const contact = origin.map((coordinate, axis) => coordinate + range * direction[axis]);
  const transmission = environment.opticalTransmission([...origin], contact, tick);
  requireValid(probability(transmission), "Expected optical transmission in [0, 1]");
  return transmission;
}

function appendFogReturns(points, sensor, beamIndex, local, direction, limit, transmission, tick, environment) {
  const { width, fraction } = sensor.fog;
  let previous = 1;
  for (let index = 0; index * width < limit && previous > 0; index++) {
    const start = index * width;
    const end = Math.min((index + 1) * width, limit);
    const outgoing = end === limit ? transmission : transmissionAt(environment, sensor.origin, direction, end, tick);
    // For cumulative one-way transmission T, the integral of T² over optical depth is the drop in T² / 2.
    const intensity = fraction * (previous - outgoing) * (previous + outgoing) / 2;
    previous = outgoing;
    if (intensity > 0 && intensity >= sensor.minIntensity) {
      const range = start + (end - start) / 2;
      points.push({ beam_index: beamIndex, position_m: local.map(value => range * value), range_m: range,
        intensity, return_kind: "fog_backscatter" });
    }
  }
}

function lidarReturns(sensor, solids, tick, environment) {
  const points = [];
  const fogEnabled = sensor.fog !== null && environment?.opticalTransmission !== undefined;
  for (const [beamIndex, local] of sensor.beams.entries()) {
    const direction = rotate(sensor.basis, local);
    let range = Infinity;
    let scatter = fogEnabled;
    for (const body of solids) {
      let hit = firstSurface(body, sensor.origin, direction, scatter);
      if (scatter && hit === 0) {
        scatter = false;
        hit = firstSurface(body, sensor.origin, direction);
      }
      range = Math.min(range, hit);
    }
    if (!scatter && range > sensor.range) continue;
    const limit = Math.min(range, sensor.range);
    const transmission = transmissionAt(environment, sensor.origin, direction, limit, tick);
    if (scatter && transmission < 1) appendFogReturns(points, sensor, beamIndex, local, direction, limit, transmission, tick, environment);
    const intensity = transmission ** 2;
    if (range <= sensor.range && intensity > 0 && intensity >= sensor.minIntensity) {
      points.push({ beam_index: beamIndex, position_m: local.map(value => range * value), range_m: range, intensity });
    }
  }
  return points;
}

function radarRandomDraw(domain, seed, sensorId, tick, identity) {
  const digest = createHash("sha256").update(JSON.stringify([domain, seed, sensorId, tick, identity])).digest();
  return slot => (digest.readUInt32BE(4 * slot) + 0.5) / 0x1_0000_0000;
}

function appendRainClutter(detections, sensor, solids, tick, environment) {
  const { seed, trials, reference, chance, fallSpeed } = sensor.rainClutter;
  const sinHalfVerticalFov = Math.sin(sensor.halfVerticalFov);
  const relativeVelocity = [-sensor.velocity[0], -sensor.velocity[1], -fallSpeed - sensor.velocity[2]];
  for (let trial = 0; trial < trials; trial++) {
    const draw = radarRandomDraw("radar-rain-clutter-v1", seed, sensor.id, tick, trial);
    const range = draw(0) * sensor.range;
    const azimuth = (2 * draw(1) - 1) * sensor.halfFov;
    // Uniform in azimuth and sin(elevation) gives uniform solid-angle sampling.
    const elevation = Math.asin((2 * draw(2) - 1) * sinHalfVerticalFov);
    const horizontal = Math.cos(elevation);
    const direction = rotate(sensor.basis, [horizontal * Math.cos(azimuth), horizontal * Math.sin(azimuth), Math.sin(elevation)]);
    const point = sensor.origin.map((value, axis) => value + range * direction[axis]);
    const rain = environment.conditionsAt(point, tick)?.rain_mm_h;
    requireValid(nonNegative(rain), "Invalid radar clutter rain rate");
    if (draw(3) >= rain * chance / reference) continue;
    if (solids.some(body => firstSurface(body, sensor.origin, direction, true) <= range)) continue;
    detections.push({ range_m: range, azimuth_rad: azimuth, elevation_rad: elevation,
      radial_speed_mps: dot(relativeVelocity, direction), return_kind: "rain_clutter" });
  }
}

function radarReturns(sensor, actors, solids, tick, environment) {
  const detections = [];
  for (const actor of actors) {
    const displacement = actor.center.map((value, axis) => value - sensor.origin[axis]);
    const range = Math.hypot(...displacement);
    if (range === 0 || range > sensor.range) continue;
    const [forward, left, up] = localVector(sensor, displacement);
    const azimuth = Math.atan2(left, forward);
    const elevation = Math.atan2(up, Math.hypot(forward, left));
    if (Math.abs(azimuth) > sensor.halfFov || Math.abs(elevation) > sensor.halfVerticalFov) continue;

    const direction = displacement.map(value => value / range);
    if (solids.some(body => body !== actor && firstSurface(body, sensor.origin, direction) < range)) continue;

    let echo;
    if (sensor.rainLoss) {
      const exposure = environment?.rainExposure === undefined ? [] : environment.rainExposure([...sensor.origin], [...actor.center], tick);
      const rain_attenuation_db = sensor.rainLoss(exposure, direction[2]);
      const dryMargin = 40 * (Math.log10(sensor.range) - Math.log10(range));
      const detection_margin_db = dryMargin - rain_attenuation_db;
      if (!(detection_margin_db >= 0)) continue;
      echo = { rain_attenuation_db, detection_margin_db };
    }
    let measuredRange = range;
    let measuredSpeed = dot(actor.velocity.map((speed, axis) => speed - sensor.velocity[axis]), direction);
    if (sensor.measurementError) {
      const { seed, rangeWidth, speedWidth } = sensor.measurementError;
      const draw = radarRandomDraw("radar-measurement-error-v1", seed, sensor.id, tick, actor.id);
      if (rangeWidth > 0) measuredRange = Math.min(sensor.range, Math.max(0, range + (2 * draw(0) - 1) * rangeWidth));
      if (speedWidth > 0) measuredSpeed += (2 * draw(1) - 1) * speedWidth;
    }
    detections.push({
      range_m: measuredRange,
      azimuth_rad: azimuth,
      elevation_rad: elevation,
      radial_speed_mps: measuredSpeed,
      ...echo,
      ...((sensor.rainClutter || sensor.measurementError) && { return_kind: "hard_target" }),
    });
  }
  if (sensor.rainClutter && environment?.conditionsAt) appendRainClutter(detections, sensor, solids, tick, environment);
  return detections.sort((a, b) => a.range_m - b.range_m || a.azimuth_rad - b.azimuth_rad ||
    a.elevation_rad - b.elevation_rad || a.radial_speed_mps - b.radial_speed_mps);
}

function mountedSensor(sensor, actor) {
  const offset = rotate(actor.basis, sensor.origin);
  return { ...sensor, origin: actor.origin.map((coordinate, axis) => coordinate + offset[axis]),
    basis: sensor.basis.map(direction => rotate(actor.basis, direction)), velocity: actor.velocity };
}

function rangeEnvelope(body) {
  const radii = body.max.map((value, axis) => (value - body.min[axis]) / 2);
  const center = body.center ?? body.origin.map((value, axis) => value + body.min[axis] + radii[axis]);
  return { body, center, radius: radii[0] + radii[1] + radii[2] };
}

function rangeCandidates(envelopes, sensor, carrier) {
  const [x, y, z] = sensor.origin;
  const bodies = [];
  for (const { body, center, radius } of envelopes) {
    // The sum of the half extents bounds the box in every orientation.
    // Cull only when the entire box is outside the range cube.
    const limit = sensor.range + radius;
    if (body === carrier || Math.abs(x - center[0]) > limit || Math.abs(y - center[1]) > limit || Math.abs(z - center[2]) > limit) continue;
    bodies.push(body);
  }
  return bodies;
}

/** Sample fixed or vehicle-mounted sensors directly from committed world snapshots. */
// G27 1b C-MZ1 rev 5.1 D1 (world.fork()): loads a fork's delivery buffer into a freshly compiled suite (not part of the public API).
const LOAD_DELIVERY = Symbol("range sensor delivery state");

export function compileRangeSensors(config = {}) {
  requireValid(isRecord(config), "Expected range sensor configuration");
  const { sensors: definitions = [], obstacles: boxes = [] } = config;
  indexIds(definitions, "sensor");
  indexIds(boxes, "obstacle");
  const sensors = definitions.map(compileSensor);
  const obstacleEnvelopes = boxes.map(box => rangeEnvelope(compileObstacle(box)));
  const tracksDelivery = sensors.some(sensor => sensor.latency !== undefined);
  const pending = new Map();
  let previous;

  function capture(due, observation, environment) {
    if (!due.length) return [];
    const { tick, time_ns } = observation;
    requireValid(Array.isArray(observation.agents), "Expected range sensor observation agents");
    if (due.some(sensor => sensor.type === "lidar")) {
      requireValid(environment?.opticalTransmission === undefined || typeof environment.opticalTransmission === "function",
        "Expected optical transmission function");
    }
    if (due.some(sensor => sensor.rainLoss)) {
      requireValid(environment?.rainExposure === undefined || typeof environment.rainExposure === "function", "Expected rain exposure function");
    }
    if (due.some(sensor => sensor.rainClutter)) {
      requireValid(environment?.conditionsAt === undefined || typeof environment.conditionsAt === "function",
        "Expected weather conditions function for radar rain clutter");
    }
    const objects = observation.physics_objects === undefined ? [] : observation.physics_objects;
    requireValid(Array.isArray(objects), "Expected range sensor observation objects");
    const available = observation.agents.filter(actor => actor?.valid === true);
    const visibleObjects = objects.filter(actor => actor?.valid === true);
    const needsMounts = due.some(sensor => sensor.mountId !== undefined);
    if (needsMounts || due.some(sensor => sensor.measurementError)) indexIds([...available, ...visibleObjects], "range sensor actor");
    const actors = available.map(actorBody);
    const movingObjects = visibleObjects.map(actorBody);
    const dynamicEnvelopes = [...actors, ...movingObjects].map(rangeEnvelope);
    const carriers = needsMounts ? new Map(actors.map(actor => [actor.id, actor])) : null;

    return due.map(config => {
      const { id: sensor_id, type, mountId, componentId, includePose } = config;
      const envelope = { sensor_id, type, tick, time_ns, ...(mountId !== undefined && { mount_agent_id: mountId }) };
      const channel = type === "lidar" ? "points" : "detections";
      const carrier = carriers?.get(mountId);
      if (mountId !== undefined && !carrier) return { ...envelope, status: "mount_unavailable", [channel]: [] };
      const component = componentId !== undefined && Array.isArray(carrier?.components) ?
        carrier.components.find(part => part?.id === componentId && part.kind === "sensor") : undefined;
      if (component?.state === "failed" || component?.state === "detached") {
        return { ...envelope, status: "mount_damaged", component_id: componentId, [channel]: [] };
      }
      const sensor = carrier ? mountedSensor(config, carrier) : { ...config, velocity: ZERO };
      const targets = rangeCandidates(dynamicEnvelopes, sensor, carrier);
      const visibleSolids = [...rangeCandidates(obstacleEnvelopes, sensor), ...targets];
      const readings = type === "lidar" ? lidarReturns(sensor, visibleSolids, tick, environment) :
        radarReturns(sensor, targets, visibleSolids, tick, environment);
      return { ...envelope, ...(includePose && { pose: { position_m: [...sensor.origin], basis_enu: sensor.basis.map(axis => [...axis]) } }),
        [channel]: readings };
    });
  }

  return {
    needsActorPitch: sensors.some(sensor => sensor.includePose || sensor.hasVerticalGeometry),
    hasDelayedSamples: sensors.some(sensor => sensor.latency > 0),
    sample(observation, environment) {
      if (sensors.length === 0) return [];
      requireValid(isRecord(observation), "Expected range sensor observation");
      const { tick, time_ns } = observation;
      requireValid(nonNegativeInteger(tick) && nonNegativeInteger(time_ns), "Invalid range sensor observation time");
      if (previous) {
        requireValid((tick > previous.tick && time_ns > previous.time_ns) || (tick === previous.tick && time_ns === previous.time_ns),
          "Range sensor delivery requires a monotonic observation clock");
        if (tick === previous.tick) return structuredClone(previous.delivered);
      }
      const due = sensors.filter(({ phase, period }) => tick >= phase && (tick - phase) % period === 0);
      if (!tracksDelivery) return capture(due, observation, environment);
      requireValid(due.every(({ latency }) => latency === undefined || Number.isSafeInteger(tick + latency)),
        "Range sensor latency exceeds the observation clock");
      const captured = capture(due, observation, environment);
      const withAvailability = row => ({ ...row, available_tick: tick, available_time_ns: time_ns });
      // A gap postpones publication to the current observation without inventing skipped captures.
      const ready = previous && tick > previous.tick + 1 ?
        [...pending.keys()].filter(delivery => delivery <= tick).sort((a, b) => a - b) : [tick];
      const delivered = [];
      for (const delivery of ready) {
        for (const row of pending.get(delivery) ?? []) delivered.push(withAvailability(row));
        pending.delete(delivery);
      }
      for (const [index, row] of captured.entries()) {
        const { latency } = due[index];
        if (latency === undefined) delivered.push(row);
        else if (latency === 0) delivered.push(withAvailability(row));
        else {
          const delivery = tick + latency;
          if (!pending.has(delivery)) pending.set(delivery, []);
          pending.get(delivery).push(row);
        }
      }
      previous = { tick, time_ns, delivered };
      return structuredClone(delivered);
    },
    /**
     * G27 1b C-MZ1 rev 5.1 D1 (world.fork()): an independent suite for a forked world. The compiled sensors and obstacles are rebuilt from the same
     * configuration; the delivery state (captures pending by delivery tick, and the last observation's clock and delivery) is copied with the world's `copy`.
     */
    fork({ copy }) {
      const next = compileRangeSensors(config);
      next[LOAD_DELIVERY](copy({ pending, previous }));
      return next;
    },
    /** Test-only (forkStateForTest): the delivery state as data. */
    forkState(copy) {
      return copy({ pending, previous });
    },
    [LOAD_DELIVERY](state) {
      for (const [delivery, rows] of state.pending) pending.set(delivery, rows);
      previous = state.previous;
    },
  };
}
