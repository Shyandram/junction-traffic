# G27 phase 1b Task 3 census (sandbox engine streams, D59 lengths, S-85 stop-line de-duplication)

Date: 2026-11-27, updated 2026-11-28. First status (2026-11-27): **stopped at T3**. The brief says: "If one [T1 hard gate]
fails under `"off"`, it is T3: stop and report". No test was treated at that point. Step 6 treatment under user decisions 1,
4 and 5 (2026-11-28): see "Step 6: final classes, known failures and repins" at the end of this file.

## Run

`census3-js`: JS mode (`env -u JUNCTION_NATIVE_CORE`), no `JUNCTION_BEHAVIOUR_LEGACY`, Node v24.22.3, at 5bdee1c
(the Task 3 pre-step) plus the uncommitted Task 3 engine change (committed afterwards, unchanged, as WIP commit 9258ae7).
Files: `studio/*.test.mjs studio/lab/*.test.mjs studio/sandbox/*.test.mjs studio/js/render/*.test.mjs
studio/js/ui/*.test.mjs library/behaviour/*.test.mjs <removed-script>` (runner
`.verification/g27-p1b/task3-census.sh`, not committed). Start 21:04:30, load 3.82; wall 1499 s; exit 1.
`git status --porcelain` before and after: `?? .superpowers/` only.

Counts: tests 639, pass 617, fail 22, cancelled 0, skipped 0, todo 0. BASE has no failure in any run, so the movers are
the 22 failures. The 13 new tests of this task all passed; every other name is a BASE name.

## Movers (proposed classes; the controller rules)

| # | File | Test | Proposed class | Old (BASE / pre-g27) | New (`"off"`) | Why it moved |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `studio/js/ui/director-tools.test.mjs:234` | one-way: no add-flagger marker for an obstruction on a lane without an opposite lane (crash scene) | T1 | wreck id `right-456` | no obstruction `right-456` with `needs_borrow` | The id of the crashed vehicle comes from the seeded crash run. |
| 2 | `studio/sandbox/directors.test.mjs:1595` | one-way: a flagger on a lane without an opposite lane is rejected (crash scene, wreck right-456) | T1 | wreck `right-456` blocks its lane | "the wreck blocks its lane" fails | Same seeded id. |
| 3 | `studio/sandbox/director-t1-held-out-calm.test.mjs:5` | T1 held-out seeds without distraction | **T3** | passes | seed 8: longestWait B 185.5 s, longestBetweenEntries B 191.15 s (> LIVENESS_S 165) | Liveness hard gate. |
| 4 | `studio/sandbox/director-t1-held-out.test.mjs:5` | T1 held-out seeds | **T3** | passes | seed 4: longestWait B 236.4 s, longestBetweenEntries A 183.55 / B 231.1 s, deadGo 3 (A at 435.3, 481.45, 527.6 s, "max") | Liveness hard gate. |
| 5 | `studio/sandbox/director-t1-stress-uneven.test.mjs:6` | stress 1500/600 veh/h, 900 s | **T3** | passes | seed 1: deadGo 2, longestBetweenEntries B 294.3 s | Liveness hard gate. |
| 6 | `studio/sandbox/director-t1-stress.test.mjs:7` | stress 1200/1200 veh/h, 900 s | **T3** | passes | seed 5: deadGo 5 (A at 353.75, 458.65, 561.9, 666.45, 771.45 s, "max"), longestBetweenEntries A 639.1 s, through A 10 / B 50 | Liveness hard gate. |
| 7 | `studio/sandbox/director-t1-stress.test.mjs:14` | stress 1200/1200 seed 11: the late crossing is a distracted violation | T1 (proposed) | ≥ 1 violation, all distracted | 0 violations | Asserts an event of one seeded trace. |
| 8 | `studio/sandbox/directors.test.mjs:57` | T4 golden: without directors frames and metrics are byte-identical to ef6f6c3 | T2 | `director-golden.json` (e.g. junction-flagger jsonl 04723b30…11b6) | junction-flagger jsonl 6403b8e8…8f45, metrics 812b1abd…48f8 (all scenes move) | The golden pins the trace this task changes. |
| 9 | `studio/sandbox/directors.test.mjs:181` | T1 tuning seeds: never both sides go, no contacts between directions, both sides keep moving | **T3** | passes | seed 5: longestWait B 251.35 s, longestBetweenEntries A 213.2 / B 253.55 s, deadGo 4 | Liveness hard gate. |
| 10 | `studio/sandbox/directors.test.mjs:184` | T1 tuning seeds without distraction | T2 | tuningCalm flagger approach 0 | flagger `{obstruction 0, same 0, approach 1}`, none `{obstruction 0, same 1, approach 0}` | The per-set contact pin (`director-t1-contacts.json`); the hard gates of this set pass. |
| 11 | `studio/sandbox/directors.test.mjs:1148` | T3 police overrides the lamps at J1 | **T3** (proposed) | no bad event | `[20, "contact", ["south-10", "south-6"]]` | "no contacts" is a semantic assertion. |
| 12 | `studio/sandbox/directors.test.mjs:1233` | T3 multilane: 2 lanes + bay under police, 600 s, no violations, no conflicting go, no contacts | **T3** (proposed) | no bad event | seed 7: `[159.45, "contact", ["north-75", "north-78"]]` | As 11. |
| 13 | `studio/sandbox/g26-tools.test.mjs:58` | R1 g_kin is filled only with the flag on, … | harness (proposed) | — | throws `a draw needs the agent's drawKey in "off" (D11)` | The test calls `world.bodyFor(type)` directly with no drawKey. |
| 14 | `studio/sandbox/junction-keep-clear.test.mjs:256` | B: a car does not wait for a person pinned by another standing vehicle more than 2.5 m from its path | **T3** (proposed) | the car passes | the car stops at 10.9 m before the crosswalk, `waitReason "oncoming"`, `waitFor` the held truck; "the car is past the crosswalk" fails | Placed agents only (no demand). pre-g27: truck length 11.43 m (jitter), car passes; off: truck 11.105 m (catalogue), car profile from the direct stream. |
| 15 | `studio/sandbox/junction-lanes.test.mjs:336` | 600 s at {"lanesPerApproach":3} keeps completing trips on permitted lanes | **T3** | passes | longest stretch without a completed trip 346.6 s (49 completed) | Liveness assertion. |
| 16 | `studio/sandbox/kinematics-pins.test.mjs:21` | rear-axle golden: frames and metrics pinned; junction-flagger equals junction | T2 | `fixtures-rear-axle` golden (junction-flagger jsonl 0ac95cb6…6ad2) | junction-flagger jsonl 59b1b3e0…2bf8, metrics c2d4dc6e…5e28 | Golden of the changed trace. |
| 17 | `studio/sandbox/kinematics-pins.test.mjs:47` | rear-axle class-mode digest pinned | T2 | agentRows 2197, sha256 214d78a4…efc6 | agentRows 2513, sha256 3e2c3b8d…2ec4 | Digest of the changed trace. |
| 18 | `studio/sandbox/variants.test.mjs:48` | class mode reproduces the pre-variant digest | T2 | 2204 | 2177 | Digest/row count of the changed trace. |
| 19 | `studio/sandbox/variants.test.mjs:59` | an absent vehicleDetail means class mode, in the engine and in the experiment runner | T2 | sha256 fef120c5…ce48 | d58cf5c8…3a9e | Pinned class digest. |
| 20 | `studio/sandbox/variants.test.mjs:223` | variant mode: drawn bodies follow the class shares, … | harness (proposed) | — | throws (no drawKey) | Direct `world.bodyFor(type)` call. |
| 21 | `studio/sandbox/variants.test.mjs:344` | variant draws use their own stream: a variant run with legacy-identical bodies equals the class digest | T2, check needed | fef120c5…ce48 | 89ab4918…d32ad022 | Pinned digest; whether the identity it states still holds in "off" (class mode now takes catalogue lengths, D59) is for the controller. |
| 22 | `studio/sandbox/variants.test.mjs:418` | a body is drawn once per arrival: failed room checks do not redraw it | harness (proposed) | — | throws (no drawKey) | Direct `world.bodyFor(type)` call. |

Proposed "harness" class (not in the T1/T2/T3 rule): a test calls an internal draw function that, by P1b-T2e, now takes
its key as a required argument. Proposed treatment: the test passes a test-only drawKey (`// test fixture, not a model
value`); not applied.

## Runs with the switch set

The census runs with the switch unset, so it cannot see tests that compare `runSandbox` or the worker (both
`useEnvLegacy: false`, so always the settings' flag) with a directly built world. `variants.test.mjs`,
`studio/lab/sandbox-run.test.mjs`, `studio/sandbox-worker.test.mjs` and `studio/experiments.test.mjs` run once with
`JUNCTION_BEHAVIOUR_LEGACY=pre-g27` (22:08, load 1.09): tests 42, pass 42, fail 0. No further mover.

## T3: which change drives the liveness failures

`.verification/g27-p1b/task3-t1gates.mjs` (not committed) applies every per-run hard gate of `t1Check` to every seed of
the six T1 sets, without stopping at the first failure (the tests stop at the first failing seed). 40 runs per variant (corrected 2026-11-28: the six sets hold 40 seed runs (6 + 6 + 8 + 8 + 6 + 6), not 46 as first written).

| Variant | Failing runs | Which |
| --- | --- | --- |
| `"pre-g27"` (BASE) | 0 / 40 | — (every T1 test passes at BASE, and each test checks all seeds of its set) |
| `"off"` (this task, at 31e4eb1) | 7 / 40 | tuning 5; heldoutCalm 8, 10; heldout 4, 6; stress1500_600 1; stress1200 5 |
| scratch hybrid: `"off"` with the class redrawn per attempt (`[ordinal, attempt]`), as legacy does | 4 / 40 | tuning 11; heldoutCalm 10; stress1200 1, 7 |

Recount at dca344e (D11 amendment, 2026-11-28; `task-3-diagnosis.md` "Movers at dca344e"): `"off"` fails **3 / 40**,
heldout 8 (longestWait B 497.05, longestBetweenEntries A 453.8 / B 499.8, deadGo 9), heldoutCalm 8 (longestWait B 167.05,
longestBetweenEntries B 173) and stress1200 3 (longestBetweenEntries A 373.45, deadGo 3); no safety gate fails. Only
heldoutCalm 8 is in both lists. The 7 below are the 31e4eb1 runs.

`"off"` failures in detail (gate: value; LIVENESS_S = 165 s):

| Set | Seed | Failed gates |
| --- | --- | --- |
| tuning | 5 | longestWait B 251.35; longestBetweenEntries A 213.2, B 253.55; deadGo A at 407.85, 454, 500.15, 546.35 (max) |
| heldoutCalm | 8 | longestWait B 185.5; longestBetweenEntries B 191.15 |
| heldoutCalm | 10 | longestBetweenEntries A 189.9; deadGo A at 471.45 (max) |
| heldout | 4 | longestWait B 236.4; longestBetweenEntries A 183.55, B 231.1; deadGo A at 435.3, 481.45, 527.6 (max) |
| heldout | 6 | longest 452.4; longestWait A 460.6, B 407.4; longestBetweenEntries A 467.8, B 432.45 (through A 6, B 8) |
| stress1500_600 | 1 | longestBetweenEntries B 294.3; deadGo B at 271.35, 376.65 (max) |
| stress1200 | 5 | longestBetweenEntries A 639.1; deadGo A at 353.75, 458.65, 561.9, 666.45, 771.45 (max); through A 10, B 50 |

What the runs show, and nothing further:

- S-85 is not involved: the obstacle scene's routes have no non-virtual stop line.
- The admitted class mix shifts. Spawns by class, obstacle scene, 600 s at 900/900 (seed 4) and 900 s at 1200/1200
  (seed 5): pre-g27 east motorcycles 70 and 166, cars 25 and 27; off east motorcycles 36 and 18, cars 44 and 21.
  Legacy redraws the class on every blocked entry attempt, so a backed-up entry admits whatever fits first (mostly
  motorcycles); off holds the arrival's class (Review Focus 4, brief-mandated).
- The held class is not the whole cause. Redrawing the class per attempt (the hybrid) clears the first four failing
  seeds (heldout 4, heldoutCalm 8, stress1500_600 1, stress1200 5) but fails four others, one of them (heldoutCalm 10)
  also failing in off. So under the hash streams about one run in ten to one in seven fails the liveness gates; under
  the legacy stream none of the 40 does.
- The failure looks the same in the runs I traced (heldout 4 at 440 s, stress1200 5 at 400 and 475 s): the side in
  `go` is released, its front vehicle at the stop (a motorcycle in heldout 4) has `waitReason "blocked"` (no pass
  option past the static obstacles), and the go ends at its maximum with no entry ("deadGo … max"). No wreck is in
  the zone. I stopped there: why the pass is refused is flagger and `passOption` logic, which is deciding a rule.
- The T1 gates were tuned on the legacy stream's traces (`regress/director-t1.mjs`, G19). A new stream gives new
  traces; the gates hold for all 40 legacy runs and fail for some new ones.

Other semantic movers, also not explained:

- Police (movers 11, 12) still fail with S-85 de-duplication removed (scratch) and with the per-attempt class draw.
- keep-clear B (mover 14) uses placed agents only; the car waits `"oncoming"` for the held truck. Traced: pre-g27 truck
  11.43 m, off 11.105 m (D59, no jitter), and the car's profile comes from the direct stream instead of mulberry32.
- junction-lanes 3 lanes (mover 15) passes with the per-attempt class draw.

## Stop line (S-85, R16)

- Observed pairs on the 12 distinct junction routes under `"pre-g27"`: `[106.8, 106.8, 0]` for every route (identical
  doubles), so the de-duplication uses exact equality of id and s.
- Red crossing (one car, 6 s): pre-g27 2 events / 2 violations; off 1 / 1.
- Turn-on-red (seed 7, J1 `turnOnRed`, 900 s; setting from g26-impl `batch-A-review.md:156-160`): pre-g27 stoppers cross
  `{"red": 0, "other": 19}`; off `{"red": 25, "other": 2}`.
- The obstacle scene (the T1 sets) has no non-virtual stop line, so S-85 does not touch the T1 failures.

## Step 8 performance

`.verification/g27-p1b/task3-perf.mjs` (not committed): seed 7, best of 3 in one process. BASE is the 923edb1 tree
(`git worktree` at `.verification/g27-p1b/base-923edb1`, detached), no flag key. 22:07:57, load 1.10, no M2 process.

| Case | BASE 923edb1 | HEAD `"pre-g27"` | HEAD `"off"` | off / BASE |
| --- | --- | --- | --- | --- |
| obstacle 60 s, detailed, 1200/1200 veh/h | 0.0676 s | 0.0634 s | 0.4960 s | **7.34×** (threshold 1.25×) |
| junction 120 s, defaults | 0.2932 s | 0.3009 s | 0.2547 s | 0.87× |

The obstacle case fails the threshold. CPU profile of the off run (`.verification/g27-p1b/task3-prof/`): self time
sha256 27.4 %, UTF-8 encode 7.1 % + 1.9 %, `hashInputText` 3.5 %, so about 40 % is hashing the engine-stream text.
The likely source is `engine.sandbox.perception_noise`, one SHA-256 per (tick, observed object) per agent at detailed
fidelity [inferred from the profile, not measured per purpose]. The off trace is also bigger: 32 spawns and 24280
agent-steps against BASE 21 and 18878 (1.29×). pre-g27 is within noise of BASE.

## D11 amendment: perception_noise keying (user decision 3, 2026-11-28)

**Decision.** User decision 3 (2026-11-28, ledger `progress.md` "USER DECISIONS"): change the draw of
`engine.sandbox.perception_noise` to one SHA-256 per (vehicle, tick), plus a cheap per-object mix. The `"off"` values
change. They were not yet used in any result. `"pre-g27"` is unchanged (main stream `rng`, byte-identical; guard test
`g27-legacy-goldens.test.mjs`).

**Why.** Step 8 perf. Perception noise is about 99.8 % of the engine-stream draws at detailed fidelity: about 14 per
agent-step, one per (observer, observed object). That made the obstacle gate case 8.8× BASE at 31e4eb1. The bit-identical
fast path of ruling P1b-T3b (5493334) brought it to 2.8× (seed 7) and 1.55× (seeds 1–10). The remaining cost is one SHA-256
compression per draw (task-3-diagnosis.md §2.3).

**Amended definition.** It is stated in `library/behaviour/engine-streams.js` (`TICK_MIX`, `splitmixUniform`):

- **Event key:** stays `[tick, uid]`. The engine call (`engine.js` `perceptionNoise`) is unchanged.
- **Per (vehicle, tick):** `s` = the top 64 bits (digest bytes 0–7, big-endian) of SHA-256 of the canonical text
  `["g27-engine-streams-v1",seed,"engine.sandbox.perception_noise",drawKey,[tick]]`. That is the old canonical text with the
  event key `[tick]` alone.
- **Per observed object:** u is the uid-th output (counting from 0) of a SplitMix64 generator seeded with `s`:
  - z = s + (uid + 1)·0x9E3779B97F4A7C15 mod 2⁶⁴;
  - z = (z ⊕ z≫30)·0xBF58476D1CE4E5B9;
  - z = (z ⊕ z≫27)·0x94D049BB133111EB;
  - z ⊕= z≫31;
  - u = (⌊z / 2¹²⌋ + 0.5) / 2⁵², which is `uniformFromDigest`'s map.
- **Sources:** SplitMix64 is from Steele, Lea and Flood, "Fast Splittable Pseudorandom Number Generators", OOPSLA 2014. The
  constants are those of S. Vigna's reference implementation, https://prng.di.unimi.it/splitmix64.c (public domain).
- **D11 properties kept:**
  - The draw is a pure function of (seed, purpose, subject, tick, uid), so it is order-independent.
  - It shares no stream with any other purpose.
  - The arithmetic is exact (32-bit halves, products in 16-bit limbs below 2⁵³). The bits are therefore engine-independent, as R19 requires.
- **Rule unchanged:** S-44's rule (1 ± 0.05U, a new value per pair and step, multiplying the longitudinal s and ds only, S-79) is the same.
- **Inventory:** a note was added to the S-44 row and a supplement bullet under 「既有列的補充」 of the rule inventory.

**Tests.**

- **Definition** (`library/behaviour/engine-streams.test.mjs`, watched failing first): equality with an oracle outside the
  library (node:crypto plus BigInt splitmix64) over 1,500 cases:
  - seeds 0, 1, 7, 2³²−1, 2⁵³−1 and −1;
  - five subjects, one of them non-ASCII;
  - ticks up to 2⁵³−1;
  - uids up to 2⁵³−1.
- **Determinism:** the same inputs give the same draw in any call order, on the same stream or a fresh one, including going
  back to an earlier tick.
- **One SHA-256 per (vehicle, tick):** the memo's `digests` count equals the number of (subject, tick) pairs.
- **Key and memo checks** (also watched failing first): the key must be `[tick, uid]`; `-0`, −1, 1.5, strings, the wrong
  length, NaN and 2⁵³ all throw `/eventKey/`; `reset()` keeps every value.
- **Independence** (thresholds stated before running): |Pearson r| < 4/√n with n = 100,000 pairs, for three pairings:
  - neighbouring uids seen by one vehicle in one tick;
  - uids 5 and 1000 across ticks and vehicles;
  - one uid across consecutive ticks.
- **Uniformity:** Kolmogorov-Smirnov, n = 100,000, α = 0.01, critical D = 1.628/√n ≈ 0.00515. The independence and KS tests
  are property guards: the old definition satisfies them too.
- **Sandbox trace** (`studio/sandbox/g27-streams.test.mjs`): 120 s of obstacle (detailed, 1200/1200, seed 7). Every noise
  factor of every agent, tick and observed object equals the oracle. A reference world runs in lockstep, with equal state at
  every tick and equal `metrics()`.
- **Changed test inputs:** one input row of "engine draws equal node:crypto over the canonical text" used perception_noise.
  It now uses `engine.sandbox.reroute`, because perception_noise no longer follows the canonical-text definition. The
  generic memo tests use `engine.sandbox.length_variant`.

## Step 6: final classes, known failures and repins (2026-11-28, at 4994104 values)

**Basis.** User decisions of 2026-11-28 (ledger `progress.md`):

- (1) The `"off"` T1 liveness failures are a known, pre-existing flaw. Safety gates stay hard.
- (4) Police J1 and police multilane "no contacts" are known safety defects. **1b must not merge until they are fixed or
  the user rules again.**
- (5) Keep-clear B and junction-lanes 3-lane are known. A design for S-53's swing allowance will be written for sign-off,
  and the kerb-hold wait edge (D83) goes into the T1 rule design.

The mover census was re-run at dca344e (`task-3-diagnosis.md`, "Movers at dca344e"). 4994104 draws the same values
(three trace digests identical).

### Final classes and treatment of the 22 movers

| # | Test | Class | Treatment |
| --- | --- | --- | --- |
| 1 | `director-tools.test.mjs` crash-scene add-flagger marker (wreck `right-456`) | T1 | World set to `"pre-g27"` explicitly |
| 2 | `directors.test.mjs` crash-scene one-way flagger rejected (wreck `right-456`) | T1 | World set to `"pre-g27"` explicitly |
| 3 | T1 held-out seeds without distraction | T2 (contact pin) + known liveness | Original: `t1Set("heldoutCalm", "pre-g27")`. Twin `(g27-1b)` in `director-t1-g27-held-out-calm.test.mjs`: `"off"`, with the "g27-1b" pins and K3-L1 |
| 4 | T1 held-out seeds | T2 + known liveness | As 3 (`director-t1-g27-held-out.test.mjs`) |
| 5 | stress 1500/600 | T2 (contact pin; liveness passes at dca344e) | As 3 (`director-t1-g27-stress-uneven.test.mjs`) |
| 6 | stress 1200/1200 | T2 + known liveness | As 3 (`director-t1-g27-stress.test.mjs`) |
| 7 | stress 1200/1200 seed 11 late distracted crossing | T1 (one seeded trace event) | `t1Run` with `"pre-g27"` explicitly |
| 8 | T4 golden (`directors.test.mjs`) | T2 | Original against the top-level pins with `"pre-g27"`. Twin `(g27-1b)` against `director-golden.json` "g27-1b", which also asserts junction-flagger = junction |
| 9 | T1 tuning seeds | T2 (contact pin; liveness passes at dca344e) | Original `"pre-g27"`. Twin in `director-t1-g27-tuning.test.mjs` |
| 10 | T1 tuning seeds without distraction | T2 | As 9 |
| 11 | police overrides the lamps at J1 | **known failure K3-S1** (safety) | `todo` under `"off"` only, citing K3-S1; an ordinary test under `"pre-g27"` |
| 12 | police multilane, 600 s | **known failure K3-S2** (safety) | As 11, citing K3-S2 |
| 13 | g26-tools R1 (`bodyFor` without a draw key) | harness | A test-only draw key per draw (`t:r1:<i>`) |
| 14 | keep-clear B, car and pinned person | **known failure K3-R1** | As 11, citing K3-R1 |
| 15 | junction-lanes `{"lanesPerApproach":3}` 600 s | **known failure K3-R2** | As 11, citing K3-R2, for exactly that one of the four generated tests |
| 16 | rear-axle golden | T2 | Original `"pre-g27"` against the top-level pins; twin `(g27-1b)` against `fixtures-rear-axle/director-golden.json` "g27-1b" |
| 17 | rear-axle class-mode digest | T2 | Original `"pre-g27"` (the recorded `settings` stay the procedure's); twin against `sha256_g27_1b` / `agentRows_g27_1b` |
| 18 | variants: class mode reproduces the pre-variant digest | T2 | Original `"pre-g27"`; twin against `class-mode-digest.json` `sha256_g27_1b` / `agentRows_g27_1b` |
| 19 | variants: an absent vehicleDetail means class mode | T2 | Original: the digest run is `"pre-g27"`; the `runSandbox` part is unchanged, as it is self-consistent. Twin: the digest run under `"off"` against `sha256_g27_1b` |
| 20 | variants: drawn bodies follow the class shares | harness | A test-only draw key per draw (`t:<type>:<i>`) |
| 21 | variants: variant draws use their own stream | T2 (check done) | Original `"pre-g27"` (unchanged identity) |
| 22 | variants: a body is drawn once per arrival | harness | The counting wrapper forwards the draw key |

**Note on mover 21's twin.** Under `"off"`, class mode takes catalogue lengths (D59), so the pinned class digest no longer
equals a legacy-body variant run. The twin `(g27-1b)` therefore states the same identity with one library on both sides:
with `legacyBodyLibrary()`, a variant run equals a class run, both under `"off"`. The variant draws touch no other draw.
This is a restatement of the identity, not a pin.

**Mover 7's T1 class.** It was proposed T1 in the first census, and the Task 3 rulings are treated as accepted. The test
asserts an event of one seeded legacy trace.

### Known failures

Each mark names its entry. Every mark applies under `"off"` only; under `JUNCTION_BEHAVIOUR_LEGACY=pre-g27` the test is
an ordinary test and must pass. A marked test still runs, and node:test reports it as `todo`. Assertions are unchanged.

- **K3-L1 — T1 `"off"` liveness** (decision 1).
  - Runs: **heldout 8, heldoutCalm 8, stress1200 3.** Recounted at 4994104 by `t1Check` with the list: every other run
    passes every gate, and these three fail liveness only.
  - Named in `regress/director-t1.mjs` `KNOWN_LIVENESS_OFF`, and applied only by `t1Set(id, "off")`.
  - Only the liveness gates are excused: both sides served, longest gap between releases, each side's longest wait and
    gap between entries, dead go.
  - The safety gates and invariants stay hard for these runs too: opposing, attentive violations, bad releases, both in
    zone, simultaneous go, shortGo, releasedClosing.
  - A listed run that passes liveness fails the set, so the list stays exact.
  - Evidence: `task-3-diagnosis.md` §1 (the stalled-borrow lock at the obstruction) and "Movers at dca344e" §1 (heldout 8
    is L1; the other two are unclassified).
- **K3-S1 — police J1 "no contacts"** (decision 4; safety).
  - `directors.test.mjs` "T3 police overrides the lamps at J1".
  - Evidence: `task-3-diagnosis.md` "Movers at dca344e" §2.1. A motorcycle's offset jumps at the box entry, `lateralClear`'s
    rear window is short, and there is no same-direction lateral prediction. Latent: legacy has contacts on 18/60 unseen
    seeds, off on 24/60.
  - **1b must not merge until fixed or the user rules again.**
- **K3-S2 — police multilane "no contacts"** (decision 4; safety).
  - `directors.test.mjs` "T3 multilane: 2 lanes + bay under police, 600 s, …".
  - Evidence: "Movers at dca344e" §2.2. A long vehicle's centre-point body swings its rear into the next lane, and no check
    covers the swept rear (G26 rear-axle addresses it). Latent: 15/40 seeds with contacts in both arms.
  - **1b must not merge until fixed or the user rules again.**
- **K3-R1 — keep-clear B** (decision 5).
  - `junction-keep-clear.test.mjs` "B: a car does not wait for a person pinned by another standing vehicle more than 2.5 m
    from its path".
  - Evidence: "Movers at dca344e" §2.3. S-53's swing allowance makes the car wait falsely for the angled truck, and the
    placed truck's offset is drawn. Legacy passes by 3 mm.
  - Pending: the S-53 swing-allowance design, for sign-off.
- **K3-R2 — junction-lanes 3-lane liveness** (decision 5).
  - `junction-lanes.test.mjs` "600 s at {"lanesPerApproach":3} keeps completing trips on permitted lanes", only that one
    of the four settings.
  - Evidence: "Movers at dca344e" §2.4. A false wait from S-53 for a kerbside person, then a kerb hold that
    `resolveDeadlocks` cannot see (`engine.js:734`, S-42). Latent: legacy fails 2/30, off 1/30.
  - Pending: the S-53 design, and the D83 kerb-hold wait edge in the T1 rule design.

### Repins (the "g27-1b" siblings, each generated under `"off"` at the 4994104 tree)

The `"pre-g27"` regenerations at the same tree equal the existing top-level pins byte for byte.

- `fixtures/director-golden.json` "g27-1b": `regress/golden.mjs <root> --legacy off`. junction-flagger equals junction.
- `fixtures-rear-axle/director-golden.json` "g27-1b": `golden.mjs <root> --settings '{"kinematics":"rear-axle"}' --legacy off`.
- `fixtures/class-mode-digest.json`: `sha256_g27_1b` d58cf5c8…3a9e, `agentRows_g27_1b` 2177. Snapshots stay 120.
- `fixtures-rear-axle/class-mode-digest.json`: `sha256_g27_1b` 3e2c3b8d…2ec4, `agentRows_g27_1b` 2513.
- `fixtures/director-t1-contacts.json` "g27-1b":

  | Set | flagger obstruction / same / approach | none obstruction / same / approach |
  | --- | --- | --- |
  | tuning | 1 / 0 / 2 | 1 / 0 / 1 |
  | tuningCalm | 0 / 0 / 0 | 0 / 0 / 1 |
  | heldout | 1 / 0 / 3 | 3 / 1 / 4 |
  | heldoutCalm | 0 / 0 / 3 | 0 / 0 / 1 |
  | stress1200 | 1 / 0 / 3 | 2 / 1 / 2 |
  | stress1500_600 | 0 / 0 / 1 | 0 / 2 / 2 |
- G26's `kinematics-trajectories.json` does not move: that test is not a mover.

### Open: the summed contacts gate under `"off"` (T3; no ruling covers it)

The fixture's summed gate (fix round 4 ruling: over the six sets, each class separately, flagger ≤ none) gets a
`(g27-1b)` twin over the "g27-1b" block. That is strengthening: the original reads the "pre-g27" pins and passes. Totals
under `"off"`:

| Class | flagger | none |
| --- | --- | --- |
| obstruction | 3 | 6 |
| same | 0 | 4 |
| approach | **12** | **11** |

Approach fails, so **the twin fails**. Under `"pre-g27"` the approach totals are 1 against 4.

Per seed under `"off"` (`.verification/g27-p1b/fin-work/approach-*.json`):

- flagger approach contacts occur on 10 runs (2 + 1 + 1 + 1 + 1 + 1 + 2 + 1 + 1 + 1);
- the three K3-L1 runs contribute 3 flagger and 2 none;
- without them the totals are 9 against 9.

Approach contacts rise in both arms under `"off"`: flagger 1 → 12, none 4 → 11. This is a contact (safety-class) gate, and
none of decisions 1, 4 and 5 covers it. By the mover rule it is a T3: it is reported, not loosened, not moved to legacy and
not marked.

> Note (Claude, 2026-11-30): the section below was written by Codex (2026-11-28..29). Links into `.verification/` point at gitignored local evidence on the machine that ran it; they are not in the repository. None of the prototypes described here is adopted; each implements a rule awaiting sign-off.

### Police K3-S2 receiving space and the next conflict

The private precommit guard checks the current motorcycle's candidate lateral corridor against a permitted nearby heavy vehicle's turn envelope before the motorcycle starts filtering. At 154.15 s it removes the original exposure. The original 159.45 s truck sweep contact disappears and completions rise from 99 to 193. K3-S1 still passes its untouched assertion in combination, the three legacy comparisons match, and sampled flagger and S-53 interaction rows are byte-identical. The full K3-S2 assertion still fails on a distinct eastbound-through versus westbound-left heavy pair. [Police receiving-space replay and controls](../../../../.verification/g27-p1b/police-receiving-space/README.md)

The stock deadlock recovery grants the eastbound truck a ghost at 390.00 s. With motion unchanged, the exact detector reveal reports contact at 392.75 s, when the physical rectangles first overlap. The original condition suppresses detection until 398.00 s. Withdrawing just that grant leaves both trucks physically clear but mutually waiting through the 600 s cutoff. This scoped control has 123 completions and 14 cycles. Withdrawing the general police ghost permission leaves 44 completions and six cycles. These controls retain the original failure diagnosis and establish that removal of detection suppression or withdrawal of the fallback alone cannot provide both physical clearance and liveness.

The trace points to the prior entry decision. At 355.95 s the westbound turn is already committed and waiting for the eastbound truck, whose front is still about 29.9 m before the entry line. At its 10.7 m/s and stock hard braking, stopping takes about 9.5 m. The eastbound nose enters at 358.70 s and only begins hard braking for that turn at 359.55 s. A physically valid priority transfer would need to act earlier and preserve clearance for that truck's followers and all other admitted conflicts. The formal K3 gate remains open.

### Give a committed turn the upstream clearance window

A private rule checks a true route conflict, an already committed turn conceding to a still-approaching through vehicle, that driver's measured reaction allowance and available stopping distance, and the direct follower's braking envelope. The engine retains its existing signal, movement and braking constraints. At 355.95 s this changes the eastbound truck's command from +0.128 to −1.948 m/s² before its front enters. The prior heavy pair clears. Both untouched police assertions pass. K3-S2 seed 7 completes 205 trips over 25 cycles with no reported contact. A separate moving-rectangle SAT audit still finds the earlier east-135/west-142 ghost overlap over 69 samples from 306.20 to 309.60 s. The broad physical gate therefore remains open. [Committed-turn replay and physical audit](../../../../.verification/g27-p1b/police-committed-turn/README.md)

For that earlier pair, at 270.15 s west-142 already yields while turning, but its direct dependency is the leading east-133. East-135 follows east-133 with 6.806 m left before the entry line and moves at 1.251 m/s. Its front enters at 272.50 s. The turn's direct dependency changes to east-135 at 274.05 s, after the available upstream decision. Resolving this case requires checking physical clearance of the through queue behind the already admitted leader as well as the direct wait edge.

### Keep the approaching follower outside the conflict

Two private variants check the already-admitted through leader and the next through follower. The broader hold suppressed the target collision, but seed 7 completed only 101 trips over 12 cycles and spent 299.70–600.00 s stuck in a stationary three-vehicle wait cycle. It also introduced a reported following contact in the seed 1 control. This arm fails the original multilane test and the checked liveness requirement.

The narrower hold acts at the last safe point using native braking headroom. In seed 7 it caps the approaching east-135 at 271.90 s, allowing the admitted east-133 to continue and resolving the prior 306.20 s overlap. Seed 7 completes 191 trips across 21 cycles. Seed 1 completes 208 across 24 cycles. Both stock assertion bodies have no reported contacts, but the moving-body audit still finds two seed 7 ghost-suppressed overlaps and one in seed 1. At the first seed 7 successor, the opposing movement fronts enter simultaneously at 367.50 s, the direct yield appears only after entry, and the first masked overlap is at 386.30 s. In the second, the admitted through train and left turn retarget the dependency after lead-vehicle release, and the first masked overlap is at 540.90 s. The remaining issue is safe ownership at entry and through fallback, and the physical gate stays open. [Follower control and successor traces](../../../../.verification/g27-p1b/police-through-follower/README.md)

### Reserve only stable conflicting approaches

A private police-mode reservation grants one of two truly conflicting through/turn paths, keeps the losing approach's lawful braking and follower constraints, and releases when the owner's rear clears. The broad version triggered before either diagnosed late clash and changed the encounter order. Seed 7 reported a following contact at 58.25 s and later locked in clearing, with 98 completions and 10 cycles. At the contact the stock lane-width clamp moved the already-offset heavy from lateral d = −2.930 to −1.200 m in a single tick, over eight seconds after the reservation's last cap. Its conflict with a passing rider therefore escaped the longitudinal follower proof.

A stable-lane-only version restricts both claim and hold to lateral stability through the stop. Seed 7 completes 213 trips over 26 cycles, with 15 matched claims and releases, no ghost grant, and zero measured body overlaps. Both unchanged stock police assertion bodies pass. Seed 1 completes 195 trips over 21 cycles and still has three masked moving-body overlap pairs at 301.10, 441.15 and 528.95 s, up from one in the previous follower arm. None has an active experimental reservation when it overlaps; the middle pair never participates in one. The retained scope controls reproduce their original outcomes. The full physical gate remains open and the candidate is unready for adoption. [Reservation replay and independent body audit](../../../../.verification/g27-p1b/police-entry-reservation/README.md)

### Rear clearance and shared ownership eligibility

The three stable seed 1 ghost grants were re-read before the override. Both native release probes refuse at each grant. An independent 0.075 m configuration grid follows the existing polyline segments and fixed lateral offsets, checking translating body envelopes. It finds no joint forward clearance; each vehicle can advance only about 2.25–2.48 m in the reachable grid, with roughly 6.5–7.6 m remaining to the clearance stations. This is a sampled two-body forward-path diagnostic. It excludes lateral changes and does not prove all feasible recovery motions impossible.

A private pre-entry hold for an already-admitted turn preserves that turn until rear clearance. It removes all three original stable seed 1 overlaps and completes 207 trips over 23 cycles, with one new masked overlap from a simultaneous opposing admission at 298.80 s, first visible in body geometry at 318.30 s. It also changes seed 7 from zero measured overlap to a pair admitted simultaneously at 367.50 s, first overlapping at 386.15 s, with 208 trips over 24 cycles. In both successors direct wait appears only after entry.

Sharing eligibility between the resident and pre-entry rules eliminates a contradictory claim to a held vehicle and produces zero body overlaps in seed 1. That arm completes just 121 trips and 16 cycles. It enters clearing at 355.50 s and never returns to go by the 600 s cutoff. A stopped turning vehicle waits for a pedestrian. Seed 7 retains the same 208-trip outcome and masked overlap. The separate S1 seed 7 control also changes from 11 to 10 completed trips and from one to two east-west crossings against the displayed red lamp under officer authority. It keeps four cycles, the original assertions, zero violations and zero measured overlaps. Nominal police assertion floors alone do not establish continuing clearance or physical safety. Both gates remain open. [Forward probe, resident hold and shared ownership traces](../../../../.verification/g27-p1b/police-physical-release/README.md)

### Waiting pedestrian and conservative kerb clearance

The seed 1 clearing lock exposes a distinct dependency. The turning heavy's front enters at 347.70 s. Pedestrian ped-193 appears at 356.05 s, remains stationary at the kerb, and is prevented from starting by the officer. The heavy stops at 357.30 s and continues to wait for that person. The next officer phase can only begin after the turn has cleared and does not immediately release this crosswalk.

The nominal body along the existing polyline at fixed offset has approximately 1.630 m of clearance to the waiting walker. The proposed walking-pace permission still requires clearance under a conservative steering/yaw envelope, including the rear-clear departure. Its corrected phase predicate reaches the geometric check 4,831 times from 358.50 s. The occupied envelope margin is −0.258 m and the departure margin is −1.220 m. The proof refuses all attempts. Seed 1 still has 121 trips over 16 cycles and no further go state after 355.50 s. Seed 7 still has its previous masked moving overlap and 208 trips over 24 cycles. The offset/yaw and departure proof remain the gap between the nominal path and a justified permission. [Kerb geometry and exact refusal traces](../../../../.verification/g27-p1b/police-kerb-clearance/README.md)

### Segment-local kerb clearance resolves the targeted lock

A private walking-pace proof uses local route segments and a bounded actuator and vertex allowance. It verifies positive occupied and rear-departure margins and checks the actual steering, speed and pedestrian red control through rear exit. At 358.50 s it certifies the previously blocked heavy with +0.8073 m sweep and +0.3788 m departure margins. The heavy rear clears at 374.25 s without vehicle–pedestrian overlap. Seed 1 resumes police service, completing 206 trips over 25 cycles instead of 121 over 16.

The unchanged K3-S2 gate still fails. A later, independently measured seed 1 vehicle contact occurs at 404.90 s between a filtering motorcycle and a stopped car from the same approach already on distinct movement paths. The motorcycle advances across a polyline vertex from s = 102.7956 to 103.0315 m, changing yaw from −0.02996 to −0.09740 rad at fixed lateral offset d = 1.34041 m. The body separation changes from +0.00618 to −0.04506 m and the stock detector reports the contact without a ghost grant. Seed 7 still ends with its prior masked 65-tick overlap. The original K3-S1 and legacy assertions and six sampled parked comparators retain their observed results. The candidate therefore demonstrates local pedestrian clearance while the overall physical gate remains open. [Segment-local proof and later-contact trace](../../../../.verification/g27-p1b/police-kerb-local/README.md)

### Decline a motorcycle filter offer at a turn vertex

The prospective private guard rejects the optional filter when the actual distinct same-approach turn/through route footprints cannot remain clear across a vertex and the rider can remain in the lawful queue with checked follower braking. The prior seed 1 contact is reproduced without this guard. At the 398.80 s offer for east-211, the projected footprint separation changes from +0.002827 to −0.067520 m across the path vertex. The rider has 1.615 m of queue room at 1.215 m/s and the tested native comfortable braking is 3.998 m/s². A following vehicle is checked. The intervention declines only the optional filter offer and leaves stock queue motion in effect.

Seed 1 finishes 209 trips and 25 cycles, with the stock assertion passing and zero measured vehicle or pedestrian overlaps for the 600 s run. A private causal bypass of just the target denial reproduces the original 404.90 s contact, eight unmasked overlap ticks and the earlier 206 completions. The other three guard decisions affecting that rider are retained. The kerb release remains effective. Seed 7 still finishes 208 and 24 cycles with the exact prior 65-tick masked conflict. The seeded K3-S2 physical gate therefore remains open. [Vertex offer, replay and safety controls](../../../../.verification/g27-p1b/police-filter-vertex/README.md)

### Add the losing parallel approach to its existing owner

The remaining seed 7 overlap began after a second opposing through lane entered on the same tick as an already protected left-turn owner. At 367.05 s the first through lane was held for west-174. East-184 on the adjacent opposing lane still had enough room to brake and passed the follower check. Its forecast entry was only 21.30 ms after estimated turn clear. The next tick no longer had feasible upstream stopping room. A time-only continuation reproduces the conflict.

A broader parallel reservation avoids that original overlap and introduces three other physical contact pairs. The successful ordered variant adds only a feasible conflict whose projected arrival follows the established owner's arrival. It keeps earlier projected conflicting through service intact and retains geometric release. It assigns exactly one extra claim to west-174 against east-184. West-174's front enters at 367.50 s, the rear clears at 372.90 s, and east-184 enters at 373.65 s. The pair's minimum sampled separation is 3.71448 m.

The complete private replay reaches 214 completions and 26 cycles in seed 7 and preserves seed 1's 209 and 25. Both have zero observed moving overlaps and no ghost grants. The actual original stock K3 assertion bodies execute successfully under off and legacy, with tracked known-failure metadata unchanged. The prior kerb proof, exact S-53 controls and scoped legacy evidence remain intact. [Ordered parallel admission and controls](../../../../.verification/g27-p1b/police-parallel-entry/README.md)

The complete paired obstacle matrix was independently re-simulated under the composed arm. Forty flagger and forty no-flagger outputs are byte-identical to the earlier joint rehearsal, and each opened fixture world asserts that the police-only behavior is inactive. The observed contact totals are approach 3 ≤ 11, obstruction 3 ≤ 6 and same-side 0 ≤ 4. All existing numerical bounds pass, with the longest eligible entry gap 161.30 s against 165 s. Replaying the unmodified stock gate helpers preserves the prior stale fixture pin and known-liveness mismatches. The checked-in approach pins still compare 12 > 11. Thus the scratch physics and original numerical acceptance establish an adoption candidate. The official gate metadata and production integration require their existing review and approval.

### 2026-11-29 Private composition review and additional police seeds

The exact stock fixture callers were wired to the explicit per-world review constructor in a scratch extraction. The original K3 police bodies run with the existing TODO metadata and pass as ordinary assertions with the proposed metadata. Passive checks of those exact named worlds again find zero sampled overlaps or ghost grants. The two exact S-53 bodies pass, and the absent option preserves pristine event and frame hashes in police, flagger and no-flagger arms. The explicit legacy and rear-axle controls also preserve their archived results. The original off-mode summed check still fails 12 > 11 on its existing pins. The proposed pinned sums pass with 3 ≤ 11, 3 ≤ 6 and 0 ≤ 4.

A wider 600 s police multilane sweep rejects broader use. Seeds 2, 3 and 5 have sampled physical overlaps, while seeds 4 and 6 are clean. Seed 5 produces a new unmasked stock minor contact at 477.15 s. Both vehicles have committed to the same left-turn route when the truck rear swings across a native heading vertex into the stationary following motorcycle. Separation changes from +0.26580 to −0.28637 m in one step. The same pair is over 27.74 m apart in the ordinary no-option run at that clock. A separate masked pair exists in that run later. The candidate's new contact reproduces in a clean patch rebuild and blocks broader adoption. [Stage patches, hashes, negative witnesses and verifier](../../../../.verification/g27-p1b/private-composed-rehearsal/README.md)

The targeted read-only reconstruction finds the earliest pair-specific decision at 459.80 s, when the rider accepts a borrowed swerve around the same-route truck. The existing rear release station is still 2.500 m ahead when the rider would first commit at the stop line. A later measured stop remains feasible at 465.15 s with one immediate follower checked, but misses the nominal margin one step later. A conservative conditional two-body sweep from that stop gives +0.406 m separation through the remaining truck movement within the documented pose bounds. This calculation applies to the pair and the stated bounds. [Precommit timeline, swept SAT and verification](../../../../.verification/g27-p1b/private-composed-rehearsal/seed5-rear-sweep/REPORT.md)

All six direct stock T1 bodies finished with the proposed scratch metadata. Under checked-in metadata, tuningCalm passes and five bodies fail the existing contact pins or known-liveness list. All six original legacy set bodies and the separate legacy stress seed-11 distraction assertion pass. The narrow flagger and S-53 adoption evidence is now runnable as ordinary stock gates in scratch. Broader police activation remains blocked by the expanded physical audit.

A new full-traffic causal check declines only the observed borrowed option for the fixed seed-5 rider and truck. One refusal is followed by the same swerve 0.05 s later and retains the contact. Declining all seven offers for the pair from 459.80 to 460.10 s yields zero sampled physical overlaps, stock-reported contacts or ghost grants over 600 s. Both actual trips complete and totals rise from 170／24 to 196／25. Two runs per arm match apart from the added logging fields. The hard-coded actor pair is a causal control. A generalized rule and the adverse seeds 2 and 3 still require model work and verification. [Exact replay, controls and verifier](../../../../.verification/g27-p1b/private-composed-rehearsal/seed5-targeted-offer/REPORT.md)

### 2026-11-29 Same-route borrow guard and separate residuals

The private world now declines a new optional same-route motorcycle borrow under police green when the heavy vehicle's rear sweep at a native route vertex exposes an incompatible borrowed pose and the native own and follower stopping screens permit the decline. The test uses no vehicle or seed identifiers. Seed 5 matches the fixed-pair treatment, including seven declined proposals, both actual trip exits, 196 trips over 25 cycles and zero sampled moving overlaps. The other six paired outputs match exactly after removing the mode label. Exact original K3 and S-53 bodies and the scoped parity controls pass. A clean source reconstruction separately matched seeds 2, 3 and 5 byte-for-byte.

Seed 2 still has two masked physical conflicts after the native reservation declines at predicted separations of 64.4 and 200.5 ms. Seed 3 still has a reported touch at the movement-entry lateral clamp and a separate masked conflict involving a through follower that the stable reservation never sees as eligible alongside the already committed turn. The tested geometry guard is independent of these mechanisms. [Seven full replays, exact controls and residual traces](../../../../.verification/g27-p1b/police-same-route-borrow/README.md)

### 2026-11-29 Joint dependency reservation and movement-entry guard

An independent single-world composition of the same-route borrow guard, the deferred borrowing-follower entry decision, and the car entry-clamp guard was replayed for all seven 600-second police seeds. The original K3 and S-53 assertions and explicit legacy K3 comparison pass. The recorded vehicle outcomes for seeds 1, 4, 5, 6 and 7 are exact. Seed 2 reaches 196 trips and 26 cycles with no reported contact or sampled footprint overlap and exactly matches its isolated candidate. The second recorded seed-2 lock allowed its stopped loser to resume when the follower brake predicate later refused. The observed pair remained separated, so the result still needs enforcement evidence.

Seed 3 exactly reproduces the separate clamp candidate, 193 trips and 24 cycles. It removes the original contact and masked pair, leaving one later north-149 / south-150 through–turn overlap over 80 moving samples. Across the seven joint runs the engine reported zero contacts, while physical inspection still finds that one masked pair. This preserves the formal failure until it and the partial lock are resolved. [Joint replays and verifier](../../../../.verification/g27-p1b/joint-seed2-seed3/REPORT.md)

The earlier pass-gate revision holds both measured seed-2 losers upstream through geometric rear clearance with no failed stop, follower or scope check in either full window. The revision independently reproduced both named controls and the seven combined runs. Seed 3 remains exactly the same. Its passive trace identifies the last valid resident hold at 338.65 s, followed by the first follower's projected gap of 0.498640 m against the 0.50 m screen. One tick later the through head itself cannot stop. An exact-pair control starting at the first certified native-head window, 336.20 s, delays front entry 1.10 s. The follower veto still occurs, and the same 80 masked overlaps remain. This leaves a measurable requirement to resolve the following queue jointly or achieve physically verified forward clearance. [Earlier combined guard](../../../../.verification/g27-p1b/joint-seed2-seed3/early-passgate-composition/REPORT.md) · [Remaining resident cycle](../../../../.verification/g27-p1b/seed3-resident-cycle/REPORT.md)

### 2026-11-29 Coupled queue response and independent adoption review

The no-ID queue response keeps the certified through head and following queue together while a committed turn clears. It preserves the native desired gaps and stops only fresh optional passes among current queue members. In the scoped causal check, queue braking alone allows a fresh filter after three steps and produces two masked pairs. With optional passes held during the window, the same queue maintains all 157 steps to observed rear clearance. The smallest measured gap above the relevant trailing driver's desired gap is 0.043 m. The original 600-second seven-seed comparison has zero reported contact, sampled physical overlaps and ghost grants. Seed 3 completes 194 trips over 25 cycles, and K3 ordinary, pre-G27 legacy, and S-53 exact assertion bodies pass.

An independent reconstruction verifies the seven and adds five paired exploratory seeds. Seed 8 clears both prior physical pairs and completes 224 instead of 217. Seed 9 retains a masked crossing pair, seed 11 a stock-reported car/motorcycle touch and rider pair, and seed 12 its prior no-overlap ghost grant. The full test does not support broader activation. [Twelve paired police replays](../../../../.verification/g27-p1b/coupled-queue-expanded/REPORT.md)

A separate reconstruction keeps the flagger and S-53 constructor options, test callers and proposed fixture metadata independent. Eight fresh flagger/no-flagger pairs pass the original numerical checks. The original three police worlds remain exact to the authoritative base across event, actor and frame digests under either or both split options. The unchanged stock K3 police outcomes remain distinct from the privately repaired police composition, and the existing merge/approval decision still applies. [Split adoption boundary](../../../../.verification/g27-p1b/split-adoption-boundary/README.md)

### 2026-11-29 Twelve-seed composition and residual noncontact releases

The resident handoff retains a stopped through head when the same-route successor is already committed, decelerating under its native box wait, and has measured forward clearance. Seed 9 remains held from 542.65 to observed rear clear at 548.20 s, 111 checked steps. The nested-borrow screen instead declines the original seed-11 car offer at 506.35 s when the native geometry exposes the waiting motorcycle. The joint replay gives 214 and 221 trips and 24 cycles, respectively. The other ten exact outcome records match. All 12 have zero stock contacts, sampled vehicle and vulnerable-road-user overlaps, conflicting greens or control violations. K3 ordinary, explicit pre-G27 K3 and S-53 exact assertions all pass.

An unrelated ghost remains in each of seeds 9 and 12. Both affected pairs physically exit. Over the five recorded seconds following each grant, the smallest sampled margins are 0.0820 and 0.0716 m. Independent interval subdivision gives positive bounds of 0.0134 and 0.0341 m under recorded-center and shortest-yaw interpolation. These retrospective results identify a candidate physically certified forward-release case. Neither native ghost behavior nor formal activation changed. [Full combined trials and two remaining grants](../../../../.verification/g27-p1b/police-twelve-composition/REPORT.md)

### 2026-11-29 Physical forward release replaces the last two sampled ghosts

The private segment-locked forward check at the native deadlock threshold independently certifies the prepared crawl and brake alternatives against the live nearby bodies. All 12 replays now have zero stock contacts, sampled overlaps, control violations or ghost grants. Trip counts, cycle counts and phase transitions remain exact. The two former grants reproduce byte-for-byte in a clean rebuild, with 79 and 66 prepared decisions and minimum swept SAT lower bounds of 0.0761 and 0.0351 m. Obstacle and moving-pedestrian controls reject unsafe motion, and all seven named K3, legacy and S-53 assertions pass. Recovery outside the tested prepared-tick envelope and formal adoption remain open. [Forward-release archive](../../../../.verification/g27-p1b/police-forward-ghost/REPORT.md)
