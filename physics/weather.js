// Weather physics: surface state (water film, snow, ice) evolving from precipitation and temperature,
// tyre–road friction including speed-dependent wet loss and hydroplaning, visibility from fog and
// precipitation (Koschmieder), crosswind, and the sight-distance speed limit drivers respect.
// Values are engineering approximations from the literature; scene-specific calibration is still needed.

import { legacyTable } from "../library/engine-tables.js";

export const G = 9.81;
const AIR_DENSITY = 1.225;

// Surface friction, road-class factors, Horne defaults and weather presets come from the library's legacy snapshot
// (library/data/legacy.js `weather_surface`, `weather_conditions`): the numbers this file held before sub-project 2,
// pinned in physics/library-tables.test.mjs.
const SURFACE_ROWS = legacyTable("weather_surface");
const rowsWith = prefix => Object.entries(SURFACE_ROWS).filter(([key]) => key.startsWith(prefix)).map(([key, row]) => [key.slice(prefix.length), row]);
// Peak and sliding friction of passenger tyres on asphalt by surface state.
const SURFACE_MU = Object.fromEntries(rowsWith("state_").map(([state, row]) => [state, [row.peak, row.slide]]));
// The peak friction of the dry reference surface: the "grip 1" of the engines (U5 divides a sandbox mu by it to get a grip).
export const DRY_PEAK_MU = SURFACE_MU.dry[0];
export const SURFACE_STATES = Object.freeze(Object.keys(SURFACE_MU));
// Pavement adjustments by road class (concrete decks, worn mountain roads, tunnels stay dry).
const ROAD_FACTOR = Object.fromEntries(rowsWith("road_").map(([roadClass, row]) => [roadClass, row.factor]));
export const ROAD_CLASS_FACTOR = Object.freeze({ ...ROAD_FACTOR });
const { tyre_pressure_kpa: DEFAULT_TYRE_PRESSURE_KPA, drainage_factor: DEFAULT_DRAINAGE } = SURFACE_ROWS.defaults;

// visibility_m is the haze/fog part; precipitation extinction is added in effectiveVisibility().
export const CONDITIONS = legacyTable("weather_conditions");

// Steady water film depth on a cambered road (mm) from rainfall intensity (mm/h); simplified Gallaway-type fit.
export function waterFilmDepth(rainMmH, drainage = DEFAULT_DRAINAGE) {
  if (rainMmH <= 0) return 0;
  return Math.min(8, 0.046 * Math.pow(rainMmH, 0.75) / Math.max(0.3, drainage) * 3);
}

// Speed at which a passenger tyre fully hydroplanes (m/s), Horne: V(km/h) ≈ 6.36·sqrt(p kPa), raised for thin films.
export function hydroplaningSpeed(waterFilmMm, tyrePressureKpa = DEFAULT_TYRE_PRESSURE_KPA) {
  const full = 6.36 * Math.sqrt(tyrePressureKpa) / 3.6;
  if (waterFilmMm <= 0.5) return Infinity;
  return full * (1 + 1.8 / Math.max(0.6, waterFilmMm - 0.4));
}

// The preset of a weather name; none is given where no name is, and a name the library does not have is an error.
function presetOf(name) {
  if (name === undefined || name === null) return undefined;
  if (!Object.hasOwn(CONDITIONS, name)) throw new Error(`Unknown weather condition: ${name}`);
  return CONDITIONS[name];
}

// Evolving weather and road surface state. `timeline` keyframes: { t, condition?, rain_mm_h?, snow_mm_h?,
// visibility_m?, wind_mps?, wind_from_rad?, temperature_c?, cloud_cover? } interpolated linearly.
export class WeatherModel {
  #surfaceDrying;

  // `initial_surface`: "settled" (default) starts with the surface the starting weather has produced over
  // time (a wet road in rain, snow cover in snow); "dry" starts dry and lets it build up.
  // `surface_drying` configures warm, precipitation-free runoff and evaporation. Omit it for legacy drying.
  constructor({ condition = "clear", timeline = null, temperature_c, wind_mps = 0, wind_from_rad = 0, time_of_day_h = 13,
    initial_surface = "settled", surface_drying, ...overrides } = {}) {
    if (surface_drying !== undefined) {
      if (!surface_drying || typeof surface_drying !== "object" || Array.isArray(surface_drying)) {
        throw new TypeError("Expected a surface_drying configuration");
      }
      const { drainage_time_s = 240, evaporation_mm_h } = surface_drying;
      if (!Number.isFinite(drainage_time_s) || drainage_time_s <= 0 ||
          (evaporation_mm_h !== undefined && (!Number.isFinite(evaporation_mm_h) || evaporation_mm_h < 0))) {
        throw new TypeError("surface_drying requires positive drainage_time_s and nonnegative evaporation_mm_h");
      }
      this.#surfaceDrying = { drainage_time_s, evaporation_mm_h };
    }
    const base = { ...presetOf(condition) ?? CONDITIONS.clear };
    // Explicit values (rain_mm_h, visibility_m, …) override the preset; presets carry their own temperature.
    const given = Object.fromEntries(Object.entries(overrides).filter(([key, value]) => value !== undefined && key in CONDITIONS.clear));
    this.timeline = (timeline?.length ? timeline : [{ t: 0, condition, ...base, ...given }])
      .map(key => {
        const preset = presetOf(key.condition) ?? {};
        return { ...preset, temperature_c: temperature_c ?? preset.temperature_c ?? 18, wind_mps, wind_from_rad, ...key };
      })
      .sort((a, b) => a.t - b.t);
    this.timeOfDay = time_of_day_h;
    // Surface stores (mm water equivalent).
    this.water = 0;
    this.snow = 0;
    this.ice = base.ice ? 0.5 : 0;
    this.state = this.sample(0);
    if (initial_surface === "settled") {
      const start = this.state;
      if (start.temperature_c <= 0) this.snow = start.snow_mm_h > 0 ? 1.5 : 0;
      else this.water = waterFilmDepth(start.rain_mm_h + start.snow_mm_h);
      if (start.temperature_c <= 0 && start.rain_mm_h > 0) this.ice = Math.max(this.ice, 0.3);
    }
    this.update(0, 0);
  }

  // Change the weather while running: blend from the current state to `condition` over `over` seconds.
  transitionTo(condition, t, over = 60, { wind_mps, time_of_day_h } = {}) {
    const now = this.sample(t);
    const preset = presetOf(condition) ?? CONDITIONS.clear;
    const wind = wind_mps ?? now.wind_mps;
    this.timeline = [
      { ...now, t, wind_mps: wind },
      { ...preset, condition, t: t + Math.max(0.01, over), temperature_c: preset.temperature_c ?? 18, wind_mps: wind,
        wind_from_rad: now.wind_from_rad },
    ];
    if (preset.ice) this.ice = Math.max(this.ice, 0.5);
    if (time_of_day_h !== undefined) this.timeOfDay = time_of_day_h;
    this.state = this.sample(t);
  }

  sample(t) {
    const keys = this.timeline;
    let i = 0;
    while (i < keys.length - 1 && keys[i + 1].t <= t) i++;
    const a = keys[i];
    const b = keys[Math.min(i + 1, keys.length - 1)];
    const u = b === a || b.t === a.t ? 0 : Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t)));
    const mix = key => (a[key] ?? 0) + ((b[key] ?? a[key] ?? 0) - (a[key] ?? 0)) * u;
    return {
      condition: u < 0.5 ? a.condition : b.condition,
      rain_mm_h: mix("rain_mm_h"), snow_mm_h: mix("snow_mm_h"), visibility_m: Math.max(20, mix("visibility_m")),
      wind_mps: mix("wind_mps"), wind_from_rad: a.wind_from_rad ?? 0, temperature_c: mix("temperature_c"),
      cloud_cover: mix("cloud_cover"),
    };
  }

  // Water balance: rain adds, drainage and evaporation remove; freezing turns water into ice, snow accumulates.
  update(t, dt) {
    const s = this.sample(t);
    const hours = dt / 3600;
    const freezing = s.temperature_c <= 0;
    if (freezing) {
      this.snow += s.snow_mm_h * hours;
      const frozen = Math.min(this.water, 2 * hours * Math.min(1, -s.temperature_c / 3 + 0.2));
      this.water -= frozen;
      this.ice += frozen;
      this.water += s.rain_mm_h * hours; // freezing rain glazes below
      this.ice += s.rain_mm_h * hours * 0.5;
    } else {
      const melt = Math.min(this.snow, (0.3 + 0.1 * s.temperature_c) * hours);
      this.snow -= melt;
      this.water += melt;
      this.ice = Math.max(0, this.ice - (0.5 + 0.2 * s.temperature_c) * hours);
    }
    // The film builds toward the steady depth of the current rain (filling takes about the time the rain
    // needs to supply it), drains above it within minutes, and evaporates slowly once the rain stops.
    const precipitation = freezing ? 0 : s.rain_mm_h + s.snow_mm_h;
    const evaporationMmMinute = 0.02 + 0.004 * Math.max(0, s.temperature_c);
    if (this.#surfaceDrying && !freezing && precipitation <= 0) {
      const { drainage_time_s: drainageTime, evaporation_mm_h: evaporation = evaporationMmMinute * 60 } = this.#surfaceDrying;
      // Integrate d(water)/dt = -water/drainageTime - evaporation/3600 at the sampled weather.
      const elapsed = -dt / drainageTime;
      const integratedTime = -drainageTime * Math.expm1(elapsed);
      this.water = Math.max(0, this.water * Math.exp(elapsed) - evaporation / 3600 * integratedTime);
    } else {
      const steady = waterFilmDepth(precipitation);
      if (this.water < steady) this.water = Math.min(steady, this.water + precipitation * hours);
      else this.water = steady + (this.water - steady) * Math.exp(-dt / 240);
      if (precipitation <= 0) this.water = Math.max(0, this.water - evaporationMmMinute * hours * 60);
    }
    this.state = s;
    return this.ambient();
  }

  surface() {
    if (this.ice > 0.05 && this.water > 0.1) return "wet_ice";
    if (this.ice > 0.05) return "ice";
    if (this.snow > 0.4) return this.state.temperature_c > 0 ? "slush" : "snow"; // mm water equivalent (~4 mm of snow)
    if (this.water > 2.5) return "flooded";
    if (this.water > 0.3) return "wet";
    if (this.water > 0.03) return "damp";
    return "dry";
  }

  // Ambient record for observation.weather.ambient (shared with the renderer and traffic logic).
  ambient() {
    const s = this.state;
    const surface = this.surface();
    return {
      condition: s.condition, rain_mm_h: round(s.rain_mm_h), snow_mm_h: round(s.snow_mm_h),
      visibility_m: Math.round(effectiveVisibility(s)), wind_mps: round(s.wind_mps), wind_from_rad: round(s.wind_from_rad),
      temperature_c: round(s.temperature_c), cloud_cover: round(s.cloud_cover),
      surface: surface === "wet_ice" ? "ice" : surface === "slush" ? "snow" : surface,
      water_film_mm: round(this.water), snow_mm: round(this.snow), time_of_day_h: this.timeOfDay,
    };
  }
}

const round = value => Math.round(value * 100) / 100;

// Visibility combining fog (given) with precipitation extinction: rain σ ≈ 0.0011·R^0.67 /m, snow is ~5× stronger.
export function effectiveVisibility(state) {
  const fog = 3.0 / Math.max(20, state.visibility_m);
  // ≈ 2 km at 6 mm/h, ≈ 0.6 km at 40 mm/h (with the presets' haze); snow ≈ 6× more opaque per mm/h.
  const rain = 0.00035 * Math.pow(Math.max(0, state.rain_mm_h), 0.67);
  const snow = 0.0021 * Math.pow(Math.max(0, state.snow_mm_h), 0.7);
  return 3.0 / (fog + rain + snow);
}

// Local weather at a point: ambient plus core-style volumes ({ min_m, max_m, optical_extinction_per_m, grip_scale, rain_mm_h }).
export function localConditions(ambient, volumes, point) {
  let extinction = 3.0 / Math.max(20, ambient?.visibility_m ?? 20000);
  let grip = 1;
  let rain = ambient?.rain_mm_h ?? 0;
  for (const volume of volumes ?? []) {
    const { min_m: min, max_m: max } = volume;
    if (!min || !max) continue;
    if (point[0] < min[0] || point[0] >= max[0] || point[1] < min[1] || point[1] >= max[1] || point[2] < min[2] || point[2] >= max[2]) continue;
    extinction += volume.optical_extinction_per_m ?? 0;
    grip *= volume.grip_scale ?? 1;
    rain = Math.max(rain, volume.rain_mm_h ?? 0);
  }
  return { visibility: 3.0 / extinction, grip, rain };
}

// Tyre–road friction at a given speed. Wet friction falls with speed (water squeeze time) and collapses
// toward hydroplaning. Returns { peak, slide }.
export function tyreFriction(surface = "dry", speed = 0, { waterFilmMm = 0, roadClass = null, grip = 1, tyrePressureKpa = DEFAULT_TYRE_PRESSURE_KPA } = {}) {
  const [peak0, slide0] = SURFACE_MU[surface] ?? SURFACE_MU.dry;
  let factor = (ROAD_FACTOR[roadClass] ?? 1) * grip;
  if (surface === "wet" || surface === "flooded" || surface === "damp") {
    factor *= 1 - 0.0045 * Math.max(0, speed - 8) * Math.min(1, waterFilmMm / 1.5 + 0.3);
    const critical = hydroplaningSpeed(waterFilmMm, tyrePressureKpa);
    if (Number.isFinite(critical)) {
      const ratio = speed / critical;
      if (ratio > 0.7) factor *= Math.max(0.08, 1 - (ratio - 0.7) / 0.3 * 0.92);
    }
  }
  return { peak: Math.max(0.03, peak0 * factor), slide: Math.max(0.02, slide0 * factor) };
}

// Highest speed at which a driver can stop within the visible distance (reaction + braking).
export function sightSpeedLimit(visibility, mu, reaction = 1.2, margin = 0.85) {
  const a = mu * G * 0.8;
  const d = visibility * margin;
  // v·t + v²/(2a) = d
  return Math.max(2, -a * reaction + Math.sqrt(a * a * reaction * reaction + 2 * a * d));
}

// Crosswind force (N) and yaw moment (N·m) on a vehicle in its body frame.
export function crosswind(vehicle, windMps, windFromRad) {
  if (!windMps) return { fy: 0, mz: 0 };
  // Wind blows toward windFrom + π.
  const wx = -Math.cos(windFromRad) * windMps;
  const wy = -Math.sin(windFromRad) * windMps;
  const c = Math.cos(vehicle.yaw);
  const s = Math.sin(vehicle.yaw);
  const relX = (wx - vehicle.vx) * c + (wy - vehicle.vy) * s;
  const relY = -(wx - vehicle.vx) * s + (wy - vehicle.vy) * c;
  const sideArea = vehicle.length * vehicle.height * 0.85;
  const speed2 = relX * relX + relY * relY;
  const beta = Math.atan2(relY, Math.abs(relX) + 1e-6);
  const cy = 1.1 * Math.sin(beta);
  const fy = 0.5 * AIR_DENSITY * sideArea * cy * speed2;
  return { fy, mz: fy * vehicle.length * 0.12 };
}
