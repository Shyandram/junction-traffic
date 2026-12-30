// The closed_loop.wreck_clearance block of imported real places (user 2026-12-24; rule: native/core/world/behaviour/wreck_clearance.h).
// Times are log-normal about a class median. Register rows: docs/superpowers/research/2026-12-24-wreck-clearance-register.md.
//
// The times and their sources are in the country files (countries/, `wreck`):
// TW: 卓明君、賈毓虎、徐福聲、傅強,〈應用存活模式探討高速公路交通事故處理時間變異性及偏態性〉, 運輸學刊 35(1), 2023, pp. 1-27
// (abstract; 12,894 freeway accidents of 2019): A3 (damage only) mostly within 15 min, A2 (injury) about half an hour, a large
// vehicle adds at least 20 min. ASSUMED from that: freeway figures hold on city streets; "mostly within 15" is a median of 10 min;
// "about half an hour" is the injury median; a person on the ground is timed as an injury; sigma 0.6.
// Elsewhere: FMCSA-RRA-13-043, "Delay and Environmental Costs of Truck Crashes", March 2013, table 29 p. 65 (road closure
// duration of truck and bus crashes, Pennsylvania 2006-2008): of the crashes that closed anything, the shares closed up to 30, 60
// and 180 min are 30, 66, 90 % (damage only) and 24, 61, 87 % (injury). A log-normal fitted to the three points by least squares on
// the normal quantiles gives median 47 min, sigma 0.99 and median 54 min, sigma 0.97. ASSUMED: it holds for cars (the report found
// vehicle type negligible once severity is known, on truck crashes only) and for Britain (no British figure by severity found), a
// person on the ground is timed as an injury, and a lorry adds nothing (the data are all lorry and bus crashes).
import { countryData } from "../studio/js/countries/index.js";

/** country: ISO code or null; seed: the run's seed, so that runs of different seeds draw different times. */
export function wreckClearanceBlock(country, seed) {
  return { version: "v1", seed, ...structuredClone(countryData(country).wreck) };
}
