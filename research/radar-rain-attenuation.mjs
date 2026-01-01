import { isRecord, requireValid } from "./road-map.mjs";

// ITU-R P.838-3 equations (2)–(5), constants from tables 1–4.
const kH = [-0.18961, 0.71147, [
  [-5.33980, -0.10008, 1.13098], [-0.35351, 1.26970, 0.45400],
  [-0.23789, 0.86036, 0.15354], [-0.94158, 0.64552, 0.16817],
]];
const kV = [-0.16398, 0.63297, [
  [-3.80595, 0.56934, 0.81061], [-3.44965, -0.22911, 0.51059],
  [-0.39902, 0.73042, 0.11899], [0.50167, 1.07319, 0.27195],
]];
const alphaH = [0.67849, -1.95537, [
  [-0.14318, 1.82442, -0.55187], [0.29591, 0.77564, 0.19822], [0.32177, 0.63773, 0.13164],
  [-5.37610, -0.96230, 1.47828], [16.1721, -3.29980, 3.43990],
]];
const alphaV = [-0.053739, 0.83433, [
  [-0.07771, 2.33840, -0.76284], [0.56727, 0.95545, 0.54039], [-0.20238, 1.14520, 0.26809],
  [-48.2991, 0.791669, 0.116226], [48.5833, 0.791459, 0.116479],
]];

function coefficient(logFrequency, [slope, offset, terms]) {
  let result = slope * logFrequency + offset;
  for (const [a, b, c] of terms) result += a * Math.exp(-(((logFrequency - b) / c) ** 2));
  return result;
}

export function compileRadarRainModel(config) {
  requireValid(isRecord(config) && Object.keys(config).every(key => key === "frequency_ghz" || key === "polarization_tilt_rad"),
    "Expected a radar rain attenuation configuration");
  const { frequency_ghz: frequency, polarization_tilt_rad: tilt = 0 } = config;
  requireValid(Number.isFinite(frequency) && frequency >= 1 && frequency <= 1000 && Number.isFinite(tilt),
    "Radar rain attenuation requires a frequency in 1–1000 GHz and a finite polarization angle");
  const logFrequency = Math.log10(frequency);
  const horizontalK = 10 ** coefficient(logFrequency, kH);
  const verticalK = 10 ** coefficient(logFrequency, kV);
  const horizontalAlpha = coefficient(logFrequency, alphaH);
  const verticalAlpha = coefficient(logFrequency, alphaV);
  const polarization = Math.cos(2 * (tilt % Math.PI));

  return function twoWayRainLoss(exposure, worldDirectionUp) {
    requireValid(Array.isArray(exposure), "Expected radar rain exposure segments");
    if (!exposure.length) return 0;
    const horizontalWeight = (1 + (1 - worldDirectionUp ** 2) * polarization) / 2;
    const h = horizontalWeight * horizontalK;
    const v = (1 - horizontalWeight) * verticalK;
    const k = h + v;
    const alpha = (h * horizontalAlpha + v * verticalAlpha) / k;
    let depth = 0;
    for (const row of exposure) {
      const { rain_mm_h: rate, distance_m: meters } = row ?? {};
      requireValid(Number.isFinite(rate) && rate > 0 && Number.isFinite(meters) && meters > 0, "Invalid radar rain exposure segment");
      depth += k * rate ** alpha * (meters / 1000);
    }
    return 2 * depth;
  };
}
