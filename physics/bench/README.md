# Mechanics bench

The minimal bench for the mechanics line: today's physics checks as one node test against the native core. It is the equality evidence for the C++ port (`docs/superpowers/plans/2026-12-05-physics-cpp-port.md`).

What it runs:

- the four check scripts, 110 checks: `physics/check.mjs` (22), `faults-check.mjs` (22), `structure-check.mjs` (35), `ragdoll-check.mjs` (31);
- NCAP frontal crush, 11 car tests: leave-one-out and shipped log-RMS against the legacy pair (`crush-fit.test.mjs` tolerances);
- ESV-285 OW3759, the development case: target Δv at e = 0.15;
- NHTSA VEHDB 8550, the development case: striker and target Δv with the rigid impulse at e = 0.15;
- NHTSA DOT HS 808 874 braking: wet stopping distance against the 47–71 m range, regulated and legacy ABS.

`locks.mjs` holds every expected status, the layer and the source line of each tolerance as it stood on 2026-12-05. Nothing was tuned. The check scripts are locked by sha256, so editing one fails the bench until the lock is updated on purpose.

## Run

```bash
source .junction-env/activate.sh            # Node 24
export JUNCTION_NATIVE_CORE=/path/to/junction_core.node
export JUNCTION_NHTSA_REAR_DIR=/path/to/physics-validation/nhtsa-rear   # optional; default .junction-env/data/…
node --test physics/bench/bench.test.mjs
node physics/bench/run.mjs --result-json out.json [--reference report.json]   # catalog entry report-mech-bench
```

Without the 8550 archive the two 8550 rows are skipped, not failed.

## Layers

All checks run with the native core loaded, so contact, sweep, wheel forces and crush deposition run in C++. A row is `native` only when the checked code is a native kernel called directly; 4 rows are (structure-check random dents, opposite-face crush, and the wheel split). Every other row passes through JS-only orchestration and is tagged `js-only (port pending: …)`: the world step (`world.js`, `damage.js`), the vehicle step (`vehicle.js`), the ragdoll or the smoke model. Those results are the reference the C++ port must reproduce.

## Known failures (2026-12-05)

- `2000 vehicles per 0.1 s step` (check.mjs:151): wall-clock budget, 100.7 ms against < 100 ms on one pinned core at nice 19. Host speed, not physics; marked unstable.
- `braking … wet legacy ABS` × 3: the default ABS model stops in 77.1–77.7 m, outside 47–71 m. The explicit regulated mode (62.2–62.7 m) is inside.

## Spent holdouts

These were already scored in earlier work (`docs/engine-field-validation-results.md`). The bench does not read their data or run them, and they cannot be used as holdouts again:

- ESV-285 CR01001 and CR01002;
- NHTSA VEHDB 8551 and 8552.

The NCAP crush tests have no holdout partition: all 11 car tests fed the fit.

## Handover for Phase 2 (C++ port of the world step and vehicle step)

Not started here; the plan (`docs/superpowers/plans/2026-12-05-physics-cpp-port.md`) is reassigned. What it must cover:

- What moves and in what order: the `PhysicsWorld` step (substeps, time-of-impact loop, simultaneous groups, resting and overlap correction, sustained-energy ledger, wheel detachment), `damage.js` bookkeeping, and the `VehicleBody.step` demand side (brake and drive demand, load transfer, slip and relaxation). The ABI change: today JS packs `Float64Array`s per kernel call; a native world needs a persistent world handle (bodies, specs, structure, faults) instead.
- Equality proof per step: this bench (`run.mjs --reference` against `reference-2026-12-05.json`) plus the scripts' full-precision `--json` output (`structure-check`, `faults-check`, `crush-calibration`, `crush-fit`). Say per check where a tolerance is needed because floating-point order changes, and keep everything else bit-identical.
- Which JS callers switch to native, with the sandbox (`physics/traffic.js`, `studio/sandbox/engine.js`) left on JS.
- Risks. One already visible: the JS callbacks listed below (`environment`, `restitutionFor`, faults, ledger) that a native step must take as data instead.

Relevant files, as found (origin/main 57a302c):

- `physics/world.js`: step `:158-177`, substep and time-of-impact loop `:179-261`, native group packing `:56-85`, damage report `:383-407`, structural damage and tyre/steering faults `:413-448`, wheel detach `:452-477`, group solve `:575-638`, sustained ledger `:647-679`, overlap correction `:682-703`, observation `:705-749`.
- JS callbacks a native step cannot call cheaply: `environment(body)` per body per substep (`world.js:199`, `:485`, `:509`; every caller found passes a constant: `research/engine-field-braking.mjs:13`, `physics/wheel-brake.test.mjs:91`) and `restitutionFor(a, b)` (`world.js:374`, `:578`; no caller found). Also `FaultSet` (`physics/faults.js`, kernels `faults.cpp`) and the accounting ledger (`physics/impact-ledger.js`).
- `physics/damage.js`: `applyImpactDamage` `:48`, `crushDepth` `:36`, the `STIFFNESS` table assembled in `physics/library-presets.js`.
- `physics/vehicle.js`: `step` `:131`, brake capacity `mass·g·1.15` `:164`, ABS 0.92 `:216`, `:236`, native body integration `:334-353`. Kernels: `native/core/wheel.cpp`, `body.cpp`.
- Native exports: `native/core/node_binding.cpp` (method table near `:1569-1611`), `native/core/CMakeLists.txt`.
- `PhysicsWorld` callers: `research/corridor-*` demos (pile-up, structural side, motorcycle, brake fault), `research/site-crash.mjs`, `cosim/synthetic-live.test.mjs`, `port/measure/*`, `research/impact-numerics.mjs`, `research/impact-balance.mjs`, the field scripts and the check scripts.
- Survey: `docs/superpowers/research/2026-12-05-mechanics-survey.md` §4.0 and §4.2a (P-a native world step, P-b native vehicle step).

Native build used for this bench (Release, -j1, outside the shared `.junction-env/native-core`):

```bash
cd .verification/mech
flock build.lock <thermal-run> 12 82 mech -- bash -c \
  'cmake -S ../../native/core -B nbuild -DCMAKE_BUILD_TYPE=Release && cmake --build nbuild -j1'
export JUNCTION_NATIVE_CORE=$PWD/nbuild/junction_core.node
```
