// v0.9 T12 (D24, D64 (b)): the literature prior of the yellow-light decision, as the scenario block closed_loop.behaviour.yellow_decision.
// The block is OFF unless a scenario carries it. Its numbers are NOT fitted to any Taiwanese data (D64 (b): no yellow counting); every output
// carries the label below.
//
// Form: a driver goes when the time to the stop line at the yellow onset is shorter than their critical time Tc, Tc normal among drivers
// (Sheffi & Mahmassani 1981, Transportation Science 15(1), doi 10.1287/trsc.15.1.50: time perception and critical time normally distributed, probit).
// Centre and width: the probabilistic dilemma zone of Zegeer & Deen 1978 (ITE Journal), as quoted by Bak, Chodur & Stamatiadis 2021,
// Archives of Civil Engineering 67(3), 673-685, doi 10.24425/ace.2021.138077 (open access, CC BY-NC-ND 4.0; "Zegeer ... assumed the beginning of the zone as
// occurring at the position where 90% of drivers decide to stop, and the end of the zone ... where only 10% of the drivers stop ... Approximate
// boundaries are reported from 2.5 to 5.5 s"). P(stop | TTL) = Phi((TTL - mean) / sd) with Phi(5.5) = 0.9 and Phi(2.5) = 0.1 gives
//   mean = (2.5 + 5.5) / 2 = 4.0 s,  sd = (5.5 - 2.5) / (2 * z90) = 1.1691 s,  z90 = probit(0.9)   [derived, not a printed value].
// The Polish field zone of the same paper (2.2 to 5.4 s on average, Cracow region) gives mean 3.8 s and sd 1.25 s: the two agree within 0.2 s and 0.1 s.
// No by-type row: the sources give no numbers by vehicle type (Gates & Noyce 2010 and Buahome et al. 2020 give directions only), so every type shares the prior.
export const YELLOW_PRIOR_LABEL = "文獻先驗，未經台灣資料擬合";
export const DILEMMA_ZONE_S = Object.freeze({ stop90_s: 5.5, stop10_s: 2.5, source: "Zegeer & Deen 1978 via Bak, Chodur & Stamatiadis 2021 (doi 10.24425/ace.2021.138077)" });

// probit(0.9), the standard normal 90% point (a mathematical constant; the test checks it against the library probit (ppnd16) to 1e-12).
export const Z90 = 1.2815515655446004;
const z90 = Z90;
export const YELLOW_PRIOR = Object.freeze({
  label: YELLOW_PRIOR_LABEL,
  form: "Sheffi & Mahmassani 1981 (doi 10.1287/trsc.15.1.50): critical time to the stop line, normal among drivers",
  mean_s: (DILEMMA_ZONE_S.stop90_s + DILEMMA_ZONE_S.stop10_s) / 2,
  sd_s: (DILEMMA_ZONE_S.stop90_s - DILEMMA_ZONE_S.stop10_s) / (2 * z90),
});

/** The closed_loop.behaviour.yellow_decision block of the literature prior. `seed` is the draw seed of the critical times. */
export function yellowPriorBlock({ seed, emitStops = false } = {}) {
  if (!Number.isSafeInteger(seed)) throw new Error("yellowPriorBlock needs a safe integer seed");
  return { model: "critical-time-v1", seed, critical_time_s: { mean_s: YELLOW_PRIOR.mean_s, sd_s: YELLOW_PRIOR.sd_s }, provenance: "[cited]", emit_stops: emitStops };
}
