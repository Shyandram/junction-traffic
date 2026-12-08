// Spec section 3.2 layer composition: theta = clip(g^-1(g(median) + delta + sigma_eff * eps)).
// Only + - * /, Math.exp, comparisons and the functions of normal.js and families.js are used.
import { fromLink, toLink, truncatedStandardNormal } from "./families.js";
import { ppnd16 } from "./normal.js";
import { DIMENSIONS, DYNAMIC_FEATURES, SITUATIONS } from "./quantities.js";

const isNumber = value => typeof value === "number" && value === value && value !== Infinity && value !== -Infinity;
const isCount = value => typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

// param: { engine, quantity, family, median, sigma, loadings: {z1..z4}, gamma: {situation}, gammaSigma: {situation}, delta: {dynamic feature},
//          bounds: [lo, hi] }. For truncnormal, `median` is the pre-truncation location mu. It is the median only when sigma is 0 or the
//          truncation is symmetric about mu. Zero-variance mode (u = 0.5) with sigma > 0 returns the truncated median, which differs.
// The delta term is a zero-coefficient linear placeholder over observable features. The hazard and S-shaped forms of D9b and 3.7 need
// parameters and belong to phase 3; no compiled parameter set can reach it in 1a, because compileParameterSet rejects every non-zero delta.
function coefficients(group, names, label) {
  const record = group ?? {};
  for (const key of Object.keys(record)) {
    if (!names.includes(key)) throw new Error(`unknown ${label} "${key}"`);
    if (!isNumber(record[key])) throw new Error(`${label} "${key}" must be a finite number`);
  }
  return record;
}

function checkInputs(situation, dynamic) {
  for (const key of Object.keys(situation)) {
    if (!SITUATIONS.includes(key)) throw new Error(`unknown situation "${key}"`);
    if (!isNumber(situation[key])) throw new Error(`situation.${key} must be a finite number`);
  }
  for (const key of Object.keys(dynamic)) {
    if (!DYNAMIC_FEATURES.includes(key)) throw new Error(`unknown dynamic feature "${key}"`);
  }
  if (dynamic.waiting_time_s !== undefined && !(isNumber(dynamic.waiting_time_s) && dynamic.waiting_time_s >= 0)) {
    throw new Error("dynamic.waiting_time_s must be finite and >= 0");
  }
  for (const key of ["rejected_gaps", "others_violations"]) {
    if (dynamic[key] !== undefined && !isCount(dynamic[key])) throw new Error(`dynamic.${key} must be a non-negative integer`);
  }
  for (const key of ["cut_in", "memory"]) {
    if (dynamic[key] !== undefined && !isNumber(dynamic[key])) throw new Error(`dynamic.${key} must be a finite number`);
  }
}

export function realise(param, { z = {}, u = 0.5, situation = {}, dynamic = {} } = {}) {
  if (!(typeof u === "number" && u > 0 && u < 1)) throw new Error("u must be in (0, 1)");
  checkInputs(situation, dynamic);
  for (const key of Object.keys(z)) {
    if (!DIMENSIONS.includes(key)) throw new Error(`unknown latent dimension "${key}"`);
    if (!isNumber(z[key])) throw new Error(`z.${key} must be a finite number`);
  }
  const loadings = coefficients(param.loadings, DIMENSIONS, "loading");
  const gamma = coefficients(param.gamma, SITUATIONS, "gamma");
  const gammaSigma = coefficients(param.gammaSigma, SITUATIONS, "gammaSigma");
  const delta = coefficients(param.delta, DYNAMIC_FEATURES, "delta");
  const need = (value, name) => { if (value === undefined) throw new Error(`missing ${name} for a non-zero coefficient`); return value; };

  // eta = sum of loadings (DIMENSIONS order), then situations (SITUATIONS order), then dynamic features (DYNAMIC_FEATURES order)
  let shiftBase = 0;
  for (const k of DIMENSIONS) if (loadings[k] !== undefined && loadings[k] !== 0) shiftBase += loadings[k] * need(z[k], `z.${k}`);
  for (const j of SITUATIONS) if (gamma[j] !== undefined && gamma[j] !== 0) shiftBase += gamma[j] * need(situation[j], `situation.${j}`);
  for (const f of DYNAMIC_FEATURES) if (delta[f] !== undefined && delta[f] !== 0) shiftBase += delta[f] * need(dynamic[f], `dynamic.${f}`);

  let sigmaEff = param.sigma;
  let sigmaSum = 0;
  let sigmaTouched = false;
  for (const j of SITUATIONS) {
    if (gammaSigma[j] === undefined || gammaSigma[j] === 0) continue;
    const term = gammaSigma[j] * need(situation[j], `situation.${j}`);
    if (term !== 0) { sigmaSum += term; sigmaTouched = true; }
  }
  if (sigmaTouched) sigmaEff = param.sigma * Math.exp(sigmaSum);

  const [lo, hi] = param.bounds;
  let theta;
  if (param.family === "truncnormal") {
    const m = shiftBase === 0 ? param.median : param.median + shiftBase;
    theta = sigmaEff === 0 ? m : m + sigmaEff * truncatedStandardNormal((lo - m) / sigmaEff, (hi - m) / sigmaEff, u);
  } else {
    const epsilon = sigmaEff === 0 ? 0 : ppnd16(u);
    const shift = shiftBase + sigmaEff * epsilon;
    theta = shift === 0 ? param.median : fromLink(param.family, toLink(param.family, param.median) + shift);
  }
  return theta < lo ? lo : (theta > hi ? hi : theta);
}
