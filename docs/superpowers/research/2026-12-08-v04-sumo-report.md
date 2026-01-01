# v0.4 T12: SUMO comparison, report only (2026-12-08)

Plan: `docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md`, Task 12. This report puts Junction (the C++ core) next to SUMO 1.28.0 on the diamond and on the F0 entrance and exit. **It states no pass, no verdict and no tolerance.** The tables give each side's numbers and their plain difference. The report data carries no field of that kind either (`forbiddenKeys` in `research/v04/sumo-report.mjs` is run on the data by the test `v04 the report has no pass or verdict field`). The report does not block the phase.

## 1. What was run

| item | value |
| --- | --- |
| Junction side | `junction_core_cli` of the v04 build, `.worktrees/v04/.verification/v04/nbuild`, built from commit `fe3a70d` (v04 after the T10a merge). Every number below belongs to that commit. |
| SUMO side | `sumo` 1.28.0 (`Eclipse SUMO sumo 1.28.0`), used as a black box: the binary, its option names and the project's own exporters only. No SUMO source was read. |
| Cases | `diamond`: `research/g12-interchanges/diamond.json` demand (180 s, 32 flows of car and heavy-vehicle traffic, 9,200 veh/h in total over both carriageways and the crossroad, no speed spread), run on C++ through `research/v04/interchange-run.mjs`. `f0`: `research/g12-equivalence/smoke-template.json` (2 lanes, entrance e1 at 300 m, exit x1 at 1,500 m, `acceleration_lane: dead-end`) with the four smoke flows of `smoke-demand.json` lengthened from 60 s to 300 s [choice], written by `writeFreewayPackage` and run on C++. |
| Seeds | 4 (1 to 4) for each case. Demand seed k is paired with SUMO `--seed` k. |
| Same vehicles | The arrivals the C++ run receives are written to SUMO as trips (same id, departure tick, class, start and end lane, speed factor). The engines differ in behaviour, not in the vehicles they get. |
| Window | 600 s on both sides (the T10a length, 6,000 ticks of 0.1 s). SUMO runs with `--end 600`. |
| Measures | The project's own: `measureInterchange` (diamond) and `measureSamples` (F0), the same call on both sides, `reference_station` basis, netconvert freed pieces of the SUMO net given to both. SUMO samples come from its FCD output at 0.1 s. |
| Runs | One heavy run at a time, under `thermal-run 12 82`, started below 70 C (peak Tctl 71 C in the diamond C++ set, 67 C in the SUMO set). |
| SUMO health | 0 collisions and 0 teleports in all 8 SUMO runs. |
| C++ health | 0 `contact` and 0 `tolerated_touch` events in the F0 runs. In the diamond runs `red_overrun` events: 2, 2, 4, 6 (seeds 1 to 4); no `contact` or `tolerated_touch`. |

Reproduce: `node research/v04/sumo-report.mjs --type diamond|f0 --seeds 1,2,3,4 --dir <work dir> --sides cpp` then `--sides sumo --out report.json`. The full per-seed data and rows are in `2026-12-08-v04-sumo-report-diamond.json` and `2026-12-08-v04-sumo-report-f0.json` next to this file.

## 2. How to read the numbers

- **Mean speed** is given three ways. "All vehicle-steps" averages the speed of every vehicle at every 0.1 s step in the window, so standing queues pull it down. "Station lines" averages the speed of vehicles as they cross a station line (one per lane and section at the section midpoint, one at the midpoint of a connector or surface lane), so a vehicle that stands still before a line does not count until it crosses.
- **Per-lane flow** is the number of station-line crossings in the window divided by the window length (veh/h). The window (600 s) is longer than the demand (180 s diamond, 300 s F0), so it includes the drain. A lane key reads `<lane>|<section index>`; `mid` is a connector or surface lane's midpoint line. Where a vehicle changes lane before a line, the line on its new lane counts it. Per-lane flows therefore also show where each engine puts its lane changes.
- **Merge position** is the fraction of the acceleration lane length at which a vehicle makes its last crossing out of it (0 at the start of the lane, 1 at its end).
- **Lane-change positions per zone** are the mean reference station (metres along the carriageway) of the crossings the measures place in each lane-change zone.
- With 4 seeds, "± sd" is the sample standard deviation over the seeds and is only a rough spread.

## 3. Diamond

Demand per seed: 457, 451, 457, 451 vehicles admitted (both sides get the same). No vehicle is lost on either side: every admitted vehicle appears on the network (`inserted` equals admitted).

| measure | Junction C++ (mean ± sd) | SUMO 1.28.0 (mean ± sd) | C++ minus SUMO |
| --- | --- | --- | --- |
| mean speed, all vehicle-steps (m/s) | 4.00 ± 0.41 | 4.57 ± 0.46 | -0.56 |
| mean speed at station lines, all lanes (m/s) | 18.24 ± 0.77 | 19.83 ± 0.52 | -1.59 |
| mean speed at station lines, through lanes (m/s) | 20.79 ± 1.00 | 23.80 ± 0.57 | -3.01 |
| vehicles on the network at some time (of admitted) | 454.0 ± 3.5 | 454.0 ± 3.5 | 0.0 |
| vehicles still on the network at the window end | 274.2 ± 25.6 | 260.2 ± 21.4 | 14.0 |
| merges out of acceleration lanes per seed | 47.2 ± 10.1 | 52.8 ± 4.7 | -5.5 |
| mean merge position (fraction of acceleration lane) | 0.218 ± 0.027 | 0.133 ± 0.011 | 0.085 |

Merge positions (all acceleration lanes of the diamond, pooled over 4 seeds):

| side | merges (4 seeds) | mean | median | min | max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Junction C++ | 189 | 0.218976 | 0.1334 | 0.1285 | 0.5146 |
| SUMO | 211 | 0.132247 | 0.1145 | 0.1086 | 0.5643 |

Lane changes per zone (the diamond's entrance zones `req-e1` and exit zones `req-x1-0..2`):

| zone | lane changes per seed C++ | SUMO | mean reference station C++ (m) | SUMO (m) |
| --- | ---: | ---: | ---: | ---: |
| EB-req-e1 | 24.8 | 29.0 | 1892 | 1878 |
| EB-req-x1-0 | 81.5 | 103.5 | 1126 | 1086 |
| EB-req-x1-1 | 61.8 | 87.0 | 960 | 805 |
| EB-req-x1-2 | 39.0 | 41.8 | 646 | 419 |
| WB-req-e1 | 22.5 | 25.5 | 1902 | 1887 |
| WB-req-x1-0 | 85.5 | 106.5 | 1125 | 1084 |
| WB-req-x1-1 | 61.8 | 93.5 | 960 | 810 |
| WB-req-x1-2 | 40.0 | 46.0 | 644 | 424 |

Per-lane flow and speed (mean over 4 seeds):

| lane\|section | flow C++ (veh/h) | flow SUMO (veh/h) | speed C++ (m/s) | speed SUMO (m/s) |
| --- | ---: | ---: | ---: | ---: |
| CR-NB-in\|mid | 253.5 | 255.0 | 8.2 | 12.4 |
| CR-NB-mid\|mid | 202.5 | 213.0 | 7.0 | 5.1 |
| CR-NB-out\|mid | 154.5 | 157.5 | 16.7 | 16.6 |
| CR-SB-in\|mid | 268.5 | 274.5 | 8.9 | 12.9 |
| CR-SB-mid\|mid | 189.0 | 238.5 | 6.3 | 5.2 |
| CR-SB-out\|mid | 111.0 | 144.0 | 16.7 | 16.6 |
| EB-decel-x1\|1 | 0.0 | 67.5 | – | 2.7 |
| EB-ramp-e1\|3 | 16.5 | 7.5 | 7.3 | 16.0 |
| EB-through-0\|0 | 355.5 | 355.5 | 27.7 | 27.0 |
| EB-through-0\|1 | 651.0 | 634.5 | 9.1 | 14.3 |
| EB-through-0\|2 | 108.0 | 78.0 | 27.6 | 27.8 |
| EB-through-0\|3 | 240.0 | 246.0 | 24.5 | 26.4 |
| EB-through-0\|4 | 246.0 | 235.5 | 27.8 | 27.8 |
| EB-through-1\|0 | 346.5 | 583.5 | 27.0 | 25.4 |
| EB-through-1\|1 | 82.5 | 90.0 | 24.6 | 26.8 |
| EB-through-1\|2 | 82.5 | 90.0 | 27.7 | 27.8 |
| EB-through-1\|3 | 82.5 | 90.0 | 27.8 | 27.8 |
| EB-through-1\|4 | 82.5 | 90.0 | 27.8 | 27.8 |
| EB-through-2\|0 | 325.5 | 88.5 | 8.8 | 26.0 |
| EB-through-2\|1 | 76.5 | 75.0 | 27.7 | 27.8 |
| EB-through-2\|2 | 75.0 | 75.0 | 27.8 | 27.8 |
| EB-through-2\|3 | 75.0 | 75.0 | 27.8 | 27.8 |
| EB-through-2\|4 | 69.0 | 75.0 | 27.8 | 27.8 |
| WB-decel-x1\|1 | 0.0 | 93.0 | – | 2.2 |
| WB-ramp-e1\|3 | 28.5 | 13.5 | 7.3 | 15.7 |
| WB-through-0\|0 | 411.0 | 411.0 | 27.7 | 25.7 |
| WB-through-0\|1 | 715.5 | 661.5 | 8.6 | 14.8 |
| WB-through-0\|2 | 148.5 | 106.5 | 27.6 | 27.8 |
| WB-through-0\|3 | 255.0 | 249.0 | 25.2 | 26.2 |
| WB-through-0\|4 | 273.0 | 255.0 | 27.8 | 27.8 |
| WB-through-1\|0 | 366.0 | 609.0 | 26.0 | 22.8 |
| WB-through-1\|1 | 94.5 | 96.0 | 24.6 | 26.9 |
| WB-through-1\|2 | 93.0 | 96.0 | 27.7 | 27.8 |
| WB-through-1\|3 | 93.0 | 96.0 | 27.8 | 27.8 |
| WB-through-1\|4 | 91.5 | 96.0 | 27.8 | 27.8 |
| WB-through-2\|0 | 390.0 | 147.0 | 8.0 | 25.0 |
| WB-through-2\|1 | 100.5 | 115.5 | 27.7 | 27.8 |
| WB-through-2\|2 | 91.5 | 115.5 | 27.8 | 27.8 |
| WB-through-2\|3 | 73.5 | 115.5 | 27.8 | 27.8 |
| WB-through-2\|4 | 69.0 | 115.5 | 27.8 | 27.8 |
| eb-off\|mid | 307.5 | 343.5 | 11.0 | 7.1 |
| eb-on\|mid | 148.5 | 175.5 | 16.7 | 16.6 |
| wb-off\|mid | 327.0 | 360.0 | 10.6 | 6.8 |
| wb-on\|mid | 135.0 | 156.0 | 16.7 | 16.6 |

What the numbers show, without a judgement:

- Both engines leave a large part of the demand on the network at 600 s (C++ about 274, SUMO about 260 on average); the diamond's demand does not drain in either.
- The through lanes of the diamond's mainlines carry similar flows in later sections. In section 0 the entering vehicles sit on different lanes: C++ counts 346 (EB) and 366 (WB) veh/h on `through-1|0` and 326 and 390 on `through-2|0`; SUMO counts 584 and 609 on `through-1|0` and 89 and 147 on `through-2|0`. The arrivals are the same, so SUMO vehicles have moved from lane 2 to lane 1 before the section-0 line. This is consistent with SUMO's lane model keeping right (`F-05:keep-right`).
- At the exit decel lane (`decel-x1|1`) the C++ run has no crossings and SUMO has 68 (EB) and 93 (WB) veh/h. The off-ramp lanes `eb-off` and `wb-off` carry about the same flow on both sides (308 and 344, 327 and 360). Why the C++ vehicles do not cross that line was not investigated.
- The exit lane-change zones: C++ has fewer lane changes per seed than SUMO in every exit zone (81.5 against 103.5 in `EB-req-x1-0`, 61.75 against 87 in `EB-req-x1-1`) and places them later along the carriageway in the outer zones (`req-x1-1` and `req-x1-2`, 150 m to 227 m later in the reference station).
- Merges at the entrances: C++ merges later along the acceleration lane than SUMO (pooled mean fraction 0.219 against 0.132; medians 0.133 and 0.115). C++ makes 47 merges per seed on average and SUMO 53.

### Current C++ stalls on the diamond (T10a gate A4)

The diamond still has exit-transfer stalls on C++, as T10a section 3 reported. These are the numbers at commit `fe3a70d`, from this report's C++ runs (the T10a table for seeds 1 to 3 is reproduced exactly: admitted 457, 451, 457; completed 175, 189, 151; stalls over 60 s: 7, 6, 5):

| seed | admitted | completed by 600 s | on the network at 600 s | stalls over 60 s (not exempt) | exempt queue episodes |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 457 | 175 | 282 | 7 | 309 |
| 2 | 451 | 189 | 262 | 6 | 207 |
| 3 | 457 | 151 | 306 | 5 | 319 |
| 4 | 451 | 205 | 246 | 5 | 132 |

A parallel task, T10c, is adding missed-exit continuations. These numbers will change when it lands; this report was not rerun on it. SUMO has no stall count here. Its vehicles on the network at 600 s are 274, 252, 281 and 234 (seeds 1 to 4). The report's `active_at_end` counts vehicles seen in the last 0.5 s of the window (C++: 282, 262, 306, 247), which differs from the "on the network" column above (admitted minus completed) by at most 1 vehicle.

## 4. F0 entrance and exit

The smoke template with 600 veh/h on each through lane, 300 veh/h from lane 1 to the exit and 300 veh/h from the ramp to lane 0 (1,800 veh/h in total), for 300 s. Vehicles admitted per seed: 144, 158, 138, 149. No vehicle is lost on either side and both runs end with an empty road.

| measure | Junction C++ (mean ± sd) | SUMO 1.28.0 (mean ± sd) | C++ minus SUMO |
| --- | --- | --- | --- |
| mean speed, all vehicle-steps (m/s) | 19.09 ± 3.42 | 25.61 ± 0.23 | -6.52 |
| mean speed at station lines, all lanes (m/s) | 25.36 ± 0.17 | 25.93 ± 0.18 | -0.57 |
| mean speed at station lines, through lanes (m/s) | 25.72 ± 0.09 | 25.94 ± 0.19 | -0.22 |
| vehicles on the network at some time (of admitted) | 147.2 ± 8.5 | 147.2 ± 8.5 | 0.0 |
| vehicles still on the network at the window end | 0.0 ± 0.0 | 0.0 ± 0.0 | 0.0 |
| merges out of acceleration lanes per seed | 20.2 ± 1.3 | 18.5 ± 1.7 | 1.8 |
| mean merge position (fraction of acceleration lane) | 0.432 ± 0.029 | 0.231 ± 0.009 | 0.202 |

Merge positions (entrance e1, pooled over 4 seeds):

| side | merges (4 seeds) | mean | median | min | max |
| --- | ---: | ---: | ---: | ---: | ---: |
| Junction C++ | 81 | 0.432957 | 0.5134 | 0.1565 | 0.5189 |
| SUMO | 74 | 0.230509 | 0.194 | 0.1451 | 0.5558 |

Lane changes per zone (`req-e1` entrance, `req-x1-0` and `req-x1-1` exit):

| zone | lane changes per seed C++ | SUMO | mean reference station C++ (m) | SUMO (m) |
| --- | ---: | ---: | ---: | ---: |
| req-e1 | 20.2 | 20.8 | 393 | 360 |
| req-x1-0 | 24.8 | 24.8 | 1439 | 1434 |
| req-x1-1 | 24.8 | 27.8 | 1293 | 1111 |

Per-lane flow and speed (mean over 4 seeds):

| lane\|section | flow C++ (veh/h) | flow SUMO (veh/h) | speed C++ (m/s) | speed SUMO (m/s) |
| --- | ---: | ---: | ---: | ---: |
| decel-x1\|3 | 0.0 | 0.0 | – | – |
| ramp-e1\|1 | 81.0 | 13.5 | 7.3 | 24.0 |
| through-0\|0 | 271.5 | 271.5 | 27.1 | 27.2 |
| through-0\|1 | 312.0 | 379.5 | 25.8 | 26.6 |
| through-0\|2 | 393.0 | 393.0 | 26.2 | 25.6 |
| through-0\|3 | 541.5 | 559.5 | 24.7 | 24.3 |
| through-0\|4 | 393.0 | 411.0 | 25.0 | 24.9 |
| through-1\|0 | 490.5 | 490.5 | 26.9 | 27.4 |
| through-1\|1 | 490.5 | 490.5 | 26.8 | 26.4 |
| through-1\|2 | 490.5 | 490.5 | 25.2 | 25.5 |
| through-1\|3 | 342.0 | 324.0 | 24.0 | 26.5 |
| through-1\|4 | 342.0 | 324.0 | 25.8 | 26.2 |

What the numbers show, without a judgement:

- The through lanes carry the same or almost the same flow and a similar speed on both sides (mean speed at station lines 25.7 m/s on C++ and 25.9 m/s on SUMO on the through lanes).
- The entrance ramp lane (`ramp-e1|1`): C++ counts 81 veh/h at its station line at 7.3 m/s mean speed; SUMO counts 13.5 veh/h at 24.0 m/s. SUMO's ramp vehicles have mostly left the ramp lane before that line (mean merge fraction 0.23); C++ ramp vehicles are still on it, and slow, at the middle of the acceleration lane (mean merge fraction 0.43). The mean speed over all vehicle-steps (19.1 against 25.6 m/s) carries this ramp-slow part.
- Exit: both sides make the same number of lane changes in `req-x1-0` (24.75 per seed); in `req-x1-1` the C++ crossings lie at reference station 1,293 m and SUMO's at 1,111 m.

## 5. Semantic differences

The F1 records first (F1 results under `docs/superpowers/research/2026-11-28-g12-f1-results/` and the F0 structural gaps), then harness remarks, then the three found in v0.4. "Reaches" says which cases of this report each touches.

- **`F1:lane-limit-semantics`** (source: F1 final-gate, provenance; F1-C6; reaches: diamond, f0). Lanes carry different limits (F1-C6: each lane its own fixture limit). SUMO drives speedFactor x the lane speed on every lane ("factor on road speed limit", Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:82-97 per the F0 provenance). Junction has one desired speed per vehicle, factor x the highest limit on its route, capped by each lane's posted limit, so on a lower-limit lane every Junction vehicle whose desired speed is above the limit drives at the limit while SUMO spreads factor x the limit. Terminal movements carry no limit in the Junction map; SUMO internal lanes take the mean of their legs (PlainXML.md:918). Q1 and Q2 on connector and surface midpoints are judged with this difference in place.
- **`F1:terminal-yellow-rules`** (source: F1 final-gate; reaches: diamond). Terminal yellow differs by engine: SUMO "y" lets a vehicle near the junction pass and slows a far one (Traffic_Lights.md:230); the corridor yellow is its own rule. Every terminal leg lane is a structural lane: its station cells are reported apart and excluded from Q1 and Q2 (F1-R11).
- **`F1:terminal-internal-lanes`** (source: F1 final-gate; reaches: diamond). Inside a terminal SUMO drives netconvert internal lanes on the Junction movement path (the connection shape) at the connection speed netconvert sets (PlainXML.md connection "speed": by default the mean of the incoming and outgoing lane speeds, or a radius-based limit with --junctions.limit-turn-speed); Junction drives the movement path under its own rules. Covered by the structural terminal leg lanes; not judged.
- **`F1:end-merge-no-sumo-form`** (source: F1 final-gate; F0 R26; reaches: neither case here). An end-merge has no documented SUMO form (F0 R26): its node has no type, so netconvert decides the right of way, and every connector lane downstream of it is a structural lane (F1-R11). Neither case of this report has an end-merge (the diamond and F0 use dead-end acceleration lanes); the gap is listed because F1 recorded it for the trumpet, the directional Y and the basketweave.
- **`F1-C11`** (source: F1 equivalence-plan section 4 (F1-C11); reaches: neither case here). In the collector-distributor cloverleaf the engine plans at most four required transfers per vehicle, so the CD exit flows leave only from mainline lane 0 and the inner-lane exits are not compared. Not a case of this report; listed because F1 recorded it as a semantic difference.
- **`F1-C13`** (source: F1 equivalence-plan section 4 (F1-C13); reaches: neither case here). F1 lowered the cloverleaf, cloverleaf_cd, stack and turbine equivalence demand to 12,000 veh/h (from 15,200 and 13,600) so both engines could load it. Not a case of this report; listed because F1 recorded it.
- **`F0-T11h:insertion-admission`** (source: F0 structural gap engine:insertion-admission; reaches: diamond, f0). Entrance admission differs: Junction admits a blocked vehicle below its requested speed, down to 0 m/s after a delay; SUMO delays the insertion and keeps the speed. This biases the upstream flow and speed of the first interval on each side.
- **`F-05:keep-right`** (source: F0 structural gap F-05:keep-right-not-built; reaches: diamond, f0). SUMO's lane change model keeps lcKeepRight 1.0 and lcSpeedGainRight 0.1 active, so SUMO vehicles change lane inside and outside the zones for reasons Junction has no rule for (no voluntary keep-right in the C++ core). Lane-change positions on the SUMO side include these.
- **`G12-D8:missed-exit-continuation`** (source: F0 structural gap; F1 R31; reaches: diamond, f0). The arrivals carry no missed_exit_end_lane_id: a vehicle that cannot make its exit transfer waits for it (Junction at its hold point, SUMO on its wrong lane). Neither side takes a missed-exit continuation here.
- **`harness:car-following`** (source: this report; reaches: diamond, f0). Junction follows with leader-braking-v1 at a 1 s leader headway; SUMO uses its own car-following model with tau 1 s, sigma 0 and the Junction vehicle profiles for acceleration, deceleration, length, width and minimum gap (sumoVehicleTypes). The two models are not the same law; the comparison reads their outputs.
- **`harness:speed-factor`** (source: this report; reaches: diamond, f0). The diamond fixture demand carries no speed spread (every vehicle has factor 1, entry speed the entry lane limit, desired speed the highest limit on its route). The F0 case draws the F0 speed factor (R10, an unfitted SUMO default used only for comparison) and hands the same factor to both sides.
- **`v04:dead-end-acceleration-lanes`** (source: v0.4 T10a, section 1 (rules.acceleration_lane dead-end); reaches: diamond, f0). In v0.4 every entrance in these cases is a parallel acceleration lane that ends in a dead end, with a required lane change (zones <carriageway>-req-e<n> in the diamond). The C++ core makes the vehicle find a gap and change lane before the lane ends; SUMO changes lane under its own rules, and netconvert frees some change prohibitions near dead ends (F0-T8f). Merge positions are where each engine's lane change happens under different rules, not one rule measured twice.
- **`v04:trumpet-exclusive-merge-hold`** (source: v0.4 T10a, section 3 (merge probe); reaches: neither case here). The trumpet connector (a_to_c and b_to_c into SP-out) is an exclusive end-merge with a 35 m hold (CONFLUENCE_HOLD_M), which discharges about one car per 6 s and so caps that connector at about 600 veh/h (measured 603 veh/h in the T10a merge probe). SUMO has no documented form for it (F1:end-merge-no-sumo-form), so the trumpet is not compared here; a trumpet flow above 600 veh/h on one connector would differ between the engines for this reason alone.
- **`v04:diamond-exit-transfer-stalls`** (source: v0.4 T10a, section 3 (gate A4); reaches: diamond). On the C++ core the diamond has exit-transfer stalls: cars wait at the hold point of an exit transfer (wait reason required_lane_change) for more than 60 s and the cars behind them queue (T10a gate A4 fails on the diamond; per-seed counts are in per_seed.junction_cpp[].exit_transfer_stalls). A parallel task (T10c) is adding missed-exit continuations; the numbers in this report are those of the commit in provenance.core_commit and move when that lands.

## 6. Limits of this report

- 4 seeds, one window, one demand level per case. No bootstrap, no interval. The "± sd" columns are descriptive.
- The two engines are driven by the same vehicles but follow different lane-change and merge rules, so a difference in a table row is a difference between the engines' behaviour on this scenario, not an error in one of them. The report does not say which is closer to field behaviour.
- The diamond demand has no speed spread and heavy vehicles at their route's highest limit; the SUMO side writes heavy-vehicle types from the Junction profiles (`sumoVehicleTypes`).
- F0's demand duration (300 s) is a harness choice made here so each ramp has dozens of vehicles; the smoke file itself is 60 s.
- Only the diamond and F0 are compared (F1 U3). The trumpet, partial cloverleaf and cloverleaf are not run on SUMO here.
