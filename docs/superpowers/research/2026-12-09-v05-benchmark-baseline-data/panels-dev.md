### Per planner
| planner | episodes | failed | end reasons | collisions (sum) | at-fault (sum) | tolerated touches (sum) |
|---|---|---|---|---|---|---|
| B-RULE | 100 | 0 | 3C 70G 27T | 3 | 2 | 0 |
| B-CV | 100 | 0 | 3C 68G 29T | 3 | 2 | 0 |
| B-CAP | 100 | 0 | 3C 70G 27T | 3 | 1 | 0 |
| B-EVENT | 100 | 0 | 4C 70G 26T | 4 | 3 | 0 |

### v0 trip templates (10)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| arterial-filtering/mixed-queued | 5G; coll 0, cr 1, hb 0, thw 2.36 | 5G; coll 0, cr 1, hb 0, thw 2.36 | 5G; coll 0, cr 1, hb 0, thw 2.65 | 5G; coll 0, cr 1, hb 0, thw 2.36 |
| arterial-filtering/straight-street | 5G; coll 0, cr 1, hb 0, thw 1.23 | 5G; coll 0, cr 1, hb 0, thw 1.23 | 5G; coll 0, cr 1, hb 0, thw 1.23 | 5G; coll 0, cr 1, hb 0, thw 1.23 |
| two-stage-left/cross-traffic | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - |
| unsignalized/taiwan-outage | 5G; coll 0, cr 1, hb 0, thw 1.06 | 5G; coll 0, cr 1, hb 0, thw 1.06 | 5G; coll 0, cr 1, hb 0, thw 1.06 | 5G; coll 0, cr 1, hb 0, thw 1.06 |
| unsignalized/all-way-stop | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - |
| narrow-road/meeting | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - | 5G; coll 0, cr 1, hb 0, thw - |
| pedestrian/early-red | 5G; coll 0, cr 1, hb 0, thw 1.1 | 4G 1T; coll 0, cr 0.97, hb 0, thw 1.1 | 5G; coll 0, cr 1, hb 0, thw 0.37 | 5G; coll 0, cr 1, hb 0, thw 1.1 |
| weather/crosswalk-fog | 5G; coll 0, cr 1, hb 0, thw 1.19 | 5G; coll 0, cr 1, hb 0, thw 1.19 | 5G; coll 0, cr 1, hb 0, thw 0.95 | 5G; coll 0, cr 1, hb 0, thw 1.19 |
| incident/bridge-staged | 5G; coll 0, cr 1, hb 0, thw 6.02 | 5G; coll 0, cr 1, hb 0, thw 6.02 | 5G; coll 0, cr 1, hb 0, thw 6.37 | 5G; coll 0, cr 1, hb 0, thw 6.02 |
| freeway/exit-queued | 5G; coll 0, cr 1, hb 0, thw 4.64 | 4G 1T; coll 0, cr 0.94, hb 0, thw 4.61 | 5G; coll 0, cr 1, hb 0, thw 1.96 | 5G; coll 0, cr 1, hb 0, thw 4.64 |

### freeway AV templates (3)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| freeway/f1-merge-cut-in | 5T; coll 0, cr 0.07, hb 0, thw 0.82 | 5T; coll 0, cr 0.07, hb 0, thw 0.82 | 5T; coll 0, cr 0.07, hb 0, thw 1.32 | 5T; coll 0, cr 0.07, hb 0, thw 0.82 |
| freeway/f2-exit-weave | 5G; coll 0, cr 1, hb 0, thw 1.01 | 5G; coll 0, cr 1, hb 0, thw 1.05 | 5G; coll 0, cr 1, hb 0, thw 1.1 | 5G; coll 0, cr 1, hb 0, thw 1.01 |
| freeway/f3-lane-drop | 5G; coll 0, cr 1, hb 0, thw 1.99 | 5G; coll 0, cr 1, hb 0, thw 2.24 | 5G; coll 0, cr 1, hb 0, thw 2.87 | 5G; coll 0, cr 1, hb 0, thw 1.99 |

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

### long-freeway templates (valid = the long record's `valid` flag, K-17 to K-19) (2)
per cell: end reasons (G goal, T time limit, B ego blocked, C ego collision); coll = mean collisions; cr = mean completion ratio; hb = mean hard brakes; thw = mean min time headway (s)

| template | B-RULE | B-CV | B-CAP | B-EVENT |
|---|---|---|---|---|
| long-freeway/100km | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 2/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 2/5 | 5G; coll 0, cr 1, hb 0, thw 3.47; valid 0/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 2/5 |
| long-freeway/10km | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 1/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 1/5 | 5G; coll 0, cr 1, hb 0, thw 2.89; valid 0/5 | 5G; coll 0, cr 1, hb 0, thw 1.01; valid 1/5 |

### Reports
- B-RULE: 90 episodes, content_sha256 575e5d78 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-RULE: 10 episodes, content_sha256 a92bd0b8 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)
- B-CV: 90 episodes, content_sha256 fa597206 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-CV: 10 episodes, content_sha256 e1946db2 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)
- B-CAP: 90 episodes, content_sha256 d4d0a89a (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-CAP: 10 episodes, content_sha256 62ca440b (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)
- B-EVENT: 90 episodes, content_sha256 5883cb18 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev)
- B-EVENT: 10 episodes, content_sha256 d1c3d274 (<repo>/.worktrees/v05-fix2/.verification/v05-fix2/dev-long)

### Report warnings
none
