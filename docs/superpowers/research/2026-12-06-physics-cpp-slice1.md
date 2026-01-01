# Physics C++ port, Slice 1

The persistent Node-API world owns the rigid body registry, broad phase, free motion, time-of-impact loop, simultaneous groups, overlap correction, and sustained-contact accumulation. The JS facade syncs direct body edits before stepping and applies damage between native impact groups so new hulls and detached wheels participate at the right time. It snapshots environment and pair material overrides once per step.

## Verification

Built the addon and CLI in Release under `.verification/physics-slice1/build`. Node 24.22.3 ran the bench, tests, and smokes individually on core 12 through thermal-run.

- **Bench** — 116 passed, three known legacy wet ABS failures, and two optional NHTSA 8550 rows without data across 121 checks. Two offset rows still report `approx`. The 2,000-vehicle check took 62.1 ms per step with 1,200 contacts, versus 102.0 ms with JS orchestration and the same addon.
- **Bench test** — 91 passed, one failed, two skipped, four marked todo. The ragdoll script hash differs from the bench lock at base commit `361ce8f`, causing both bench commands to exit 1. Its rows ran in the bench runner.
- **Targeted tests** — `wheel-brake` 5/5, `library-tables` 10/10, `crush-fit` 4/4, and `world` 2/2. The addon-free world run passed its shared test and skipped its native-only test.

## Differences

- **Float order below 1e-12** — The same-addon JS-world comparison found 13,031 numeric differences in `structure-check --json` (max 9.09e-13) and 13 in `faults-check --json` (max 4.44e-16). The parked car's loose-wheel crush differs by 6.94e-17 m. `crush-calibration --json`, `crush-fit --json`, `impact-numerics --json`, and `impact-balance` match exactly. The pile-up energy residual peaks at 3.27e-11 J.
- **Above 1e-12** — One parked-car contact in the structure check has a near-zero tangent impulse that differs by 2.02e-12 N·s. Its contact and damage outcomes agree.
- **Behaviour** — The locked physics statuses agree with the same-addon JS run. The frozen report's pedestrian throw changes from 13.4 m to 13.2 m on both current paths, with the same contact and settling ticks. The two NHTSA 8550 comparisons remain unverified.

The outer substep schedule, world clock, vehicle dynamics, damage and detachment decisions, faults, accounting, and observations remain in JS. The native solver uses UTF-16 ID order for simultaneous groups. The fallback uses locale order, which can change the iteration order for some IDs.

## Slice 2

The native world applies Campbell damage and local crush during contact resolution, updates the hull and corner state, and owns detached-wheel motion. The facade projects damage, parts, and loose objects back to JS.

- **Bench** — 116 passed, three known wet ABS failures, and two optional NHTSA rows without data across 121 checks. The 2,000-vehicle workload took 76.1 ms/step with 1,200 contacts, versus 62.1 ms in Slice 1. The existing ragdoll hash mismatch still returns exit 1 from the bench and bench test.
- **Targeted checks** — `world` 2/2, `wheel-brake` 5/5, `library-tables` 10/10, and `crush-fit` 4/4. The addon-free world run passed its shared test. All four JSON scripts and `impact-balance` ran successfully.
- **Float order** — 26 numeric differences in `faults-check --json` versus Slice 1, at most 2.22e-16. Structure, crush calibration, crush fit, and impact balance match exactly. Pile-up peak energy residual is 3.27e-11 J.
- **Behaviour** — Bench statuses and physics details agree with Slice 1. The frozen report's pre-existing pedestrian throw difference remains.

## Slice 3

One native call now advances the world through all vehicle and rigid substeps, including fault effects and activation. Standalone `VehicleBody.step` uses the same native dynamics through a single-body world handle. JS samples callback inputs, mirrors state, formats observations and events, and assembles the impact ledger. The JS fallback, preset assembly, broader weather model, ragdoll, and smoke remain in JS.

- **Bench** — 116 passed, three known wet ABS failures at 77.06–77.73 m, and two optional NHTSA rows without data across 121 checks. The 2,000-vehicle workload took 34.6 ms/step with 1,200 contacts, versus 76.1 ms in Slice 2. The existing ragdoll hash mismatch remains the bench and bench test's only unexpected result.
- **Targeted checks** — `world` 4/4, `wheel-brake` 5/5, `library-tables` 10/10, `crush-fit` 4/4, and `weather` 3/3. The addon-free world run passed both shared tests. All four JSON scripts and `impact-balance` ran successfully. A car and motorcycle smoke covered crosswind, grade, fault activation, and direct edits on both the native and addon-free paths.
- **Float order** — Against Slice 2, `faults-check --json` differs by at most 4.55e-13. In the structure check the loose-wheel position drifts by up to 2.82e-12 m and its secondary impact energy by 1.31e-10 J. Crush calibration, crush fit, field braking distances, and impact balance match exactly. Pile-up peak energy residual is 3.27e-11 J.
- **Behaviour** — Bench statuses, the secondary hit at 7.86 s and 8.7 m/s, detachment, and settling agree with Slice 2. The frozen reference still has the earlier 13.4 m pedestrian throw versus 13.2 m today, with contact and settling ticks unchanged.

## Pedestrian ragdoll and motorcycle rider

- `afe53bf` ports the 0.5 ms, four-pass pedestrian solver. A moving vehicle's front impact starts the ragdoll after the rigid contact. The solver uses the vehicle's kinematic front profile and supplies the pedestrian pose and segments to world observations. The replay facade uses the same native solver.
- `f22a11d` ports the rider weights, launch, flight, and sliding. The world uses a deterministic random stream keyed by motorcycle ID and crash count. Separated operators are available through `PhysicsWorld.riders()`.

### Verification

The worktree-local Release addon and CLI built with `-j1`. Node 24 ran each check on core 12 under thermal-run.

- `ragdoll-check.mjs` passed all 19 pedestrian rows and all 12 smoke rows on both the native and JS paths. The bench's ragdoll script hash was deliberately refreshed to `270b44549cb819cabbfd7fee42498c99c1a704deaf818222d08acf4b850bbd4b` after printing the selected backend. Its cases and tolerances were preserved.
- The mechanics bench had 116 passes, three known legacy wet ABS failures, two optional NHTSA rows without data, and zero unexpected results. Both pedestrian damage rows passed. The 2,000-vehicle check took 34.5 ms/step with 1,200 contacts.
- `world.test.mjs` passed 6/6 with the addon and passed both shared tests with four native checks skipped without it. The browser rider tests passed 6/6 and weather passed 3/3. Live car, SUV, and truck smokes each produced one contact and a finite, settled ragdoll. Native rider checks covered all four outcomes and verified flight, landing, and rest for the three separation outcomes.

### Differences

- With matched draws and time steps, the rider comparisons agreed on outcomes and phases. Falling and side throws differed by at most 4.44e-16 in the sampled fields. The over-the-bars case differed by up to 3.81e-9 when the JS replay placed the launch using the reported nanosecond contact time.
- For five 40 km/h pedestrian front profiles, final joint coordinates differed by up to 0.274 mm and settling time by up to 1.5 ms. Contact times and the order of recorded parts and surfaces agreed. The replay reported 13.2 m of throw on both paths, versus 13.4 m in the frozen bench reference, with contact and settling at ticks 18 and 44.
- Live native front impacts now settle the person through the ragdoll. The addon-free live world continues to use its rigid pedestrian response. The browser sandbox keeps its JS rider and fallen-bike behavior.

The pedestrian facade, pose formatting, fallback solver, replay drivers, and weather model remain in JS. The facade samples custom environment callbacks before stepping. Crosswind and the world step's friction calculations use those data in C++, so no weather module was needed for this slice.
