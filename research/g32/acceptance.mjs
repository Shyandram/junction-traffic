// G32 phase A locks: loader, import closure, acceptance builder and CLI. Lock A fixes the layer 1 tolerances and test speeds
// (params.layer1), lock B fixes the NGSIM detector, comparison and thresholds (params.ngsim plus the import closure of the
// detector, quality and compare modules); lock C fixes cells, baseline_grid, acceptance rows, figure records and verdicts.
// Lock C includes research/g32/acceptance.mjs (and studio/lab/provenance.mjs, which supplies canonicalJson) in its code files,
// so any change to the loader or builder invalidates lock C unless re-locked before lock C's first output.
// A lock file is written once; changing a locked value or file afterwards makes loadLocked throw and name the file. Re-locking
// needs the lock file deleted AND `node research/g32/neutrality.mjs lockorder` passing.
//   node research/g32/acceptance.mjs build           write research/g32/acceptance.json
//   node research/g32/acceptance.mjs lock <A|B|C>    write the lock file, print it
//   node research/g32/acceptance.mjs verify <A|B|C>  check the lock, print its keys
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, posix, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { CELLS_PATH, loadCells, validateCells } from "./cells.mjs";
import { FIGURES_DIR, loadFigure } from "./digitise.mjs";
import { DEFAULT_MIN_SAMPLES_BAND, HARD_BOUND_ABS_TOL, quantile } from "./verdicts.mjs";

export const ROOT = resolve(import.meta.dirname, "..", "..");
export const PARAMS = "research/g32/acceptance-params.json";
export const ACCEPTANCE_PATH = "research/g32/acceptance.json";
export const NORMAL_Z_05 = -1.6448536269514722; // exact inverse standard normal CDF Phi^-1(0.05) = -Phi^-1(0.95)

export const LOCKS = {
  A: { lockFile: "research/g32/layer1.lock.json", section: "layer1", code: [] },
  B: { lockFile: "research/g32/ngsim.lock.json", section: "ngsim", code: ["research/g32/ngsim-detector.mjs", "research/g32/ngsim-quality.mjs", "research/g32/ngsim-compare.mjs"] },
  C: {
    lockFile: "research/g32/acceptance.lock.json",
    section: "baseline_grid",
    acceptanceFile: ACCEPTANCE_PATH,
    cellsFile: "research/g32/cells.json",
    figures: ["research/g32/figures/markkula2016-fig10.json", "research/g32/figures/olleja2025.json"],
    code: ["research/g32/verdicts.mjs", "research/g32/acceptance.mjs"],
  },
};

const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

// ---------------------------------------------------------------- import closure

// A small tokeniser: comments are dropped, regex literals become `R`, every string and template literal becomes a placeholder
// (\u0001S<n>\u0001 for a plain string, \u0001T<n>\u0001 for a template), so text inside a string, a template, a regex or a
// comment is never read as an import. A `/` starts a regex when the previous token is an operator, an opening bracket, a
// comma or a keyword such as `return`; after `)`, `]`, `}`, an identifier or a number it is a division. That heuristic can
// misread a regex after `)` or `}` (for example `if (x) /re/.test(y)`); such a file is not one we lock.
const REGEX_KEYWORDS = new Set(["return", "typeof", "instanceof", "in", "of", "new", "delete", "void", "throw", "case", "do", "else", "yield", "await"]);
const isWord = (c) => /[A-Za-z0-9_$]/.test(c);

function tokenise(src, file) {
  const strings = [];
  let out = "", prevValue = false;   // prevValue: the last token ends an expression, so a following `/` divides
  const fail = (why) => new Error(`importClosure: ${file} cannot be read safely (${why})`);
  const scanString = (i, quote) => {
    let j = i + 1;
    while (j < src.length && src[j] !== quote) {
      if (src[j] === "\\") j++;
      else if (src[j] === "\n") throw fail("unterminated string");
      j++;
    }
    if (j >= src.length) throw fail("unterminated string");
    strings.push(src.slice(i + 1, j));
    out += `\u0001S${strings.length - 1}\u0001`;
    return j + 1;
  };
  function scan(i, stopAtBrace) {
    let depth = 0;
    while (i < src.length) {
      const c = src[i], d = src[i + 1];
      if (c === "/" && d === "/") { while (i < src.length && src[i] !== "\n") i++; continue; }
      if (c === "/" && d === "*") { const end = src.indexOf("*/", i + 2); if (end < 0) throw fail("unterminated comment"); i = end + 2; out += " "; continue; }
      if (c === '"' || c === "'") { i = scanString(i, c); prevValue = true; continue; }
      if (c === "`") {
        let j = i + 1, text = "";
        strings.push(null); const slot = strings.length - 1; out += `\u0001T${slot}\u0001`;
        const save = out; out = "";
        while (j < src.length && src[j] !== "`") {
          if (src[j] === "\\") { text += src.slice(j, j + 2); j += 2; continue; }
          if (src[j] === "$" && src[j + 1] === "{") { j = scan(j + 2, true); continue; }   // the expression's own tokens are scanned too (an import() inside counts)
          text += src[j]; j++;
        }
        if (j >= src.length) throw fail("unterminated template");
        const inner = out; out = save + inner;
        strings[slot] = text; i = j + 1; prevValue = true; continue;
      }
      if (c === "/") {
        if (prevValue) { out += c; i++; prevValue = false; continue; }
        let j = i + 1, inClass = false;
        for (; j < src.length; j++) {
          if (src[j] === "\n") throw fail("unterminated regular expression");
          if (src[j] === "\\") { j++; continue; }
          if (src[j] === "[") inClass = true; else if (src[j] === "]") inClass = false; else if (src[j] === "/" && !inClass) break;
        }
        if (j >= src.length) throw fail("unterminated regular expression");
        j++;
        while (j < src.length && isWord(src[j])) j++;
        out += "R"; i = j; prevValue = true; continue;
      }
      if (isWord(c)) {
        let j = i; while (j < src.length && isWord(src[j])) j++;
        const word = src.slice(i, j);
        out += word; i = j; prevValue = !REGEX_KEYWORDS.has(word); continue;
      }
      if (c === "{") depth++;
      if (c === "}") { if (stopAtBrace && depth === 0) return i + 1; depth--; }
      out += c; i++;
      if (!/\s/.test(c)) prevValue = c === ")" || c === "]" || c === "}";
    }
    if (stopAtBrace) throw fail("unterminated template expression");
    return i;
  }
  scan(0, false);
  return { code: out, strings };
}

const SPEC = "\u0001S(\\d+)\u0001";
const STATIC = [new RegExp(`\\bfrom\\s*${SPEC}`, "g"), new RegExp(`(?<![.\\w$])import\\s*${SPEC}`, "g")];   // import ... from "x", export ... from "x", import "x"
const FORBIDDEN = [[/\bimport\s*\.\s*meta\s*\.\s*resolve\b/, "import.meta.resolve"], [/(?<![.\w$])require\s*\(/, "require()"], [/\bcreateRequire\b/, "createRequire"], [/\bnew\s+Worker\b/, "new Worker"]];

// The relative specifiers (as written) that a file imports. Throws on any form that cannot be followed.
function relativeImports(src, file) {
  const { code, strings } = tokenise(src, file);
  const specs = [];
  for (const re of STATIC) for (const m of code.matchAll(re)) specs.push(strings[Number(m[1])]);
  for (const m of code.matchAll(/(?<![.\w$])import\s*\(/g)) {
    const rest = code.slice(m.index + m[0].length);
    const arg = new RegExp(`^\\s*${SPEC}\\s*\\)`).exec(rest);
    if (!arg) throw new Error(`importClosure: ${file} has a dynamic import with a non-literal or extra argument, which cannot be followed`);
    specs.push(strings[Number(arg[1])]);
  }
  for (const [re, name] of FORBIDDEN) if (re.test(code)) throw new Error(`importClosure: ${file} uses ${name}, which cannot be followed`);
  const found = [];
  for (const spec of specs) {
    if (!spec.startsWith(".")) continue;   // node: and package names are not part of the closure
    if (spec.includes("\\")) throw new Error(`importClosure: ${file} has a relative specifier with an escape (${spec}), which cannot be followed`);
    if (!/\.(mjs|js)$/.test(spec)) throw new Error(`importClosure: ${file} imports ${spec}, a relative file that is not .mjs or .js and cannot be followed`);
    found.push(spec);
  }
  return found;
}

/**
 * Transitive closure of the relative imports (import ... from "./x.mjs", export ... from "./x.mjs", import "./x.mjs",
 * import("./x.mjs")) of the entry files, as sorted paths relative to root, entries included. `node:` and package imports are
 * ignored. It fails closed: a relative specifier that does not resolve, a relative import of a file that is not .mjs or .js
 * (JSON, with or without import attributes), a dynamic import whose argument is not one plain string (a variable, a
 * concatenation, a template, a second argument), import.meta.resolve, require(), createRequire and new Worker all throw
 * with the file name, so a form that this scanner cannot see never silently shrinks the closure.
 * Option `stop(relPath) === true` (default: none) marks a boundary: a file for which it returns true is neither read nor
 * included, so its own imports are not followed either (used for a harness closure that must not walk into the system under
 * test, G32A-22). An imported file that does not exist still throws before `stop` is asked, so a typo cannot hide behind it.
 * Locks A and B pass no `stop` and behave exactly as before.
 */
export function importClosure(entries, root = ROOT, { stop = () => false } = {}) {
  const seen = new Set(), todo = entries.map((e) => posix.normalize(e));
  while (todo.length > 0) {
    const rel = todo.pop();
    if (seen.has(rel) || stop(rel) === true) continue;
    const file = join(root, rel);
    if (!existsSync(file)) throw new Error(`importClosure: ${rel} does not exist`);
    seen.add(rel);
    for (const spec of relativeImports(readFileSync(file, "utf8"), rel)) {
      const target = posix.normalize(posix.join(posix.dirname(rel), spec));
      if (!existsSync(join(root, target))) throw new Error(`importClosure: ${spec} imported from ${rel} does not resolve (${target})`);
      todo.push(target);
    }
  }
  return [...seen].sort();
}

// ---------------------------------------------------------------- acceptance builder

const isNum = (x) => typeof x === "number" && Number.isFinite(x);

const E2_POPULATION = "All ok E2 baseline cases (36-case grid: pre-THW >= 3.0 s, cutter_slower_by_mps in {0, 3, 6}); Olleja 2025 references 38 SHRP2 critical near-crash cut-ins, TTC distribution unobtainable so no TTC filter is applied.";
const E2_CAVEAT = "G32A-27 I1: under current CorridorWorld, core rear vehicles perceive the physics.moving cutter as a speed-0 roadside_stop, so rear brake onset can precede t0 and cutter_slower_by_mps does not alter rear perception.";
const MIN_SAMPLES_BAND_RULE = "n < min_samples yields not_evaluated (never pass); not_evaluated on a counts_in_overall row is not a pass under spec 6.4.";

const MARKKULA_STRATA = [
  { key: "car_eyes_on_threat", prefix: "alpha_B_car_eyes_on_threat", distribution: "normal" },
  { key: "car_eyes_off_threat", prefix: "alpha_B_car_eyes_off_threat", distribution: "lognormal" },
  { key: "truck_bus_eyes_on_threat", prefix: "alpha_B_truck_bus_eyes_on_threat", distribution: "normal" },
  { key: "truck_bus_eyes_off_threat", prefix: "alpha_B_truck_bus_eyes_off_threat", distribution: "lognormal" },
];

function naturalDecimals(v) {
  const s = String(Math.abs(v));
  const e = /^(\d+)(?:\.(\d+))?e([+-]\d+)$/.exec(s);
  if (e) return Math.max(0, (e[2] ? e[2].length : 0) - Number(e[3]));
  return s.includes(".") ? s.split(".")[1].length : 0;
}

function halfLastDigit(v, printedDecimals) {
  return 0.5 * 10 ** -(printedDecimals ?? naturalDecimals(v));
}

function findTextEntry(fig, label) {
  const tv = (fig.text_values ?? []).find((t) => t.label === label);
  if (!tv || !isNum(tv.value)) return null;
  const tol = fig.tolerance?.[tv.label] ?? halfLastDigit(tv.value, fig.printed_decimals?.[tv.label]);
  return { label: tv.label, value: tv.value, tol };
}

function resolveMarkkulaAlphaBBand(fig) {
  if (fig.status !== "extracted" || !fig.values) return null;
  if (!MARKKULA_STRATA.every((s) => isNum(fig.values[`${s.prefix}_mu`]) && isNum(fig.values[`${s.prefix}_sigma`]))) {
    return null;
  }
  const absZ = Math.abs(NORMAL_Z_05);
  const strata = {};
  for (const { key, prefix, distribution } of MARKKULA_STRATA) {
    const mu = fig.values[`${prefix}_mu`];
    const sigma = fig.values[`${prefix}_sigma`];
    const n = fig.values[`${prefix}_n`] ?? null;
    const tol_mu = fig.tolerance?.[`${prefix}_mu`] ?? halfLastDigit(mu, fig.printed_decimals?.[`${prefix}_mu`]);
    const tol_sigma = fig.tolerance?.[`${prefix}_sigma`] ?? halfLastDigit(sigma, fig.printed_decimals?.[`${prefix}_sigma`]);
    if (distribution === "normal") {
      const p5 = mu + NORMAL_Z_05 * sigma;
      const p95 = mu - NORMAL_Z_05 * sigma;
      const tol = tol_mu + absZ * tol_sigma;
      strata[key] = { distribution, n, mu, sigma, tol_mu, tol_sigma, p5, p95, low: p5 - tol, high: p95 + tol, tolerance: tol };
    } else {
      // Log-normal parameters (mu, sigma) of ln(alpha_B) per Markkula 2016 Appendix B.2.
      const p5 = Math.exp(mu + NORMAL_Z_05 * sigma);
      const p95 = Math.exp(mu - NORMAL_Z_05 * sigma);
      const low = Math.exp((mu - tol_mu) + NORMAL_Z_05 * (sigma + tol_sigma));
      const high = Math.exp((mu + tol_mu) - NORMAL_Z_05 * (sigma + tol_sigma));
      const tol_low = p5 - low;
      const tol_high = high - p95;
      strata[key] = {
        distribution: "lognormal_of_ln_x",
        n,
        mu,
        sigma,
        tol_mu,
        tol_sigma,
        p5,
        p95,
        low,
        high,
        tol_low,
        tol_high,
        tolerance: Math.max(tol_low, tol_high),
      };
    }
  }
  const rule = `Per-stratum P5-P95 from Markkula 2016 Fig. 10 fitted alpha_B distributions with normal quantile z0.05 = ${NORMAL_Z_05}: eyes-on-threat uses normal P5 = mu + z0.05*sigma, P95 = mu - z0.05*sigma (tol = tol_mu + |z0.05|*tol_sigma); eyes-off-threat uses log-normal in ln x, P5 = exp(mu + z0.05*sigma), P95 = exp(mu - z0.05*sigma) (bounds widened by +/-tol_mu and +tol_sigma). Top-level low/high use car_eyes_on_threat; stratified checks evaluate threshold.strata[stratum].`;
  return {
    verdict: "range_band",
    rule,
    threshold: {
      kind: "band",
      figure: fig.id,
      quantity_measured: "alpha_B",
      z_05: NORMAL_Z_05,
      rule,
      // assumed: car_eyes_on_threat is the default attentive passenger-car stratum for top-level low/high; stratified evaluation uses threshold.strata.
      low: strata.car_eyes_on_threat.low,
      high: strata.car_eyes_on_threat.high,
      tolerance: strata.car_eyes_on_threat.tolerance,
      strata,
    },
  };
}

function resolveGenericRangeBand(fig, { allowTimeMedian = true } = {}) {
  if (fig.status === "extracted") {
    const arrayEntry = Object.entries(fig.values ?? {}).find(([, v]) => Array.isArray(v) && v.length > 0 && v.every(isNum));
    if (arrayEntry) {
      const [key, arr] = arrayEntry;
      const tol = fig.tolerance?.[key];
      if (!isNum(tol) || tol <= 0) throw new Error(`figure ${fig.id} value ${key} needs a positive tolerance`);
      const p5 = quantile(arr, 0.05);
      const p95 = quantile(arr, 0.95);
      return {
        verdict: "range_band",
        threshold: { kind: "band", low: p5 - tol, high: p95 + tol, tolerance: tol, figure: fig.id },
      };
    }
  }
  if (allowTimeMedian) {
    if (fig.status === "extracted" && isNum(fig.values?.median)) {
      const median = fig.values.median;
      const tol = fig.tolerance?.median ?? halfLastDigit(median, fig.printed_decimals?.median);
      return {
        verdict: "band_median",
        threshold: { kind: "band_median", median, tolerance_ref: tol, tolerance_basis: "reporting_precision_half_last_digit", ci: "bootstrap95_of_sim_median" },
        downgraded_reason: "no per-event values; using reported median",
      };
    }
    const tvMedian = findTextEntry(fig, "median");
    if (tvMedian) {
      return {
        verdict: "band_median",
        threshold: { kind: "band_median", median: tvMedian.value, tolerance_ref: tvMedian.tol, tolerance_basis: "reporting_precision_half_last_digit", ci: "bootstrap95_of_sim_median" },
        downgraded_reason: fig.status === "unobtainable" ? (fig.reason ?? "figure unobtainable; median_only fallback") : "no per-event values; using reported median",
      };
    }
  }
  return {
    verdict: "record_only",
    threshold: { kind: "none" },
    downgraded_reason: fig.status === "unobtainable"
      ? (fig.reason ?? "figure unobtainable and no matching median available")
      : "no per-event values or matching median available",
  };
}

function resolveMeasureThreshold(measure, figureByQuantity) {
  switch (measure.verdict) {
    case "hard_bound":
      if (measure.quantity === "decel_vs_capability") {
        return {
          verdict: "hard_bound",
          threshold: { kind: "upper", formula: "min(library_decel_capability_mps2 * grip_scale, 0.92 * mu * 9.80665)", abs_tol: HARD_BOUND_ABS_TOL },
        };
      }
      if (measure.quantity === "jerk_vs_own_trait") {
        return {
          verdict: "hard_bound",
          threshold: { kind: "per_vehicle_trait", depends_on: ["R4", "D54"], abs_tol: HARD_BOUND_ABS_TOL },
        };
      }
      throw new Error(`unknown hard_bound quantity ${measure.quantity}`);
    case "range_band": {
      const fig = figureByQuantity[measure.quantity];
      if (!fig) throw new Error(`no figure record mapped for range_band quantity ${measure.quantity}`);
      if (measure.quantity === "brake_onset_vs_urgency") {
        const markkulaBand = resolveMarkkulaAlphaBBand(fig);
        if (markkulaBand) return markkulaBand;
        return resolveGenericRangeBand(fig);
      }
      if (measure.quantity === "brake_onset_rel_t0_s") {
        // Ruling G32A-30: Olleja's LDBO (-0.23 m) is a lateral distance (handled by E2#ldbo_m); brake_onset_rel_t0_s stays record_only unless per-event time values or an explicit time median exist.
        const res = resolveGenericRangeBand(fig, { allowTimeMedian: true });
        if (res.verdict === "record_only" && findTextEntry(fig, "LDBO_human_median_m")) {
          res.downgraded_reason = "Olleja 2025 reports lateral distance at brake onset (LDBO, -0.23 m), not time rel t0; per ruling G32A-30, brake_onset_rel_t0_s stays record_only while E2#ldbo_m evaluates LDBO.";
        }
        return res;
      }
      return resolveGenericRangeBand(fig);
    }
    case "external_check":
      return { verdict: "external_check", threshold: { kind: "no_contradiction", method: "ngsim.compare" } };
    case "implementation_check":
      if (measure.quantity === "r157_wander_trigger_m") {
        return { verdict: "implementation_check", threshold: { kind: "value", value: 0.375, unit: "m" } };
      }
      if (measure.quantity === "thw_2s") {
        return { verdict: "implementation_check", threshold: { kind: "value", value: 2.0, unit: "s" } };
      }
      throw new Error(`unknown implementation_check quantity ${measure.quantity}`);
    case "record_only":
      return { verdict: "record_only", threshold: { kind: "none" } };
    default:
      throw new Error(`unsupported cell measure verdict ${measure.verdict}`);
  }
}

function minSamplesFor(verdict, minExternalSamples) {
  if (verdict === "external_check") return minExternalSamples;
  if (verdict === "range_band" || verdict === "band_median") return DEFAULT_MIN_SAMPLES_BAND; // assumed (definition, G32A-32): 5 ok cases
  if (verdict === "record_only") return null; // assumed: record_only rows are unjudged
  return 1; // assumed: deterministic hard_bound and implementation_check require >= 1 sample
}

function buildRow(cell, { quantity, reference_event, verdict, threshold, source, min_samples, downgraded_reason, rule, note, population, caveat, reference_value, reference_metric }) {
  const counts_in_overall = ["hard_bound", "range_band", "band_median"].includes(verdict) && cell.status === "active";
  const counts_in_external = verdict === "external_check" && cell.status === "active";
  const row = {
    id: `${cell.id}#${quantity}`,
    cell_id: cell.id,
    cell_status: cell.status,
    quantity,
    reference_event: reference_event ?? null,
    verdict,
    threshold,
    source,
    min_samples,
    depends_on: [...cell.depends_on],
    counts_in_overall,
    counts_in_external,
  };
  if (downgraded_reason) row.downgraded_reason = downgraded_reason;
  if (rule) row.rule = rule;
  if (population) row.population = population;
  if (caveat) row.caveat = caveat;
  if (reference_value !== undefined) row.reference_value = reference_value;
  if (reference_metric) row.reference_metric = reference_metric;
  if (verdict === "range_band" || verdict === "band_median") row.min_samples_rule = MIN_SAMPLES_BAND_RULE;
  if (note) row.note = note;
  return row;
}

/**
 * Build the G32 acceptance registry object from cells.json, figure records and params.baseline_grid.
 * Emits one row per measure of every active or pending_dependency cell (plus E2 LDBO rows per ruling G32A-30).
 */
export function buildAcceptance({ cellsPath = CELLS_PATH, paramsPath = join(ROOT, PARAMS), figuresDir = FIGURES_DIR } = {}) {
  const cells = validateCells(loadCells(cellsPath));
  const baseline_grid = readParams(paramsPath, "baseline_grid");
  const minExternalSamples = paramsPath === join(ROOT, PARAMS)
    ? loadLocked("B").compare.min_events_per_group
    : readParams(paramsPath, "ngsim").compare.min_events_per_group;
  const markkula = loadFigure("markkula2016-fig10.json", figuresDir);
  const olleja = loadFigure("olleja2025.json", figuresDir);
  const figures = { [markkula.id]: markkula, [olleja.id]: olleja };
  const figureByQuantity = { brake_onset_rel_t0_s: olleja, brake_onset_vs_urgency: markkula };
  const ollejaLdboMedian = findTextEntry(olleja, "LDBO_human_median_m");
  const ollejaFraction = findTextEntry(olleja, "LDBO_human_fraction_before_pov_crosses_line");

  const rows = [];
  for (const cell of cells) {
    if (cell.status !== "active" && cell.status !== "pending_dependency") continue;
    for (const measure of cell.measures) {
      const { verdict, threshold, downgraded_reason, rule } = resolveMeasureThreshold(measure, figureByQuantity);
      const min_samples = minSamplesFor(verdict, minExternalSamples);
      const isE2Brake = cell.event === "E2" && measure.quantity === "brake_onset_rel_t0_s";
      let note;
      if (isE2Brake) {
        // Ruling G32A-9: document that t0BodyEdgeCrossing ignores yaw.
        note = "t0BodyEdgeCrossing uses unrotated y + direction * width_m / 2 and ignores yaw (G32A-9).";
      } else if (measure.quantity === "jerk_vs_own_trait") {
        note = "Threshold is per_vehicle_trait (depends on R4 and D54); while unresolved it evaluates to not_evaluated, which is not a pass in spec 6.4 overall aggregation.";
      }
      rows.push(buildRow(cell, {
        quantity: measure.quantity,
        reference_event: measure.reference_event,
        verdict,
        threshold,
        source: measure.source,
        min_samples,
        downgraded_reason,
        rule,
        note,
        ...(isE2Brake && { population: E2_POPULATION, caveat: E2_CAVEAT }),
      }));

      if (isE2Brake && ollejaLdboMedian) {
        rows.push(buildRow(cell, {
          quantity: "ldbo_m",
          reference_event: "rear_brake_onset",
          verdict: "band_median",
          threshold: {
            kind: "band_median",
            median: ollejaLdboMedian.value,
            tolerance_ref: ollejaLdboMedian.tol,
            tolerance_basis: "reporting_precision_half_last_digit",
            ci: "bootstrap95_of_sim_median",
            unit: "m",
            reference_metric: ollejaLdboMedian.label,
            sim_adapter: "verdicts.collectBaselineOutcomes(e2, m => m.ldbo_m)",
          },
          source: measure.source,
          min_samples: DEFAULT_MIN_SAMPLES_BAND,
          population: E2_POPULATION,
          caveat: E2_CAVEAT,
          note: "Olleja 2025 LDBO: cutter nearest-corner lateral distance to lane line at rear brake onset (negative = before crossing, positive = crossed). tolerance_ref = 0.005 m is reporting precision (half last printed decimal digit of -0.23 m), not a raster digitising tolerance.",
        }));
      }
      if (isE2Brake && ollejaFraction) {
        rows.push(buildRow(cell, {
          quantity: "ldbo_fraction_before_crossing",
          reference_event: "rear_brake_onset",
          verdict: "record_only",
          threshold: { kind: "none" },
          reference_value: ollejaFraction.value,
          reference_metric: ollejaFraction.label,
          source: measure.source,
          min_samples: null,
          population: E2_POPULATION,
          caveat: E2_CAVEAT,
          note: "Olleja 2025 Fig. 5A reports 63% (0.63) of 38 human drivers reacted while the POV was still entirely in its initial lane (ldbo_m < 0). Brief verdict types (VERDICTS) have no binomial-proportion verdict, so this row is record_only (ruling G32A-30).",
        }));
      }
    }
  }
  const result = { schema: "g32-acceptance-v1", status: "locked", rows, baseline_grid, figures };
  if (JSON.stringify(result).includes("pending_extraction")) {
    throw new Error("acceptance registry must not contain pending_extraction");
  }
  return result;
}

// ---------------------------------------------------------------- lock files

function paths(part, { root = ROOT, paramsPath, lockPath, acceptancePath, cellsPath } = {}) {
  const def = LOCKS[part];
  if (!def) throw new Error(`G32 lock ${part} does not exist (use A, B or C)`);
  if (def.pending) throw new Error(`G32 lock ${part} is ${def.pending}`);
  return {
    def,
    root,
    paramsPath: paramsPath ?? join(root, PARAMS),
    lockPath: lockPath ?? join(root, def.lockFile),
    acceptancePath: acceptancePath ?? (def.acceptanceFile ? join(root, def.acceptanceFile) : undefined),
    cellsPath: cellsPath ?? (def.cellsFile ? join(root, def.cellsFile) : undefined),
  };
}

const readParams = (paramsPath, section) => {
  const params = JSON.parse(readFileSync(paramsPath, "utf8"));
  if (params[section] === undefined) throw new Error(`params has no section ${section}`);
  return params[section];
};

const hashFiles = (files, root) => Object.fromEntries([...files].sort().map((f) => [f, sha256(readFileSync(join(root, f)))]));

function verifyFileHashes(locked, root, fail) {
  for (const file of Object.keys(locked).sort()) {
    let bytes;
    try { bytes = readFileSync(join(root, file)); } catch { throw fail(`${file} (missing)`); }
    if (sha256(bytes) !== locked[file]) throw fail(file);
  }
}

function verifyCodeClosure(locked, entryFiles, root, fail) {
  verifyFileHashes(locked, root, fail);
  const now = importClosure(entryFiles, root), was = Object.keys(locked).sort();
  const added = now.filter((f) => !was.includes(f)), removed = was.filter((f) => !now.includes(f));
  if (added.length > 0 || removed.length > 0) {
    throw fail(`closure (added: ${added.join(", ") || "none"}; removed: ${removed.join(", ") || "none"})`);
  }
}

/** Write the lock file of a part (once). Returns the lock object. */
export function lockPart(part, opts = {}) {
  const { def, root, paramsPath, lockPath, acceptancePath, cellsPath } = paths(part, opts);
  if (existsSync(lockPath)) throw new Error(`G32 lock ${part} already exists (${def.lockFile}); re-locking needs the file deleted first and must pass lockorder`);
  if (part === "C") {
    const grid = readParams(paramsPath, def.section);
    const acceptanceBytes = readFileSync(acceptancePath);
    if (JSON.parse(acceptanceBytes.toString("utf8")).schema !== "g32-acceptance-v1") {
      throw new Error(`invalid acceptance schema in ${def.acceptanceFile}`);
    }
    const lock = {
      part: "C",
      version: 1,
      acceptance_sha256: sha256(acceptanceBytes),
      cells_sha256: sha256(readFileSync(cellsPath)),
      grid_sha256: sha256(canonicalJson(grid)),
      figure_files: hashFiles(def.figures, root),
      code_files: Object.fromEntries(importClosure(def.code, root).map((f) => [f, sha256(readFileSync(join(root, f)))])),
    };
    writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
    return lock;
  }
  const lock = { part, version: 1, params_sha256: sha256(canonicalJson(readParams(paramsPath, def.section))) };
  if (part === "B") {
    lock.code_files = Object.fromEntries(importClosure(def.code, root).map((f) => [f, sha256(readFileSync(join(root, f)))]));
  }
  writeFileSync(lockPath, `${JSON.stringify(lock, null, 2)}\n`);
  return lock;
}

/**
 * Load and verify a locked section: A returns params.layer1, B returns params.ngsim, C returns { acceptance, baseline_grid }.
 * Throws `G32 lock <part> is not locked: <file or closure or params> differs from <lock file>` when any locked file,
 * params section, or import closure differs from the lock. Paths are injectable for tampered copies.
 */
export function loadLocked(part, opts = {}) {
  const { def, root, paramsPath, lockPath, acceptancePath, cellsPath } = paths(part, opts);
  const fail = (what) => new Error(`G32 lock ${part} is not locked: ${what} differs from ${def.lockFile}`);
  let lock, params;
  try {
    lock = JSON.parse(readFileSync(lockPath, "utf8"));
    params = readParams(paramsPath, def.section);
  } catch (error) {
    throw new Error(`G32 lock ${part} is not locked: cannot read ${def.lockFile} or the params (${error.code ?? error.message})`);
  }
  if (lock.part !== part || lock.version !== 1) throw fail("part or version");
  if (part === "C") {
    if (sha256(canonicalJson(params)) !== lock.grid_sha256) throw fail(`params (section ${def.section})`);
    let cellsBytes, acceptanceBytes;
    try { cellsBytes = readFileSync(cellsPath); } catch { throw fail(`${def.cellsFile} (missing)`); }
    if (sha256(cellsBytes) !== lock.cells_sha256) throw fail(def.cellsFile);
    try { acceptanceBytes = readFileSync(acceptancePath); } catch { throw fail(`${def.acceptanceFile} (missing)`); }
    if (sha256(acceptanceBytes) !== lock.acceptance_sha256) throw fail(def.acceptanceFile);
    const figLocked = lock.figure_files ?? {};
    verifyFileHashes(figLocked, root, fail);
    const figNow = [...def.figures].sort(), figWas = Object.keys(figLocked).sort();
    if (figNow.length !== figWas.length || figNow.some((f, i) => f !== figWas[i])) throw fail("figure_files list");
    verifyCodeClosure(lock.code_files ?? {}, def.code, root, fail);
    return { acceptance: JSON.parse(acceptanceBytes.toString("utf8")), baseline_grid: params };
  }
  if (sha256(canonicalJson(params)) !== lock.params_sha256) throw fail(`params (section ${def.section})`);
  if (part === "B") verifyCodeClosure(lock.code_files ?? {}, def.code, root, fail);
  return params;
}

// ---------------------------------------------------------------- CLI

function main(argv) {
  const [command, part] = argv;
  if (command === "build" && argv.length === 1) {
    try {
      const acceptance = buildAcceptance();
      writeFileSync(join(ROOT, ACCEPTANCE_PATH), `${JSON.stringify(acceptance, null, 2)}\n`);
      console.log(JSON.stringify({ path: ACCEPTANCE_PATH, rows: acceptance.rows.length }));
      return 0;
    } catch (error) {
      console.error(error.message);
      return 1;
    }
  }
  if (!["lock", "verify"].includes(command) || !part) {
    console.error("usage: node research/g32/acceptance.mjs <build | lock <A|B|C> | verify <A|B|C>>");
    return 2;
  }
  try {
    if (command === "lock") {
      console.log(JSON.stringify(lockPart(part), null, 2));
    } else {
      loadLocked(part);
      console.log(JSON.stringify(JSON.parse(readFileSync(join(ROOT, LOCKS[part].lockFile), "utf8")), null, 2));
    }
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) process.exitCode = main(process.argv.slice(2));
