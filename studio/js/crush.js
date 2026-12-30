export function permanentDeformationEnabled(scene) {
  const physics = scene?.manifest?.closed_loop?.crash_physics;
  return physics?.permanent_contact_deformation === true ||
    Object.values(physics?.breakaway_poles ?? {}).some(pole => pole?.released_contact?.crush);
}

// Native permanent shortening clips the longitudinal ends of the nominal envelope.
export function longitudinalCrushBounds(agent) {
  if (agent.external || agent.type === "pedestrian") return null;
  const { body_bounds_m: bounds, length_m: length, width_m: width, height_m: height } = agent;
  if (!Array.isArray(bounds?.min) || !Array.isArray(bounds.max) ||
      bounds.min.length !== 3 || bounds.max.length !== 3 ||
      !bounds.min.every(Number.isFinite) || !bounds.max.every(Number.isFinite) ||
      !Number.isFinite(length) || !Number.isFinite(width) || length <= 0 || width <= 0) return null;
  const [rear, right, bottom] = bounds.min;
  const [front, left, top] = bounds.max;
  const half = length / 2, epsilon = 1e-6;
  if (rear >= 0 || front <= 0 || rear < -half - epsilon || front > half + epsilon ||
      (rear <= -half + epsilon && front >= half - epsilon) ||
      Math.abs(right + width / 2) > epsilon || Math.abs(left - width / 2) > epsilon ||
      Math.abs(bottom) > epsilon || top <= 0 || (Number.isFinite(height) && Math.abs(top - height) > epsilon)) return null;
  return { rear: Math.max(-half, rear), front: Math.min(half, front) };
}

export function normalizedCrushContactSpans(agent) {
  const width = agent.width_m;
  if (!Number.isFinite(width) || width <= 0) return null;
  const normalize = span => {
    if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isFinite)) return null;
    const low = Math.max(-0.5, span[0] / width), high = Math.min(0.5, span[1] / width);
    return high - low > 0.02 ? [low, high] : null;
  };
  const front = normalize(agent.crush_contact_spans_m?.front);
  const rear = normalize(agent.crush_contact_spans_m?.rear);
  return front || rear ? { front, rear } : null;
}

function normalizeCrushFace(face, length, width) {
  if (Array.isArray(face?.profile_m)) {
    let last = -Infinity;
    const profile = [];
    for (const knot of face.profile_m) {
      if (!Array.isArray(knot) || knot.length !== 2 || !knot.every(Number.isFinite)) return null;
      const [position, depth] = knot;
      const y = position / width, x = depth / length;
      if (y <= last || Math.abs(y) > 0.5 + 1e-8 || x < 0 || x >= 0.5) return null;
      profile.push([y, x]);
      last = y;
    }
    return profile.length >= 2 && Math.abs(profile[0][0] + 0.5) < 1e-8 && Math.abs(last - 0.5) < 1e-8
      ? { profile } : null;
  }
  if (!face || !(face.depth_m > 0 && face.depth_m < length / 2) ||
      !Array.isArray(face.lateral_m) || face.lateral_m.length !== 4) return null;
  const lateral = face.lateral_m.map(y => y / width);
  if (lateral.some((y, i) => !Number.isFinite(y) || Math.abs(y) > 0.5 + 1e-8 || (i > 0 && y < lateral[i - 1])) ||
      lateral[2] <= lateral[1]) return null;
  return { depth: face.depth_m / length, lateral };
}

export function normalizedLocalizedCrush(agent) {
  const { length_m: length, width_m: width, localized_crush_m: crush } = agent;
  if (!crush || !Number.isFinite(length) || !Number.isFinite(width) || length <= 0 || width <= 0) return null;
  const front = normalizeCrushFace(crush.front, length, width), rear = normalizeCrushFace(crush.rear, length, width);
  return front || rear ? { front, rear } : null;
}

export function normalizedHeightCrush(agent) {
  const { length_m: length, width_m: width, height_m: height, height_localized_crush_m: raw } = agent;
  if (!Array.isArray(raw) || ![length, width, height].every(value => Number.isFinite(value) && value > 0)) return null;
  const layers = [];
  let last = 0;
  for (const layer of raw) {
    if (layer?.height_m?.length !== 2 || !layer.height_m.every(Number.isFinite)) return null;
    const [low, high] = layer.height_m;
    if (low < last - 1e-8 || high <= low || high > height + 1e-8) return null;
    const front = normalizeCrushFace(layer.front, length, width), rear = normalizeCrushFace(layer.rear, length, width);
    const heightCut = [Math.max(0, low / height), Math.min(1, high / height)];
    const bevel = Math.min(0.012, (high - low) / 3) / height;
    layers.push({ front: front && { ...front, heightCut, bevel }, rear: rear && { ...rear, heightCut, bevel } });
    last = high;
  }
  return layers.length ? layers : null;
}

export function permanentShorteningTimes(events) {
  let times;
  for (const event of events) {
    const shortening = event.contact_pulse?.permanent_shortening_m;
    if (!Array.isArray(shortening) || !Array.isArray(event.agent_ids) || !Number.isFinite(event.contact_time_ns)) continue;
    for (const [side, id] of event.agent_ids.entries()) {
      if (!(shortening[side] > 0)) continue;
      times ??= new Map();
      // If several pulses finished within one sampled interval, only the final bounds are available.
      times.set(id, Math.max(times.get(id) ?? -Infinity, event.contact_time_ns));
    }
  }
  return times;
}
