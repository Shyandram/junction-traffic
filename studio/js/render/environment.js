// Environment state for one frame: sun and moon from the time of day, sky and light colours, fog from
// visibility (Koschmieder) and weather volumes, road surface state, precipitation and wind.
// Inputs follow the core weather format: view.weather = { volumes: [...], ambient?: {...} }.
// Everything is written into one reused object (no per-frame allocation besides tiny arrays reused too).
import { MAX_VOLUMES } from "./gl.js";

const LATITUDE = 24 * Math.PI / 180; // Taiwan; only shapes the sun path
const DECLINATION = 0.12;            // late spring

const SURFACE = {
  dry: [0, 0, 0, 0], damp: [0.35, 0, 0, 0], wet: [0.8, 0.15, 0, 0], flooded: [1, 1, 0, 0],
  snow: [0.3, 0, 1, 0], ice: [0.45, 0, 0, 1],
};
const CONDITION = {
  clear: { cloud: 0.05 }, cloudy: { cloud: 0.8 }, rain: { cloud: 0.9, rain: 5, surface: "wet" },
  heavy_rain: { cloud: 1, rain: 32, surface: "flooded", visibility: 900 }, fog: { cloud: 0.6, visibility: 160, surface: "damp" },
  snow: { cloud: 0.95, snow: 2.5, surface: "snow", visibility: 3500, temperature: -2 }, ice: { cloud: 0.5, surface: "ice", temperature: -4 },
};

const clamp = (value, lo, hi) => Math.min(hi, Math.max(lo, value));
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const mix3 = (out, a, b, t) => { out[0] = a[0] + (b[0] - a[0]) * t; out[1] = a[1] + (b[1] - a[1]) * t; out[2] = a[2] + (b[2] - a[2]) * t; return out; };
const set3 = (out, x, y, z) => { out[0] = x; out[1] = y; out[2] = z; return out; };
const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);

function celestial(out, hour, declination) {
  const h = (hour - 12) / 24 * Math.PI * 2;
  const east = -Math.cos(declination) * Math.sin(h);
  const north = Math.cos(LATITUDE) * Math.sin(declination) - Math.sin(LATITUDE) * Math.cos(declination) * Math.cos(h);
  const up = Math.sin(LATITUDE) * Math.sin(declination) + Math.cos(LATITUDE) * Math.cos(declination) * Math.cos(h);
  return set3(out, east, north, up);
}

export function createEnvironment() {
  return {
    realism: false, hour: 13,
    sunDir: [0, 0, 1], moonDir: [0, 0, -1], lightDir: [0, 0, 1], lightColor: [1, 1, 1],
    day: 1, night: 0, headOn: 0,
    zenith: [0, 0, 0], horizon: [0, 0, 0], groundHaze: [0, 0, 0], sunGlow: [0, 0, 0], sunDisc: [0, 0, 0],
    moonColor: [0, 0, 0], ambSky: [0, 0, 0], ambGround: [0, 0, 0], cloudLight: [0, 0, 0],
    exposure: 1, emissive: 1, signal: 1, stars: 0, cloud: 0, cloudBrightness: 1,
    fogColor: [0, 0, 0], extinction: 0, skyFog: 0, legacyFog: 0, clear: [0, 0, 0],
    surface: new Float32Array(4), wet: 0,
    rain: 0, snow: 0, wind: [1, 0, 0], windSpeed: 0, temperature: 15, visibility: Infinity,
    volumeCount: 0, volMin: new Float32Array(MAX_VOLUMES * 4), volMax: new Float32Array(MAX_VOLUMES * 4),
    volRain: new Float32Array(MAX_VOLUMES * 4), volumeRain: 0, shadowStrength: 1, lampColor: [1, 0.78, 0.5],
    weatherActive: false,
  };
}

// legacySky: the default renderer's clear colour; legacyFog: its scene-size based fog coefficient.
export function updateEnvironment(env, view, realism, legacySky, legacyFog) {
  const weather = view.weather ?? null;
  const ambient = weather?.ambient ?? null;
  const preset = CONDITION[ambient?.condition] ?? CONDITION.clear;
  env.realism = realism;
  env.hour = ((finite(view.timeOfDay, 13) % 24) + 24) % 24;

  // Precipitation, wind, visibility, surface.
  const rain = Math.max(0, finite(ambient?.rain_mm_h, ambient ? preset.rain ?? 0 : 0));
  const snow = Math.max(0, finite(ambient?.snow_mm_h, ambient ? preset.snow ?? 0 : 0));
  const temperature = finite(ambient?.temperature_c, preset.temperature ?? 15);
  env.rain = temperature < 0.5 && snow === 0 ? rain * 0.5 : rain;
  env.snow = snow > 0 ? snow : temperature < 0.5 ? rain * 0.4 : 0;
  if (env.snow > 0 && temperature < 0.5) env.rain = 0;
  env.temperature = temperature;
  env.windSpeed = Math.max(0, finite(ambient?.wind_mps, 0));
  // wind_from_rad: direction the wind comes FROM, ENU angle (counter-clockwise from east), like yaw_rad.
  const from = finite(ambient?.wind_from_rad, 0);
  set3(env.wind, -Math.cos(from), -Math.sin(from), 0);
  const cloud = clamp(finite(ambient?.cloud_cover, ambient ? preset.cloud ?? 0 : 0), 0, 1);
  env.cloud = cloud;
  let visibility = finite(ambient?.visibility_m, preset.visibility ?? Infinity);
  if (!Number.isFinite(ambient?.visibility_m) && env.rain > 0) visibility = Math.min(visibility, 25000 / (1 + env.rain * 0.9));
  if (!Number.isFinite(ambient?.visibility_m) && env.snow > 0) visibility = Math.min(visibility, 12000 / (1 + env.snow * 1.5));
  env.visibility = visibility;
  const weatherExtinction = Number.isFinite(visibility) && visibility > 0 ? 3.0 / visibility : 0;

  const surface = SURFACE[ambient?.surface] ?? SURFACE[preset.surface] ?? SURFACE.dry;
  let wet = ambient ? surface[0] : 0;
  let puddle = ambient ? surface[1] : 0;
  let snowCover = ambient ? surface[2] : 0;
  const ice = ambient ? surface[3] : 0;
  const film = finite(ambient?.water_film_mm, 0);
  if (film > 0) {
    wet = Math.max(wet, clamp(film / 0.6, 0, 1));
    puddle = Math.max(puddle, clamp((film - 0.8) / 3, 0, 1));
  }
  if (env.rain > 0) wet = Math.max(wet, clamp(env.rain / 3, 0.3, 1));
  if (env.snow > 0 && temperature < 1) snowCover = Math.max(snowCover, clamp(env.snow / 2, 0.3, 1));
  env.surface[0] = wet;
  env.surface[1] = puddle;
  env.surface[2] = snowCover;
  env.surface[3] = ice;
  env.wet = wet;

  // Local weather volumes: extinction (height-limited fog), wetness and rain presence.
  let count = 0;
  let volumeRain = 0;
  for (const volume of weather?.volumes ?? []) {
    if (count >= MAX_VOLUMES) break;
    const { min_m: min, max_m: max } = volume;
    if (!Array.isArray(min) || !Array.isArray(max)) continue;
    const o = count * 4;
    const volumeRainRate = Math.max(0, finite(volume.rain_mm_h, 0));
    const grip = finite(volume.grip_scale, 1);
    env.volMin[o] = min[0]; env.volMin[o + 1] = min[1]; env.volMin[o + 2] = finite(min[2], -50);
    env.volMin[o + 3] = Math.max(0, finite(volume.optical_extinction_per_m, 0));
    env.volMax[o] = max[0]; env.volMax[o + 1] = max[1]; env.volMax[o + 2] = finite(max[2], 50);
    env.volMax[o + 3] = clamp(Math.max(volumeRainRate > 0 ? 0.4 + volumeRainRate / 8 : 0, (1 - grip) * 2.2), 0, 1);
    env.volRain[o] = volumeRainRate > 0 ? clamp(volumeRainRate / 30, 0.12, 1) : 0;
    volumeRain = Math.max(volumeRain, volumeRainRate);
    count++;
  }
  env.volumeCount = count;
  env.volumeRain = volumeRain;
  env.weatherActive = !!ambient || count > 0;

  // Sun, moon and daylight.
  celestial(env.sunDir, env.hour, DECLINATION);
  celestial(env.moonDir, (env.hour + 12) % 24, -DECLINATION);
  const sunUp = env.sunDir[2];
  const day = smooth(-0.1, 0.22, sunUp);
  const twilight = smooth(-0.16, 0.0, sunUp) * (1 - smooth(0.0, 0.28, sunUp));
  const overcast = clamp(cloud * 0.85 + clamp(env.rain / 20, 0, 0.4) + clamp(weatherExtinction * 150, 0, 0.5), 0, 1);
  env.day = day;
  env.night = 1 - smooth(-0.06, 0.1, sunUp);
  env.headOn = Math.max(env.night, clamp(weatherExtinction * 400 - 0.2, 0, 1), env.rain > 12 ? 1 : 0, overcast > 0.9 && day < 0.6 ? 1 : 0);

  if (!realism) {
    // Default look; weather only greys the sky and adds fog.
    const k = env.weatherActive ? clamp(cloud * 0.45 + clamp(env.rain / 25, 0, 0.35) + clamp(env.snow / 6, 0, 0.3), 0, 0.75) : 0;
    const grey = [0.56, 0.59, 0.61];
    mix3(env.clear, legacySky, grey, k);
    if (env.rain > 15) { env.clear[0] *= 0.86; env.clear[1] *= 0.87; env.clear[2] *= 0.88; }
    const fogMix = clamp(weatherExtinction * 350, 0, 1);
    set3(env.fogColor, env.clear[0] * 0.92, env.clear[1] * 0.92, env.clear[2] * 0.92);
    if (fogMix > 0) mix3(env.fogColor, env.fogColor, [0.72, 0.75, 0.76], fogMix);
    env.extinction = weatherExtinction;
    env.legacyFog = legacyFog;
    env.skyFog = clamp(1 - Math.exp(-weatherExtinction * 2500), 0, 1);
    mix3(env.clear, env.clear, env.fogColor, env.skyFog);
    set3(env.lightDir, -0.42, -0.55, 0.72);
    const length = Math.hypot(...env.lightDir);
    set3(env.lightDir, env.lightDir[0] / length, env.lightDir[1] / length, env.lightDir[2] / length);
    env.night = 0;
    env.headOn = 0;
    return env;
  }

  // Realistic sky in linear units.
  const dayZenith = [0.13, 0.3, 0.72];
  const dayHorizon = [0.6, 0.72, 0.86];
  const nightZenith = [0.0025, 0.004, 0.011];
  const nightHorizon = [0.012, 0.017, 0.03];
  const duskHorizon = [0.95, 0.45, 0.2];
  const duskZenith = [0.1, 0.12, 0.3];
  mix3(env.zenith, nightZenith, dayZenith, day);
  mix3(env.horizon, nightHorizon, dayHorizon, day);
  mix3(env.zenith, env.zenith, duskZenith, twilight * 0.6);
  mix3(env.horizon, env.horizon, duskHorizon, twilight * 0.75);
  const greyLevel = 0.02 + 0.48 * day;
  const grey = [greyLevel * 0.95, greyLevel, greyLevel * 1.04];
  mix3(env.zenith, env.zenith, grey, overcast * 0.9);
  mix3(env.horizon, env.horizon, [grey[0] * 1.15, grey[1] * 1.15, grey[2] * 1.15], overcast * 0.85);

  const elevation = Math.max(sunUp, 0);
  const warm = 1 - smooth(0.05, 0.45, elevation);
  const sunStrength = 2.1 * smooth(-0.03, 0.12, sunUp) * (1 - overcast * 0.8);
  const sunTint = [1, 0.95 - warm * 0.38, 0.88 - warm * 0.6];
  const moonUp = env.moonDir[2];
  const moonStrength = 0.09 * smooth(-0.02, 0.2, moonUp) * (1 - overcast * 0.75) * env.night;
  if (sunStrength >= moonStrength * 0.5 || moonUp <= 0) {
    set3(env.lightDir, env.sunDir[0], env.sunDir[1], Math.max(env.sunDir[2], 0.06));
    set3(env.lightColor, sunTint[0] * sunStrength, sunTint[1] * sunStrength, sunTint[2] * sunStrength);
    env.shadowStrength = clamp(1 - overcast * 1.05, 0, 0.9) * smooth(0.0, 0.08, sunUp);
  } else {
    set3(env.lightDir, env.moonDir[0], env.moonDir[1], Math.max(env.moonDir[2], 0.1));
    set3(env.lightColor, 0.55 * moonStrength, 0.7 * moonStrength, 1.0 * moonStrength);
    env.shadowStrength = 0.5 * (1 - overcast);
  }
  const ln = Math.hypot(...env.lightDir);
  set3(env.lightDir, env.lightDir[0] / ln, env.lightDir[1] / ln, env.lightDir[2] / ln);
  const glow = sunStrength * 0.35 * (1 - overcast * 0.7);
  set3(env.sunGlow, sunTint[0] * glow, sunTint[1] * glow * 0.9, sunTint[2] * glow * 0.75);
  const disc = sunUp > -0.02 ? 30 * (1 - overcast * 0.97) : 0;
  set3(env.sunDisc, sunTint[0] * disc, sunTint[1] * disc, sunTint[2] * disc);
  const moonBright = moonUp > 0 ? 1.4 * env.night * (1 - overcast * 0.9) : 0;
  set3(env.moonColor, 0.85 * moonBright, 0.88 * moonBright, 0.95 * moonBright);
  env.stars = env.night * (1 - overcast);

  // Ambient from the sky dome and light bounced off the ground. Skylight as it falls on a surface is bluish, not as blue as the
  // zenith looks (pulled towards grey); sunlit ground returns about a seventh of the sun's light to the faces that see it.
  // Without these, walls in shade read as dark blue slabs.
  set3(env.ambSky, (env.zenith[0] + env.horizon[0]) * 0.42 + 0.004, (env.zenith[1] + env.horizon[1]) * 0.42 + 0.005,
    (env.zenith[2] + env.horizon[2]) * 0.42 + 0.008);
  const skyGrey = 0.2126 * env.ambSky[0] + 0.7152 * env.ambSky[1] + 0.0722 * env.ambSky[2];
  mix3(env.ambSky, env.ambSky, [skyGrey, skyGrey, skyGrey], 0.45);
  const bounce = sunStrength * 0.14 + 0.004 + greyLevel * 0.06 * overcast;
  set3(env.ambGround, bounce * 0.9, bounce * 0.85, bounce * 0.75);
  set3(env.groundHaze, env.horizon[0] * 0.55, env.horizon[1] * 0.55, env.horizon[2] * 0.5);
  env.cloudBrightness = 1;
  set3(env.cloudLight, 0.02 + (0.95 - overcast * 0.55) * day + twilight * 0.4, 0.022 + (0.95 - overcast * 0.55) * day + twilight * 0.22,
    0.03 + (0.98 - overcast * 0.52) * day + twilight * 0.12);

  env.exposure = 1.0 + (1 - day) * 1.2 + overcast * 0.25 * day;
  env.emissive = 1.6 + env.night * 1.4;
  // A signal lamp looks by night as by day (lamp-light.js) [assumption: not dimmed]: the night's exposure is taken out again.
  env.signal = 1.6 / (1 + (1 - day) * 1.2);

  // Aerial haze plus weather extinction; fog takes the horizon colour (lit by the sky).
  const haze = 1 / 9000;
  env.extinction = haze + weatherExtinction;
  env.legacyFog = 0;
  const fogMix = clamp(weatherExtinction * 300, 0, 1);
  mix3(env.fogColor, env.horizon, [greyLevel * 1.2, greyLevel * 1.22, greyLevel * 1.25], fogMix * 0.8);
  env.skyFog = clamp(1 - Math.exp(-weatherExtinction * 3000), 0, 1);
  set3(env.clear, 0, 0, 0);
  return env;
}
