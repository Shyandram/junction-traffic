// v0.4 T10b: the four cloverleaf runs of plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md Task 10b (plus one labelled extra), as options of
// runInterchange / buildInterchangeScenario (research/v04/interchange-run.mjs). The geometry and demand are the committed F1 fixture
// research/g12-interchanges/cloverleaf.json (no collector-distributor road); nothing here changes a fixture, a gap rule or a demand figure.
//   off                  run 1: no closed_loop.freeway block, arrivals without a continuation: the F1 stall (weave_priority off)
//   weave                run 2: weave_priority on, arrivals without a continuation (what weave_priority covers, probe doc section 4.3)
//   weave_missed_exit    run 3: run 2's block plus the T10c missed_exit option (exit-only, its committed default)
//   weave_yield          run 4: run 2 plus cooperative_yield with yield_decel_mps2 2.0 on every required zone
//   weave_missed_exit_all  extra, report only: run 3 with the continuation also on exit-then-merge routes (T10c "all"). The cloverleaf has no
//                        exit-only route, so exit-only (run 3) gives no arrival a continuation; this is the variant where the T10c option does something.
import { buildInterchangeScenario } from "./interchange-run.mjs";

export const YIELD_DECEL_MPS2 = 2.0; // [assumption], docs/superpowers/research/2026-12-08-v04-weave-probe.md section 4.1, fixed before any run
const WEAVE = { version: "g12-v1", weave_priority: true };

export const CLOVERLEAF_VARIANTS = Object.freeze({
  off: Object.freeze({}),
  weave: Object.freeze({ switches: WEAVE, continuations: false }),
  weave_missed_exit: Object.freeze({ switches: WEAVE, missed_exit: true }),
  weave_yield: Object.freeze({ switches: Object.freeze({ ...WEAVE, cooperative_yield: true }), continuations: false, yield_decel_mps2: YIELD_DECEL_MPS2 }),
  weave_missed_exit_all: Object.freeze({ switches: WEAVE, missed_exit: "all" }),
});

export function variantOptions(name) {
  const options = CLOVERLEAF_VARIANTS[name];
  if (!options) throw new Error(`unknown cloverleaf variant ${name}`);
  return { ...options, ...(options.switches && { switches: { ...options.switches } }) };
}

export const buildVariant = (name, options) => buildInterchangeScenario({ ...variantOptions(name), ...options });
