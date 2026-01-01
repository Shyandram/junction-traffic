# Census, Task 4 (D14 names, D15 comfort trait)

Status: the full gate is PENDING (see the commands at the end). This census is from one partial JS-mode run
(the run was killed at 2472 of 2731 tests by a cooling stop, so it is incomplete) and from single-file runs of the
files below in both flag states.

## What changed in tests

| File | Test | Class | Old | New | Why |
| --- | --- | --- | --- | --- | --- |
| `library/behaviour/v0.test.mjs` | "v0 compiles and has exactly the 22 point masses" | own pin (name and count) | 22 entries, quantities `braking`, `bMax` | 32 entries, `max_decel_mps2`, `comfort_decel_mps2` | D14, D15 add the comfort entries and rename |
| `library/behaviour/v0.test.mjs` | sandbox bMax tests (3), `comfort_braking_default` record | own pin (name) | `bMax`, `existing.corridor.comfort_braking_default` | `max_decel_mps2`, `comfort_decel_default` | D14 |
| `library/behaviour/{parameter-set,compose,index,engine-streams}.test.mjs` | quantity and purpose names | own pin (name) | `braking`, `bMax` | `max_decel_mps2`, `comfort_decel_mps2`; quantity registry 4 to 6 | D14 |
| `library/schema.test.mjs` | BEHAVIOUR_FIELDS.corridor | own pin (name) | `{acceleration, braking, gap}` | `{acceleration, max_decel_mps2, comfort_decel_mps2, gap}` | D14 |
| `library/legacy.test.mjs`, `research/corridor-library.test.mjs` | pinned pre-migration literals | own pin (key names only) | `b`, `braking` | `comfort_decel_mps2`, `max_decel_mps2`; every value unchanged | D14; the profile row keeps the engine identifier `braking` |

No test with a behavioural pin moved. No T3 (semantic) failure occurred. The sandbox goldens did not move:
`studio/sandbox/g27-legacy-goldens.test.mjs` "renames move no sandbox golden" (new guard) passes with the Task 3 goldens
(off block, pre-g27 block and both class-mode digests).

## Why no corridor pin moves in off (R9 proof)

The v0 comfort trait is a point mass equal to the class `max_decel_mps2`, or the drawn `comfortable_braking_mps2` when
`driver_profiles` exist. So `min(braking * grip, trait * grip)` equals the old `preferredBraking` bit for bit
(`preferredBraking is bit-identical with and without profiles`: the real v0 draw against `corridorVehicleBraking` for all 6
classes, `Object.is`). Site by site, off against the old code (pre-g27 is the old code everywhere):

| D15 site | without driver profiles | with driver profiles (trait = the drawn comfort c) |
| --- | --- | --- |
| follower record (`comfort_braking_mps2`) | moves by design (U4, implicit rule 14 removed): `min(2, cap)` becomes `cap` | unchanged: old `c`, new `c` |
| C-38 (MOBIL record) | moves by design, as above | unchanged: old `c`, new `c` |
| C-23 (yield approach) | moves by design: the `min(2, preferred)` cap is gone | moves by design: the same cap is gone (`preferred` = `min(cap, c) * grip`, no longer capped at 2) |
| C-02 planner (3 sites), filtering clearance, path-conflict comfort | unchanged (trait = cap) | unchanged: `min(cap, c)` as before |
| yellow commitment | unchanged | unchanged (not a trait site) |

Yellow commitment is not a D15 site (ruling 1b-H): it reads `min(scenario comfortable_deceleration_mps2, capability)` in both modes
and never the trait; `yellow commitment does not read the comfort trait` pins this with a trait below the capability.

## Single-file runs (off and pre-g27, JS mode, all pass)

corridor-yield, corridor-yellow-commitment, amit-yellow-onset, corridor-filtering, corridor-filtering-world, corridor-path-conflicts,
corridor-lane-change (59), corridor-lane-change-demo, corridor-curved-lane-change-demo, corridor-lane-change-target-brake,
corridor-driver-profiles, corridor-driver-profiles-integration, corridor-exact-checkpoint, corridor-heavy-vehicles,
corridor-leader-braking, corridor-library, corridor-merge-guard, corridor-g27-streams (23), library/legacy, library/schema,
library/compile, studio/js/ui/library-panel, every `library/behaviour/*.test.mjs`, studio/sandbox/g27-legacy-goldens.

The partial full run had one not-ok, `library/behaviour/parameter-set.test.mjs` "compile rejects structural violations": two
leftover `braking` names. Fixed in this commit.

## Gate commands (PENDING; run on GitHub Actions or a cool machine)

Per Task 2 Step 6, in this order, after `source .junction-env/activate.sh` (Node 24), `JUNCTION_PYTHON=~/miniconda3/bin/python3`:

- JS: `env -u JUNCTION_NATIVE_CORE <SUITE> <removed-script>`
- native: `JUNCTION_NATIVE_CORE=$NB/junction_core.node <SUITE> <removed-script>` (`NB` = `.verification/g27-p1b/nbuild`, no C++ changed)
- legacy JS: `JUNCTION_BEHAVIOUR_LEGACY=pre-g27 env -u JUNCTION_NATIVE_CORE <SUITE> <removed-script>`
- compare with `.verification/g27-p1b/r17-t3.py base-js.results <run>.results` and the Task 3 close results.

Expected: the Task 3 not-ok set (K3-S1, K3-S2, K3-R1, K3-R2 todo, the summed-contacts test todo, the load-dependent `one map import`
flake) and, relative to the Task 3 close counts (JS 2731 tests), plus 2 new v0 tests, 6 new streams tests and 1 new guard
test, so 2740 tests; legacy-JS shows the same additions.
