# G27 phase 1b Task 2 census (D11 research-core draw sites)

Date: 2026-11-27. Run: `census-js`, SUITE in JS mode (`env -u JUNCTION_NATIVE_CORE`), no `JUNCTION_BEHAVIOUR_LEGACY`, at
d9a7534 (Task 2 implementation, before any test was touched). Node v24.22.3. Start load 3.91, wall 1185 s. `git status
--porcelain` before and after: only `?? .superpowers/`.

Counts: tests 2681, pass 2641, fail 3, cancelled 0, skipped 37, todo 0 (BASE base-js: 2669 / 2632 / 0 / 0 / 37 / 0).
The 12 extra tests are the 12 new tests of this task (below), and the BASE test `no engine directory imports
library/behaviour` is renamed. The movers are census-derived: they are exactly the tests that failed in this run.

## Movers

| File | Test | Class | Old value | New value | Why it moved |
| --- | --- | --- | --- | --- | --- |
| `research/corridor-g15-start-response.test.mjs` | existing start-response modes keep their frames | T2 | frames sha256 `signal_head` c1b6f3d6…b311, `signal_queue` d70a8af9…1b0e (4c01858) | `signal_head` 2806f624…c2ea, `signal_queue` 9e262fd9…f737; `none` unchanged f29d7963…5b35 | The signal_head / signal_queue start delay (C-15a) now draws `engine.corridor.queue_start_uniform` in "off" instead of `SHA-256([seed, id])` read LE / 2^32. The test pins frames of the behaviour this task changes. |
| `research/corridor-stop-setback.test.mjs` | a setback a vehicle cannot reach comfortably moves to its comfortable stop, never past the line (fix round 1) | T2 | `setbackScene(EMPIRICAL)` frames sha256 d747d3a9…0d5e (8bdbe47) | 108f61d5…1bdf | The S2 empirical setback (C-13) draws `engine.corridor.signal_stop_setback` in "off". Only that pin moved; every comfortable-stop assertion, the dilemma0 and setback1 pins and the notEqual checks held in "off". |
| `research/corridor-stop-setback.test.mjs` | traitFraction is the queue-start draw plus a salt | T2 | `traitFraction(3, "c1", "salt")` = SHA-256([3, "c1", "salt"]) LE / 2^32 | "off" throws `A trait draw has no engine purpose for salt salt`; the two salts in use draw their engine purposes | `traitFraction` is a draw site this task changes; "off" has engine purposes only for `queue_start` and `signal_stop_setback`. |

No T1 and no T3. No `parity/*` test moved: `junctionRun` and `e2-tables` pin `"pre-g27"` in code (R20). No test that builds
a `CorridorWorld` directly with `driver_profiles`, `red_entry_behavior`, `stop_compliance`, `prohibited_crossing` or
`lognormal-position-v1` moved: their assertions are semantic or compute their expected draw through `traitFraction` with
the same default flag, so they pass in both flag states.

## Treatment (T2 split)

- `existing start-response modes keep their frames`: `startScene` takes `behaviourLegacy`; the original runs `"pre-g27"`
  with the 4c01858 pins. Twin `existing start-response modes keep their frames (g27-1b)` runs `"off"` with
  `G27_1B_OFF` (values above, recorded at d9a7534; JS and `$NB` native gave the same frames).
- `a setback … (fix round 1)`: the body moved into `comfortableStopCase(behaviourLegacy, empiricalDigest)`;
  `setbackScene`/`dilemmaScene` take the flag. The original runs `"pre-g27"` with `PRE_CHANGE_8BDBE47.empirical`; twin
  `… (fix round 1) (g27-1b)` runs `"off"` with `G27_1B_OFF_EMPIRICAL` (JS = native).
- `traitFraction is the queue-start draw plus a salt`: the original passes `{ legacy: true }` to every call. Twin
  `traitFraction is the queue-start draw plus a salt (g27-1b)` pins the "off" draw against node:crypto over the canonical
  engine-stream text, the rejection of an unknown salt, and the old input checks.

## R17 delta for the Task 2 gate (against BASE base-js.results)

- Renamed (1a test, deliberate, R3): `no engine directory imports library/behaviour` →
  `engines import library/behaviour only through index.js, from the allowlist`.
- Changed in place (1a tests, deliberate, R3; names unchanged): `index exports exactly the public API`,
  `the public API exposes no raw uniform or Bernoulli`.
- Added (12): `an unknown legacy value is rejected naming the valid values`, `explicit key beats the env switch; useEnv false
  ignores it` (physics/behaviour-legacy.test.mjs); `engine draws equal node:crypto over the canonical text`,
  `engineUniform rejects latent, trait, event and other-engine purposes`, `engineSequence k-th call equals engineUniform
  with [k]`, `ENGINE_PURPOSES has no duplicate and every record ID exists in V0_PARAMETER_SET.existing`, `one engine draw
  is pinned as a hex literal` (library/behaviour/engine-streams.test.mjs); `implicit rule 19 is gone: start delay and red
  willingness are independent at one seed`, `pre-g27 draw sites reproduce today's values bit for bit`, `a negative
  research seed runs in off and draws deterministically`, `off draw sites use engineUniform with the registered purpose`,
  `junctionRun pins pre-g27 whatever the package says` (research/corridor-g27-streams.test.mjs).
- T2 twins (3): the three `(g27-1b)` tests above.
- Removed: none.

Expected gate counts: tests 2669 + 12 + 3 = 2684, with every BASE name keeping its BASE result.

### Fix round 1 (review I2/I3, Ruling P1b-T2e)

`legacy` is now a required boolean in every internal draw function (`traitFraction`, the six compile functions, the
lognormal quantile site); only `CorridorWorld` (option `useEnvLegacy`), the manifest key, and test files acting as entry
points resolve the switch. Callers that compiled or drew directly now pass the flag explicitly: G15 v1 comparisons pass
`"pre-g27"`/`{ legacy: true }`, and semantic tests pass the resolved switch (fix round 2).

- Changed in place (names unchanged, same BASE result; the flag is now explicit):
  - `parity/experiment.test.mjs` `E3 R2 conforms on the A02-01 and A03-01 packages` (I3, P1b-T2c): the scene pins
    `behaviour_legacy: "pre-g27"` after the closed_loop copy, `traitFraction(..., { legacy: true })`,
    `new CorridorWorld({ useEnvLegacy: false })`.
  - `research/corridor-lane-change.test.mjs` (`roadsidePlanner`): its direct compile passes `{ legacy: true }` (no
    crossing zone, so no draw).
  - Fix round 2 (Ruling P1b-T2f, review I4): `research/corridor-g15-start-response.test.mjs`,
    `research/corridor-stop-setback.test.mjs`, `research/corridor-driver-profiles.test.mjs` and
    `research/corridor-red-behavior.test.mjs` are the entry point for their direct draws. Each resolves
    `const SWITCH = resolveBehaviourLegacy(undefined)` once, its scenes omit `behaviour_legacy`, and its direct draws
    pass `{ legacy: SWITCH }`. The default suite therefore runs these semantic tests in "off", and the legacy-switch run
    runs them in "pre-g27", as at 2338a70. Explicit "pre-g27" stays only on the T2 originals, which assert BASE literals.
    Affected: the stop-setback tests `empirical setbacks interpolate the sorted sample`, `setback draws do not depend on
    advance order`, `invalid setback specs are rejected`, `a site stop offset is geometry added to the signed residual;
    only the total is clamped at 0`, `invalid stop offsets are rejected, and signed samples need an offset` and `vehicles
    stop at the offset line plus their residual`; every g15 start-response test built on `startScene` or
    `drawnDelayTicks` except the T2 original; the driver-profile `compiler` tests; and the attempt-clock test `an attempt
    clock accrues only during eligible red time and is stable across step sizes`.
  - `library/behaviour/boundary.test.mjs` `engines import library/behaviour only through index.js, from the allowlist`
    (M3): the tautological subset check now also requires every allowlisted file to exist.
  - `research/corridor-g27-streams.test.mjs` `off draw sites use engineUniform with the registered purpose` (M1, two red
    windows) and `junctionRun pins pre-g27 whatever the package says` (lognormal start response with five quantiles).
- Added (11, research/corridor-g27-streams.test.mjs): `internal draw functions require an explicit legacy boolean`;
  `world: <site> follows closed_loop.behaviour_legacy` for driver_profile, queue_start_uniform, queue_start_quantile,
  signal_stop_setback, red_entry_willing, red_entry_attempt, stop_compliance, no_crossing_line; `a -0 crossing seed fails
  at reset in off, not at the first decision (review M5)`; `a misspelt behaviour legacy key is rejected (review M6)`.

Expected fix-round counts: tests 2684 + 11 = 2695, with every BASE name keeping its BASE result.
