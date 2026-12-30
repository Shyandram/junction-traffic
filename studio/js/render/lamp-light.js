// The colour of a lit signal lamp as a camera sees it by day: chromaticity and luminous intensity over the lens's area, set against
// the daylight on the rest of the picture, then through the picture's own exposure and tone curve (gl.js tonemap).
// At night it is the same lamp and looks the same: environment.js env.signal takes the night's longer exposure out again. No halo: a lens
// is no brighter than the day's sky, and the night scene is not to scale, so no source gives one a size.
//
// Colour: dominant wavelengths of LED modules that meet ITE's signal standard, red 626, yellow 589, green 500 nm (Leotek TSL-12R/Y/G,
// Wisconsin DOT's list, read 2026-12-27: trust.dot.state.wi.us/ftp/dtsd/bto/qpl/electrical/6580610-ledmodules-12inch-ball-leotekp2.pdf).
// Red and yellow lie on the spectral locus of CIE 1931; a green LED is broader. [假設] green: three quarters of the way from white to the
// locus, which is inside ITE's green region (0.000,0.506)-(0.224,0.389)-(0.280,0.450)-(0.000,0.730) as a US patent quotes it. [假設] the
// same colours in every country: CIE S 004, CNS 14546 and 警交仕規第1014号 could not be read.
// The US pedestrian lamps: [假設] Portland orange as 600 nm, the walking person as daylight white.
const LAMP_XY = { red: [0.702, 0.298], yellow: [0.569, 0.430], green: [0.090, 0.487], orange: [0.627, 0.3725], white: [0.3127, 0.3290] };
// Intensity in candela through a 300 mm lens is each country's (countries/, lampIntensity_cd); a 200 mm lens has about the same luminance.
// [假設] arrows, walking figures and the lamps of a railway crossing are as bright as that too.
const LENS_M2 = Math.PI * 0.15 ** 2;
// [假設] a clear high sun gives 100 000 lx on a surface facing it; environment.js draws it as 2.1. The blue sky then comes out at
// 4500 (overhead) to 10 700 cd/m2 (low); Alferdinck (TNO 2009) measured 12 800 round a signal by day.
const CD_PER_UNIT = 100_000 / Math.PI / 2.1;
// The unlit lens (#3a3f3c, linear) under the sky's light: a lit one mirrors the day as well. [假設] half a unit of light on it,
// kept at night, so that the lamp stays the same.
const MIRRORED = [0.0385, 0.0461, 0.0408].map(v => v * 0.5);
// A Belisha beacon's globe: 1800 cd/m2 from the brighter of a maker's two (Simmonsigns MiduStar, measured to BS 8442). The sun on its yellow
// plastic (#f2b515, linear) is several times that. [假設] 1.2 units of light on it, half in sun and half in shade; kept at night.
const GLOBE_CD_M2 = 1800, GLOBE_MIRRORED = [0.891, 0.470, 0.004].map(v => v * 1.2);

// Linear sRGB of a chromaticity at luminance Y. What lies outside sRGB is cut off, as a camera's picture does.
export function linearOf([x, y], Y) {
  const X = Y * x / y, Z = Y * (1 - x - y) / y;
  return [3.2406 * X - 1.5372 * Y - 0.4986 * Z, -0.9689 * X + 1.8758 * Y + 0.0415 * Z, 0.0557 * X - 0.2040 * Y + 1.0570 * Z].map(v => Math.max(0, v));
}

// The light of a lamp of this luminance, in the scene's units by day.
export const lampLight = (lamp, cd_m2, mirrored = MIRRORED) => linearOf(LAMP_XY[lamp], cd_m2 / CD_PER_UNIT).map((v, k) => v + mirrored[k]);
export const roundLamp = (lamp, candela) => lampLight(lamp, candela / LENS_M2);
export const globeLamp = () => lampLight("yellow", GLOBE_CD_M2, GLOBE_MIRRORED);

// The colour to build a lit lamp with: it is drawn 1.6 times as bright (env.signal).
export const lampPaint = light => light.map(v => (v / 1.6) ** (1 / 2.2));
// The same through the tone curve, for what is drawn straight on the picture (the points of far lamps).
export const lampShown = light => light.map(v => ((v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)) ** (1 / 2.2));
