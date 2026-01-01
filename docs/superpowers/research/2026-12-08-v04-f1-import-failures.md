# v0.4 T1: F1 import, failing tests and their classification (2026-12-08)

Import commit: `3bcbeea` (54 files from `g12-f1-plan`; not taken: `research/corridor-lane-change.mjs`, `research/corridor-world.mjs`, `research/corridor-required-successors.test.mjs`, `docs/realism-goals.md`). Environment: Node v24.22.3, one test file at a time under `thermal-run 12 82`, `--test-concurrency=1`. No file ran longer than 45 s.

## 1. What failed right after the import

| Group | Result |
| --- | --- |
| The 14 F0 test files (13 `freeway-*` plus `tdcs-readers`) | 13 green. `freeway-template.test.mjs` has 1 failing test, which also fails on `v04` without the import (section 5). |
| `freeway-zone-pairs.test.mjs` | green |
| `freeway-terminal`, `freeway-interchange-checker`, `freeway-interchange`, `freeway-template-f1`, `freeway-interchange-templates`, `freeway-interchange-sumo`, `freeway-equivalence-f1` (7 files) | each failed at load: `SyntaxError: The requested module './corridor-world.mjs' does not provide an export named 'planCorridorArrivals'` |

Cause: `research/freeway-interchange.mjs` imported `planCorridorArrivals`, which exists only in the F1 edit of `corridor-world.mjs` (not taken; the JS engine is frozen).

## 2. Structure failures and how each was fixed

`research/freeway-interchange.mjs` (the only module changed after the import):

- The static import is now `import * as corridorWorld from './corridor-world.mjs'`, so a missing export no longer breaks loading. All 7 files load.
- `interchangeArrivals` and `interchangeScenario` follow the plan's Interfaces; the planner can be injected (`planner` option, default `corridorWorld.planCorridorArrivals`). Option values of `required_successor_transfer_routes`: absent or `false` is unchanged; `true` emits `{ cuts }` in the manifest and does not call the JS planner; `"js-precheck"` emits `{ cuts }` and calls the planner (F1 meaning); with no planner available it throws `js-precheck needs planCorridorArrivals from research/corridor-world.mjs, which this branch does not export`.
- With `true` (no JS planner), a flow that needs a required transfer after successor lanes is accepted when the cut-free route search through successors finds a car route (its lanes give the desired speed). A route through a cut is rejected with the F1 cut message, as before.
- New test file `research/freeway-interchange-v04.test.mjs` (15 tests, all titles start with `v04 `): the named test `v04 interchangeArrivals skips the JS planner unless js-precheck is set`, one for `{ cuts }` and the `planner` pass-through, one for the missing-planner message, and `v04 every <type> OD plans without the JS planner and the scenario carries { cuts }` for all 12 types (this is the engine-free half of the legacy "every X OD plans with the option" tests).

After this change, tests that were failing only because of the missing planner pass unchanged (no expected value was edited):

- `freeway-interchange.test.mjs`: `with the option off, the exit-to-entrance trip to WB's end is rejected before reset exactly as before`, `interchangeArrivals checks a successor transfer with the engine planner when the option is passed`, `the cut rule holds with the option for a transfer the start-lane planner finds`.
- `freeway-template-f1.test.mjs`: `an arrival whose required chain crosses an option-lane cut is rejected naming the cut station`, `a two-lane entrance accepts its own outer-lane zone through interchangeArrivals, with and without the opt-in (F1-C25)`.

The two `todo` tests in `freeway-template-f1.test.mjs` (weave drain U8 (alpha), two-lane drain U8 (alpha)) are F1's own `todo` markers ("fails the hard gate"). They stay as `todo` and do not fail the file.

## 3. Legacy tests (moved unchanged to `research/legacy-js/`, excluded from gates)

Reason common to all of them: they call `new CorridorWorld().reset(scenario)` or run the world on a scenario that carries `closed_loop.required_successor_transfer_routes`. That option is the F1 Task 4b edit of the JS engine ("required successor transfer routes", dropped; re-implemented in C++ in T6). On the frozen JS engine, `reset` throws `No route or usable required transfer window for <id>: <start> -> <end>`. Each test asserts a JS-engine run result (drain, completion, overlap, missed exit) or JS-engine acceptance of the scenario. They were moved as whole test blocks, byte for byte; only the relative import specifiers changed from `./` to `../` (and two `json('./g12-...')` paths) because the files now live one folder down. `research/*.test.mjs` does not reach `research/legacy-js/`, so the suite glob excludes them. Run one on demand with `node --test research/legacy-js/<file>`.

`research/legacy-js/freeway-interchange.legacy.test.mjs` (from `freeway-interchange.test.mjs`):

1. `an exit-to-entrance trip across the connector completes`: engine run result (completion, overlaps, lane-change events).
2. `an arrival needing a required chain across a ramp merge is rejected naming the end-merge cut`: its last half asserts the JS engine planner refuses the chain with the cut message. The engine-free half (the `interchangeArrivals` cut messages) stays covered by `freeway-template-f1.test.mjs` cut tests.

`research/legacy-js/freeway-equivalence-f1.legacy.test.mjs` (from `freeway-equivalence-f1.test.mjs`):

3. `a diamond Junction seed result is deterministic`: runs the diamond Junction seed through `CorridorWorld`, asserts counts, crossings, audit frames.

`research/legacy-js/freeway-interchange-templates.legacy.test.mjs` (from `freeway-interchange-templates.test.mjs`; 27 test definitions, 38 TAP entries counting loops, of which 11 are F1 `todo` entries that carry their own "fails the hard gate" record):

- OD plan then engine reset (the engine-free half is replaced by the `v04 every <type> OD plans ...` tests): `every diamond OD is reachable and the heavy-vehicle flows are through-only`; `every trumpet OD plans ...`; `every parclo A2 OD plans ...`; `every cloverleaf OD plans ...`; `every directional Y OD plans ...`; `every basketweave OD plans ...`; `every stack and turbine OD plans with the option, the demand is cars only (F1-R12), and a heavy-allowed map resets (F1-C27)`.
- Drain runs (JS-engine drain, overlap, replay, missed exit): `the {diamond, trumpet, parclo A2, directional Y, basketweave} drain run (option on, H = 600 s) ...` and `the {...} scenario admits for 180 s and drains by 600 s ...`; for `cloverleaf` and `cloverleaf_cd` (loop); for `stack` and `turbine` (loop: drain run, scenario keeps the 180 s schedule, no missed exit); for `spui`, `ddi`, `double_c` (loop: drain run, scenario admits, no missed exit).
- Drain mechanism numbers (JS-engine run values): `the stack and turbine drain mechanism numbers: lane changes at the x1 windows pass one per 5.6 s, behind a creeping through-1 queue`; `the group 8 drain mechanism numbers: one car per 5.1 to 5.8 s leaves each stop line, and the arrivals queue on the approaches`.

## 4. Result after classification

| File | tests | pass | fail | todo |
| --- | --- | --- | --- | --- |
| freeway-zone-pairs | 4 | 4 | 0 | 0 |
| freeway-terminal | 15 | 15 | 0 | 0 |
| freeway-interchange-checker | 5 | 5 | 0 | 0 |
| freeway-interchange | 25 | 25 | 0 | 0 |
| freeway-template-f1 | 42 | 40 | 0 | 2 |
| freeway-interchange-templates | 42 | 42 | 0 | 0 |
| freeway-interchange-sumo | 43 | 43 | 0 | 0 |
| freeway-equivalence-f1 | 24 | 24 | 0 | 0 |
| freeway-interchange-v04 (new) | 15 | 15 | 0 | 0 |

## 5. Pre-existing failure in an F0 file (not caused by the import, not touched)

`research/freeway-template.test.mjs`: `the template runs in CorridorWorld to completion without collision` fails (`route_completed` despawn count below 15, line 323). The same single failure occurs on a clean checkout of `v04` (verified in a detached worktree), so it comes from the JS engine change under G27 1b, not from the F1 edit of `freeway-template.mjs`. The F0 test file is unchanged by rule, so the test stays in place and red. Decision for the controller: move it to `research/legacy-js/` (same rule as above) or leave it.

## 6. Notes

- `research/freeway-interchange-cli.mjs` and `research/freeway-equivalence-f1.mjs` still pass `required_successor_transfer_routes: true` and run `CorridorWorld`; they are JS-engine paths (report only) and are not gated.
- The G27 rule inventory rows C-181 to C-188 from `g12-f1-plan` were not imported here: the plan assigns that file to T2.
