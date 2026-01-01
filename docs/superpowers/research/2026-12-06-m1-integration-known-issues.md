# M1 integration: native smoke run, known issues (2026-12-06)

Branch `m1`: g27-1b-mzi at f165777 (C-MZ1 arbiter, Stage A, B1 ABI 3, B3 re-baseline), merged with g27-1b-mzi-f2 (216c968), g27-1b (c2c5836) and origin/main (with physics/bench). The B3b commits are not included.

Smoke run: one native suite on runner 30 (`m1-smoke`, commit 12fc031, 22 586 s). Totals: 3895 tests, 3745 pass, 28 fail, 39 skipped, 83 todo. The 83 todo rows (55 of them `not ok ... # TODO`, the C-MZ1 corpus, overrun and known-failure rows) are expected failures and are not counted as fail.

## Blocking issues fixed

- 11 failures, all in `port/measure/` (`m4.test.mjs`, `record.test.mjs`): `buildMeasureRecord` threw "research/corridor-world.mjs has the phase 1b marker useEnvLegacy but PHASE1B_MERGED is false". Fix: `PHASE1B_MERGED = true` in `port/measure/record.mjs` (commit df2462d). Re-ran both files locally on the m1 native build: 22/22 pass.

## Known issues (17 remaining failures, not fixed, not re-pinned)

No NaN, teleport or crash was found in the failures. Test numbers are from the smoke TAP.

Pre-existing (also failed in the c2c5836 run on the runner, so not caused by the merge):
1. 3012 `research/meso-references.test.mjs` fetch script pins both commits: git exit 128 (no network or missing clone on the runner).
2. 3881 `studio/site-import.test.mjs` map import replay: replay content differs; not investigated.

Pins and pass counts in the merged mzi/main code (4 of these also fail at f165777 on the same native build, so they come from the mzi line, not the merge):
3. 3040 and 4. 3041 `research/pet-study.test.mjs`: expected 72 vs actual 9 (and the reverse); the PET aggregates changed. Fails at f165777.
5. 3123 `research/scenario-generator.test.mjs` parking-surge: 148 of 225 background vehicles complete. A contact (background-59 vs venue-91, tick 14633) makes a road incident that stalls 34 vehicles to the end. Model contact. Fails at f165777.
6. 3177 `research/site-cross-sections.test.mjs`: the offline paired benchmark no longer shows active yielding under synchronized portal arrivals; a behaviour pin.
7. 1702 `research/corridor-merge-envelopes.test.mjs` MZ-2 K9 fidelity: one shadow step differs from the engine step in one corpus play (17.9003 vs 17.9015 m, b2 position); an alignment number.
8. 2769 `research/freeway-template.test.mjs` (from main): fewer than 15 route_completed despawns in the template run; probably the same arbiter/completion shift, not investigated.

Exploration tests (from main, run on the mzi arbiter): checkpoint and window behaviour differ, probably arbiter state not part of the saved state:
9. 2400 `exploration-checkpoint`, 10. 2477 `exploration-ltm`: resume frames differ from the uninterrupted run (3 differences).
11. 2402 `exploration-checkpoint` deferred window move after save; 12. 2465 `exploration-extension` extension during a closure: deep-equal mismatch of the saved/resumed state.
13. 2414 `exploration-ego-compare`: "the all-micro T2 ego did not finish its route".
14. 2433 `exploration-ego` C-153 unload: a kept section ends above its storage.
15. 2436 `exploration-ego` C-154 off: EgoWindowOverrun at tick 4572, pin says 4920.
16. 2444 `exploration-ego`: a window shift has deferred_ticks != 0 on the way to the goal chunk.

Reports:
17. 3512 `studio/lab/result-coverage.test.mjs`: `report-mech-bench` exits 1 (physics/bench: 1 unexpected, the `physics/ragdoll-check.mjs` sha256 lock no longer matches); `report-ankeng`, `report-ankeng-merge` and `report-ankeng-ramps` exit null (killed by the test timeout under load); `research/ankeng-vd-cli.mjs` lists units that were null and are no longer null. Pin and timeout items.
