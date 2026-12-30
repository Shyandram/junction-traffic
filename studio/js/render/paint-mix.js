// Body colours of private cars by country, weights in percent (countries/, `paint`). [assumption] the mixes: rounded after Axalta's
// 2025 report of new cars' colours (global, North America: white, blue and red as published; Europe: grey, white and black),
// which is not openly licensed data and says nothing of the fleet on the road; every other share, and all of Taiwan's, is
// assumed. No yellow or gold: on a car it reads as a taxi.
import { COUNTRIES, countryData } from "../countries/index.js";

export const PAINT_MIX = Object.freeze({ ...Object.fromEntries(COUNTRIES.map(c => [c.code, c.paint])), other: countryData("other").paint });

// The colour of car `hashed` (a hash of its id) in `country` (countryOf; a scene with none takes the neutral mix).
export function carPaint(country, hashed) {
  const mix = countryData(country).paint;
  let at = hashed % 1000 / 1000 * mix.reduce((sum, [, weight]) => sum + weight, 0);
  return (mix.find(([, weight]) => (at -= weight) < 0) ?? mix.at(-1))[0];
}
