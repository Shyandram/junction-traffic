# v0.5 T5, T8 and T11: gates for the eight remaining interchange types (2026-12-09)

Plan: `docs/superpowers/plans/2026-12-08-v05-long-distance-benchmark.md`, Tasks 5 (ddi, spui, double_c), 8 (basketweave, cloverleaf_cd) and 11 (stack, turbine, directional_y). The controller merged the three tasks because the T2b probe (`docs/superpowers/research/2026-12-09-v05-interchange-probe.md`) showed that every type already builds, loads and runs. This one document replaces the plan's `2026-12-09-v05-interchanges-a.md`, `-b.md` and `-c.md`.

Code: `research/v05/interchange-run.mjs` (runner, gate rows, one-run-at-a-time CLI), `research/v05/interchange-run.test.mjs` (8 tests, JS only), `research/corridor-native-freeway-interchange-v05.test.mjs` (27 tests, needs `JUNCTION_CORE_CLI`). Template rule `entrance_gap_policy` in `research/freeway-rules.mjs` and `research/freeway-template.mjs` (register row W-09). Nothing in `native/`, `research/v04/*`, the fixtures, demand, signal timing, geometry or any constant was changed.

## 1. Controller decisions (vetoable by the user)

- **D-a. Gates for all eight types, T5, T8 and T11 together.** T11's types (`stack`, `turbine`, `directional_y`) are gated **without** building C-182 (left-side transfers, W-07) or C-185 (two-lane ramp transfers, W-06). The probe shows their fixtures never ask for those behaviours (probe section 3.3): the two ramp lanes are separate lanes with separate successors, and the left exit is a chain of lane-index zones. A pass here says that the fixtures as built run on the C++ core without a stall, contact or cap violation. It does **not** say that a car could change between two ramp lanes, or that a left-side rule exists. W-06, W-07 and W-08 stay unbuilt and unsigned.
- **D-b. Entrance gap policy, default off.** New template rule `rules.entrance_gap_policy: "off" | "relative-braking-v1"` (register row **W-09**, unsigned, default off). It is the V-15 mechanism (`exit_gap_policy`, `research/freeway-template.mjs`, the `gapPolicy` line in `required`) applied to the required zones whose owner is an entrance (a dead-end acceleration lane, or a weave join). Map data only: it writes the core's existing per-zone `gap_policy` field; no native change. It is refused without a `closed_loop.freeway` block, like V-15. It is **not** part of the recommended configuration (`rec`); the controller decides whether it becomes part of it.
- **D-c. Report everything.** A failing gate is reported with its mechanism. Demand, signal timing, geometry and constants are untouched.

## 2. Conditions

- Core: the v05 integration build, read-only (`.worktrees/v05/.verification/v05/nbuild/junction_core_cli`). No rebuild.
- `rec` = the v0.4 recommended configuration (final gate section 5): `closed_loop.freeway { version "g12-v1", required_room "relative-braking-v1", missed_exit_scope "exit-zones" }`, template rules `missed_exit_scope "exit-zones"` and `exit_gap_policy "relative-braking-v1"`, arrivals with the missed-exit continuation. `rec+entrance` = `rec` plus `entrance_gap_policy "relative-braking-v1"`.
- Fixture demand, 600 s (6,000 ticks), 180 s of demand. Every row is two runs of the same package (A2 compares the sha256 of the whole stdout stream). One run at a time under `thermal-run 12 82`, started below 70 C Tctl (peak 79 C, below the 82 C kill; a parallel probe was running).
- Gates: the v0.4 A1 to A6 (`research/v04/interchange-gates.mjs`, unchanged). The 600 s drain is report only.

## 3. Gate table, `rec` (seeds 1 / 2 / 3)

| type | A1 to A6 | completed of admitted | exits taken of exit-bound (%) | mean through-lane speed / limit | drain at 600 s (report only) | other |
|---|---|---|---|---|---|---|
| `ddi` | pass / pass / pass | 442/448, 441/441, 437/447 | 67/275 (24), 66/274 (24), 66/266 (25) | 0.960, 0.962, 0.963 | fail (6), pass, fail (10) | 1 `red_overrun` per run |
| `spui` | pass / pass / pass | 305/361, 283/354, 288/349 | 61/184 (33), 59/170 (35), 60/173 (35) | 0.971, 0.972, 0.977 | fail (56), fail (71), fail (61) | 142 to 168 exempt (queue, signal) stall episodes per run |
| `double_c` | pass / pass / **A4 fail** | 412/419, 403/408, 410/412 | 65/273 (24), 67/246 (27), 68/263 (26) | 0.963, 0.961, 0.962 | fail (7), fail (5), fail (2) | 3 to 5 `downstream_queue_overrun`, 1 to 5 `red_overrun` per run |
| `basketweave` | pass / pass / pass | 120/120, 117/117, 111/111 | 20/54 (37), 17/34 (50), 21/43 (49) | 0.984, 0.974, 0.985 | pass x3 | |
| `cloverleaf_cd` | pass / pass / pass | 321/321, 298/298, 310/310 | 92/130 (71), 88/109 (81), 83/110 (75) | 0.983, 0.986, 0.987 | pass x3 | |
| `stack` | pass / pass / pass | 554/554, 540/540, 539/539 | 131/301 (44), 146/319 (46), 132/284 (46) | 0.972, 0.971, 0.972 | pass x3 | 2 `lane_change_target_overrun` on seed 2 |
| `turbine` | pass / pass / pass | same counts as `stack` | same as `stack` | 0.972, 0.971, 0.972 | pass x3 | same as `stack` |
| `directional_y` | pass / pass / pass | 225/225, 196/196, 210/210 | 44/103 (43), 33/69 (48), 41/82 (50) | 0.980, 0.980, 0.984 | pass x3 | 6 and 3 exempt stall episodes on seeds 1 and 3 |

Every run: A2 holds (two runs, equal stream hash), 0 `contact` and 0 `tolerated_touch`, no teleport, conservation holds, no speed or class violation. Counts and hashes equal the T2b probe's (seed 1 hashes, first 12 hex: ddi 99a359ae8132, spui 3aa8d6167b79, double_c 420bbe8bd801, basketweave 58e00f0f4d2c, cloverleaf_cd 13695e857be5, stack 3bfd4c60b016, turbine 7184671bac8f, directional_y e357b45a43f3), so the template change moves nothing when the new rule is off.

Exit success (24 to 81 per cent of exit-bound cars) is not a gate; the others take the counted missed-exit continuation (v0.4 limit, not investigated here). Signalised types (`ddi`, `spui`, `double_c`) leave cars on the network at 600 s on most seeds, as the v0.4 diamond does.

## 4. The `double_c` result

| config | seed 1 | seed 2 | seed 3 |
|---|---|---|---|
| `rec` | A1 to A6 pass | A1 to A6 pass | **A4 fail** (1 stall, 148.7 s on `WB-ramp-e1`, wait reason `required_lane_change`) |
| `rec+entrance` | A1 to A6 pass | A1 to A6 pass | **A1 to A6 pass** (0 stalls, completed 410/412 as in `rec`) |

- Failure mechanism in `rec` (probe section 3.2): the entrance zone `WB-req-e1` carries no `gap_policy`, so it keeps the fixed 1.0 s room (124.2 m at 27.8 m/s) against a target stream with a mean headway of about 4 s. It is a wait for a 124 m hole, not a deadlock.
- With `entrance_gap_policy` the same zone has `gap_policy "relative-braking-v1"` and the seed 3 wait does not reach 60 s. Hashes `rec+entrance`: seed 1 6a56e7895af2, seed 2 72a528a22fe3, seed 3 9c5ed78c0c16 (A2 holds).
- The rule is not tuned: one named value of an existing mechanism, run once per cell. Seeds 1 and 2 did not fail before, so the result is one fix on one failing cell; three seeds are not a statistical statement.

## 5. Gate table, `rec+entrance` against `rec`, seed 1 (all types) and `double_c` seeds 1 to 3

| type, seed | A1 to A6 | completed | exits taken | through speed ratio | drain | `lane_change_target_overrun` (rec -> rec+entrance) |
|---|---|---|---|---|---|---|
| `ddi` 1 | pass | 442/448 (same) | 67 (same) | 0.960 (same) | fail (6) (same) | 0 -> 6 |
| `spui` 1 | pass | 305/361 (same) | 61 (same) | 0.971 (same) | fail (56) (same) | 0 -> 1 |
| `double_c` 1 | pass | 412/419 (same) | 65 (same) | 0.963 -> 0.964 | fail (7) (same) | 0 -> 14 |
| `double_c` 2 | pass | 403/408 (same) | 67 (same) | 0.961 -> 0.962 | fail (5) (same) | 0 -> 5 |
| `double_c` 3 | **A4 fail -> pass** | 410/412 (same) | 68 (same) | 0.962 (same) | fail (2) (same) | 0 -> 8 |
| `basketweave` 1 | pass | 120/120 (same) | 20 (same) | 0.984 (same) | pass | 0 -> 1 |
| `cloverleaf_cd` 1 | pass | 321/321 (same) | 92 (same) | 0.983 (same) | pass | 0 -> 7 |
| `stack` 1 | pass | 554/554 (same) | 131 (same) | 0.972 (same) | pass | 0 -> 6 |
| `turbine` 1 | pass | 554/554 (same) | 131 (same) | 0.972 (same) | pass | 0 -> 10 |
| `directional_y` 1 | pass | 225/225 (same) | 44 (same) | 0.980 -> 0.981 | pass | 0 -> 6 |

- Every `rec+entrance` run passes A1 to A6 and A2. Completed counts, exit counts, `red_overrun`, `downstream_queue_overrun` and the drain verdict are the same as in `rec` in every row.
- The one visible cost: `lane_change_target_overrun` events (a counted core event for a lane-change target-spacing overrun, not an A3 contact) go from 0 to 1 to 14 per run on the entrance-bearing types. The v0.4 exit rules showed the same direction (T15 gave 3 to 6 per interchange run with `room+gap`, `docs/superpowers/research/2026-12-08-v04-final-gate.md`). No gate reads that event.
- Stream hashes `rec+entrance` seed 1 (first 12 hex): ddi ce7cc285d27e, spui c1ec28a7ed81, basketweave 8d19b1ff7371, cloverleaf_cd 8df1ee133ced, stack 3b7c9b32000d, turbine 3f810032b2f3, directional_y 5928b238ef0d.

## 6. Recommendation for the controller

Not applied. The numbers say: `rec` passes 23 of 24 cells; `rec+entrance` fixes the one failing cell and changes no completion or exit count anywhere it was run, at the cost of more `lane_change_target_overrun` events. If the controller wants the eight types to pass A1 to A6 on seeds 1 to 3, `entrance_gap_policy` is the smallest known way. If the rule is not adopted, `double_c` stays at A4 fail on seed 3 with the stated mechanism (the registry status for it is the controller's edit: this task did not touch `research/freeway-template-registry.mjs`). Seeds 2 and 3 of the other six types were not run with `rec+entrance`.

## 7. Neutrality

- `node research/v04/neutrality-pin.mjs --check`: 14 identical. `node research/g32/v1-neutrality-pin.mjs --check`: 7 identical (on the v05 integration build, after the template change).
- Packages without the new rule are byte-identical: the `rec` stream hashes equal the T2b probe's hashes (taken before the change) wherever the probe document lists them (the eight seed 1 hashes and `double_c` seed 3); the test `v05 the v05 runner without the entrance rule streams the same bytes as the v0.4 runner` compares the v05 and v0.4 runners on `ddi` seed 1; the JS tests show that `entrance_gap_policy` absent or `"off"` leaves the built scenario byte-identical, and that `rec` scenarios of all eight types equal the v0.4 builder's.

## 8. Tests

- `node --test research/v05/interchange-run.test.mjs`: 8 pass (no core needed): the rule is optional and validated (`Invalid entrance_gap_policy: ...`), writes `gap_policy` on entrance zones only, is refused without a `closed_loop.freeway` block, changes only `gap_policy` fields on all eight types, and `gateRow` names a failing gate and its stall mechanism.
- `node --test research/corridor-native-freeway-interchange-v05.test.mjs` (with `JUNCTION_CORE_CLI`): 27 tests, 26 pass, 0 fail, 1 todo. The todo is `double_c` seed 3 with `rec` (A4, the mechanism in section 4). Also: stream hash stable across two runs for every type, v05 runner equals v0.4 runner bytes, `double_c` seeds 1 to 3 pass with `rec+entrance`.
- Targeted existing tests re-run after the template change, all green: `freeway-rules`, `freeway-template-registry`, `freeway-template`, `freeway-template-v04`, `freeway-template-t5b`, `freeway-template-f1`, `corridor-native-freeway-exit-lc`, `corridor-native-freeway-missed-exit-scope`, `v05/interchange-probe` (150 tests, 145 pass, 0 fail, 5 pre-existing todo).

## 9. Not done

- No C-182 or C-185 rule (D-a); W-06, W-07, W-08 unbuilt. `directional_y`, `stack` and `turbine` are shown to run, not shown to model a left-side or two-lane-ramp transfer.
- Seeds 1 to 3 and the committed demand only, one demand level, 600 s. No higher-demand or heavy-vehicle run.
- `research/freeway-template-registry.mjs` `GATED_STATUS` is not edited (the controller does that in T12).
- No SUMO run; the 14 SUMO differences of v0.4 section 4 are not revisited.

## 10. Reproduce

```
source .junction-env/activate.sh   # Node 24
export JUNCTION_CORE_CLI=<nbuild>/junction_core_cli JUNCTION_NATIVE_CORE=<nbuild>/junction_core.node
<thermal-run> 12 82 v05a -- node research/v05/interchange-run.mjs --out rows.json --configs rec --seeds 1,2,3
<thermal-run> 12 82 v05a -- node research/v05/interchange-run.mjs --out ent.json --configs rec+entrance --types double_c --seeds 1,2,3
node --test research/v05/interchange-run.test.mjs
<thermal-run> 12 82 v05a -- node --test research/corridor-native-freeway-interchange-v05.test.mjs
```
