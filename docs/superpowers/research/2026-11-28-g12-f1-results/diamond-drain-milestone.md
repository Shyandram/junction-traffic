# G12 F1 Task 5 diamond drainage milestone

## Committed gate result (2026-11-30, U8 α)

The committed Task 5 drain test runs the committed fixture `research/g12-interchanges/diamond.json` at seed 1 with `closed_loop.required_successor_transfer_routes: true` (Task 4b, U6 a). It admits for 180 s and drains to H = 600 s (U8a). JavaScript and native give the same result:

| Scheduled | Admitted | Completed | Last completion | Active at 600 s | Footprint overlaps | Replay |
| ---: | ---: | ---: | ---: | ---: | ---: | --- |
| 457 | 457 | 176 | 599.5 s | 281 | 0 | two runs `deepEqual` per frame |

The hard gate fails. Under U8b (α) the test keeps its strict assertion and is marked `todo: 'U8 (α): fails the hard gate — admitted 457, completed 176, last completion 599.5 s'`. Demand, signal plan, geometry and horizon were not changed because of this result. The completed count matches the original all-OD private replay below (241 − 65 = 176).

Everything below this section is Codex's private comparison. None of its layout or timing variants is adopted (ruling F1-C2). The plan cites its numbers only as decision evidence for U8.

At the receiving-split milestone, the best 600 s result completed 241 of 457 trips, 41 more than the prior West ramp pocket and 65 more than the original all-OD private replay. The exact 457 realized admissions are preserved, through the last at 192.5 s. Every trip completed by the prior West pocket still finishes. Both backends produce byte-identical replay evidence, and a second JavaScript replay matches. The physical audit reports zero overlaps across 6,000 sampled frames and 5,886 selected swept intervals, zero inconclusive intervals, and zero violations of the existing signal, ownership and route checks.

The formal Task 5 milestone still requires every admitted vehicle out by 600 s, with deterministic replay and zero footprint overlaps in JavaScript and native. The official fixture still lists all-OD drainage as a TODO. The result below is a private physical layout comparison and leaves that acceptance item open.

## Matched 600 s comparisons

| Diamond replay arm | Completed | Active | Realized admissions compared with the West pocket |
| --- | ---: | ---: | --- |
| West ramp pocket | 200 | 257 | Baseline |
| North receiving split | 216 | 241 | Exact |
| Both receiving splits | 241 | 216 | Exact |
| Both receiving splits and East ramp pocket | 241 | 216 | Exact |
| Short protected rounds and West pocket | 220 | 237 | Exact |
| Short protected rounds and both receiving splits | 241 | 216 | Exact |
| Queue-responsive protected phases and West pocket | 195 | 262 | Exact |
| Straight movement follow reservations and West pocket | 192 | 265 | 26 vehicle admission records differ |

All rows include the full 457 admissions. The short protected rounds hold 7.5 s green, 3 s yellow and 2 s all-red per phase after 225 s. They improve throughput on the single-pocket layout. On the split layout they change which vehicles finish and leave total throughput unchanged. The same shorter schedule raises 199 to 217 on seed 2. On seed 3 it raises 176 to 178 when activated at 525 s after the last actual admission. Both comparisons preserve all actual admissions. The queue-responsive arm uses legal 15 s blocks after 225 s, selecting from the same protected groups by previous-step queue heads, receiving room and phase age. That arm completes four new IDs and loses nine of the prior 200. Adding conservative same-movement follow reservations to straight movements results in two simultaneous owners on each tested straight, but completes two new IDs and loses ten. Both smaller comparison arms have matching backend results and clear the same private physical checks.

## Alternate demand checks

| Demand seed | West pocket alone | Both receiving splits | Changed actual admission records |
| --- | ---: | ---: | ---: |
| 1 | 200 / 457 | 241 / 457 | 0 |
| 2 | 199 / 451 | 250 / 451 | 0 |
| 3 | 176 / 457 | 222 / 457 | 6 |

Both extra seeds preserve every original completed ID, the full requested demand, and all admitted vehicle IDs. In seed 3, six northbound entry times change and the last actual admission moves from 478.7 to 403.5 s. The observed completion gain for that seed therefore includes the changed intake timing. Both extra seeds produce identical JavaScript and native results across all 6,000 steps and pass the same physical, signal, ownership and route checks.

## Physical bottleneck after the split

At each terminal, the through movement gets a separate receiving approach with a 50 m taper and a 3.5 m lane offset. The existing approach serves the cross-left movement. The stock fork conflict reservation controls shared geometry. The change preserves the original West ramp pocket, movement IDs, protected phase schedule and clearance intervals.

Stopped red heads with stopped green-followers occupied the shared receiving approach for 41.3 s at North and 39.6 s at South after 225 s. The corresponding blockage disappears on the separated approaches. North through and cross-left front entries increase from 16/16 to 26/23. South through and cross-left increase from 14/16 to 26/27.

At 600 s, 216 vehicles remain active. Of these, 185 ramp trips have yet to pass the first terminal turn, comprising 100 from the East off-ramp and 85 from the West off-ramp. In the full run, 25 of 84 required West off-left fronts and 35 of 103 East off-left fronts pass. The optional East ramp pocket preserves the same completion IDs and movement entries. The remaining throughput gap is concentrated before the first protected ramp movement.

For a separate diagnosis, extending the exact 200-trip West-pocket replay with no added demand matches every admission and the entire 600 s checkpoint. Repeating the settled terminal schedules after the original horizon yields 255, 292, 341 and 385 completions at 900, 1,200, 1,500 and 1,800 s. At 1,800 s, 72 trips are still active. The replays match across backends and report zero overlap or inconclusive samples.

## Follow-up through 261 completions

On the original 457-trip demand, certified same-curve following for both first protected off-left ramp turns moves the 600 s result from 241 to 258. It adds 19 completion IDs and displaces two. The South-only arm finishes 251 and preserves all prior completions. Both full geometry and timing comparisons preserve every admission.

Releasing the receiving forks at their calculated body-clear positions then increases 258 to 261 with no displaced completions. A conservative projected footprint bound and one full tick of travel support the shorter reservation endpoints. Paths, signal indications and admissions match the 258 control. JavaScript, native and an independent JavaScript repeat match byte for byte. All 6,000 frame and 5,886 selected sweep checks have zero overlaps or inconclusive results.

Of the 196 unfinished trips, 151 remain before their first ramp turn. On the measured prefix and signal calendar, 97 or more are already beyond the 600 s deadline by 525 s even with optimistic travel and no later capacity constraints. The formal 457-trip gate requires earlier ramp discharges and compatible earlier receiving greens. The safety proofs and observed gains cover the private candidates and do not complete the official fixture.

## Earlier service and South through capacity

An earlier fixed protected clock moves 261 to 266 when activated at 225 s and preserves the exact realized admissions. When activated from the start it reaches 273. In that opening-clock arm, all 457 admitted IDs are unchanged and 26 admission records differ. Seven of those change tick.

The South-only certified southbound-through following guard raises the exact-admission comparison to 270 and the opening-clock comparison to 277. Both add four completion IDs to their matched controls. The post-225 s observed average intervals between consecutive green-window southbound through fronts drop to 3.83 and 3.65 s, respectively. The additional capacity clears the earlier conditional South workload calculation. In the best actual run, 180 trips still remain. The measured 525 s prefix still has at least 81 trips past their optimistic completion deadline. Earlier West ramp first-turn service remains a leading constraint.

## West ramp feed and shared North outlet limit

Workload-based protected timing advances the first North ramp service, moves the exact-admission comparison to 274, and reaches 282 with the clock changed from the start. The opening-clock arm preserves all 457 admission IDs and changes some actual admission times. Both have full matching native results and clean footprint audits. The opening-clock prefix still leaves 24 trips beyond even their optimistic deadline at 525 s. The completed replay remains 175 trips short of full drainage.

North green-stop diagnostics identify 55 observed steps where the nearest blocker was traveling to the other receiving branch along the shared outlet. A conservative native two-vehicle receiving-depth requirement limits the earlier fork to 10.960001 m from the outlet start. The earlier boundary preserves the 282 completion IDs and times exactly, with clean backend and footprint checks. Meaningful additional service needs independently protected approaches or outlets, or a reviewed receiving rule that can distinguish the two routes across the shared geometry.

## Replay evidence

Paths below are relative to the G12 worktree's local `.verification/g12-f1/task5/` archive.

- `west-ramp-right-pocket/REPORT.md` for the exact 200-trip control.
- `split-terminal-receiving-lanes/REPORT.md` and its `verify.py` for the physical layout comparisons, repeat, geometry, safety and admission checks. The `short-cycle/` and `portability/` subdirectories contain reports and verifiers for the composition and seed checks.
- `ramp-first-followers/REPORT.md` and `receiving-fork-clearance/REPORT.md` for the 258 and 261 results and cutoff proof.
- `earlier-protected-service/REPORT.md` and `south-sb-through-following/REPORT.md` for the early clocks and the South through following results.
- `pocket-fixed-service/REPORT.md` and its `verify.py` for the shorter schedule and its matched timing checks.
- `pocket-straight-followers/`, `west-pocket-live-protected-phases/` and `west-pocket-extended-drain/` for the other replays. Run `python3 verify-milestone-comparisons.py` from the archive to check all three.
- `milestone-public-js.tap` and `milestone-public-native.tap` for the existing public template suite. Each backend has seven passing tests, zero failures, and one all-OD TODO.
- `west-feed-first/REPORT.md` and `north-outlet-feasibility/REPORT.md` for the final observed 274 and 282 results and the native outlet depth boundary.
