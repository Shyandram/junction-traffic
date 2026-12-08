// The four D16a families and the inverse-CDF truncated standard normal.
// Only + - * /, Math.log and Math.exp are used besides normal.js, so the outputs are bit-exact under the pinned Node 24 engine; another engine may differ by an ulp in Math.log/exp.
import { normalCdf, ppnd16 } from "./normal.js";

// probit: thresholds. lognormal: positive times and traits. logitnormal: proportions.
// truncnormal: physical parameters; its finite bounds come from FIELDS per quantity, so there is no natural bound here.
export const FAMILIES = Object.freeze({
  probit: Object.freeze({ link: "identity", naturalBounds: Object.freeze([-Infinity, Infinity]) }),
  lognormal: Object.freeze({ link: "log", naturalBounds: Object.freeze([0, Infinity]) }),
  logitnormal: Object.freeze({ link: "logit", naturalBounds: Object.freeze([0, 1]) }),
  truncnormal: Object.freeze({ link: "identity", naturalBounds: null }),
});

function linkOf(family) {
  if (!Object.hasOwn(FAMILIES, family)) throw new Error(`unknown family "${family}"`);
  return FAMILIES[family].link;
}

export function toLink(family, value) {
  const link = linkOf(family);
  if (!(value === value)) throw new Error(`toLink ${family} needs a number, got NaN`);
  if (link === "log") {
    if (!(value > 0)) throw new Error("toLink lognormal needs value > 0");
    return Math.log(value);
  }
  if (link === "logit") {
    if (!(value > 0 && value < 1)) throw new Error("toLink logitnormal needs 0 < value < 1");
    return Math.log(value / (1 - value));
  }
  return value;
}

export function fromLink(family, eta) {
  const link = linkOf(family);
  if (!(eta === eta)) throw new Error(`fromLink ${family} needs a number, got NaN`);
  if (link === "log") return Math.exp(eta);
  if (link === "logit") return 1 / (1 + Math.exp(-eta));
  return eta;
}

const clip = (x, a, b) => (x < a ? a : (x > b ? b : x));

// b <= 0, so both CDF values are lower-tail values and accurate.
function lowerSide(a, b, v) {
  const pa = normalCdf(a);
  const pb = normalCdf(b);
  const mass = pb - pa;
  if (!(mass > 0)) return b; // no representable mass: the bound nearest the mean
  const p = pa + v * mass;
  if (p <= 0) return a; // underflow at the near-a end only
  return clip(ppnd16(p), a, b);
}

// Inverse-CDF draw from a standard normal truncated to [alpha, beta]. No rejection. Every quantile is taken from the tail it
// lies in, through tsn(alpha, beta, u) = -tsn(-beta, -alpha, 1 - u), so a CDF value rounded to 1 cannot snap a draw to the far bound.
export function truncatedStandardNormal(alpha, beta, u) {
  if (!(alpha <= beta) || !(u > 0 && u < 1)) throw new Error("truncatedStandardNormal needs alpha <= beta and 0 < u < 1");
  if (alpha === beta) return alpha;
  if (alpha >= 0) return -lowerSide(-beta, -alpha, 1 - u);
  if (beta <= 0) return lowerSide(alpha, beta, u);
  const pa = normalCdf(alpha);
  const qb = normalCdf(-beta);
  const mass = (0.5 - pa) + (0.5 - qb);
  const lo = pa + u * mass;
  const x = lo <= 0.5 ? ppnd16(lo) : -ppnd16(qb + (1 - u) * mass);
  return clip(x, alpha, beta);
}
