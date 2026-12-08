# Review of the v0.9 field-calibration plan

Reviewer: Claude Sonnet 5.5 (independent peer review, 2026-12-09).
Subject: `docs/superpowers/plans/2026-12-09-v09-field-calibration.md` at commit `ca7aac6c`.
Method: read the plan in full; checked its claims against code, locks and docs in this worktree. Read no contents of `research/fixtures/`, no holdout, no SUMO source; ran nothing. SUMO public documentation was read online (Meso page, vehicle-type page).

Result: **2 Blocking, 12 Important, 9 Minor.** The plan is thorough and most facts check out. Two defects would stop execution or void its single-use guarantees; they have small fixes.

---

## 0. Claims that check out (so the controller can skip them)

- Field scoring runs the JS `CorridorWorld`: `parity/amit-run.mjs:28` imports it and `:507` builds it. The `cpp` label in `parity/experiment.mjs:1192-1248` is only the native longitudinal addon (`research/corridor-longitudinal.mjs` `longitudinalBackend`) selected through `JUNCTION_NATIVE_CORE`. It is not the C++ world. The plan's "no C++ scoring line" is true. It should say outright that the R20 JS-versus-native frame-hash equality (`docs/car-traffic-parity-results.md` §P3) does not cover the C++ world core.
- C++ lacks D24, D28, D29 and D31: inventory `docs/superpowers/research/2026-12-09-g27-cpp-rule-inventory.md` §O.2 (C-13/14, C-15a/b/16, C-41, C-54) and §P. Also confirmed: no `native/core/world/behaviour/` directory and no sampler or parameter-set loader (`ls native/core/world`); `scenario.cpp:213,377` accepts only `behaviour_legacy` `off` or `pre-g27`.
- Ankeng 05-05/12/19 contamination: `docs/superpowers/specs/2026-11-24-car-traffic-parity-design.md:552` (Q17) and `docs/meso-data.md:76`; `contaminated` still false: `docs/car-traffic-parity-results.md` data table. Seattle and Yingcai are `external_check`; A04/A05 contaminated holdout; A06 clean; A02, A01 development; A03 calibration (same table). Wugu VD and FT-AED have no role (`docs/superpowers/research/2026-11-26-k5-data-inventory.md:129,280`). US-101 is `external_check` in the separate G32 ledger (`research/g32-ledger.test.mjs:38`, `research/g32/ledger.mjs:10-28`).
- Hash-locked list in Global Constraints matches the constraints file. ragdoll sha256 `270b4454...` matches. Cited code lines exist: `longitudinal.cpp:70-111`, `world.cpp:2433-2461`, `scenario.cpp:774`, `amit-run.mjs:507`. `world.cpp` is 7,777 lines.
- Arithmetic: wave subtotals 4.5 / 6.25 / 5.5 / 10.75 / 3.25 = 30.25; +3.5 = 33.75; critical path 16.75 and 20.25 are correct for the dependency edges as written.
- v0.3 US-101: two looks only (OFF, ON), "third look after G27 fitting" (`docs/superpowers/research/2026-12-07-v03-ngsim-us101.md:13,70`); frozen commit `2e8b49a9` exists.

---

## 1. Blocking

### B1. Editing and "re-locking" the G15 data ledger contradicts the plan's own lock rules, and the timing is wrong

Plan: Global Constraints (`:27`, `:26`), §3.2 (`:93`), T6, T22 (`:654`), C15 (`:301`).

Evidence:

- `parity/protocol.mjs:54-55` makes `loadLockedProtocol()` throw unless the sha256 of `research/fixtures/g15/data-ledger.json` equals both `protocol.lock.json.data_ledger_sha256` and `protocol.json.data_ledger_sha256`. Any ledger edit (new replacement rows, `contaminated: true` on the old three days, or `fill`ed hashes) therefore breaks the v1 lock. Fixing it means changing `protocol.json`, which is byte-pinned: `parity/protocol.test.mjs:41` asserts `PINNED_PROTOCOL_SHA256`, and `:39` pins the delta table.
- `loadLockedProtocol()` with default paths is called by `parity/experiment.mjs:716` (`runJob`), `parity/cli.mjs:256,291,321,382`, `parity/e3-tables.mjs:24` (at import time) and `parity/setback-fit.mjs:49`. After a ledger edit every one of these, plus `parity/protocol.test.mjs`, fails.
- The plan says the old protocol files are "locked, new rules are new files" (`:27`) and also says "the controller edits and re-locks the ledger" (`:93`). Re-locking v1 means editing the two files the plan promised not to touch. The plan never says which of the two wins, and never says how a v2 protocol is loaded (the loader takes path arguments, but all callers use defaults).
- Q17 (`car-parity` spec `:552`) did allow "re-lock at P10", so the rule itself is not violated. The conflict is between Q17 and the plan's "v1 untouched" policy, and neither side is reconciled.
- Timing: `fetchDay` (`parity/ankeng-fetch.mjs:108-111`) calls `assertUsable(ledger, "ankeng-<date>", "probe_structural")` against the committed ledger and `admitStructuralProbe` re-checks it. A row for each replacement day must therefore exist **before T6 downloads** (wave 1). The plan puts the ledger edit in T22 (wave 4) and a "controller picks days" step in wave 0 with no ledger step. T5-T7 and T13-T17 sit between and need the v1 lock to keep working.

Fix (pick one and write it into Global Constraints, T6 and T22):

1. Do not touch the G15 ledger. Put the replacement days and the contamination marks in a new ledger file, `research/fixtures/g15/data-ledger-v2.json`, following the precedent of the separate G32 ledger. v2 protocol points at it. Add a `ledgerPath` option to the v2 loader path. v1 tests stay green. `fetchDay` already takes a `ledger` argument, but `admitStructuralProbe` re-reads the committed one, so the controller must say whether that function is parametrised. This is a small edit to `parity/ankeng-fetch.mjs`, which is not hash-locked.
2. Or accept re-locking v1: the controller edits ledger + `protocol.json` + `protocol.lock.json` once, in wave 0, before T6, and re-pins `PINNED_PROTOCOL_SHA256`/ledger hashes in `parity/protocol.test.mjs`. Then delete "old protocol files not modified" from `:27`.

Either way: schedule the ledger change in wave 0 (row with `role: "holdout"`, empty hashes, per the comment in `ankeng-fetch.mjs:104-110`), not T22. Also list which existing parity tests change.

### B2. The "confirmation on development data, at most one revision round" has no data partition, so the single-use claim for confirmation does not hold

Plan: §4.5 (`:168-170`), K-516, CF5, T16, R4.

Evidence and reasoning:

- Development data are finite: A02-01..03, A01, six Ankeng days (§3.1). They are already used for the P3 choices that fixed S0, R0, I2 (`docs/car-traffic-parity-results.md` P3; `docs/realism-goals.md` G15 row). The plan then uses them for: candidate confirmation (Junction and SUMO, T16), selection among candidates, CF3, CF4, G21 (T17), the G4 diagnosis, the ML trigger (K-508), the ML selection (T21), and G10 context. A02 has only 3 clips, 6-9 cycles each, and δ about 10% (`docs/car-traffic-parity-results.md` §場址雜訊).
- K-516 says the confirmation segment "is not reused after use", but nothing says what the second confirmation segment is. With ≤1 revision round the plan needs two disjoint confirmation sets. None is named. This is exactly the v0.8 failure it cites (`docs/superpowers/research/2026-12-09-v08-ghost-r2.md`: in-sample 5/6, confirmation 3/6).
- The ML branch (K-508) also trains on calibration and selects on development; it is a third consumer of the same development data.

Fix: add to §4.5 and K-516 a pre-registered partition, written before T13: for example confirmation round 1 = A02-01/02/03 + Ankeng development days D1-D3; round 2 (only if a revision is allowed) = A01 + Ankeng days D4-D6; G21/G10 diagnostics never feed selection. State that if round 2 is used, round 1's scores are reported but not reused for selection. Also say explicitly that A02 has already been looked at repeatedly, so its "confirmation" is weaker than for a never-seen clip; report the number of looks.

---

## 2. Important

### I1. Meso-derived "gross headway" formula is presented as SUMO's meaning; the public docs do not support it

Plan: §5.3 (`:208`), K-512, T14, T20.

- Arithmetic is fine: 1.47 + 7.5/25 = 1.77; 1.67 - 7.5/25 = 1.37; 1.47 + 7.5/15 = 1.97.
- But the evidence is the **mesoscopic** `--meso-tauff` (v0.8 meso-vs-sumo §4.1, `docs/superpowers/research/2026-12-11-v08-meso-vs-sumo.md:152`), not the microscopic `tau`. The plan then applies it as the micro car-following mapping ("SUMO's `tau`", T14 mapping table).
- SUMO public docs (Mesoscopic page): `tauff`/`taufj`/`taujf` are net time gaps; "the actual gross time gap is computed from this by taking into account the vehicle length"; the page does not say `minGap` or speed enters; meso vehicles do not model speed. In the `--meso-ltm` variant the parameters are the time for a gap to travel **7.5 m** upstream. So the docs-only formula is net + length-based conversion, which gives 1.47 + 5/25 = 1.67, contradicting the observed 1.77. The 7.5 m in 1.77 may equally be that LTM constant. One data point (S1/S5, v_f = 25) cannot separate "length + minGap" from "fixed 7.5 m".
- For micro Krauss the vehicle-type page says `tau` is "based on the net space between leader back and follower front" and `minGap` is "empty space after leader"; it does not say whether the equilibrium gap is `v*tau` or `minGap + v*tau`. So the micro gross headway is not documented either.
- Consequence: the S6 prediction 1.97 s is derived correctly **from the formula**, but the formula is a hypothesis. Label it so. The same model also predicts 1.97 where the v0.8 report only says 1.80 was a K-433 pre-registered value (not a measurement; `meso-vs-sumo.md:167` and rules register).

Fix: in §5.3, replace "公式" with "hypothesis H1 (net + (length + minGap)/v) versus H2 (net + fixed 7.5 m/v_f)"; test with a black-box synthetic micro platoon in T14 (a few seconds, no source) at two speeds and two lengths before the mapping table is locked; keep K-512 as `[assumption]`, and say why it is not independent evidence (the plan already does). Do not use it to set SUMO calibrated defaults.

### I2. T20 and K-512 belong to G28, not to the v0.9 goal list

Plan: §5.3 last paragraph, T20, K-512. The approved goal list is G27, G7, G4, G10, G15, G21 (`docs/realism-goals.md:40`). T20 re-runs the v0.8 meso comparison with a changed SUMO input, which is a second look at the same S1-S5 cases that failed under locked tolerances (`meso-vs-sumo.md:7`). It costs 0.5 day and a heavy-job slot and does not feed any v0.9 gate. Cut it (see §5).

### I3. Pass rule makes "Junction not worse than SUMO" nearly unattainable, and the failure label is misleading

Plan: §5.4, §4.4 row "G15 同級判定", §11 rows, T23.

- Rule: θ̂ ≤ 0 **and** U ≤ δ per metric; suite passes only if all applicable metrics pass; "G15 車流部分" passes only if every clean suite and external check passes (`:213`). With two exactly equal engines, P(θ̂ ≤ 0) ≈ 0.5 per metric. With roughly five metrics on each of A06 and the Ankeng days plus Seattle and Yingcai, the chance of an all-pass for equal engines is a few percent, and any single failure is labelled "Junction 劣於 SUMO (差 X)" (`:214`).
- The v1 locked protocol defines the single-metric rule (`parity/protocol.mjs:317-321`), so the plan cannot change it. It can, and should, (a) pre-state the expected false-fail rate, (b) separate "θ̂ > 0 but U ≤ δ" (equivalent within field noise) from "U > δ" (worse), and (c) not write "inferior" for the first case. Otherwise a likely T23 fail will be reported as a physical deficit.

Fix: add to §5.4 a pre-registered label set: pass / equivalent-within-δ (θ̂ > 0, U ≤ δ) / worse (U > δ) / insufficient_data, and require a sentence in the T22 prediction giving the pass probability under H0 (equal engines) from a simple simulation on synthetic θ draws.

### I4. D28/D29 are labelled F1 (fitted) on cells with a handful of events

Plan: §4.1 F1 row for D28/D29, §4.2, T13.

- A03 car first-vehicle stop distance n = 6 and A02 n = 3 (`docs/car-traffic-parity-results.md` §A03 標線核對); 35 paired first vehicles over all six clips (§AMIT 起動偵測). `K5` §4 (quoted in the plan itself, `:116`) wants about 100 per class for a distribution shape.
- K-507 (events ≥ 30, cycles ≥ 5) governs scoring cells, not fit cells. The plan says insufficient cells are "merged with an adjacent group" with the denominator written (T13), but sets no floor below which a class falls back to F2 prior (or to a pooled lognormal with only a location parameter).
- Risk: an "F1" result for car D28 from n = 6 is a point estimate presented as a fitted distribution, and the CF3 swap test cannot have power on n = 3.

Fix: register in T1 a per-cell minimum (for example n ≥ 30 for a two-parameter lognormal, n ≥ 10 for location only, else F2), tagged `[assumption]`, before T13. State in §4.1 which classes will in fact be F1 on current counts.

### I5. "About 10 rows fittable" is inconsistent with the table, and N-081 is missing

Plan: §0 item 3 versus §4.1.

- Inventory §Q has 40 "fixed → distribution" rows. The §4.1 table lists F1: N-001, 002, 003, 009, 113 (5); F1-lite: N-080, N-030 (2); F2: 28 rows; F0: N-020, 033, 100, 108 (4) = 39. **N-081** (seam filtering; inventory row says C-83 unsigned) is not classified. §0 says "about 10"; the table gives 7 rows plus 2 new modules.
- N-017/N-018 (reaction and jerk width) are F2 although sign-off batch 2 (`docs/superpowers/research/2026-12-09-g27-signoff-record.md`, batch 2) says "prior, overridden by data when fitted". The plan notes the deviation inline (`:138`) but does not list it in §12 for the user, and these are exactly the quantities US-101 tests (see I9).

Fix: add N-081 (propose F2) and reconcile the count; add one line to §12 on N-017/N-018.

### I6. DE budget can collapse to a handful of generations; no floor

Plan: §4.2 (`:136`), K-503, C8, R7.

Budget = min(1500, floor(8 h / t_eval / 3)). If t_eval is minutes (several clips x MRMin over 10 seeds), the per-restart budget is a few hundred evaluations for D of 8-12, about 3 generations of a standard population. That is not a DE, and the identifiability report from it would be noise. The plan says the formula "automatically shrinks" (R7) and accepts it.

Fix: add a floor (for example at least 40 x D evaluations per restart) below which T15 does not run the DE and instead (a) reduces D by freezing the weakest parameters per the identifiability prior, (b) uses the surrogate search that `docs/realism-goals.md` G4 row explicitly allows ("可用代理模型搜尋"), or (c) asks the controller for the C7 data-to-runner-30 decision. State the number in K-503 after T7, with that floor registered in advance.

### I7. Unregistered fit-procedure constants

Plan: T1 gate "every later constant has a register row" (`:370`), §7.1.

Not in K-500..K-516: DE hyperparameters (population, F, CR, strategy), parameter bounds (only "taken from library field ranges", `:138`), MRMin definition, objective weights beyond "equal", the CF3 "worse by more than δ" criterion, "restart dispersion < seed noise" operationalisation, KS test variant. Global Constraints (`:37`) say tolerances, budgets, seeds and bounds count as constants.

Fix: add K-517..K-522 for these, or state they are fixed from `parity` protocol v1 (cite file:line).

### I8. T5 versus T2 dependency and the critical-path text disagree; three-agent limit exceeded in wave 0 and 1

Plan: wave table (`:313-314`), critical-path bullet (`:332`), T5 header, T7 header.

- Critical-path bullet says "T5, T6 run in parallel with T2", the wave table puts them in wave 1 after wave 0 merges. T5 needs a C++ build (heavy lock) and should pin a known key format; under C1 T2 changes the default format. T5 says it depends only on T0.
- Wave 0 has T0, T1, T3, T4 with no dependencies (4 tasks) and wave 1 has T5, T6, T8, T9 ready at once (4 tasks); the limit is 3 agents (Global Constraints `:43`). No ordering is given.
- All four T3/T4/T8/T9 docs tasks and T2 could also be delayed by the controller approvals (C1, C14); no turnaround assumption.

Fix: give a start-order list per wave (for example wave 0: T0, T1, T4 first; T3 after T0; wave 1: T5, T6, T8; T9 as filler or cut), say T5 pins `pre-g27` (as `amit-run.mjs:497` does) so it is independent of T2, and note the approval latency as a schedule risk.

### I9. US-101 third look will mostly retest unchanged F2 priors

Plan: §6.4, T24, §7.2 closing paragraph.

- The cut-in replay tests reaction time, jerk and intrusion/sidestep (`2026-12-07-v03-ngsim-us101.md:14,51-56`). In this plan those are F2 priors that are not fitted (N-017, N-018, N-094, N-095 in §4.1). What changes in "ON fitted" is the AMIT/Ankeng-fitted spacing, speed and start parameters (F1), which the replay of a lane-change cut-in barely exercises.
- The third look therefore mainly repeats the second look, spending a one-shot holdout read on a near-null experiment. The plan's pre-registered reading (`:242`) does not say which F1 parameters are expected to move which US-101 quantity.

Fix: add to §6.4 a pre-registered prediction naming the quantities the F1 set can plausibly move (steady-state headway, free speed, not the cut-in reaction/jerk) and say that if none is expected to change, the look is deferred until a fitted reaction/intrusion set exists (a fourth-look budget needs user consent per §6.4 step 1). This is the single place where the controller might want the user's view; it is not required to proceed.

### I10. K-508 trigger is likely to fire, so the budget should be planned at 33.75, not 30.25

Plan: §0 item 1, §4.6, §11 row 5, T21.

- Trigger: any main measure still above its absolute G4 threshold on development data and identifiability exhausted. G4 absolute thresholds are far from current values: A02 first-vehicle MAE 1.4-2.3 s versus 0.5 s (`docs/car-traffic-parity-results.md:264`); Ankeng flow WAPE 27.99%, speed MAE 7.19 km/h against 15% and 5 km/h (`docs/engine-field-validation-results.md:1145`), and the plan itself says Ankeng residual error is attributed to signed merge constants that are not fitted (§6.1). So the trigger will probably fire on the Ankeng side regardless of the ML.
- The ML residual's inputs (queue position, class, occupancy) overlap with the D29 queue-position groups; the plan's own caveat (T21 step 6: freeze before T23) puts T21 on the critical path (20.25).
- The plan's 30.25 already exceeds the approved upper bound of ~30 (`:13`: "上緣"), with no contingency for review/fix rounds or T2 re-pin cycles.

Fix: state the expected cost as 33.75 with a probability, make the Ankeng-side trigger explicit ("residual cannot fix constants outside its input set; do not trigger on Ankeng merge-driven error alone"), and apply the cuts in §5 to pull the base down.

### I11. Replacement-day selection window is narrow and undocumented

Plan: §3.2 K-514. Q17 conditions: not in the G17 pool range (2025-06-02 to 2026-10-30), never read by any plan, archive complete, a working-day Monday. Between 2025-04-28 and 2025-06-02 the only Mondays are 05-05, 05-12, 05-19 (the contaminated three) and 05-26; before the dev days, earlier March/April Mondays; after the pool, November-December 2026 Mondays (archive coverage unknown). The plan should say what happens if fewer than three clean Mondays exist and whether days from a different season (late 2026) are acceptable as "same regime" holdout; the Ankeng calibration/development days are all Mar-Apr 2025. `fetchDay` also refuses pool days (`ankeng-fetch.mjs`, `assertNotPoolDay`).

Fix: add a fallback to K-514 (accept fewer days, or relax the weekday rule, decided by the controller before download), and a covariate check (same station list, same window) in T6.

### I12. T14 asks for equal-budget SUMO calibration across four car-following models in one search space

Plan: §5.3, T14. The search space lists `Krauss`, `IDM`, `EIDM`, `W99` together with their different parameters plus sublane parameters. A DE over a categorical model choice with the same 1500-evaluation budget is not "same optimiser, same budget" in any usable sense, and the SUMO side then gets a much larger effective dimension than Junction's 8-12.

Fix: fix one model per SUMO group (state which: the default Krauss for continuity with the v1 P3 SUMO runs, plus one alternative, for example EIDM, run separately with its own budget), register that in K-5xx, and report them as separate groups. Cut the D22 same-distribution group if the budget needs it (see §5).

---

## 3. Minor

- M1. Citation lines: `EFV:188` is the A02.zip download note, not the 15% threshold; `:419` and `:1100` are not the 5 km/h thresholds either (the thresholds appear at `docs/engine-field-validation-results.md:198,333,1145`). T0 re-verifies line numbers, but fix them now: `:55`, `:154-157` of the plan.
- M2. Nested `flock /tmp/junction-heavy.lock flock /tmp/junction-nbuild.lock "$THERMAL_RUN"...` (`:39`) differs from the controller's build command (nbuild lock only). Use the same acquire order everywhere and say the two locks are always taken heavy-first.
- M3. G21 row requires "JS and native frame-by-frame equal"; the plan drops it (`:231`) under "C++ first". Fine, but add it to the T17 write-up as an explicit scope note so the realism-goals G21 status text can say so.
- M4. G15 row of `docs/realism-goals.md:169` requires an open-trajectory comparison and states "no external claim until same level". The plan narrows to "車流部分" (§5.1, C11, U2). That is a scope reduction of a user-written goal. The controller may take the recommendation per the 2026-12-02 rule, but record it as a scope change in the G15 status text, not only as a plan decision. The plan's statement "no item requires the user" (`:303`, `:725`) is therefore too strong for U2.
- M5. Seattle and Yingcai are `external_check` yet were used repeatedly in G10 and engine-field diagnostics (`docs/engine-field-validation-results.md`); T23 calls them clean external checks. Say "external check, previously inspected".
- M6. T19 depends on the uncommitted G10 observer in the main worktree (C13); the plan notes it. Add a gate: T19 does not start until the controller names the observer version in writing.
- M7. T10 asks a Sonnet agent for bitwise parity of `log`, `exp`, `sqrt` across JS and C++; the escape clause (tolerance 1e-12) is good, but then K-504/CF2 "tolerance 0" tests are not both achievable. State which sampler outputs must be bit-exact (uniforms from SHA-256 are; transcendental outputs are not).
- M8. T9 downloads nothing but the role proposal for Lankershim/Peachtree is premature: no use is planned in any gate. Cut or defer.
- M9. §3.1 lists Ankeng calibration as one day (04-14) plus short excerpts; a single 51-minute window gives about ten 5-minute blocks, so the calibration objective on the Ankeng side is very noisy. Say so in §4.2 and weight Ankeng terms accordingly (pre-registered).

---

## 4. Compliance check (task items 2 and 3)

| Rule | Verdict |
| --- | --- |
| No fitting on holdouts; holdouts read once | Plan text is correct for A04/A05/A06/replacement days (T23) and US-101 (T24). B2 weakens the equivalent guarantee for development confirmation. A02 is an already heavily used development set. |
| Thresholds with cited source or [assumption] before fitting | Mostly yes (§4.4). Gaps: I7. |
| ML fallback | Compliant: trigger after parametric miss, residual/surrogate first, held-out closed-loop gate, freeze before the single holdout read. See I10 on trigger likelihood. |
| C++ first; absent field => byte-identical | Compliant (K-506, T2, T10-T12). I8 for T5/T2 ordering. |
| One `world.cpp` editor per wave | Compliant as scheduled (T2; T10, T11, T12 sequential). Wave 3 and 4 have no C++ edits. |
| Hash-locked files untouched | No task touches the listed files. T8 changes `library/`, which `studio/lab/provenance.mjs` hashes in its source scope (`provenance.mjs:13`) but does not lock; the provenance file itself is untouched. |
| Agents never edit the ledger | Compliant; controller edits it. The mechanics are B1. |
| No SUMO source | Compliant, with a static guard (T14). |

## 5. Scope and cost (task item 6)

Base 30.25 is at the top of the approved 21-30; with ML 33.75. Suggested cuts, in order, using the plan's own "cannot cut" list:

1. T20 (0.5, I2) and K-512: outside the goal list.
2. T9 (0.5, M8).
3. The emergency-passage comparison script in T3 (about 0.25): C4 already decides "keep C++, only quantify".
4. T14 same-distribution group (D22): not the main comparison; keep only if the main groups finish early (about 0.5).
5. T19 reduced to the Puding event only (already in the plan's cut order).

Cuts 1-3 bring the base to about 29.0; cuts 1-5 to about 28.2 (with ML about 31.7). Nothing here needs the user. The user-level items are the G15 scope wording (M4, controller may decide and log) and, only if I9 is accepted, a decision to defer the US-101 third look.

## 6. What needs the user and what does not

- Needs the controller, not the user: B1 (ledger mechanics), B2 (partition), I1, I3, I4, I6, I7, I8, I11, I12.
- Controller may decide and log for veto (per the 2026-12-02 rule): I2, I9 option "defer", M4.
- Only the user can authorise: a fourth look at US-101 (plan §6.4 already says so).
