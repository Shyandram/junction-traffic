// Smoke from a vehicle fire as reproducible 3D optical attenuation: a wind-bent plume divided into axis-aligned
// boxes and time windows, in the shape of the core's `scenario.weather.volumes` (`optical_extinction_per_m`,
// Beer–Lambert). Driver visibility and lidar intensity then see the smoke through the existing weather path;
// Studio draws the visual smoke separately.
//
// Model (engineering approximation, calibrate per study):
// - Heat release rate grows as t² to the peak (`growth_s`), holds, and stops when the fire is put out. Passenger
//   car fires reach 1.5–8 MW (peak typically 3–5 MW); an engine-compartment fire in its first minutes is ~0.5–2 MW.
// - Fuel mass-loss rate = HRR / effective heat of combustion (vehicle plastics and fluids ≈ 25 MJ/kg), soot
//   mass rate = soot yield × mass-loss rate (≈ 0.05–0.1 g/g for plastics, rubber and fuel).
// - The plume is a top-hat section moving downwind at the wind speed, widening and deepening linearly with
//   distance, so the soot concentration is C = ṁ_soot / (u · width · height). The volume flow is never less than
//   the buoyant plume's own entrainment (Heskestad, 0.071 Qc^(1/3) z^(5/3) kg/s).
// - The section rises with the buoyant plume (Briggs, Δz = 1.6 F^(1/3) x^(2/3) / u, convective fraction 0.7):
//   in light wind the smoke lifts off the road, in moderate and strong wind it stays on it.
// - Extinction K = σ_s · C with the mass-specific extinction σ_s ≈ 8.7 m²/g for flaming smoke (Mulholland and
//   Croarkin); visibility of a light-reflecting sign ≈ 3/K, of a lit sign ≈ 8/K (Jin).
// Diagonal winds are covered by the bounding box of each section, which overstates the width; the boxes do not
// rotate. Smoke reaches a section only after its downwind travel time and leaves the same time after the fire.

const SIGMA_SOOT = 8.7; // m²/g
const HEAT_OF_COMBUSTION = 25; // MJ/kg

export function heatRelease(t, { peak_mw = 2, growth_s = 60, end_s = Infinity }) {
  if (t < 0 || t >= end_s) return 0;
  return peak_mw * Math.min(1, (t / Math.max(1e-6, growth_s)) ** 2);
}

export function sootRate(heatMw, sootYield = 0.08) {
  return heatMw / HEAT_OF_COMBUSTION * sootYield * 1000; // g/s (MW / MJ/kg = kg/s)
}

export const visibilityFromExtinction = (k, contrastConstant = 3) => (k > 0 ? contrastConstant / k : Infinity);

// `fire`: { id, source_m [x,y,z], start_tick, end_tick?, age_s (burning time already elapsed at start_tick), peak_mw,
//   growth_s, soot_yield }.
// `wind`: { speed_mps, to_rad (direction the smoke travels, ENU, 0 = +x) }.
// `options`: { step_ns, until_tick, window_s (time-window length), sections, length_m (plume length represented),
//   base_width_m, base_height_m, spread (width growth per metre), rise (height growth per metre), min_extinction }.
export function smokeVolumes(fire, wind, { step_ns = 100_000_000, until_tick, window_s = 5, sections = 4, length_m = 60,
  base_width_m = 2.5, base_height_m = 2.5, spread = 0.4, rise = 0.3, min_extinction = 0.005 } = {}) {
  const u = Math.max(0.5, wind.speed_mps);
  const direction = [Math.cos(wind.to_rad ?? 0), Math.sin(wind.to_rad ?? 0)];
  const stepS = step_ns / 1e9;
  const startTick = fire.start_tick, endTick = fire.end_tick ?? Infinity;
  const fireEnd = Number.isFinite(endTick) ? (endTick - startTick) * stepS : Infinity;
  const windowTicks = Math.max(1, Math.round(window_s / stepS));
  // Section edges grow geometrically so the dense part near the source is resolved more finely.
  const edges = Array.from({ length: sections + 1 }, (_, k) => length_m * ((Math.pow(3, k / sections) - 1) / 2));
  const volumes = [];
  const lastTick = until_tick ?? (Number.isFinite(endTick) ? endTick + Math.ceil(length_m / u / stepS) + windowTicks : startTick + 6000);
  const groundZ = fire.source_m[2] ?? 0;
  for (let s = 0; s < sections; s++) {
    const near = edges[s], far = edges[s + 1], middle = (near + far) / 2;
    const width = base_width_m + spread * middle, height = base_height_m + rise * middle;
    // Smoke reaches the near edge of this section `near / u` after leaving the fire; the window's strength is
    // that of the smoke at the section middle, which left `middle / u` earlier.
    const startDelay = Math.round(near / u / stepS), middleDelay = Math.round(middle / u / stepS);
    const corners = [[near, -width / 2], [near, width / 2], [far, -width / 2], [far, width / 2]].map(([along, across]) => [
      fire.source_m[0] + direction[0] * along - direction[1] * across,
      fire.source_m[1] + direction[1] * along + direction[0] * across]);
    const minXY = [Math.min(...corners.map(c => c[0])), Math.min(...corners.map(c => c[1]))];
    const maxXY = [Math.max(...corners.map(c => c[0])), Math.max(...corners.map(c => c[1]))];
    for (let tick = startTick + startDelay; tick < lastTick; tick += windowTicks) {
      // Window value: the heat release that produced this smoke, sampled at the window middle.
      const emitted = (tick + windowTicks / 2 - startTick - middleDelay) * stepS;
      const heat = emitted < 0 || emitted >= fireEnd ? 0 : heatRelease(emitted + (fire.age_s ?? 0), { peak_mw: fire.peak_mw, growth_s: fire.growth_s });
      const [bottom, top] = plumeBand(heat, middle, u, height);
      const depth = top - bottom;
      const flow = Math.max(u * width * depth, plumeEntrainment(heat, top));
      const concentration = sootRate(heat, fire.soot_yield) / flow; // g/m³
      const extinction = SIGMA_SOOT * concentration;
      if (extinction < min_extinction) continue;
      volumes.push({ id: `${fire.id}-s${s}-t${tick}`, min_m: [...minXY, groundZ + bottom].map(round), max_m: [...maxXY, groundZ + top].map(round), tick,
        until_tick: Math.min(lastTick, tick + windowTicks), optical_extinction_per_m: round(extinction) });
    }
  }
  return volumes;
}

const CONVECTIVE_FRACTION = 0.7;
// Briggs buoyancy flux (m⁴/s³) of a fire, ambient air 293 K.
const buoyancyFlux = heatMw => 9.81 * CONVECTIVE_FRACTION * heatMw * 1e6 / (Math.PI * 1.2 * 1005 * 293);
// Centreline rise (m) of the plume at `distance` downwind (Briggs).
export function plumeRise(heatMw, distance, windMps) {
  if (!(heatMw > 0)) return 0;
  return 1.6 * Math.cbrt(buoyancyFlux(heatMw)) * Math.pow(Math.max(0, distance), 2 / 3) / Math.max(0.5, windMps);
}
// Vertical extent [bottom, top] above the road of a section of nominal depth `height`: without rise it is
// [0, height]; a rising plume's lower edge (its spread reaches about one depth below the centreline) leaves
// the road only once the rise exceeds the depth.
export function plumeBand(heatMw, distance, windMps, height) {
  const rise = plumeRise(heatMw, distance, windMps);
  return [Math.max(0, rise - height), Math.max(height, rise + height / 2)];
}
// Volume flow (m³/s) entrained by the plume up to height z (Heskestad), air density 1.2 kg/m³.
const plumeEntrainment = (heatMw, z) => (heatMw > 0 ? 0.071 * Math.cbrt(CONVECTIVE_FRACTION * heatMw * 1000) * Math.pow(Math.max(0, z), 5 / 3) / 1.2 : 0);

// Extinction at a point and tick summed over the volumes (the core adds overlapping extinctions).
export function extinctionAt(volumes, point, tick) {
  return volumes.reduce((sum, volume) => sum + (tick >= volume.tick && tick < volume.until_tick &&
    point.every((value, axis) => value >= volume.min_m[axis] && value <= volume.max_m[axis]) ? volume.optical_extinction_per_m : 0), 0);
}

const round = value => +value.toFixed(4);
