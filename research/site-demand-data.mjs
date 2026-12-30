// Vehicle volumes for imported places (site-demand.mjs). Every number here was read from the document named in SOURCES (opened
// 2026-12-24); anything not from one of them is marked ASSUMED where it stands. Design and what was not found:
// docs/superpowers/specs/2026-12-24-place-demand-design.md.
import { COUNTRIES, countryData } from "../studio/js/countries/index.js";

export const SOURCES = {
  "dft-aadf": { short: "英國交通部 DfT 2025", title: "Department for Transport, road traffic statistics: annual average daily flow by direction (all motor vehicles), Camden, Hammersmith and Fulham, Oxfordshire, Hertfordshire",
    url: "https://roadtraffic.dft.gov.uk/", year: 2025, licence: "Open Government Licence v3.0" },
  "dft-tra0307": { short: "DfT TRA0307 2025", title: "TRA0307 traffic distribution by time of day, Great Britain, mean of the five weekdays of 2025",
    url: "https://www.gov.uk/government/statistical-data-sets/road-traffic-statistics-tra", year: 2025, licence: "Open Government Licence v3.0" },
  "dft-tra0301": { short: "DfT TRA0301 2025", title: "TRA0301 motor vehicle flow by road class, Great Britain: average daily flow (urban 'A' 18,000; urban minor 2,000; motorway 85,000)",
    url: "https://www.gov.uk/government/statistical-data-sets/road-traffic-statistics-tra", year: 2025, licence: "Open Government Licence v3.0" },
  "fhwa-fc2023": { short: "美國 FHWA 2023", title: "FHWA, Highway Functional Classification: Concepts, Criteria and Procedures, 2023 edition, typical urban AADT ranges by class (midpoints used)",
    url: "https://rosap.ntl.bts.gov/view/dot/72430", year: 2023, licence: "US government work" },
};

// Share of a day's vehicles in one hour: TRA0307 2025 weekday mean. normal is the mean hour of 10:00-15:00, peak the hour 16:00-17:00,
// quiet 20:00-21:00. ASSUMED to hold outside Great Britain, where no profile was obtained. `hour` is the clock a run opens at.
export const DEMAND_LEVELS = {
  quiet: { share: 0.0304, hour: 20, label: "離峰夜間" },
  normal: { share: 0.0618, hour: 11, label: "一般日間" },
  peak: { share: 0.082, hour: 17, label: "尖峰" },
};

// Two-way vehicles a day by OSM highway class. GB: the DfT averages (B roads are "minor" there). Elsewhere: the FHWA midpoints of
// 7,000-27,000 (principal arterial), 3,000-14,000 (minor arterial), 1,100-6,300 (collector) and 80-700 (local), trunk the midpoint of
// other freeways 13,000-55,000; using US figures for another country is ASSUMED, and so are service roads (100) everywhere.
// The volumes per country are in countries/ (`demand`); `other` serves every country without its own.
export const CLASS_DAILY = Object.fromEntries([...COUNTRIES, countryData("other")].filter(c => c.demand).map(c => [c.code, c.demand]));

// Counted roads. `names`: OSM ref or name; `dir`: compass direction of travel (null = both directions together); daily: vehicles a day;
// hourly: vehicles in the counted peak hour (Taipei counts the morning peak and gives turns by approach, percent in PCU: left, through, right).
const dft = (id, road, lat, lon, flows) => Object.entries(flows).map(([dir, daily]) =>
  ({ source: "dft-aadf", id: `DfT ${id}`, names: [road], path: [[lon, lat]], dir, daily }));

export const COUNTS = [
  // London, Bloomsbury and Hammersmith
  ...dft(90230, "A4200", 51.52482297, -0.12799339, { N: 10291, S: 10941 }),
  ...dft(942307, "B502", 51.52298304, -0.12540203, { E: 1919 }),
  ...dft(17169, "A501", 51.52655112, -0.13317007, { E: 19173, W: 24252 }),
  ...dft(48146, "A306", 51.49210576, -0.22564999, { E: 13103, W: 16333 }),
  ...dft(26917, "A315", 51.49264764, -0.2293744, { W: 11994 }),
  ...dft(70180, "A315", 51.49440439, -0.22898935, { E: 11316 }),
  ...dft(38466, "A219", 51.4914253, -0.22050495, { E: 2669, W: 5259 }),
  ...dft(56763, "A219", 51.49648297, -0.22372228, { N: 9284, S: 9739 }),
  // 71,490 two-way on the A4 at Hammersmith (the flyover and the road under it).
  { source: "dft-aadf", id: "DfT 16110", names: ["A4"], path: [[-0.22537167, 51.49111236]], dir: null, daily: 71490 },
  // Oxford, The Plain
  ...dft(47125, "A420", 51.75209291, -1.24809469, { E: 6835, W: 7280 }),
  ...dft(17629, "A4158", 51.74123253, -1.23712272, { N: 6662, S: 4883 }),
  // St Albans
  ...dft(16168, "A1081", 51.75367245, -0.33723455, { N: 4212, S: 3807 }),
  ...dft(36176, "A1081", 51.75619819, -0.33525809, { N: 5654, S: 7515 }),
  ...dft(47965, "A5183", 51.75495372, -0.34518525, { E: 3175, W: 3194 }),
  ...dft(37132, "A4147", 51.75638222, -0.34829166, { E: 5198, W: 4976 }),
];
