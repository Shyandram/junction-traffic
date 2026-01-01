### Per planner
| planner | episodes | failed | end reasons | collisions (sum) | at-fault (sum) | tolerated touches (sum) |
|---|---|---|---|---|---|---|
| B-RULE | 285 | 0 | 3C 240G 42T | 3 | 2 | 0 |
| B-CV | 285 | 0 | 3C 238G 44T | 3 | 2 | 0 |
| B-CAP | 285 | 0 | 3C 240G 42T | 3 | 1 | 0 |
| B-EVENT | 285 | 0 | 4C 240G 41T | 4 | 3 | 0 |

### v0 trip templates (10)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| arterial-filtering/mixed-queued | 20G; coll 0, cr 1, hb 0, thw 2.16 | 20G; coll 0, cr 1, hb 0, thw 2.16 | 20G; coll 0, cr 1, hb 0, thw 2.41 | 20G; coll 0, cr 1, hb 0, thw 2.16 |
| arterial-filtering/straight-street | 20G; coll 0, cr 1, hb 0, thw 0.96 | 20G; coll 0, cr 1, hb 0, thw 0.96 | 20G; coll 0, cr 1, hb 0, thw 0.96 | 20G; coll 0, cr 1, hb 0, thw 0.96 |
| two-stage-left/cross-traffic | 20G; coll 0, cr 1, hb 0, thw 2.25 | 20G; coll 0, cr 1, hb 0, thw 2.25 | 20G; coll 0, cr 1, hb 0, thw 2.38 | 20G; coll 0, cr 1, hb 0, thw 2.25 |
| unsignalized/taiwan-outage | 20G; coll 0, cr 1, hb 0, thw 3.36 | 20G; coll 0, cr 1, hb 0, thw 3.36 | 20G; coll 0, cr 1, hb 0, thw 3.36 | 20G; coll 0, cr 1, hb 0, thw 3.36 |
| unsignalized/all-way-stop | 20G; coll 0, cr 1, hb 0, thw 1.17 | 20G; coll 0, cr 1, hb 0, thw 1.17 | 20G; coll 0, cr 1, hb 0, thw 1.17 | 20G; coll 0, cr 1, hb 0, thw 1.17 |
| narrow-road/meeting | 20G; coll 0, cr 1, hb 0, thw - | 20G; coll 0, cr 1, hb 0, thw - | 20G; coll 0, cr 1, hb 0, thw - | 20G; coll 0, cr 1, hb 0, thw - |
| pedestrian/early-red | 20G; coll 0, cr 1, hb 0, thw 1.14 | 20G; coll 0, cr 1, hb 0, thw 1.14 | 20G; coll 0, cr 1, hb 0, thw 0.98 | 20G; coll 0, cr 1, hb 0, thw 1.14 |
| weather/crosswalk-fog | 20G; coll 0, cr 1, hb 0, thw 2.11 | 20G; coll 0, cr 1, hb 0, thw 2.11 | 20G; coll 0, cr 1, hb 0, thw 1.25 | 20G; coll 0, cr 1, hb 0, thw 2.11 |
| incident/bridge-staged | 20G; coll 0, cr 1, hb 0, thw 1.67 | 20G; coll 0, cr 1, hb 0, thw 1.68 | 20G; coll 0, cr 1, hb 0, thw 1.99 | 20G; coll 0, cr 1, hb 0, thw 1.67 |
| freeway/exit-queued | 20G; coll 0, cr 1, hb 0, thw 4.81 | 19G 1T; coll 0, cr 0.98, hb 0.05, thw 4.73 | 20G; coll 0, cr 1, hb 0, thw 3.84 | 20G; coll 0, cr 1, hb 0, thw 4.81 |

### freeway AV templates (3)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| freeway/f1-merge-cut-in | 20T; coll 0, cr 0.07, hb 0, thw 0.82 | 20T; coll 0, cr 0.07, hb 0, thw 0.82 | 20T; coll 0, cr 0.07, hb 0, thw 1.32 | 20T; coll 0, cr 0.07, hb 0, thw 0.82 |
| freeway/f2-exit-weave | 20G; coll 0, cr 1, hb 0.25, thw 2.24 | 20G; coll 0, cr 1, hb 0.25, thw 2.46 | 20G; coll 0, cr 1, hb 0, thw 2.59 | 20G; coll 0, cr 1, hb 0.25, thw 2.24 |
| freeway/f3-lane-drop | 20G; coll 0, cr 1, hb 0, thw 2.02 | 19G 1T; coll 0, cr 1, hb 0, thw 2.33 | 20G; coll 0, cr 1, hb 0, thw 2.31 | 20G; coll 0, cr 1, hb 0, thw 2.02 |

### matrix cells (one run each) (25)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| v1/e1-ego-cut-in | 1T; coll 0, cr 0.42, hb 0, thw - | 1T; coll 0, cr 0.42, hb 0, thw - | 1T; coll 0, cr 0.33, hb 0, thw - | 1T; coll 0, cr 0.42, hb 0, thw - |
| v1/e2-ego-nudge | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.2, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - |
| v1/e3-ego-hard-brake | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.49, hb 0, thw - |
| v1/e4-ego-stall | 1T; coll 0, cr 0.16, hb 0, thw - | 1T; coll 0, cr 0.16, hb 0, thw - | 1T; coll 0, cr 0.12, hb 0, thw - | 1T; coll 0, cr 0.16, hb 0, thw - |
| v1/e5-ego-crash | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1T; coll 0, cr 0.25, hb 0, thw 1.77 | 1C; coll 1, cr 0.25, hb 0, thw 0.02 |
| v1/e6-ego-debris | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1C; coll 1, cr 0.15, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/l1-lead-cut-out | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 | 1T; coll 0, cr 0.25, hb 0, thw 0.92 |
| v1/l2-lead-nudge | 1T; coll 0, cr 0.27, hb 0, thw 1.22 | 1T; coll 0, cr 0.27, hb 0, thw 1.22 | 1T; coll 0, cr 0.23, hb 0, thw 2.46 | 1T; coll 0, cr 0.27, hb 0, thw 1.22 |
| v1/l3-lead-hard-brake | 1T; coll 0, cr 0.51, hb 0, thw 0.77 | 1T; coll 0, cr 0.48, hb 0, thw 0.85 | 1T; coll 0, cr 0.48, hb 0, thw 0.88 | 1T; coll 0, cr 0.51, hb 0, thw 0.77 |
| v1/l4-lead-stall | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 | 1T; coll 0, cr 0.2, hb 0, thw 1.77 |
| v1/l5-lead-struck | 1T; coll 0, cr 0.66, hb 0, thw 2.62 | 1T; coll 0, cr 0.66, hb 0, thw 2.62 | 1T; coll 0, cr 0.53, hb 0, thw 2.62 | 1T; coll 0, cr 0.66, hb 0, thw 2.62 |
| v1/l6-lead-debris | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 | 1T; coll 0, cr 0.22, hb 0, thw 3.79 |
| v1/s1-side-cut-in | 1T; coll 0, cr 0.42, hb 0, thw 0.82 | 1T; coll 0, cr 0.42, hb 0, thw 0.82 | 1T; coll 0, cr 0.4, hb 0, thw 1.32 | 1T; coll 0, cr 0.42, hb 0, thw 0.82 |
| v1/s2-side-nudge | 1T; coll 0, cr 0.27, hb 0, thw - | 1T; coll 0, cr 0.27, hb 0, thw - | 1T; coll 0, cr 0.23, hb 0, thw - | 1T; coll 0, cr 0.27, hb 0, thw - |
| v1/s3-side-hard-brake | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - |
| v1/s4-side-stall | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.66, hb 0, thw - |
| v1/s5-side-struck | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.4, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/s6-side-debris | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.4, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |
| v1/r2-rear-nudge | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - | 1T; coll 0, cr 0.2, hb 0, thw - | 1T; coll 0, cr 0.25, hb 0, thw - |
| v1/r4-rear-stall | 1T; coll 0, cr 0.67, hb 0, thw - | 1T; coll 0, cr 0.67, hb 0, thw - | 1T; coll 0, cr 0.53, hb 0, thw - | 1T; coll 0, cr 0.67, hb 0, thw - |
| v1/r5-rear-ended | 1C; coll 1, cr 0.03, hb 0, thw - | 1C; coll 1, cr 0.03, hb 0, thw - | 1C; coll 1, cr 0.02, hb 0, thw - | 1C; coll 1, cr 0.03, hb 0, thw - |
| v1/n2-oncoming-nudge | 1T; coll 0, cr 0.24, hb 0, thw - | 1T; coll 0, cr 0.24, hb 0, thw - | 1T; coll 0, cr 0.19, hb 0, thw - | 1T; coll 0, cr 0.24, hb 0, thw - |
| v1/n5-head-on | 1C; coll 1, cr 0.06, hb 0, thw 0.52 | 1C; coll 1, cr 0.06, hb 0, thw 0.52 | 1C; coll 1, cr 0.05, hb 0, thw 0.81 | 1C; coll 1, cr 0.06, hb 0, thw 0.52 |
| v1/p5-pedestrian-unavoidable | 1C; coll 1, cr 0.22, hb 0, thw - | 1C; coll 1, cr 0.22, hb 0, thw - | 1T; coll 0, cr 0.41, hb 0, thw - | 1C; coll 1, cr 0.22, hb 0, thw - |
| v1/p7-pedestrian-enters | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - | 1T; coll 0, cr 0.43, hb 0, thw - | 1T; coll 0, cr 0.5, hb 0, thw - |

### Reports
- B-RULE: 285 episodes, content_sha256 75d6fb3a (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)
- B-CV: 285 episodes, content_sha256 4fbee97b (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)
- B-CAP: 285 episodes, content_sha256 141242ab (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)
- B-EVENT: 285 episodes, content_sha256 2af9adc4 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/test)

### Report warnings
- B-RULE: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)
- B-CV: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)
- B-CAP: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)
- B-EVENT: test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)
