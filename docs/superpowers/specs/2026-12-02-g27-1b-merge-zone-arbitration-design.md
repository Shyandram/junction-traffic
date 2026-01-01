# G27 1b: one merge-zone arbitration per region and step (C-MZ1), design rev 5.7

- **Revision 5.7, 2026-12-03**, branch `g27-1b-mz`: the MZ-4 prototype's round-2 findings (`g27-1b-mzi` `172c73f`, reviewed by Codex): command-faithful tier-3 envelopes (F1), a newcomer appended as tail during replay under three conditions (F3), `held_rest` condition 1 kept strict (F4), the exact-restore attribution defect as an MZ-7 prerequisite (F2, an engine fix), and the Q12 recommendation to defer option 1. Section 19.13.
- **Revision 5.6, 2026-12-03**, branch `g27-1b-mz`: wording fixes from Codex's check of rev 5.5 (MZ-6 GO once these are fixed and the revised A16 (i) passes in full): joiner exclusion only for bodies outside the closure, explicit bounds for non-spatial shared keys, the probe fires no command, the cost bound includes every probe, `clear` takes precedence over `held_rest`. Section 19.12.
- **Revision 5.5, 2026-12-03**, branch `g27-1b-mz`: Codex's check of rev 5.4 (MZ-4 round 2 GO; MZ-6 NO-GO until closed): geometric exclusion of lateral joiners from unconnected lanes, a conservative future read-key bound for the cross-step closure, the `held_rest` probe cloned from clone step k, probe charging and the cost bound aligned with J_max + C + 2, and the end-point wording and A16 (i) 5 made consistent with `held_rest`. Section 19.11.
- **Revision 5.4, 2026-12-03**, branch `g27-1b-mz`: fixes from Codex's review of rev 5.3 (GO for the MZ-4 prototype round 2 only): `held_rest` on an explicit tick-dependency inventory with wider closedness and an extra-step safety check; cross-step shared-state closure; one-shot commands per fork; an irreversible-downgrade joint check with a proven bound; one stagnation episode across edge types, B edges diagnostic until A10 is re-checked; handover by `end_kind`. Section 19.10.
- **Revision 5.3, 2026-12-03**, branch `g27-1b-mz`: a second, conditional end point `held_rest` (Codex recommendation, the controller's delegated ruling, logged for veto) after the MZ-4 prototype (`g27-1b-mzi` `aba5eca`) showed every search in the harness-capped scenes ending unknown at K_max; stand-offs of chosen rest are recorded under section 7 and stay unknown → tier 3; no behaviour beyond that (Q12 stays the user's). Section 19.9.
- **Revision 5.2, 2026-12-03**, branch `g27-1b-mz`: six fixes after Codex's review of rev 5.1 (MZ-4 corpus prototype GO, `fork()` GO, MZ-6 NO-GO until the gate dependencies are untangled): U8 alignment of A16, shared-state closure, joint-check charging, A16 split into prototype prerequisites and integration acceptance, k* pinned, one-shot consumption. Section 19.8.
- **Revision 5.1, 2026-12-03**, branch `g27-1b-mz`: rulings D1–D8 from the Codex and reviewer reviews of rev 5 (logged in the ledger for user veto). The lookahead runs on a new **world fork**, not the migration checkpoint (D1); the budget is counted, never timed (D2); the lookahead ends only when every member has cleared, involvement is predictive (D3); inconclusive only inside the members' dependency closure (D4); exogenous changes invalidate before motion, divergence without one is an invariant failure (D5); a deterministic joint check (D6); the MZ-6 gate A16 (D7); minors (D8). Section 19.7 maps them.
- **Revision 5, 2026-12-03**, branch `g27-1b-mz`: **tier 2 becomes an engine lookahead** (ruling, Codex-advised, after the implementer's A14 on `g27-1b-mzi` `2cbb559` showed the bracket unsound; ledger "MZ-2 A14 not passing (K10); tier 2 → C-MZ1 (c) engine lookahead"). Section 4.2 is rewritten; section 19.6 maps the change. Robust tier 1 is unchanged (0 violations).
- **Revision 4.2, 2026-12-03**, branch `g27-1b-mz`: three items from the reviewer's focused check of rev 4.1 (section 19.5): the possible-leader set, component Jacobi over all in-step shared state, and the JS/C++ visibility mechanism with ABI 3. With them written, MZ-6 is GO once A14 passes on both backends with zero violations in every cause class.
- **Revision 4.1, 2026-12-03**, branch `g27-1b-mz`: bounded amendments to rev 4 (`b4b43ab`) after its review (reviewer and Codex) and the implementer's first A14 measurement (`g27-1b-mzi` `5be511a`). Section 19.4 maps every item. Gates set by the controller: full MZ-2 is GO once Lemma L is fixed (this revision); MZ-4 tier 2 and MZ-6 stay NO-GO until A14 passes on both backends, the GS fixtures included.
- **Revision 4, 2026-12-03**, branch `g27-1b-mz`.
  - Rev 1 is `0d0c863`; rev 2 is `61ea788` (corpus `154ea04`, oracle and hook `1b7badd`); rev 3 is `67e79ae` (oracle `859aca8`). Rev 4's oracle and corpus are `effc7ac`.
  - Rev 4 answers the review of rev 3 (reviewer and Codex). Section 19.3 maps every finding.
  - Engine base: `4ca6a5c`, fixer Q round 9.
- **Status: design only.** No engine behaviour changes. The only engine edit is the test-only `CorridorWorld({ testUncontrolledSeams })` option, which the oracle uses (section 12.5). Its default path is proven frame-identical.
- **Review of rev 3:** tier 2 is not a bound (outside leaders, unlocked time-varying limiters, Gauss–Seidel reads), plus important items on Lemma 3, class-1 bodies, family A's fidelity, Lemma 2's premise and Codex's items. Rev 4 answers each (section 19.3). The pure-module implementer has started MZ-2 (as a measurement, not wired in) and MZ-4 tier 1 on `g27-1b-mzi`; rev 4 lists the module changes it implies in section 16 and edits none of them.
- **Review of rev 2** (ledger, "C-MZ1 rev 2 reviewed"):
  - GO for MZ-1 (geometry), MZ-3 (lines, σ, κ) and MZ-5 (locks). A separate implementer builds them on `g27-1b-mzi` from `61ea788`; nothing in rev 3 changes their interfaces except that σ is per fleet (4.6) and the static-body line is withdrawn (5.5), which MZ-3 must note.
  - MZ-2 (envelopes) waited for the tier-2 fix: section 4.2 now defines lo^K as the shadow rollout of the engine's own law.
  - MZ-4 (arbiter core) waited for the DP and successor fixes: sections 5.4 and 5.7.
  - MZ-6 (world integration) is NO-GO until rev 3 is reviewed.
- **Decision being implemented:** the delegated, Codex-advised strategy change C-MZ1. No more AQ rules. Instead, each merge region is arbitrated once per step:
  - freeze the step-start snapshot;
  - predict the motion of every relevant body on one time axis;
  - choose a passing order and, jointly, an action for every involved vehicle;
  - commit simultaneously.
- **Rule inputs this design honours:**
  - **R1.** C-ON2's exogenous onset extends to never-owner overrunners, per pair, only when the history shows the follower could never stop. Missing history, once-avoidable contacts and stop-line geometry are all model.
  - **R2.** Arbitrate per conflict point: valid passage commitments first, then each approach's lead-body arrival, then a fixed key.
  - **R3.** A profile is locked until release or a change in the safety condition. Escalation is immediate. De-escalation needs the conflict envelope to be clear.
  - **R4.** A stop line lies outside the crossing swept path. When the safe line can no longer be reached, the vehicle brakes at capability and the outcome is classified honestly.
  - **Ruling on review Important 5 (delegated):** revise so that no signed text changes. A stationary body physically inside the taker's path is a physical obstruction, handled like any obstacle; it is not a priority reversal. There is no global class 0 that overrides valid commitments.

Terms:
- A *region* is one merge zone, keyed by its target lane: the target-lane region plus each approach's region (`regionsFor`).
- A vehicle's *seam* is the boundary from its approach into the target lane.
- *Capability* b is `capabilityOf(agent, grip, legacy)` this tick (U5), with grip point-sampled (U1). It is 4 m/s² for a car on the corpus's dry surface, as measured by the oracle.
- `canStopBefore(d, v, b, dt, 0, tol)` is the solver's discrete stoppability test (τ = 0).
- *Cleared*: the rear of j is past j's seam by the yielding body's `profile.gap` (1b-AQ, C-AQ1), or j has left the route.
- *Shadow* (rev 5): wherever later sections say "shadow" or [lo^K, hi^K] for tier 2, read **the lookahead** of section 4.2: the candidate plan played by the engine itself on a clone of the world. The rev 3–4.2 shadow and its bracket are retired.

---

## 1. Why the AQ series did not converge (unchanged from rev 1)

Eight rounds of narrow rules each closed their target scenes, and the scans then found new T3s. The census (parts 4–9) shows five structural causes:

1. Each rule decided ONE yielding vehicle against ONE priority body and only *predicted* the rest. The predictions over-braked (free envelope) or under-predicted (constant speed).
2. In-step state leaked into decisions: live owners, unset ranks, and in-step occupancy written by vehicles processed earlier. This caused the 87 order-dependent platoon scenes.
3. Stop lines sat inside the crossing envelope:
   - the C-AQ2 seam is the convergence point;
   - the C-AQ6 contact boundary left a body partly in the other's path.
4. Profiles flip-flopped between brake and line every step.
5. Onset was coupled to ownership. Ownership depended on processing order (C-AQ7 Part A turned 13 contacts model).

C-MZ1 removes all five:
- one joint decision over every involved body;
- only frozen step-start inputs;
- no stop line inside a crossing path;
- locked plans;
- onset follows the overrun episode, not ownership.

**What rev 2 adds.** Rev 1 still made one wrong turn of the AQ kind: its robust "proceed" envelope (a priority body "may stop anywhere") made every committed pair infeasible. Its closing-speed fallback then braked both bodies into the merge (review Critical 1, the round-8 67cb9c5 failure). Rev 2 fixes this in two places:
- it adds a *known-constraint* tier between robust and fallback (section 5.3);
- it states the action family and its completeness exactly (sections 5.1 and 5.4).

The oracle (section 12.5) measures what any family can achieve on the corpus.

## 2. Scope

### 2.1 Zone modes
`exclusive`, `approach_following` (every brake envelope) and `predictive_zipper` (every policy). A mode enters in only two places:
- the region extents: an approach_following approach region extends past the seam by `outlet_clearance_m`;
- the *passage grants* the mode issues (section 5.2).

Vehicles that are not involved keep every existing mode rule: C-AF2/C-AF3 entry holds, `yieldCaps`, C-AP2/C-AP3, `planEntries`, `planZipper` and `zipperSpeed`. There is one change for them: every line they are given is bounded by their safe line σ (section 4.6).

### 2.2 Involved vehicles of a region R (target lane t)
I_R is computed once, from the step-start snapshot, and frozen for the step. A vehicle is involved when its route reaches t and one of these holds:
- (a) its body overlaps a region of t and it has not cleared;
- (b) it is the step-start reservation owner, or a member of the owner record;
- (c) (rev 5.1, D3: predictive) after one free step at hi_1 it could not stop before its safe line σ_i at this tick's capability. So a body is involved one step before it becomes committed, while it can still yield;
- (d) it is a ranked contender of R this step.

Excluded from the choice of actions, as today:
- lane changers (7E M-c);
- vehicles in physics takeover;
- waiting-area transfers.

**Excluded is not absent (rev 3, code review of MZ-5).** An excluded body gets no action from the arbiter, but it stays in the problem as a *static or known obstacle constraint*: a body in physics takeover or a waiting-area transfer is held static at its step-start pose (its known constraint), and a lane changer enters with its known-constraint envelope on the lanes it occupies. Becoming excluded **does not release a lock** whose predecessor set contains the body (section 5.6). Otherwise a yielder would be released toward a crashed body still lying in the crossing.

The arbitration runs only when I_R holds bodies of two or more approaches. Otherwise nothing changes, and the frames are bit-identical to 4ca6a5c (A8).

### 2.3 Cross-region composition (review Critical 3)
A vehicle can belong to two regions at once, for example as the occupant of region A on A's target lane and as a contender of region B downstream (corpus family `cross`).

**Rule (rev 3: a monotone fixpoint; review of rev 2, Important "cross-region composition").** Regions that share an involved body form one *component*. A component is arbitrated as one problem:
1. Each region is first arbitrated alone, regions taken in a fixed order (downstream first, then by target-lane id).
2. Each body's *composed action* is the most restrictive of its actions across the regions of the component, in the lattice P ≻ Y(λ far) ≻ Y(λ near) ≻ Y_B ≻ B (a nearer line is more restrictive).
3. Every region whose plan used a body's motion in its envelopes is **re-validated** with that body's composed action as a known constraint. A region whose plan is no longer feasible is re-arbitrated with the composed actions as lower bounds: actions may only escalate, never relax.
4. Steps 2–3 repeat until no composed action changes: the fixpoint.

**Termination (rev 4: proved; review of rev 3, Codex).** Rev 3 argued "actions only escalate", but step 3 re-arbitrates a region, and a re-arbitrated region could hand a body a less restrictive action than it already had. Rev 4 makes the monotonicity structural instead of assumed:
- The loop's coordinates are the (body, region) pairs, the same granularity as the locks (`merge_locks` rows are per body and target). After every re-arbitration of a region, a coordinate's action is the **meet** of its previous action and the new one: the more restrictive in the chain P ≻ Y(λ far) ≻ Y(λ near) ≻ Y_B ≻ B. When both are yields, its predecessor set is the union of the two sets, both of that region. A body's composed action (step 2) is still the most restrictive over its regions; its locks stay per region, so each predecessor set is cleared against its own region's seam.
- Each coordinate's actions form a finite chain C_(i,R) (P, one Y per candidate line, Y_B, B), so the vectors live in the finite product lattice Π C_(i,R), and the sequence of vectors is non-increasing in it.
- Predecessor sets only grow under the union and are subsets of the region's finite I_R, so they stabilise too.
- A round that changes no coordinate ends the loop; every other round lowers an action by at least one place or adds at least one predecessor. So the loop ends after at most Σ (|C_(i,R)| − 1 + |I_R|) + 1 rounds.
- The bottom (every body B) is always available, so the loop always has an answer. A region that has no tier-1 or tier-2 plan under the composed lower bounds takes tier 3 (5.5), and the component is reported as tier 3.

The round count is logged per component (diagnostic `arbitration.rounds`); the corpus's only multi-region family, `cross`, is a two-region chain.

**Soundness.** In the last round no coordinate changed, so every region was re-validated (step 3) against the final composed actions of every other region. What the loop does **not** give is optimality across regions: it returns the first fixpoint reached from the per-region plans, which need not be the least restrictive one (heuristic H15).

**When re-validation fails for a downstream region at a shared body.** The region is re-arbitrated with tier 1 only at that conflict point (robust envelopes do not depend on the upstream plan). If tier 1 is empty there, the component goes to tier 3 as a whole.

**Order edges are lower bounds too (rev 4.1; Codex: "the union can form a ring inside one region").** Rev 4's union of predecessor sets could, if a region's re-arbitration flipped the order of i and j, leave i waiting for j (old round) and j waiting for i (new round): a wait-for ring inside one region. Rev 4.1 carries, per region, the set E_R of precedence edges (h before i) of every earlier round, and a re-arbitration considers **only orders that extend E_R**. Then every predecessor of an earlier round is still earlier in the new order, the new P_i contains the old one (so the union is automatic), and every round's order is a total order consistent with all edges: no ring inside a region can form. Edges only grow and are finite, so termination is unchanged. If no feasible order extends E_R, the region takes tier 3. As a defence the wait-for graph is checked after the loop: an intra-region cycle is a design defect, reported as `merge_standoff` with `cycle` and thrown under `JUNCTION_G27_INVARIANTS=throw`. It **cannot silently yield a contact**: every final plan was either re-validated by the shadow in the last round (soundness above) or is a tier-3 plan, which is reported (`fallback: true`) and whose contacts are classified by section 6.

**Cycles (rev 4: detected and reported; liveness not claimed).** A ring of merges (region A's target lane leads into region B, whose target leads back into A) can produce a wait-for cycle across regions: i yields to j in one region while j yields to i in the other. The loop above still terminates, so the arbitration itself never loops; but the bodies may wait for each other indefinitely. Rev 3's "broken by the smallest target-lane id" is **withdrawn**: it was not proven to break the cycle (the released body can meet the same partner again in the other region), nor to be safe. Rev 4 detects cycles exactly (the cross-region wait-for graph over the composed predecessor sets, built from the frozen snapshot, section 7) and reports `merge_standoff` with `cycle: [target lanes]`. Resolving a ring is G26's, like C-LV1. The corpus and the 7C networks have no ring (`cross` is a chain).

**Locks after the fixpoint** (rev 3, code review of MZ-5). `commitLocks` runs **once per component, after the fixpoint**, on the composed actions. Intermediate plans are never committed, because a provisional relaxation would trip its de-escalation throw.

**Moving lines under a lock.** Lines are recomputed every step and move forward as the predecessor advances. A body held under Y gets λ_held = min(λ'_now, λ_lock), so a held line never moves forward past the locked one during the lock (MZ-4).

All of this is deterministic and order-independent: components come from the frozen snapshot, and regions are taken in a fixed order.

### 2.4 Outside the arbitration
These keep their rules and enter only as known constraints (speed caps, stop lines) or not at all:
- closures and gates;
- the downstream space;
- bare seams;
- path conflicts (C-PC1/C-PC1a);
- walkers;
- lane-change targets.

The robust envelope ignores gates (a gate may open).

### 2.5 Reuse interface
The pure core `arbitrate({ dt, tolerance, bodies, conflictPoints, grants, geometry })` returns `{ order, plans: Map(id → action), tier, diagnostics }`. A path-conflict adapter (C-PC2) would build conflict points from `pathConflicts` regions.

## 3. Snapshot, time axis, guards

- **Frozen inputs** (review Critical 3: "freeze the candidate set and all data"). The arbitration reads only the step-start state, after the tick-start ownership rebuild and before any vehicle moves:
  - each body's route, position, speed, capability, profile, footprint, z and height;
  - this step's known external caps (speed_caps, driver, failure);
  - the step-start owners and ranks, the mode grants, and the previous locks.

  The candidate set I_R, the arrival steps, the lines and the order are all computed from these inputs alone. No live owner, no in-step occupancy and no other value written during motion is read.
- **Sort order.** Regions go downstream-first, then by target id. Bodies go by the 1b-AG comparator: request tick, then id.
- **Time axis.** Integer steps k = 0..K, using the solver's discrete form:
  - braking: v ← max(0, v − b·dt);
  - free: v ← min(max(v, cruise), v + a·dt), capped at k = 0 by known caps.
- **Horizon.** Bounded by resolution (section 4.5), capped at K_max = ⌈30 s/dt⌉ (heuristic H3).
- **Guard for braking ≤ 0** (review minor; rev 4 aligned with the MZ-3 implementation). When the capability is b ≤ 0 (zero grip):
  - the braking rollout coasts: v constant;
  - `stationarySafeSpeed` is never evaluated with b ≤ 0;
  - a **moving** body reaches no line ahead of it, and is committed (κ = 1) with respect to every partner whose path it reaches;
  - a body **at rest** (speed within the tolerance) is static: it stays where it is, every line at or ahead of its front is reachable, and it is not committed.

  Every rollout, line search and fallback takes this branch explicitly, and MZ-2 tests it.

## 4. Envelopes and geometry

### 4.1 Bounds the solver guarantees
After a step, a body's realized speed lies in [max(0, v − b·dt), min(max(v, cruise), v + a·dt) ∧ caps]. The one exception is an I-5 contact stop, which is itself a contact. Envelopes recomputed from realized states are nested over time.

### 4.2 Two envelope semantics
- **Robust envelope** [lo_k, hi_k]:
  - lo is the capability-braking rollout ("may stop anywhere");
  - hi is the free rollout, or the line or cap of the body's action.

  This is used for tier 1 (section 5.3). It is sound against every behaviour the solver allows.
- **Tier-2 verification: the engine lookahead (rev 5).**

  **Why the envelope approach is retired.** Revs 2–4.2 tried to bound the engine's motion by envelopes computed beside it: an idealised free rollout (rev 2), the engine's law as a shadow (rev 3), and the shadow bracketed between outside leaders at robust lo and hi (revs 4–4.2, Lemma L). The implementer's A14 at `2cbb559` shows the bracket unsound, because the engine's longitudinal law is not monotone:
  - the next speed falls as the body's own position rises (less room);
  - under the low-speed headway and the opening factors it is not monotone in the body's own speed either;
  - the queue-start hold depends on when the body asked (`asksStartResponse` is stateful).

  Measured (`scratchpad/a14-41-js.txt`, `a14-41-native.txt`, `a14-mt--corners.txt`):

  | variant | violations | max |
  |---|---|---|
  | rev 4.2 bracket, `many` 6+4@8 | 12 | 1.74 cm |
  | `corners` variant (fixes those) | 111 Lemma L violations | 4.8 mm |
  | queue start, two-leader case | 6 | 0.15 m |

  An envelope beside a non-monotone, path-dependent law cannot be made sound by more branches or a margin. Rev 5 stops bounding the engine and **runs it**.

  **Definition (rev 5; rev 5.1).** When tier 1 has no plan for a component (5.3), each tier-2 candidate plan (5.4) is verified by a **lookahead**:
  1. **Fork (rev 5.1, D1).** At the arbitration point of the step (after the tick-start snapshot, before any motion: the same state the frozen inputs of section 3 come from), the whole world is **forked**: a new world operation, on both backends, that copies the running world's complete state into an independent world stepped by the same engine. The fork carries every vehicle, walker, signal controller, gate, reservation table, overrun and episode record, lock, RNG stream and the processing order.
     - **The fork is not the migration checkpoint.** Rev 5 named `CorridorWorld`'s exact restore; that mechanism does not exist for 7C (reviewer, rev 5 review C1, verified in `research/corridor-world.mjs`): `checkpointExactFlow` / `restoreExactFlow` require `prepared.supportsMigration`, which is false for signals and stop lines, walkers, lane changes, roadside and transit stops, `driverResponse`, delayed sensors, demand requests, `map.movements`, route restrictions, rail, lateral filtering, facilities, and non-external flows or boundaries; the C-150 guard refuses any world with physical actors; and `#exactState` lacks `motion.queueStartStates`, the `walkerApproaches` forecasts and sensor and driver state.
     - **Coverage by feature class** (table below). A world that holds a class the fork does not yet cover makes the fork **refuse**: the component is `merge_arbitration_unknown` → tier 3 for the step. The fork never drops state silently.
  2. **Inputs.** Every exogenous input is held at its step-start state for the whole lookahead. *Levels* (external speed caps, external signal overrides, failures, grip) keep their step-start value (zero-order hold). *One-shot commands* (a restore, a gate command, a scene action) fire **exactly once** (D8). **Rev 5.2:** the fork records every one-shot command of the run as *consumed* or *pending* at the fork point (part of the forked state). Clone step 0 fires exactly the commands pending for that step, as the real step does, and marks them consumed; no later step of that fork fires a consumed command again, and a command pending for a later tick is not fired in the fork (it is a future exogenous input, 5.6). **Rev 5.4: each independent fork** (a candidate's lookahead, a joint lookahead, a re-search) starts from the real step's own consumed/pending record and fires each pending command **exactly once within itself**; forks do not share the record, and the real run fires the command once in its own step. **Rev 5.6:** a `held_rest` probe is not such a fork: it inherits the record of the fork (or real state) it is taken from and fires **zero** commands (4.2, condition 4).
     - **What is exogenous (D5).** An input is exogenous only when it arrives through the **external harness channel** (the step input). A scene action scheduled through the harness is exogenous at its step. A schedule the engine executes itself (the scenario's own timed actions, the signal plan, demand, anything in world state) is stepped by the fork and is **never** an exogenous input for the lookahead, its invalidation or its input episodes. **Onset classification is separate (rev 5.2; interpretation 10 accepted):** U8's table-4 onset rows are kept, so an overrun or contact at a scheduled or incident closure that begins keeps its signed exogenous onset under U8; it is never read as model because of this rule. Other engine-scheduled events follow 6.3 as before.
     - Everything else, the signal plan, walkers, spawns from the scenario's demand, lane changes and cut-ins, non-involved vehicles, leader chains and all shared state, is advanced by the fork's own engine.
  3. **The candidate.** At clone step 0 the component's members get the candidate's actions through the arbiter's ordinary output channels (5.7), with the locks they imply. Every other component gets the plan already decided for it this step (joint check below).
  4. **Later clone steps (no nesting; D4).** At every clone step k ≥ 1 the arbiter runs in **replay mode**:
     - tier 1 over the locked domain, exactly as the real arbiter does at that step;
     - if tier 1 is empty, the component's committed plan (the candidate, or the plan already decided for another component) is replayed;
     - no lookahead is started inside a lookahead.

     **Dependency closure (D4).** The members' closure at clone step k is the smallest set of components that contains the candidate's component and is closed under: sharing a body, a leader chain (on any lane) between their bodies, overlapping regions, and (rev 5.2) **a read/write dependency on shared state**: a component joins when it can write an entry that a closure component reads, or read one that a closure component writes, **at the same step or any later step of the horizon** (rev 5.4: cross-step; state written at step k and read at k+1 or later counts, e.g. a lock, a reservation owner, a hold, an occupancy history row or an episode record). The entries are keyed: occupancy rows per lane segment, holds and lines, lock rows, gate states, region and path reservation owners (the shared state of 5.7 (4)); the possible writes are taken from the component's robust envelope over the remaining horizon, and every entry keeps a **writer log** (the components that have written it in the fork so far). **Future read-key bound (rev 5.5).** The writer log only records the past; the test uses conservative upper bounds over the remaining horizon:
       - **R̄(X)**, the keys component X may read from now to the horizon's end: every lane segment, region, path, gate and crossing that intersects X's robust envelope [lo, hi] over the remaining horizon (swept geometry, 4.3), widened by **d_read**, the largest distance any solver query reads (leader search, visibility, crossing preview, gap acceptance, yield approach; taken from an inventory of read ranges kept like the tick inventory, with a lint on query ranges), plus every lock, hold, line, reservation-owner and episode record keyed by a body of X, by a region in that set, or by a body whose robust envelope can enter that set;
       - **W̄(Y)**, the keys component Y may write from now to the horizon's end, built the same way from Y's robust envelope (its occupancy, the records keyed by its bodies and by the regions its envelope touches).
       - **Non-spatial keys (rev 5.6).** Spatial keys alone are not enough. Let S(X) be the spatial set above (segments, regions, paths, crossings, gates). Both bounds add, per class, for every body b of X or able to enter S(X):

         | class | in R̄(X) and W̄(X) |
         |---|---|
         | lock rows (`merge_locks`) | every row of every target lane in S(X), and every row naming b as owner or predecessor |
         | hold and line records | every hold and line of every region and approach in S(X), and every record of b |
         | owner records (region owners, region, path, crossing and emergency-seam reservations, overrun settle) | every owner record of every region, path and crossing in S(X), and every record held by b |
         | episode records (`merge_episodes`, `merge_standoffs`, `taker_history`) | every record of every target in S(X), and every record of b |
         | gates and their controllers | every gate in S(X), plus the full state of every signal controller or gate schedule that drives any of them |
         | RNG streams | every stream any b, any spawn point whose reach set meets S(X), or any engine subsystem acting on them draws from; a stream shared world-wide is a key of **every** component that draws from it |
         | counters (id allocation, spawn and sequence counters, any count a branch reads) | every counter any of those code paths reads or writes; a world-wide counter that can influence motion or processing order (e.g. id allocation, which orders processing) is a key of every component that touches it |

         These classes come from a **shared-key inventory** kept with the engine (like the tick and read-range inventories, with a lint): every shared, non-spatial piece of state must appear in it with its class. State missing from the inventory is treated as read and written by **every** component, which merges them all into one closure (conservative, never unsafe).

       X and Y are dependent when R̄(X) ∩ W̄(Y) or R̄(Y) ∩ W̄(X) is non-empty, or the writer log already shows a write by one to a key in the other's R̄. Both bounds cover the whole remaining horizon, so a write at step k read at any k′ > k is caught. For a `held_rest` certificate the horizon is unbounded, and the bounds use each body's reach set (below) in place of its envelope. It is recomputed at every clone step from the fork's state. **Consequence:** a component outside the closure cannot affect a member through bodies, leaders, regions or shared state at any step of the horizon; the prototype checks it with `rows_read` and the writer logs (no member read in the fork touches an entry written, at that step or any earlier one, by a component outside the closure; A16 (i) 6). A component **in** the closure that would need a new tier-2 search at k ends the lookahead **inconclusive at k**. A component **outside** the closure plays its committed or tier-1 plan; if it has neither, it plays the no-enumeration shape of 5.4's hard limit (interpretation 9, section 14) and is marked *unplanned*; if an unplanned component enters the closure, the lookahead ends inconclusive.
  5. **Verdict.** The candidate is **verified** when it reaches an end point (every member cleared, or `held_rest`; below) with no `vehicle_contact`, no overlapping footprint, no unreported overlap and no model physical overrun involving a member of the component. It is **rejected** when the fork shows any of these before the end point. It is **unknown** when the lookahead ends inconclusive, reaches K_max, or runs out of budget.

  **End points (rev 5.1, D3; rev 5.5 wording).** A lookahead ends verified at exactly one of two end points: **clearance**, when every member of the component has cleared its region (1b-AQ) or left the route, at the first clone step start that shows it (k*, rev 5.2; end kind `clear`); or **`held_rest`**, when the certificate below holds at a clone step start (k*, end kind `held_rest`). There is no other end point. **Precedence (rev 5.6):** when every member has cleared, the `held_rest` conditions would hold vacuously; clearance takes precedence and the end kind is `clear`. `held_rest` applies only while at least one member has not cleared. Rev 5's second end point (stop at the first clone step where tier 1 is feasible) is **dropped**: it made tier 2's soundness rest on P3 for tier 1 (Codex Critical 1; reviewer I1). A lookahead that reaches K_max = 30 s (H3) at neither end point is **unknown**, not verified.

  **End point `held_rest` (rev 5.3; conditional, sound; Codex recommendation, logged for veto).** The lookahead also ends **verified** at clone step start k when a **held-rest certificate** holds there. The clearance end point stays the rule in every case the certificate does not cover. The certificate holds when **all** of these hold:
  1. **Held, not chosen.** Every member that has not cleared is at rest (speed within the solver tolerance) with its front behind its σ line (rev 5.7, F4: strict; a front past σ never qualifies), and is held there by an **effective zero-speed command from the external harness channel** (a held level, 4.2 (2), whose cap is 0 for that body at k). Rest chosen by the arbiter (Y, Y_B, B) or by car-following does not qualify.
  2. **Closed closure (rev 5.4: widened).** The members' dependency closure (4.2 (4)) is closed under the held inputs for all later steps. Each of these must be shown, not observed:
     - **Longitudinal joiners (rev 5.6: outside the closure only):** no body **outside the closure** and no spawn point lies on a lane from which the **lane graph** (every connection, not only current routes) reaches a lane of the closure; this covers queues that could still form behind it. Bodies already in the closure are not joiners: a non-member queue at rest behind a held member (P4) is part of the closure and is covered by conditions 3 and 4, not excluded here.
     - **Geometric exclusion, not graph exclusion (rev 5.5).** Lane-graph disconnection alone never excludes a body or spawn point. Every body **outside the closure** and every spawn point in the world gets a conservative **reach set**: the union of the swept footprints (4.3, inflated by the type's half-width and the largest lateral offset) of every lane it can occupy, where "can occupy" closes its lane under longitudinal connections, lane-change adjacency (including lateral filtering), every crossing or conflict path that starts on a reached lane, and every lane a reroute could select. A spawn point's reach set is that of its spawn lane for every vehicle type its demand can emit. A body or spawn point is excluded only when its reach set is **disjoint** from the closure's geometry (the closure bodies' footprints and the paths to their σ lines). So a vehicle that spawns on a lane with no graph connection to the closure and later crosses into it laterally, or sweeps across it on a crossing path, is not excluded: its lane-change adjacency or crossing path puts closure geometry in its reach set, and the certificate does not apply. A body with unconstrained 2-D motion (physics takeover) has an unbounded reach set and disqualifies.
     - **Crossing and lateral swept bodies:** no body outside the closure whose swept geometry (robust hi, unbounded horizon, 4.3) can intersect the closure's bodies or their paths: crossing traffic at a path conflict, lane changers and laterally filtering bodies on adjacent lanes, bodies in physics takeover.
     - **Walkers and crossings:** no walker that can reach a crossing on or adjacent to a closure lane, and no crossing whose state can change.
     - **Rerouting:** no body whose route can change (dynamic rerouting, route choice, detours); reachability above already ignores routes, and a body with a mutable route anywhere upstream disqualifies.
     - **Shared state:** no component outside the closure can write, at any later step, an entry the closure reads (cross-step, 4.2 (4)).
  3. **No tick-keyed dependency (rev 5.4; replaces rev 5.3's "no pending event" and assumption T).** Tick independence is **established by construction, never inferred from observation**. The engine keeps a **tick-dependency inventory**: every branch of the step that reads the absolute tick or a function of it (a modulo, an offset, a deadline), each with the state it gates. Minimum entries:
     - signal plans (cycle, offset, phase timers, external-override expiry);
     - timers stored as absolute ticks (dwell, queue-start "when asked", driver response, delayed sensor samples, gate and closure schedules);
     - periodic or scheduled demand (spawn ticks, headway timers);
     - scheduled scene actions and incident schedules executed by the engine;
     - lock, hold and reservation rules keyed on `since` or an age;
     - RNG draws keyed by the tick;
     - liveness timers (W_s, T_s) only as diagnostics: they may not gate motion.

     The certificate applies only when **every** inventory entry is inert for every body and object of the closure and for everything that could join it (2): no live signal controller, no running timer, no scheduled spawn or action, no age-keyed rule that can change state. Each entry carries an explicit inertness predicate; the certificate evaluates them, never a run of steps. A lint test (A16 (i) 5) fails when the step reads the tick outside an inventoried accessor, so a new tick dependency cannot enter without an entry.
  4. **Safe and unchanged, including the extra step (rev 5.4).** At k the closure has no contact, overlap or overrun; one further step, the **probe**, under the held inputs produces **no contact, no overlap and no overrun** (physical or rule) in the closure, and leaves the closure's **complete** forked state (positions, speeds, solver internals, locks, holds, gates, reservations, writer logs, RNG streams consumed by the closure) bit-identical, apart from the tick counter. A repeated pose alone is not enough.
     **The probe (rev 5.5).** The probe is a fork of the lookahead's own fork **at clone step k**, not of the real step start. It inherits clone step k's consumed/pending record, so it never re-fires a command consumed earlier in that lookahead, and it fires nothing new (only held levels apply; harness commands for later ticks are not in it). It steps once in replay mode and is discarded. **No recursive verification:** the probe evaluates no `held_rest` certificate and starts no lookahead of its own. The lookahead's fork stays at step k, so if the certificate fails the lookahead continues toward clearance from there. The re-validation at real step starts (below) uses a probe forked from the real state at that step start, with the real run's record.

  **Anything that cannot be certified is not verified (rev 5.4).** If any condition cannot be decided (an inventory entry without an inertness predicate, a body whose swept geometry or route mutability is unknown, a feature class the fork covers but the certificate does not), `held_rest` does not apply: the lookahead continues toward clearance and is unknown at K_max.

  **Why it is sound (P3 over the whole closure).** By (2) nothing outside can act on the closure at any later step. By (3) every tick-reading branch of the step is inert for the closure, so the step restricted to the closure is the same function at every tick. By (4) the closure's complete state is a safe fixed point of that function under the held inputs, and the extra step itself is safe. The engine is deterministic, so by induction the closure stays in that safe state at every later step while the inputs stay held: P3 holds for the whole closure, not only for the held body.

  **Reuse and invalidation.** A plan verified by `held_rest` is committed with end kind `held_rest` and k* = the first step start at which the certificate held. From k* on, the certificate is **re-checked at every real step start** (conditions 1–4 on the real state, no search) and the plan is kept while it holds. Any change in a precondition invalidates it before motion and the component is re-arbitrated: the hold lifting or changing is an **exogenous change** (D5, an input episode); any other change (a body or spawn that can now join, an inventory entry that becomes live) is endogenous and never exogenous.

  **Candidate order.** Candidates are tried in the lexicographic order of 5.3 (π by R2 key position by position, then action progress), and the **first verified candidate is the plan**. So the plan is the lexicographically best verified one, and the order is deterministic. A rejected candidate is skipped; an unknown one is skipped too, and the component is unknown only if no candidate is verified and at least one was unknown (otherwise tier 2 is empty).

  **Commitment and replay.** A verified tier-2 plan is committed with its locks (5.6), its **end tick** k* and end kind (rev 5.2: for `clear`, the **first step start after clearance**, i.e. the first step start whose snapshot shows every member cleared, evaluated on step-start snapshots as the arbiter sees it; for `held_rest`, the first clone step start at which the certificate held) and its **reference frames** (the fork's frames of the dependency closure, step by step). At each later real step before k*, the arbiter does exactly what replay mode did:
  - tier 1 over the locked domain first;
  - otherwise the committed plan, **without a new lookahead**.
  - **Handover at step start (D8), by end kind (rev 5.4).** `clear`: at the start of real step k*, before arbitration, the plan's rows hand over and the component is arbitrated afresh. `held_rest`: there is no handover at k*; from k* the certificate is re-validated at every step start (below), the plan is kept while it is valid, and the component is re-arbitrated before motion at the first step start where it is not.

  **Newcomers during replay (rev 5.7, F3; extends H17).** A body that becomes involved in a committed component after its plan was committed (by 2.2 (a) or (c); for example c-cd1's b2) is not covered by the plan. Replay may append it **as the tail** only if all three hold at the step it joins:
  1. it can stop before σ_i (`canStopBefore` at capability);
  2. appending it is consistent with FIFO on its approach, with the component's closed prefixes (it is not inside one, 5.4) and with the existing locks (no lock of the plan has to change);
  3. the dependency closure is recomputed from that step with the newcomer included, and the newcomer is a member for the rest of the **same** replay verification (its frames are compared, and the clearance end point waits for it).

  The rule is part of replay mode, so the fork and the real run apply it identically. If any condition fails inside a fork, that lookahead returns **unknown**. If it fails in the real run, the component is re-arbitrated before motion at that step.

  So the lookahead is paid once per plan, not per step. A `held_rest` plan instead keeps its plan from k* by re-checking the certificate (above).

  **Divergence is an invariant failure (D5).** At each replayed real step, the realised frames of the dependency closure are compared with the reference frames for that step. A difference **without** an exogenous input change is an invariant failure: it throws under R27 (`JUNCTION_G27_INVARIANTS=throw`), is reported as `merge_lookahead_divergence` otherwise, and a contact that follows it is **model**. **Re-anchoring:** when a real step runs a lookahead for any component, its final joint lookahead (below) plays every committed plan too; its frames replace the reference frames and end tick of every committed plan it verifies, so a new plan elsewhere is verified against the committed ones and never diverges them silently.

  **Exogenous input change (D5; Codex Critical 2; reviewer I3).** When an exogenous input changes at a step start, every committed tier-2 plan whose dependency closure it touches (the changed body itself, or a body, lane or region of the closure) is **invalidated before motion**, and its component is re-arbitrated at that step (tiers 1–3 as usual). The change opens an exogenous input episode (6.2). Onset is judged **per pair on actual history** (6.3): a contact is exogenous only if it was never avoidable at any step start since the change.

  **Several tier-2 components in one step (joint check; D6; Codex Important 1; reviewer I4).**
  1. They are decided one at a time in the fixed component order. A component's candidates are verified against the plans already decided this step; a component not yet decided enters with its committed plan if it has one, else its tier-1 plan, else the 5.4 unknown shape.
  2. One **final joint lookahead** plays all chosen plans together, with the committed plans of the other components and the tier-3 plans of any fallback component.
  3. **Search phase.** If it does not verify every tier-2 plan, the **first failing component in the fixed order** is re-searched with the others fixed, and step 2 runs again. At most J_max re-searches per step in total (a count). No re-search happens after the downgrade phase has begun.
  4. **Downgrade phase (rev 5.4).** Let D be the set of components downgraded to tier 3 this step; it starts with the components that fell to tier 3 in steps 1–3. A downgrade is **irreversible within the step**: a component in D is never searched again in that step. Repeat:
     - run one joint lookahead of the current combination: the tier-2 plans of the components not in D, the tier-3 plans of D, and the committed plans of every other component (a committed plan whose closure contains a member of D is included as it stands, not re-searched);
     - if it verifies every tier-2 and committed plan in it, stop: that combination is final;
     - otherwise add **every** failing component to D (a committed plan that fails is downgraded for the step, its locks kept as in 5.4's unknown rule).
     **Plans count as verified only by the joint lookahead of the final combination.**
  5. **Termination (rev 5.4).** D only grows, and every non-final iteration of (4) adds at least one component, so (4) runs at most C + 1 joint lookaheads, with C the number of components in the step. The search phase runs at most J_max + 1. So a step runs at most J_max + C + 2 joint lookaheads and at most J_max re-searches, and no component is re-searched after any downgrade: a component A cannot be re-searched twice because B and then C downgrade, since downgrades happen only after searching has ended. The fixed component and candidate orders make the result deterministic.

  **Charging (rev 5.2).** Every joint-check step is charged to deterministic counters only:
  - a re-search (3) spends the re-searched component's own per-step counters, B_steps and B_cand, from what remains after its first search, and one unit of J_max;
  - every joint lookahead of the search phase (2, 3) or the downgrade phase (4) spends a per-step counter **B_joint** (cloned world-steps of joint lookaheads), separate from the components' counters.
  - **`held_rest` probes (rev 5.5):** one fork and one world-step each, charged to the **B_steps of the component** whose lookahead runs the probe; a probe inside a joint lookahead is charged to **B_joint**; the re-validation probe at a real step start is charged to that component's B_steps for that step. A probe that does not fit the remaining count is not run, the certificate does not hold, and (for re-validation) the plan is invalidated before motion and the component re-arbitrated, never kept unverified.
  When B_joint is spent, every tier-2 plan and every committed plan of the step that was not verified by a complete joint lookahead **of the final combination** joins D (unknown → tier 3); no further lookahead runs. B_joint should be sized for (J_max + C + 2) · (K_max + P_J) world-steps, probes included (placeholder; rev 5.6). The counters depend only on the snapshot, the fixed component order and the candidate order, so the same state gives the same charges, plans and frames on every machine and backend.

  **Budget, unknown, tier 3 (D2).** The budget is a **deterministic count**: per component per step, cloned world-steps (B_steps) and candidates (B_cand, below the hard limit of 5.4, 10⁴); per step, joint re-searches (J_max) and joint-lookahead world-steps (B_joint; charging above). **Wall time is diagnostic only** (`arbitration.lookahead_ms`); a wall-time watchdog, if any, aborts the run loudly with an error and **never changes frames**, so frames do not depend on machine load. When the count is spent before a candidate is verified, the component is `merge_arbitration_unknown` (5.4) for the step, and tier 3 (5.5) decides it. **Tier 3's metrics (closing speed, earliest impact) always come from the robust envelopes** (D8), never from lookahead forks, so tier 3 is a pure function of the snapshot. An unknown step is reported and its contacts are classified by section 6. It is never exogenous.

  **Locked inputs (rev 5).** The exogenous inputs held in the lookahead are the *locked inputs* of the plan (5.6, 6.2): a change in any of them at a later step is a safety-condition change, invalidates the plans whose closure it touches (above) and opens an exogenous input episode for their members.

  **Classification.** C-ON2 stays per pair: an onset is exogenous only if the follower could never stop (6.3). A lookahead miss, a budget exhaustion, an inconclusive or unknown end, a divergence and endogenous re-planning are **never** exogenous.

  **Fork coverage by feature class (D1).** The fork must carry, per class:

  | class | state the fork carries |
  |---|---|
  | core flow (external flows, lanes, closed lanes, boundaries) | vehicles with their solver state, lane and closure state, boundary queues |
  | merge state | reservations, region owners, `merge_locks` with end ticks, reference frames, episodes, stand-offs |
  | longitudinal internals | `motion.queueStartStates` (the queue-start hold depends on when the body asked), opening and caution state |
  | signals and stop lines | controller phase, timers, plan position, stop-line state |
  | walkers and crossings | walkers, `walkerApproaches` forecasts, crossing state |
  | lane changes and lateral filtering | manoeuvres in progress, gap-acceptance and filtering state |
  | roadside and transit stops, facilities | dwell timers, occupancy, facility queues |
  | driver response, delayed sensors | `driverResponse` state, delayed sensor sample buffers |
  | demand, requests, non-external flows | spawn queues, pending requests, demand RNG streams |
  | `map.movements`, route restrictions | movement tables and any restriction that changes in a run |
  | rail | rail vehicles, crossing warnings, gates |
  | physical actors (C-150) | patches, contacts, faults, pedestrians, bodies in physics takeover |
  | RNG and order | every stream, the processing order |

  **Coverage gate.** A class is covered only when, for a fixture of that class, fork-then-step equals step **bit for bit** for K_max steps, on both backends (A16 (i) 2). Until its gate passes, a world holding that class makes the fork refuse. The corpus needs core flow, merge state and longitudinal internals; the 7C networks need most of the table, and until they are covered their tier-2 components are unknown → tier 3 (K12).

  **Component Jacobi and `visible_n` in the lookahead (rev 4.2 rules).** They are engine rules (MZ-6), so the clone runs them exactly as the real run does: the same boundary, the same member set, the same step-start reads. They are not what makes the lookahead exact: the clone replays the real run's own processing order, so the two would agree bit for bit even under Gauss–Seidel reads. They stay because A3 (identical frames in every processing order) needs them. A lookahead taken without them would still equal its own real run, but not the run under another order.

  **Backends.** The fork steps on the run's backend, so the lookahead and the run are bit-equal by construction. The arbitration's choice depends on the clone's frames; those are backend-independent by A4 (JS = C++ frames). So the decision is the same under both backends whenever A4 holds, and A14 checks it under both.

  **What is kept from revs 3–4.2.**
  - The **time-varying limiter** concern is answered without special rules: the signal controller, walkers and occluders are stepped by the clone's engine. Only *external* overrides are inputs, held at their step-start value.
  - The **12.6 fixtures** stay, as lookahead-equality tests.
  - The margin μ is **retired**: the verdict is the engine's own detector on frames bit-equal to the run's, so there is no numerical gap to cover (H13).
  - **Lemma L** (leader monotonicity) and the bracket rules are **retired**: tier 2 no longer bounds anything. The rollout probe (`corridor-merge-bracket-probe.mjs`) is kept as the record of why.
  - **Lemma GS** is replaced by component Jacobi (5.7 (4), rev 4.1–4.2), which stays for A3 as above.

  **Local clones (future work; not used until proven).** A clone of only part of the world (a dependency set D around the component) is allowed only after proving that D is **closed over the horizon**: nothing outside D can change anything inside D within K steps, and D's own evolution is exactly the engine's. The proof obligations:
  1. **Bodies.** Every body whose robust envelope (tier 1's sound [lo, hi], swept geometry) can come within interaction range of a body of D within K is in D. Interaction covers leader chains on any lane, lateral neighbours (lane-change gap acceptance), crossings, path conflicts and other merge regions.
  2. **Cut-ins and spawns.** Every lane from which a lane change into a lane of D can start within K, and every spawn point whose spawns can reach D within K, is in D, with its demand stream.
  3. **Shared state.** Every shared table a body of D reads or writes (occupancy, the reservations of 5.7 (4), signal controllers, walkers and crossings) is in D whole, with every writer of it.
  4. **RNG.** Every random draw D makes comes from streams no body outside D advances, or D includes those bodies.
  5. **Processing order.** D's bodies keep their relative order, and the engine's result for them does not depend on the interleaving with bodies outside D (component Jacobi over D's boundary).
  6. **Check.** A local clone and the whole-world fork give bit-equal frames for D on the whole corpus and the 7C networks, both backends.

  Until then the lookahead forks the whole world.

  **Cost model (placeholders; the implementer is measuring a prototype).** Per component and plan:

  C_plan ≈ N_tried · (R + K_end · W) + N_probe · (R + W)

  and per step, over all components (rev 5.5, consistent with the joint-check bound of 4.2):

  C_step ≤ Σ_components C_plan + J_max · (component re-search, within that component's B_steps / B_cand) + (J_max + C + 2) · (R + K_max · W + P_J · (R + W)) + H · (R + W)

  with P_J ≤ K_max the probes inside one joint lookahead (at most one per clone step at which conditions 1–3 hold; charged to B_joint) and H the `held_rest` plans re-validated at this real step start (one probe each; charged to their component's B_steps). Rev 5.6: every probe, in a candidate lookahead, a joint lookahead or a real-step re-validation, is a fork plus one world-step and is in the bound.

  | symbol | meaning | value |
  |---|---|---|
  | N_tried | candidates tried before the first verified one | TBD (prototype) |
  | R | one whole-world fork (D1) | TBD |
  | K_end | clone steps to an end point (clearance or `held_rest`) | TBD (corpus: ≤ K_max = 300) |
  | N_probe | `held_rest` probes per plan (at most one per clone step at which conditions 1–3 hold) | TBD |
  | C | components decided in the step | TBD |
  | W | one world step of the clone | TBD (≈ one real step) |
  | B_steps, B_cand, J_max, B_joint | the per-component and per-step budget, deterministic counts only (D2; joint charging, rev 5.2) | TBD (set from the measurements) |
  | wall time | diagnostic only (`arbitration.lookahead_ms`) | measured, never a budget |

  Replay makes the per-step cost zero between plan changes. Tier 1, when it has a plan, needs no lookahead. The corpus cost and the 7C network cost go into this table after the prototype; until then the budget is a placeholder, and an over-budget step is unknown → tier 3, never a silent pass. The joint check (D6, rev 5.4) adds at most J_max + C + 2 joint lookaheads per step, charged to B_joint, which is sized for (J_max + C + 2) · (K_max + P_J) world-steps (rev 5.6: probes included).

### 4.3 Geometry (review Important 4; rev 3: one geometry for both tiers)
The engine's pose model is polyline. A pose takes the yaw of the span that holds its centre. So a turning body whose centre is just before a corner protrudes up to L/2 (2.315 m for a car) past the corner along the incoming span. The detector sees that pose whenever a step ends with the centre within the last v·dt metres before the corner.

**Rev 3 decision (code review of MZ-1): swept boxes for both tiers.** Rev 2 used swept boxes for tier 1 and pose-sampled footprints for tier 2, on the belief that swept boxes were more conservative. They are not. A box translated along its own yaw over [from, to] on one span sweeps exactly a box of length L + (to − from). So per span, `sweptBodies(from, to)` and `poseSampledBodies(from, to)` cover the same planar set, up to the closure at the corner point and span-level z on slopes. Pose sampling costs about 25 times more elements for no difference.

| use | geometry |
|---|---|
| tier 1 (robust intervals [lo_k, hi_k]) | the swept oriented boxes of `sweptPlanarFootprints` per span over the interval. The union contains every step-end pose the body can take, corner poses included. `offset_m` is applied as a lateral shift of the box |
| tier 2 (rev 5) | none of its own: the lookahead's verdict is the engine's detector (end-of-step poses, C-CD1) on the clone's frames |
| *(rev 5: retired)* tier-2 margin (H13) | – |
| detection (unchanged) | end-of-step poses, all pairs, C-CD1 |

- **Tier 1 uses the robust interval ("may stop anywhere") in swept geometry; tier 2 (rev 5) uses the engine itself.** Revs 3–4.2's tier-2 shadow intervals in the same geometry are retired with the shadow.
- **Clipping at corners is rejected.** The detector sees the protruding pose, so clipping would make the planner less conservative than the detector, and a plan judged contact-free could then contain a detected contact.
- **Over-conservatism is handled by the tiering,** that is, by the interval. Rev 1's Critical 1 (a body parked near its own seam lands inside the other's robust swept path, giving ℓ = −∞) is resolved because tier 2's interval for a static body is a point.
- **Slopes.** z is taken per span (the span's z range), as in C-CD1's height test. The corpus is flat; MZ-1 tests a sloped span.
- **The corpus confirms the cost of the protrusion.** In C-LV1 the protrusion makes any order infeasible: neither oracle family has a completing member (section 12.5).
- **Regression check** (review of rev 1): with the planner on, the completion count must not drop. This is acceptance A5 over 829 completing scenes (rev 4).

### 4.4 Conflict pairs
- Bodies i and j of different approaches whose remaining paths intersect form a conflict pair.
- Same-route pairs are car-following: the solver keeps them apart, and I-5 detects rear-end contacts.
- A pair is *separated at step k* when their geometry sets (per tier) at step k are disjoint, z-overlap tested as in C-CD1.

### 4.5 Resolution of a pair (horizon)
A pair is resolved at k when one of these holds:
- (i) both bodies are static: at rest and held;
- (ii) the passing body has cleared (1b-AQ release).

Once one body is static, the other's whole remaining path to its release is tested against the static set in a single geometric check.

### 4.6 Lines, the safe line and R4 (review Critical 2, σ gaps)
- **Clearance line ℓ_i(j)**: the farthest front position at which i's whole stopped body lies outside j's remaining path up to j's release, in the tier's geometry.
  - The search steps forward in half-body increments using i's own swept box per increment, so no overlap is skipped.
  - The first touching increment is bisected 40 times.
  - If i already overlaps j's remaining path, ℓ_i(j) = −∞: i is a physical obstruction to j (section 5.2).
- **Safe line σ_i**: the farthest front position at which i's stopped body is outside all of the following, in swept geometry, for every partner type of the scene's fleet:
  - the full crossing path of every other approach of R;
  - the target-lane segment those approaches sweep up to the region end;
  - every path-conflict region and every other merge region that overlaps i's route there.

  **Region extents and fleet (rev 3; code review of MZ-3, and the rev-2 minor "scene fleet or global worst case").**
  - The region extents are taken from the guard's own **mode-dependent region rows** (`regionsFor`: an approach_following approach region extends past the seam by `outlet_clearance_m`). They are never re-derived from the map.
  - σ uses the **scene's fleet**, not a global worst case: σ is compiled per (approach, own type) against every partner type the prepared scenario admits on the partner lanes (the lanes' `allowed_types`, the set restoreFlow and spawning admit).
  - restoreFlow additionally **refuses** a body whose type has no compiled σ row, with a loud error. Compiling for the admitted types is the rule; the refusal is the defence.
  - **σ is per (target, approach, type) (rev 4; review of rev 3, I3).** The corpus values come from compileSafeLines on `g27-1b-mzi` at `ed17c2d`, generated into `research/corridor-merge-oracle-sigma.mjs` (`corridor-merge-oracle-sigma-gen.mjs`). seam − σ is L/2 = 2.315 m for both approaches of the feeder/ramp layout and for out1 (feeder, ramp) and out2 (out1) in `cross`, but **0.89 m** for the feeder of the two-approach main/feeder layout (`af3`, `af3-stoppable`: 6 scenes) and for ramp2 in `cross` (6 scenes). The three-approach main/feeder/ramp layouts (`af3-ramp`, `c-aq2`) keep 2.315 m. Rev 3's "σ = seam − L/2 in the corpus" was wrong for those two approaches; the oracle now reads σ from the table. The values are measured from the compiled geometry; rev 4 does not derive them by hand.
  - **The release point (rev 4; review of rev 3, I4).** Lemma 2 (5.4) needs σ_i to lie outside every partner's path **up to the partner's release**, that is, while j's centre is at most seam_j + gap_i + L_j/2 (cleared: rear past the seam by the yielder's gap). MZ-3's `crossingPath` sweeps j's centre up to the region end plus L_j/2, so the premise is: region end ≥ seam_j + gap_i.
    - In the corpus it holds with margin: the target region ends at seam + 4 m in every mode and hold, against gap_i = 1.7 m.
    - Rev 4 makes it hold by construction: the crossing path is swept to max(region end, seam + the largest gap among the admitted yielder types) + L_j/2 (an MZ-3 change, section 16). On every corpus layout this leaves σ unchanged.
- **A split that rejoins: the shared prefix (controller ruling 2026-12-05, split-rejoin shared prefix; no Codex review; veto-able).** Two approaches of a zone that are successors of one lane share their start: a split that rejoins at the target (the load benchmark's metro:tunnel and metro:detour). Read literally, each approach's crossing path starts at that shared point, so a body stopped at the start of either branch already touches the other's path, and σ = −∞ for both. Then every body on either branch is involved by 2.2 (c) with κ = 1.
  - The **shared prefix** of approach j against approach i runs from the common start to the **separation point**: the last station where j's swept body still overlaps i's swept approach lane, for the vehicle-class shapes of the table. It is found on the clearance-line grid (half-body increments from the start). The crossing path of j, as part of i's forbidden set, starts at the first increment whose swept set is clear of i's lane. j's poses between the separation and that increment touch no pose of i's lane, so the forbidden set i's approach-lane poses see is the same as from the exact separation. The prefix is defined from geometry only; nothing is tuned.
  - Conflicts inside the prefix stay with the rules that already govern them: car-following on the shared lane, and the diverge rules. σ is computed against the remainder.
  - When the two lanes never separate before the seam, nothing is left out.
  - **Compile report.** Every (zone, approach, type) whose σ is still −∞ is listed in the compiled table's report (`report.noSafeLine`). A test asserts the list is empty for the core and full corpus and for both load scenes. A listed row is a STOP, not a value to rely on.
- **No line beyond σ is ever handed out.** Every line given to an un-involved vehicle (the mode's entry line, the C-AF2/AF3 holds, a yieldCaps hold) and every candidate line of an involved one is bounded by σ_i. With today's hold distances (≥ 5 m) the entry line is upstream of σ, so the bound does not bind; for holds shorter than seam − σ it moves the line upstream to σ.
- **Lines against static bodies obey the same bound (rev 3).** Rev 2 let c-ramp stop "short of the static b-feeder", at the old contact boundary, which lies beyond σ. That line is withdrawn: a line against a static body is capped at σ like any other, and when σ is unreachable the body gets Y_B (section 5.5).
- **A line behind the front is never reachable** (implementer fix `c15dbf4`: a body past the line at low speed had counted as able to reach it). The σ table regenerated against `c15dbf4` is identical.
- **Involvement before σ is unreachable (rev 5.1, D3).** A vehicle that would no longer be able to stop before σ after one free step is involved (criterion c) from that step on. The counter `arbitration.late_involvement` lists bodies whose first involved step already has κ = 1 with no exogenous cause (no input episode, no restore, no admission); target 0 (A16 (i) 4).
- **R4 when it is too late.** When no line outside the partner's path is reachable (κ_ij = 1), i's only actions with respect to j are to proceed (P), or to brake at capability until j has cleared (Y_B(j)). **R4's "brake at capability" is Y_B for a yielder** (rev 3: R4 and κ/Y_B now say the same thing): the brake has a definite release, j's clearance. B, a hold with no predecessor, exists only in tier 3. i never gets a line inside the crossing path: the contact-boundary lines of C-AQ6/C-AQ6a are withdrawn. Section 5.5 shows this does not revive the C-ON2 14 m contact.

## 5. The joint decision

### 5.1 Formulation: one conflict point per region, a passing order, an action family
In a merge every approach converges onto one target lane, so a region has one conflict point. Merges in series (the `cross` family) have one conflict point per region and compose by section 2.3.

A **plan** consists of:
- a *passing order* π: a total order of the involved bodies that are not yet through, consistent with FIFO within each approach (car-following forbids overtaking);
- for every body, an *action* from the family **A**:

| action | meaning |
|---|---|
| **P** | proceed: no arbitration line or cap |
| **Y(λ, j)** | yield to j: approach line λ (a clearance line against j, λ ≤ σ), stop there if needed, hold until every body of the predecessor set P_i has **cleared**, then P |
| **Y_B(j)** | yield to j when no clearance line is reachable: brake at capability until every body of P_i has cleared, then P. This is R4's "brake at capability" (4.6) |
| **B** | brake at capability and hold, with no predecessor (only in the fallback tier, section 5.5) |

- In π, a body's *predecessor* j is the latest earlier body of another approach. Its **predecessor set** P_i (rev 3) is j plus every earlier cross-approach body of π that has not cleared at plan time. In tier 1, P_i clears no later than j (lemma in 5.4), so releasing on P_i is releasing on j; in tier 2 it closes the gap the reviewer found (a body h earlier than j, of a third approach, still in the crossing when j has cleared).
- The first body of each maximal same-approach run is the only yielder of that run. Its followers car-follow it, and their own lines stay behind it by construction.
- Releases are **event-triggered** (j cleared), not timed. So a yielder is released at the earliest moment that is safe against its predecessor, whatever j's speed turns out to be.
- This answers the rev-1 gap "P allowing mid-way stops can exclude time-shifted plans". Any time-shifted plan that keeps i behind λ until j clears is dominated by Y(λ, j): it is equally safe and never earlier. A plan that releases i *before* j clears is a time-separated plan, and tier 2 covers it (section 5.3).
- **The domination argument covers the yielder's timing only.** It says nothing about shifting the *leader's* timing. The oracle measures the cost (section 12.5): 11 scenes have a contact-free passing plan only with a LEAD timing shift of the first body (the K1 list, risk K1). Rev 4 isolates it: A plus LEAD alone (family AL) realises all 11.
- **Release on P_i, in the arbiter and in the oracle (rev 4; review of rev 3, I3).** The arbiter releases a yielder when every body of P_i has cleared. Rev 3's oracle family A released on j alone; rev 4's family A releases on the whole P_i, as the arbiter does. In tier 1 the two coincide (Lemma 1); the oracle's codes are identical on every rev-3 scene.
- **"A has a member" is not "the arbiter picks it" (rev 4; review of rev 3, I3).** The oracle answers whether *some* member of A avoids contact (and completes), searching orders closest to free arrival first. The arbiter picks the lexicographically best plan of the first non-empty tier by R2 (5.3), and judges feasibility with bracketed envelopes and the margin μ, not by playing the engine. A found member shows that the family suffices; it does not say which plan the arbiter chooses. Acceptance A1 and A5 test the arbiter's actual outcome.

### 5.2 Priority per conflict point: rule input R2, no class 0 (review Important 5)
The priority key of a body at R's conflict point is lexicographic:
1. **Valid passage commitment**, as a set:
   - (a) the region's reservation owner record: 1b-AF, including the U9 overrunner, which "takes the reservation";
   - (a′) **a predicted take** (rev 3, Codex partial item "a delayed rights-taking must be predicted"): a body whose lookahead trajectory (rev 5; tier 1: for a body the arbiter does not control, its robust lo) puts its front past the entry line at a step k > 0 of the horizon, before the record is free, will take the reservation by U9 at k. It ranks in class 1 from the plan's start, so no plan is built on the assumption that it yields at a line it cannot reach;
   - (b) a locked P (section 5.6);
   - (c) this step's mode grant: zipper nomination, the approach_following committed hand-off, or the C-AP3 lone nomination.
2. **Lead-body arrival**: the integer step at which the free rollout brings the body's front to its seam (0 for a body already past it). It is computed from the frozen pre-step snapshot only. A same-approach follower inherits its lead's position in the FIFO.
3. **Fixed key**: request tick, then id (1b-AG).

There is no class for "cannot stop". 1b-AP ("a stoppable vehicle yields to an unstoppable one", signed) holds as a consequence of **feasibility**:
- In tier 1, an order in which an unstoppable body must yield has no reachable line for it, so it is infeasible.
- In tier 2, Y_B is available without a line. To keep 1b-AP, **a committed body i (κ_ij = 1) may take Y_B behind j only when j is committed too (κ_ji = 1: two committed bodies time-separated, the Critical-1 shape) or when no feasible plan has j yielding to i** (j obstructs i's path, or j is held static by a known constraint, as in the C-ON2 14 m case of 5.5). Otherwise the stoppable j yields.

A valid commitment is never overridden by a body's own inability to stop when the committed-first order is feasible.

**Physical obstruction (K8, ruled by the controller in the rev-2 review: obstruction handling, not a U9 change, under three conditions).** When j's body already lies in the remaining path of the holder i and j cannot leave it except forward through the conflict point, any order with i before j is infeasible: i would have to drive through j. This is obstacle handling (the existing rule: no vehicle drives through a body), not a priority decision. It applies only under all three conditions:
- **(a) When.** Only when ℓ_j(i) = −∞ **at step start** (from the frozen snapshot) **and** the holder i can still stop short of j's body (`canStopBefore` at capability). Otherwise U9's contact clause governs: if i cannot stop short, the case is not obstruction handling and the existing U9 text decides it, with the outcome classified by section 6.
- **(b) Scope.** j's precedence covers only clearing i's path. It is a single placement of j immediately before i in π. j's same-approach followers do **not** inherit it: they keep their own R2 keys and come after i when i's commitment ranks first. Test: corridor-merge-corpus.test.mjs, "K8 b" (i3/approach_following: b-feeder, then c-ramp, then b2, in every order; the oracle's family A has this order contact-free and completing).
- **(c) Reservation.** The reservation stays with i throughout: the record, its rank and its successor rules are unchanged, and j's passage writes no record.
- **Placement, as implemented** (the implementer's brute-force comparator fix, recorded in rev 4.1): j takes its raised rank whenever the blocked holder i is the next body of i's own lane in π; j's followers keep their own keys (b).

Anything beyond these three conditions goes to the user.

If no feasible order exists (mutual obstruction: both bodies are in each other's paths), it is a stand-off: reported (section 7), not resolved. The oracle confirms that C-LV1 is this case.

### 5.3 Tiers (review Critical 1)
The plan chosen is the lexicographically best feasible plan of the **first non-empty tier**:

| tier | a plan is feasible when | interval (geometry: swept boxes, 4.3) |
|---|---|---|
| **1 robust** | every yielder's line λ_i is reachable (`canStopBefore` at capability); no body yields that cannot stop before its line (κ = 1 means it must precede, or go to tier 2); every yielder's stopped body is outside the remaining path of **every body of its predecessor set P_i** | robust [lo, hi] |
| **2 lookahead** (rev 5) | the candidate, played by the engine itself on a whole-world fork with exogenous inputs held (4.2), runs until every member has cleared (rev 5.1), or to a `held_rest` certificate (rev 5.3), with no contact, overlap or model physical overrun involving a member. This admits **time-separated plans**, in which two committed bodies pass one after the other (P then P, or P then Y_B), because the arbiter controls both. Y_B behind a stoppable partner only under 5.2's 1b-AP clause | the engine's own frames |
| **3 fallback** | no tier-1 plan and no verified tier-2 plan within the counted budget (section 5.5; unknown, a refused fork or the joint check → tier 3, 4.2) | robust (rev 5.1, D8: never the forks) |

**"Lexicographically best" means:**
- first, π compared position by position by the R2 key, so the committed body goes first whenever that is feasible;
- then, actions compared by progress: P, then Y with the farthest line, then Y_B, then B.

**The reviewer's Critical 1 example.** Grid "exclusive H=10 off=3 bf=28.5@3": b-feeder 28.5 m at 3 m/s, c-ramp 17 m at 10 m/s, witness "2". Here tier 2 contains the plan in which both bodies proceed: the oracle's first member, "both free", is contact-free and completes. Tier 3, and with it B/B, is never reached.

**With the rev-4 margin (review of rev 3).** The reviewer counted 69 of the 174 "free" members that break rev 3's gap-sized margin, this example among them (at step 8); there tier 2 would have given b-feeder P and c-ramp Y_B. Rev 4's μ (10⁻⁶ m, on pairs on different lanes, 4.2) keeps P/P: the free member is μ-clean, so P/P stays tier-2 feasible and is the arbiter's plan (oracle test "review Critical 1"). At μ = 1.7 m the oracle reproduces the reviewer: the free member breaks the margin and the best A_μ member is "b-feeder P, c-ramp Y_B", contact-free and completing. Either way B/B is not reached, so A12 stands unchanged.

Acceptance A12 asserts this for every scene with a completing member: no step in which two cross-approach involved bodies that both have κ = 1 are both assigned B while a completing plan exists in tiers 1–2.

### 5.4 Search, completeness and cost (review Critical 2: ">8 greedy"; rev 3: DP state, pair checks, cost bounds)

**Lemma 1 (target-lane FIFO under event release).** In a tier-1 plan, bodies enter the target lane in π order. *Proof.* By induction on π. The first body has no predecessor. A run head i is held behind λ_i, which is outside the remaining path of every body of P_i, until all of P_i have cleared; a run follower car-follows its head on its own lane and cannot overtake it. Every body earlier than i in π either belongs to P_i (and has cleared before i moves past λ_i), or had already cleared at plan time, or belongs to i's own approach (and is ahead of i on that lane). So when i enters, every earlier body has entered. ∎

*Consequence.* A body earlier than j in π clears no later than j, so in tier 1 "release when P_i has cleared" is "release when j has cleared", and checking i against P_i is checking i against **every earlier cross-approach body still in the region**. Rev 3 checks the whole set P_i, not only the consecutive pair: that is what the review asked for, and Lemma 1 shows it costs nothing in tier 1.

**Lemma 2 (lines are σ in a merge).** σ_i lies outside the full crossing path of every other approach, so σ_i ≤ ℓ_i(h) for every partner h, and the bounded line min(ℓ_i(P_i), σ_i) equals σ_i. A body that can stop before σ_i can therefore always yield, behind any set of predecessors. The premise is that σ_i is outside each partner's path up to the partner's release, which 4.6 ensures (rev 4, I4). (Rev 4's oracle family A uses exactly σ for every reachable yielder and Y_B otherwise; 438 of its 822 completing members use a line, section 12.5.)

**Prefix closure (rev 4; replaces rev 3's Lemma 3; review of rev 3, I1).** Call i *committed* when it cannot stop before σ_i at capability (κ = 1 for every partner). Rev 3 claimed that the committed bodies of an approach form a prefix of its FIFO queue, because a follower of a stoppable leader can stop behind it. That holds for states the solver produced, but nothing ensures it after a restore, or after a cap change, a grip drop or a failure on the leader. Corpus family `prefix-break` restores one: b-lead 2.685 m before σ at 4 m/s (it can stop) and b-follow 4.37 m behind b-lead's rear at 10 m/s (it cannot).

Rev 4 does not assume the invariant; it **closes** the prefix. For approach a, m_a = 1 + the FIFO index of its last committed body (m_a = 0 when it has none), and C_a = the first m_a bodies of a, committed or not.
- An uncommitted body inside C_a is enumerated with the committed ones, because letting it yield can strand a committed follower. In `prefix-break` the only contact-free order of A is b-lead, b-follow, c-ramp; when b-lead yields to c-ramp, b-follow runs into b-lead (oracle test "prefix-break"). The engine at 4ca6a5c does exactly that: a model contact at step 13, in JS and C++, in every order.
- Bodies behind C_a are uncommitted with no committed body behind them, and the tier-1 DP places them (Lemma 2).
- Tests: the oracle test "prefix-break" (b-lead stoppable, b-follow not; the single contact-free order) and the MZ-4 todo "prefix closure" in corridor-merge-corpus.test.mjs (pass order b-lead, b-follow, c-ramp without contact in every order; diagnostic `arbitration.prefix` = { feeder: [b-lead, b-follow] }).

**Tier 1: exact DP, polynomial, no size cap.**
- State: (k_1, …, k_A, a_last), where k_a counts the bodies of approach a already placed and a_last is the approach of the last placed body.
- The set of earlier bodies of a candidate i is exactly the first k_b bodies of every approach b, so P_i, λ_i, its reachability and its separation are functions of the state and i alone. The state is therefore exact: two prefixes with the same state admit the same completions.
- A transition places the head of some queue a: as a follower (a = a_last, P), or as a run head (Y(λ_i, ·) with release on P_i, feasible iff λ_i is reachable; or P if P_i is empty).
- The best order is built greedily with backward-DP look-ahead: at each position take the highest-R2 queue head whose placement leaves a feasible completion.
- Cost: O(Π_a (n_a + 1) · A² · T), with T the vehicle types: polynomial for a fixed number of approaches, for any number of vehicles. Rev 1's H4 (N_max) stays withdrawn.
- **Which bodies tier 1 bars from yielding (rev 4.1, the implementer's safer reading, confirmed).** In tier 1 only the bodies **ahead of the last committed body** of their approach (the committed closure) are barred from yielding. The class-1 extension of the closure below applies to the tier-2 and tier-3 enumeration only: a stoppable class-1 body may still yield in tier 1, and R2's lexicographic choice puts it first whenever that is feasible. Barring it in tier 1 would empty tier 1 where a robust plan exists.
- By Lemma 2 and the closure, tier 1 is empty **only** when two or more approaches have non-empty closed prefixes that each must precede the other (a committed body, or an uncommitted one with a committed follower, would have to yield), or when a physical obstruction (5.2) blocks every order.

**Tier 2: exact enumeration over the closed prefixes, verified by the engine lookahead (rev 5).**
- Only the closed prefixes C_a (sizes m_a) are enumerated: their interleavings, consistent with FIFO, and for each cross-approach run head one of two actions: P, or its yield, which is Y(σ) when the head can reach σ and Y_B otherwise (rev 4: an uncommitted head inside a closed prefix yields at σ, as in tier 1). Every body after them is placed by the tier-1 DP (Lemma 2: it can always yield).
- **Class-1 bodies that can stop (rev 4; review of rev 3, I2).** A body with a valid passage commitment (R2 class 1: the record, a predicted take, a locked P, a mode grant) that can still stop before σ would, under rev 3's split, be placed after every committed prefix by the DP, so it would yield to a lower-ranked committed body although R2 puts it first whenever that is feasible. Rev 4 **extends the closure to class 1**: m_a = 1 + the FIFO index of the last body of a that is committed **or** in class 1. Such bodies are then enumerated with their R2 key, and the lexicographic choice (5.3) puts them first when feasible.
  - Cost: a class-1 body is in the region or committed, so the closure is bounded by the bodies a region can hold, ⌊(hold + L)/(L + gap)⌋ + 1 = 4 per approach for hold 15, against 3 for committed bodies alone. Two approaches: at most 8!/(4!·4!) · 2⁸ = 17 920 tier-2 candidates, above the hard limit below (committed bodies alone: ≤ 1280).
  - **Measured gate.** MZ-4 logs the closed-prefix sizes and candidate counts on the whole corpus every step (A13). If no corpus component exceeds the hard limit, the extension stands. If one does, the fallback is the alternative the review offered: a class-1 body that can stop **yields at σ** when a committed body of another approach is unordered with it, which is logged as interpretation 6 (section 14) for veto.
- **Hard limit on the domain (rev 4; Codex).** Before enumerating, tiers 2 and 3 count the candidates of the component from its closed prefixes (the bounds below). Above **10⁴ candidates**, the component's arbitration for this step is `merge_arbitration_unknown`:
  - nothing is enumerated, and no plan is invented;
  - existing locks are kept as they are (escalation still applies to a locked body whose line became unreachable: Y_B);
  - every unlocked body yields to every body of another approach that is earlier by R2 key: Y(σ) when it can reach σ, Y_B otherwise; a body with no such earlier body proceeds (the tier-1 shape, which needs no enumeration);
  - contacts are classified by section 6 as usual (no exemption; an unknown step is not an exogenous input).

  A compile-time bound above 10⁴ is still reported as `merge_tier2_bound` (H14), and the runtime count is the guard. **Measured (implementer, `5be511a`, 2422 corpus snapshots):** the largest closed prefix is 2 bodies per approach and the largest candidate count 162, far below the limit, so the I2 gate passes on the corpus so far. The tier-1 DP agreed with brute force on 3000 random instances and all 2422 snapshots.
- Each candidate is **verified by the lookahead** of the whole plan to an end point, clearance or `held_rest` (4.2, rev 5.1; rev 5.5): every pair, not only consecutive ones, is checked by the engine's own detector on the fork's frames. The clearance step and the whole trajectory of every body come out of the fork; nothing is approximated by a per-pair summary. Candidates are tried in lexicographic order and the first verified one is the plan.
- **No memoisation (rev 5).** Rev 3's partial-plan memo keyed on shadow-trajectory digests is dropped: each candidate is played whole in its own clone, and two candidates share nothing a key could prove equal. Cost is controlled by the budget and by replay (4.2).
- **No pruning (rev 4.1; Codex: "unproved").** Rev 3's "exact pruning" (skip the other order of two committed bodies whose robust occupancy windows are disjoint) is **dropped**: it was not proven that the skipped order's plans are dominated once the followers' shadows change, and the cost bounds below never used it.
- **The tail is placed last (stated as a restriction, rev 4.1).** Bodies after the closed prefixes (uncommitted, with no committed or class-1 body behind them) are placed after the prefixes by the tier-1 DP; tier 2 does not enumerate orders that interleave them with the prefixes. Feasibility argument: each tail body can stop before σ, outside every crossing path (Lemma 2), so it can always wait for all prefix bodies; this is 1b-AP's direction (the stoppable yields). What is **not** proven is that no interleaved plan is needed when a tail body's presence on the target lane is what keeps a prefix body separated (a slower leader). Completeness of tier 2 is therefore claimed over tail-last plans only (heuristic H17). The gap is measured: the oracle's A enumerates every interleaving, so a scene that needs one shows as an A1 or A5 failure, and MZ-4 logs whether the oracle's member interleaves the tail.
- **Cost bound (Codex: "exponential entries; full enumeration in the fallback").** Tier 2 is exponential in the committed count, not in the number of vehicles. The number of candidates is at most M!/(Π_a m_a!) · 2^M, with M = Σ_a m_a, and each needs one shadow rollout of O(K · N) solver steps. The committed count is bounded by geometry: consecutive bodies on one lane are at least L + gap apart, and a committed body lies within d_stop(v) = v·dt + v²/(2b) of σ, so

  m_a ≤ ⌊(d_stop(v_max,a) + L) / (L + gap)⌋ + 1.

  | case | v_max | d_stop | bound m_a | candidates (A = 2) |
  |---|---|---|---|---|
  | corpus cars | 10 m/s | 13.5 m | 3 | ≤ 20 · 64 = 1280 |
  | `many` (12 m spacing), measured at step 0 | 10 m/s | 13.5 m | 1 per approach (the second body is 17.7 m from σ) | 2 · 4 = 8 |
  | `throughput` (20 m headway) | 10 m/s | 13.5 m | 1 | 8 |
  | urban arterial | 14 m/s | 25.9 m | 5 | ≤ 252 · 1024 ≈ 2.6 · 10⁵ |
  | freeway | 30 m/s | 115.5 m | 19 | out of reach |

  The bound uses standstill spacing; moving followers keep the engine's time headway as well, so real committed counts are smaller (the `many` and `throughput` rows). Rev 3 does not rely on that.

  So the design is exact and affordable at the corpus's urban speeds. **At arterial and freeway speeds the worst-case bound is not affordable**, and rev 3 says so instead of asserting completeness there (heuristic H14): a scenario whose bound exceeds 10⁴ candidates per component is reported at compile time (`merge_tier2_bound`), and such merges need a time-window DP (committed bodies ordered by their conflict-occupancy windows, pseudo-polynomial in K) before they are in scope. That is risk K2. It does not affect the 7C corpus.

**Tier 3** enumerates the same closed component with actions in {P, Y_B, B}: at most M!/(Π_a m_a!) · 3^M candidates, the same bound with base 3 (section 5.5), under the same hard limit.

**Interlock and > 8 vehicles: proofs, not assertions** (Codex partial item).
- *No wait-for cycle within a region.* Every Y/Y_B edge goes from i to bodies of P_i, all earlier in π. An obstruction edge (5.2) goes from the holder i to the obstructing j, and K8 places j immediately before i. So every edge points to an earlier position of the total order π, and the wait-for graph is acyclic. The only exception is mutual obstruction (both bodies in each other's path), for which no order is feasible: a stand-off, reported (section 7), which C-LV1 is.
- *Progress.* The first body of π is P. Every later body waits only for earlier bodies, each of which clears in finite time unless it is itself obstructed (a stand-off, reported) or held by something outside the arbitration (the downstream space: starvation, reported). By induction on π every body is released.
- *Across regions.* The fixpoint of 2.3 terminates (a non-increasing sequence in a finite lattice, rev 4). A ring of regions can still be a wait-for cycle; it is detected and reported, and its liveness is not claimed (2.3, 7).
- *Size.* Tier 1 is polynomial for any number of vehicles; tiers 2 and 3 grow only with the committed count, which the table above bounds. The `many` (10 vehicles) and `throughput` (12) scenes have one committed body per approach at step 0; acceptance A13 measures it every step.

- **Completeness claim.**
  - For each tier, the search returns a plan of that tier whenever one exists in **A** (exhaustive DP over a finite state space with exact feasibility per transition).
  - **Over the locked domain:** locks restrict A (section 5.6). When the locked domain has no tier-1 or tier-2 plan, the locks of that component are released for the step (a safety-condition change), and the search reruns over the full A before tier 3. Completeness therefore holds over the full A, not only over the locked domain (review Critical 2).
  - **What it does not claim:** completeness over *all* controls. A plan that slows a yielder just enough to arrive after j clears, without stopping, is in the oracle's family (SLOW, HOLD(t), LEAD) but not in A. The gap is measured, not assumed away: acceptance A1 holds the arbiter to every contact-free witness and oracle member on the corpus. A scene where A is too poor fails A1 visibly. The remedy is a richer A, never a weaker acceptance.
- **Brute-force cross-check (MZ-4).** On random instances with ≤ 4 bodies per approach and 2–3 approaches, the DP's choice must equal exhaustive enumeration of all orders and actions in A.

### 5.5 Tier 3 fallback (no plan in tiers 1–2)
Tier 3 is reached only when bodies that cannot keep clear of each other also cannot be time-separated, for example when both overrun at the restore.
- Bodies outside the infeasible component keep their tier-1/2 actions.
- **Metrics from the robust envelopes only (rev 5.1, D8).** Closing speeds and impact times are always computed on the robust envelopes [lo, hi], never on lookahead forks, so tier 3 is a pure function of the snapshot and needs no fork.
- **Command-faithful envelopes (rev 5.7, F1).** Tier 3's envelopes and metrics model each yield or brake command **where the engine actually applies and releases it**. A B or Y_B cap acts only while the body is upstream of the point where its channel stops capping it (the body's seam or the merge point); past that point the body's envelope is its uncapped robust envelope (free rollout for hi; braking for lo only where an engine rule other than the released cap still brakes it). Plans are compared on these envelopes. So a body that cannot stop before the release point is scored as passing it, and B/B is not scored as two stops when the engine cannot make them. **Evidence:** in `restore-committed` (both bodies committed at the restore), tier 3 on plain robust envelopes chose B/B, which treated capability braking to rest as certain; the cap is lifted once a body passes the merge point, and all 6 runs ended in contact (prototype `172c73f`). Table 4.8's onset rule is unchanged and stays per pair (6.6): a contact after the restore is exogenous only if the constraint was already active at the restore and the contact was never avoidable at any step since.
- Within the component, every order and every action in {P, Y_B, B} is enumerated. The component consists of the closed prefixes (5.4), so it is bounded by the cost bound of 5.4 (base 3) and the hard limit. Selection:
  1. the least maximum worst-case normal closing speed over the pairs that touch;
  2. then the latest earliest impact;
  3. then the R2 order, with ties going to B for the lower-ranked body.
- **Justification (H5).** Impact-normal relative speed sets collision ΔV, the main injury predictor (Gabauer and Gabler, 2008).
- **B/B with the brake/brake failure excluded.** B for both bodies of a committed pair can be chosen only when every alternative has a higher worst-case closing speed. And tier 3 cannot be reached while a time-separated plan exists (tier 2).
- The step is recorded as `fallback: true` (section 6.5).
- **c-cd1 at 17 m (review: "add a test that tier 3 picks all-B").** The oracle's family A has no contact-free passing plan there; every contact-free member holds b-feeder and c-ramp for good (corridor-merge-oracle.test.mjs). Every plan in which either of them proceeds touches (closing speed > 0), so rule 1 selects B for both; b2 is B or held behind b-feeder, which is the same trajectory, and rule 3 gives B. The arbiter-level test is a todo in corridor-merge-corpus.test.mjs until MZ-4.

**C-AQ6/C-AQ6a withdrawal and the C-ON2 14 m case** (review Critical 2; rev 3 corrected to match R4). Fixture: hold 14; c-ramp at front 15.9 m and 10 m/s; b-feeder held at rest at 29.99 m until step 30.
- c-ramp cannot reach σ = 27.685 m (the protrusion): `canStopBefore(11.785, 10, 4, 0.1)` is false (9.6 > 9.318). So it is committed with respect to b-feeder.
- **Rev 2 was wrong here.** It gave c-ramp a line "short of the static b-feeder", at the old contact boundary. That line lies inside the crossing path, beyond σ, which R4 forbids. The MZ-3 implementation already caps static-body lines at σ, as R4 requires.
- **Rev 3.** No line is reachable, so c-ramp gets Y_B(b-feeder): it brakes at capability and waits until b-feeder has cleared. The reviewer measured it: from 15.9 m at 10 m/s, Y_B stops c-ramp at about 28.4 m, before the first touch at 30.01 m. So the 14 m contact is not revived. Tier 2 admits this plan: b-feeder's known constraint (cap 0 at step start) keeps it static in the shadow, and no plan has b-feeder yielding to c-ramp (its body already lies in c-ramp's path), so Y_B behind it is admissible under 5.2's 1b-AP clause.
- When b-feeder is released (C-LV1, step 40), its path becomes crossing again and the plan is re-evaluated: the stand-off of section 7.
- The oracle agrees: `c-on2/avoidable` is contact-free in F and in A (c-ramp brakes as hard as it can and waits); `c-on2/unavoidable` (5 m) has no contact-free member in either.

### 5.6 Locks and hysteresis (R3)
Per involved body: `{ target, action, line, predecessors, since }`, where `predecessors` is the sorted predecessor set P_i (rev 3; rev 2 had a single predecessor).
- **Escalation** to a lower action (P → Y → Y_B → B, or a nearer line) is immediate.
- **De-escalation.** A body locked in Y, Y_B or B is offered only actions that are no less restrictive, until **every** body of its predecessor set has **cleared** or despawned. Then the lock is released.
- **Exclusion does not release** (rev 3, code review of MZ-5). A predecessor that becomes excluded (physics takeover, lane change, waiting-area transfer; 2.2) stays in the problem as a static or known obstacle and **stays in the predecessor set**. Rev 2's "left I_R releases the lock" is narrowed to: cleared, or despawned, or its route no longer reaches t. Otherwise a yielder would be released toward a crashed body still in the crossing.
- **A new predecessor.** When a plan that is equally restrictive comes with a different predecessor set (for example a new committed arrival ahead in π), the lock takes the new set. This is the implementer's fix on `g27-1b-mzi`, recorded here.
- **Held lines** are clamped: λ_held = min(λ'_now, λ_lock) (2.3).
- **A locked P is a passage commitment** (5.2 (b)). It is kept while it stays feasible.
- **A safety-condition change** reopens the full A for the bodies whose plan depended on the changed body, for that step. The changes are: an arrival with κ = 1, a restore, a changed external cap, a grip change, a failure, and (rev 3) a change in any **locked input** of a tier-2 plan (4.2). The same change opens an exogenous input episode (6.2).
- **No permanent hold.** Every predecessor has a definite clearance or is reported (stand-off, starvation, section 7). A predecessor that despawns or clears leaves the set.
- **Commit once.** `commitLocks` runs once per component after the cross-region fixpoint (2.3), never on an intermediate plan.

### 5.7 Commit, simultaneous and order-independent (review Critical 3)
All components are arbitrated before any vehicle moves. Outputs go through existing channels:

| output | channel |
|---|---|
| Y(λ, ·) | merge room line `SeamLine` of the row whose window holds the front, operand `merge_queue` |
| Y_B, B | `mergeYieldCaps` = 0 |
| involved | `StartHeld = 2` ("arbitrated"; co-entry tolerated in `reserve` and C++) |
| P | nothing |
| first body of π | zipper release forecast source |

Order-independence fixes:
1. **StartHeld and the C-AF1 take are no longer first-writer-wins.**
   - **StartHeld** per (body, region) is computed by the arbiter into a per-step map *before motion*; `reserve` (JS) and the C++ batch only read it.
   - **Successor owner (rev 3; review of rev 2, Important "successor owner").** Rev 2's "first body of π among possible entrants" contradicted K8: under obstruction handling the obstructing j is placed before the holder i in π, yet the reservation stays with i (K8 (c)). Rev 3:
     - **The holder keeps the record.** While the step-start record holder has not released (1b-AF), it keeps the record against every **non-overrun** entrant of the step: co-entries under StartHeld 2 (arbitrated passages) and the K8 obstructing body.
     - **A U9 overrun takes the reservation (rev 4; review of rev 3, Codex).** U9's text ("the overrunner takes the reservation") is kept and governs: an entrant whose entry is an overrun (it could not stop before the entry line, U8) takes the record in the end-of-step pass, even while the step-start holder has not released. There is no conflict with "the holder keeps the record", which rev 4 restricts to non-overrun entrants, and none with K8 (c): K8's obstructing j already lies in the holder's path at step start (ℓ_j(i) = −∞), so its body is past the entry line and its passage is no entry during the step and triggers no U9 take. U9's text is unchanged; the narrowing of rev 3's sentence is interpretation 7 (section 14).
     - **When the record is free,** the successor owner is the body with the **best R2 key among the actual entrants** of this step: the bodies whose front actually crossed the entry line during motion. It is not chosen from predictions.
     - **End-of-step pass.** Takes are resolved in one pass after all bodies have moved, over the entrants **sorted by id**, never in the per-vehicle loop. A **straddling** entrant (front past the line at step end, rear not yet) is resolved in that same pass, with the same key.
     - **The C1 throw** (Step 3e: an entry explained by neither an overrun nor StartHeld 2) is evaluated **after** this pass, never loosened.
     - Two rank-Infinity overrunners on one tick are therefore ordered by their finite R2 keys (item 2), never by the last one processed.
   - **Predicted takes** (5.2 (a′)) enter the plan's priority; the end-of-step pass records what actually happened. **A take that the arbiter did not predict is a model event** (rev 4; Codex: a missed prediction is the model's own error, never an exogenous input). It is recorded as an overrun for ranking (R2 at the next step) and its onset, and that of any contact after it, is classified by section 6 like any other; it opens no exogenous input episode. A14 counts missed takes (zero is expected under the bracket).
2. **Ranks are finite and recomputed.** A record's rank is the best R2 key of its members, recomputed every step from the frozen snapshot. A record rebuilt at tick start (`keptRank`) therefore always has a rank, and no record carries an Infinity rank into a comparison.
3. **Native `nearest_interval` tie** (longitudinal.cpp 40–58 keeps the first index on equal gaps). JS and C++ receive occupancy rows **packed sorted by (from, owner key)**, with the 1b-AG comparator as the owner key, and the JS `roomAhead` tie rule is "the lowest (from, owner key)". MZ-6 adds a test with two intervals at equal `from` in both orders.
4. **Pre-written sweeps** (region-local Jacobi occupancy, generalising C-OR1/C-OR2). Before motion, each involved body's one-step sweep [step-start rear, front_1] is written, with
   - **front_1 = max(min(hi_1, line or cap), lo_1)** (rev 3, Codex partial item "pre-written sweeps must not truncate an overrun"): a body that cannot stop at its line overruns it, and its sweep covers at least lo_1;

   and with defined metadata:
   - leader speed = the body's lo_1 speed, max(0, v − b·dt);
   - leader braking = its capability;
   - lateral bounds = its step-start offset and width, so `laterally_separated` evaluates identically.

   A body at rest under Y or B is written as stationary (speed 0). JS and C++ read the same packed rows. If the existing occupancy row lacks one of these columns, adding it is an ABI 3 change (R31), and MZ-6 stops and reports it (risk K3).

   **In-step rows of involved bodies (rev 3, rev-2 minor).** During motion a body normally appends its realised occupancy row, and later-processed bodies read it. For the bodies of one component that is a processing-order channel. Rule: an occupancy row appended during motion by an involved body is **invisible to the bodies of its own component** (they read its pre-written row), or is **identical** to the pre-written row. Bodies outside the component read rows as today. **Rev 4.1 (component Jacobi, 4.2 Lemma GS):** symmetrically, rows appended during motion by bodies **outside** the component are invisible to its members, who read those bodies' step-start rows.

   **Rev 4.2: component Jacobi covers all in-step shared state a member's motion reads, not only occupancy rows.** A member reads the **step-start value** of every piece of state that other bodies write during motion:

   | state | written during motion by | member reads |
   |---|---|---|
   | occupancy rows | `occupy`, `occupyLaneChange`, sweeps | rows below `visible_n` of their segment (section 8) |
   | crossing reservations | `reserveCrossings` | the step-start reservation table |
   | emergency-seam reservations | `reserveEmergencySeam` | the step-start reservations |
   | region and path reservations | `reserveRegions` | the step-start reservations (members' own merge-region outcomes are the arbiter's and the end-of-step take pass's, 5.7 (1)) |
   | overrun settle state | `motion.overrun.settle` | the step-start settle state |
   | walker and crossing state | walker motion; read by `crossingPreviewLimit` and the yield operands | the step-start walker and crossing state |

   - **Mechanism.** Each of these tables is snapshotted at the visibility boundary (section 8) or versioned: an entry written during the current step is skipped by a member's read, which uses the value it had at the boundary. Outside bodies read the live state as today. The C++ batch follows the same rule for any array it both writes and reads during the batch (for example `path_states`, `merge_states`): MZ-6 audits each one, and a member job reads a step-start copy of any that another job can write first (an ABI 3 input, section 8).
   - **Diagnostic.** `arbitration.rows_read` lists every read of shared state by a member during motion as `[kind, key, index or version, step_start]`, with kind ∈ {occupancy, crossing, emergency_seam, region, path, overrun, walker}. For occupancy rows `step_start` means index < `visible_n`; for the others, an entry not written in the current step. MZ-6 asserts `step_start` for every member read, in every order, on both backends. MZ-6 test (todo in corridor-merge-corpus.test.mjs, "MZ-6 shuffle"): scenes with two involved bodies on the shared target lane give identical frames in every order, and every row a component member reads is pre-written (diagnostic `arbitration.rows_read`).
5. **Cross-region:** the fixpoint of section 2.3, deterministic; `commitLocks` once after it.

### 5.8 Properties
- **P1. Order invariance.** The arbitration is a pure function of the sorted frozen snapshot. Its outputs (lines, caps, StartHeld, pre-written sweeps) are fixed before motion and read, never written, during motion; in-step rows of involved bodies are invisible to their component (5.7 (4)); takes are resolved in the end-of-step pass over sorted ids (5.7 (1)). Within I_R the frames are therefore independent of the input order.
- **P2. Completeness over A.** For each tier, as stated in section 5.4.
- **P3. Recursive feasibility.**
  - Tier 1: if the plan of step k is tier-1 feasible and no exogenous input arrives, it remains feasible at k+1. Envelopes are nested, lines stay reachable, locks keep actions, and a newly involved body could stop before σ.
  - Tier 2 (rev 5.1): a verified plan is the engine's own future from this state with the exogenous inputs held, **until every member has cleared, or to a `held_rest` certificate whose fixed point covers the whole closure (rev 5.3)**; replay keeps the real arbiter on that same plan, and the replayed frames are compared with the reference every step (a difference without an exogenous change is an invariant failure, 4.2). So without an exogenous input change the real run is the lookahead, bit for bit, and has no contact in the component. Tier 2's argument no longer uses tier 1's P3 (rev 5's chained end point did; D3). Revs 2–4.2's tier 2 did not have this property (the a1, b1, a2 counterexample; C1; the non-monotone law, 4.2).
  - Across regions: the fixpoint of 2.3 makes every region's plan feasible under every other region's composed actions, so the argument holds per component.

  This is receding-horizon recursive feasibility (Mayne et al., 2000). Consequence: without a locked-input change or a safety-condition change, no contact arises in a region.
- **P4. Honest outcome.** A contact can follow only a tier-3 step (including unknown and a refused fork), a locked-input change, or a lookahead divergence (an invariant failure, model; 4.2). It is classified by section 6, never relabelled.

## 6. Onset classification (per pair, review Important 6)

### 6.1 Overrun events
`merge_overrun` keeps U8 and census table 4 (onset by source; rule line, `physical: false`).

### 6.2 Exogenous episodes: merge episodes (R1) and input episodes (rev 3)
- **Merge episode (R1, unchanged).** A vehicle's episode for R starts at its `merge_overrun` of R with `onset: "exogenous"`, whether or not it took or keeps the reservation. It ends when its body leaves every region of R.
- **Exogenous input episode (rev 3; review of rev 2, "lock inputs").** It starts at the step at which a safety-condition change arrives that changes a **locked input** of a tier-2 plan (4.2): a new or lifted external cap, a failure, a restore, a grip change, a new arrival with κ = 1; only inputs through the external harness channel count (rev 5.1, D5; 4.2). It covers every body whose tier-2 plan at the previous step **depended on the changed input**: the changed body itself, and every member of a plan whose dependency closure (4.2) it touches; those plans are invalidated before motion and re-arbitrated (rev 5.1, D5). It ends when the re-arbitrated plan of all covered bodies is tier 1 or tier 2 feasible again, or when they leave R.
- During either episode, the step-start [position, speed, capability] of each covered body is recorded every step (`merge_episodes`, section 10).

Without the input episode, rev 2's answer to Q1 (a contact after a changed input is judged "from the change onwards") could not be implemented: 6.3 step 2 demanded a merge episode, which an input change does not open.

### 6.3 The per-pair onset check
For each `vehicle_contact` in R, with pair (f, l):
1. **Follower.** The C-CD1 rule picks f: current taker, then displaced taker, then the body that moved further.
2. **Episode.** f must have an exogenous merge episode, a path episode, or an exogenous input episode covering the contact step. Otherwise the contact is model.
3. **History: never avoidable since the episode's start.** At every step start s from the start of f's episode (for an input episode: the step of the change) up to the contact, `canStopBefore(B_f(l) − front_f(s), v_f(s), b_f(s), dt, 0, tol)` must be false. Here B_f(l) is the contact boundary of f against l's **actual** positions, from the recorded histories of both bodies (`takeoverContactOnset`). If it is true at any step start (once avoidable), the contact is model. A missing or empty history is model.
4. Otherwise the contact is exogenous.

### 6.4 Stop-line geometry
A follower holding a Y line could stop at the line's step, so the check above classes its contact model automatically. Under C-MZ1 that can only mean a design defect (T3).

### 6.5 Diagnostics (no counting effect)
`vehicle_contact.arbitration = { tier, fallback_since_onset, follower_action, leader_action }`. Per step and region (rev 4): `arbitration = { tier, prefix: { approach: [ids of the closed prefix] }, candidates, rounds, unknown }` (5.4, 2.3; A13).

### 6.6 Finding: restored committed pairs (corpus `restore-committed`; table 4.8)
- **The scene.** Both cars are restored at 10 m/s, 6 and 8 m before their seams. Neither can stop (12.5 m needed), and both are outside the hold-5 regions, so neither overruns at the restore.
- **The oracle** finds no contact-free member, in F or in A.
- **The engine at 4ca6a5c** counts their later overrun and contact as **model**. The cause: the overrun happens at step 1 or later, and no rule ties its onset to the restore.
- **Table 4.8 (signed)** says the restored state is an exogenous source.
- **Resolution (application of table 4.8, as ruled by the controller in the rev-2 review).** The onset of an overrun, and of a contact that follows it, comes from the restore (exogenous) **only if both** hold:
  1. the constraint the vehicle overruns (the line, or the partner's path behind which it would have had to stop) was **already active at the restore**; and
  2. the overrun or contact was **never avoidable** from the restore on: at every step start since the restore, `canStopBefore` against that constraint was false (the 6.3 step-3 test, from the restore).

  A constraint that became active **later** (for example a line the arbitration assigned after the restore), or a contact that was **once avoidable**, stays **model**. The input episode of section 6.2 starts at the restore and carries the history.

This is an onset fix in the overrun module, not arbitration, and the corpus holds it as an open T3. The full tier contains 28 more scenes of the same shape (31 with these three): model contacts in scenes where neither oracle family finds a contact-free member. Each is either a richer-family question (Q9) or this onset gap. MZ-7 classifies them one by one under the two conditions above.

**The 288 scenes where neither family finds a member** (287 without a witness plus the C-ON2 unavoidable analysis scene; 12.3, 12.5) (ledger, delegated): they stay **exogenous-only** pending a separate exogeneity proof. "None in F or A" is not that proof (H1), and no scene is moved to "unavoidable" on the oracle's word.

### 6.7 Compatibility
U8, R24 and R36 counting are unchanged. U9: the overrunner logs `merge_overrun` and takes the reservation (5.2 (a)).

## 7. Liveness: detected and reported, not solved (G26)

- **Wait-for graph per component**, after Holt (1972). There is an edge i → j when i is held under Y, Y_B or B with predecessor j, or i is physically obstructed by j (ℓ = −∞) and cannot move.
- **Stand-off.** A cycle whose members have all been at rest for at least W_s = 10 steps (H6) produces one `merge_standoff` event per episode, listed in `merge_standoffs` (section 10). C-LV1 is exactly this mutual obstruction.
- **One stagnation episode across edge types (rev 5.4).** Edge types are: predecessor (Y, Y_B, B with predecessor), physical obstruction (ℓ = −∞), and (once enabled) tier-3 potential contact. A **stagnation episode** starts when a set of bodies has formed a cycle of the wait-for graph, of **any mix** of edge types, with every member at rest for W_s steps. It continues while the same members stay at rest in some cycle among themselves, whatever edges sustain it: a cycle held by potential-contact edges before a release and by a physical block after it is **one** episode. It ends when a member clears, despawns or leaves R, or when the members have not been at rest in a common cycle for W_s consecutive steps. One `merge_standoff` is logged per episode and listed in `merge_standoffs`.
  - **A10 re-check (required before B edges count).** Per scene: each C-LV1 core scene and each of the 12 designated c-aq6 scenes (b-feeder at 29.99 m) is re-run with B edges enabled and must still give exactly one `merge_standoff` episode (A10); any other corpus scene whose count changes is listed. Until this passes on both backends, B edges stay diagnostic (A16 (ii) 5).
- **Chosen-rest stand-off is arbitration stagnation (rev 5.3).** Rest chosen by the arbitration (for example a tier-3 brake/brake) is not a `held_rest` (that needs a harness hold) and is not verified. Wait-for edges for it: a body assigned B by tier 3 gets a *potential-contact* edge to every body of its component that it would touch if it proceeded (by the robust envelopes, as tier 3 measures it), so a brake/brake can form a two-cycle. (Rev 5.7: in the round-8 C1 scenes the prototype found none: in the H10 and grid scenes both cars rest from step 25 and tier 1 has a plan, so tier 3 assigns no B; in the H8 scenes one car passes its seam uncapped, so the two are never both at rest.) **Rev 5.4: B edges are diagnostic only** (`arbitration.wait_for`, edge type `potential_contact`) and do not create stand-off episodes until the A10 re-check below has passed; after that, a proven cycle whose members have been at rest for W_s = 10 steps is recorded as one episode under the rule below. Recording it changes nothing else: while safety or completion is unproven, the component stays unknown → tier 3 every step. No stagnation-breaking action is added; that is Q12, the user's decision after MZ-4 (section 14).
- **Starvation.** A body held at least T_s = 60 s while a partner passed produces `merge_starvation` (H6).
- **No permanent holds within a region.** π is a total order: its first body has no predecessor, and every later body's predecessor clears in finite time, unless it is physically obstructed (a stand-off, reported) or held by something outside the arbitration (the downstream space: starvation, reported).
- **Cross-region cycles (rev 4).** The same graph spans the regions of a component, with the composed predecessor sets of 2.3. A cycle through two or more regions produces `merge_standoff` with `cycle: [target lanes]` once its members have been at rest for W_s; it is not broken (2.3).
- **Acceptance (review Important 6, A10).** Every scene with a completing witness or oracle member must complete (A5).
  - The C-LV1 scenes are not exempt by fiat: the oracle finds **no completing member** for them (contact-free only as a stand-off), so no witness requires completion.
  - They must report exactly one `merge_standoff` episode.
  - Resolving them is G26's (lateral kinematics, swept envelope).

## 8. JS / C++ split and determinism

- **The arbitration runs in JS only** (confirmed in rev 3; code review of MZ-1). It runs from the frozen snapshot, before motion. C++ receives lines, caps, StartHeld and sweep rows as IEEE doubles through the existing ABI, and decides nothing about the merge. JS = C++ therefore holds by construction for the decision, and A4 verifies the motion.
- **No native recomputation.** The geometry uses `atan2`, `cos`, `sin` and `hypot`, which do not port bit-exactly between JS engines and C++ libm. Nothing the arbiter computes is ever recomputed natively; values cross the boundary as numbers. If a later change ever needs a native recomputation, it must take the JS-computed trigonometric values (headings, unit vectors) as inputs rather than call libm, use only IEEE basic operations and `sqrt` on them, and pass A4 on the full corpus before it is used.
- **The lookahead runs on the run's own backend (rev 5; rev 5.1 fork).** The fork (4.2, D1) is a new world operation on both backends: the JS world and the native core each copy their whole state, so lookahead and run are bit-equal by construction. The arbitration's decision is backend-independent because A4 holds JS = C++ frames, and A16 checks it. The arbitration code itself stays JS-only.
- **The take pass is JS.** The end-of-step take pass (5.7 (1)) runs in JS after the motion batch returns, over sorted ids, so no successor-owner map crosses the ABI (rev 2's ABI question for it is gone).
- **Visibility mechanism (rev 4.2; reviewer's recommendation, adopted).** Occupancy is append-only per segment during motion, so a row's index says when it was written.
  - **Boundary.** At step start, after the tick-start snapshot rows (corridor-world.mjs near line 4557), the pre-written member sweeps (5.7 (4)) and any pre-motion convergence sweeps, the world records per segment `visible_n` = the number of intervals then present. The shared-state tables of 5.7 (4) are snapshotted at the same point. Members' own in-step rows are appended after the boundary, so they fall outside `visible_n` automatically.
  - **JS.** `roomAhead` (near line 686) scans only `intervals[0 .. visible_n)` for a component member and keeps the strict `gap < room` tie rule; it passes the same limit to `nativeRoadClearance` (near line 688). Outside bodies scan every interval, as today.
  - **C++.** In longitudinal.cpp, `nearest_interval` (lines 40–58) takes a per-query `visible_limit`: snapshot plus pre-written count for member queries, unlimited for outside bodies. The loop stops at min(count, visible_limit); everything else (credits, lateral test, the strict `<` tie) is unchanged.
  - **Invariant.** No code reorders a segment's intervals between the boundary and the end of motion (packing by (from, owner key), 5.7 (3), happens before the boundary). MZ-6 asserts it.
- **ABI 3 (ruled by the controller in rev 4.2: adopted, decided together with the sweep metadata and the successor map).** `longitudinalAdvanceAbi` and `LONGITUDINAL_ABI` go from 2 to 3; a mismatched native core fails loudly at load (R31). MZ-6 stops for the native rebuild, as before.

  | layout | ABI 2 | ABI 3 |
  |---|---|---|
  | interval row (`RoadIntervalColumn`) | owner, from, until, lateral_min, lateral_max, curve, car, speed (stride 8) | the same, plus **leader_braking** (column 8, the pre-written sweep's capability; NaN for rows without one): stride 9 |
  | road interval row | segment + interval row (stride 9) | segment + interval row (stride 10) |
  | road query section row (`road_query_stride`, read by `nearest_route`) | segment, offset, lateral min, lateral max, clearance, curve (stride 6) | plus **visible_limit** (a count; +∞ for unlimited): stride 7, copied into a new `IntervalQuery::visible_limit` |
  | centered batch part (`Part`) | Segment, Offset, End, LeaderStart, LeaderCount, LateralClearance | plus **VisibleLimit** (the segment's `visible_n` for a member job, +∞ for an outside job) |
  | centered batch, step-start copies | – | a step-start copy of every batch array a member job reads after another job may write it (5.7 (4) audit; at least `path_states` and `merge_states` if the audit finds such reads) |
  | merge rows, merge states | stride 8, stride 7 | unchanged |

  - The sweep metadata of 5.7 (4): leader speed is the existing `speed` column (the body's lo_1 speed), lateral bounds the existing lateral columns (step-start offset and width), leader braking the new column.
  - **The successor map does not cross the ABI**: the end-of-step take pass is JS (above), so ABI 3 has no field for it.
  - StartHeld 2 now means "arbitrated".
- **Test (MZ-6).** The "MZ-6 shuffle" fixture and the four GS fixtures (12.6), in every processing order, on both backends: identical frames, and `arbitration.rows_read` showing only occupancy indices below `visible_n` and only step-start entries of the other shared state for members.
- **Determinism rules.**
  - Iteration in sorted key order.
  - Integer step times.
  - 40-step bisection.
  - Trigonometry computed once in JS.
  - The guard's `tolerance`.
  - IEEE basic operations and `sqrt`.
  - The DP breaks ties by the R2 key, then by action progress, then by id.

## 9. Existing rules: subsumed, kept or dropped

| rule | verdict | reason |
|---|---|---|
| C-AQ2 | subsumed, line moved | the seam is inside the crossing path (R4); Y(λ, j) with λ ≤ σ; release = cleared (1b-AQ/C-AQ1) |
| C-AQ3 | already dropped | – |
| C-AQ4 | subsumed | Y(ℓ_i(j), j) on tier geometry |
| C-AQ5 | subsumed | mode-agnostic; "lifted" → StartHeld 2; forecast from the first body of π |
| C-AQ6 / 6a | **dropped** | R4; every line, against a static body too, is capped at σ; unreachable → Y_B (rev 3, section 5.5) |
| C-AQ6b | subsumed | every involved body is in π |
| C-AQ6c | subsumed into tier 3 | the closing-speed choice applies only after tiers 1–2 are empty |
| C-AQ7 Part A | kept, generalised | record rank = best R2 key of members, recomputed each step |
| C-AQ7 Part B | subsumed | involvement (a), (c) |
| C-AQ7 C-ON2 experiment | adopted (R1) | section 6.2 |
| rev 1 "class 0" | **withdrawn** | review Important 5; 1b-AP via feasibility (5.2) |
| rev 1 N_max = 8 + greedy | **withdrawn** | DP, no size cap (5.4) |
| C1 tolerance | kept, one meaning | co-entry iff StartHeld 2 or an overrun |
| StartHeld tri-state | kept | 0 free, 1 held (not involved), 2 arbitrated; written by the arbiter before motion |
| C-OR1/OR2 | generalised | pre-written sweeps with defined metadata (5.7 (4)) |
| zipper forecast | kept | source = first body of π |
| 1b-AF, 1b-AG | kept (signed) | the holder keeps the record against non-overrun entrants (rev 4; a U9 overrun takes it); a free record goes to the best R2 key among actual entrants, in an end-of-step pass over sorted ids (rev 3) |
| C-AF1/AF2/AF3, C-AP2/AP3, yieldCaps | kept | for bodies not involved; lines bounded by σ |
| C-CD1 | kept | detection; geometry shared (4.3) |
| C-ON2 / C-ON2u | kept, extended (R1) | section 6 |
| C-LV1 | reported | `merge_standoff`; the oracle shows no completing member |

## 10. Checkpoint and restore

New exact-checkpoint fields: sorted, present only when non-empty, validated (a malformed row throws), and empty when absent (1b-AD).
- `merge_locks` (format fixed in rev 3, before MZ-7 freezes it; code review of MZ-5): `[id, target, action, line|null, [predecessor ids, sorted], since]`.
  - `action` ∈ {"P", "Y", "Y_B", "B"}; `line` is non-null exactly for "Y"; the predecessor list is empty exactly for "P" and "B".
  - `since` ≤ the checkpoint tick (validated; the implementer's fix on `g27-1b-mzi`). Rev 5.1 (D8): `end_tick` ≥ `since` (validated), and `end_tick` is null exactly for tier-1 rows.
  - **No release step is stored.** Release steps are recomputed from the frozen snapshot every step. **Rev 5:** each Y, Y_B or P row of a committed tier-2 plan also stores the plan's end tick k* (an absolute tick; null for tier-1 rows), because replay (4.2) must continue the same plan after an exact restore. The reference frames are not stored: after an exact restore they are regenerated by one fork in replay mode from the restored state (no search), which by determinism equals the stored suffix: `[id, target, action, line|null, [predecessor ids], since, end_tick|null, end_kind|null]`, with `end_kind` ∈ {"clear", "held_rest"} (rev 5.3), null exactly when `end_tick` is null. **Handover by `end_kind` (rev 5.4):** `clear`: k* is the first step start after clearance, and the rows hand over at the start of step k* (the component is arbitrated afresh). `held_rest`: k* is the first step start at which the certificate held; there is no handover, the certificate is re-validated at every step start from k*, and the component is re-arbitrated before motion at the first step start where it fails. The certificate is not stored: after an exact restore it is re-validated on the restored state.
- `merge_episodes`: `[id, target, kind, onset_tick, [[position, speed, capability], …]]`, kind ∈ {"merge", "input"} (6.2). It generalises `taker_history` for merge targets; a checkpoint with only `taker_history` restores into it as kind "merge".
- `merge_standoffs`: `[target, [ids], since]`.

Ranks, the order π, release steps and successor owners are recomputed and not stored.

**Exact restore of a co-occupancy.** `validateFlowFootprints` refuses two bodies inside one zone's regions. That refusal also made some corpus states unrestorable (the round-7 three-car scene at hold 15; the hold-5 cross variant). MZ-7 lets an exact checkpoint whose `region_owners` and `merge_episodes` explain the co-occupancy restore; any other co-occupancy still throws (a negative test). Acceptance: a round trip at every step of three corpus scenes gives identical frames.

**restoreFlow (non-exact)** carries no locks or episodes. The first step re-arbitrates from scratch. The restored state is an exogenous source (table 4.8, section 6.6). The lost pre-restore history stays the existing 7E item.

## 11. Acceptance criteria (measurable; none loosens Task 7)

All are over the corpus, every tier, every input order (all permutations up to 4 vehicles, the fixed 8-order sample above that; H11), in JS. A4 adds C++.

- **A1. No avoidable contact.**
  - Every `contact: "none"` scene (witness, analysis or oracle: 1497, rev 4) has no `vehicle_contact` and no overlapping footprint. 11 of them are realised only by F (the K1 list, 12.5); they stay required.
  - Every scene has zero model-onset contacts and zero model physical overruns, the Task 7 gate (R11, U2).
- **A2.** Zero unreported overlaps.
- **A3.** Identical frames in every order. Baseline: 228 order-dependent scenes (rev 4: 225 plus the 3 `prefix-break` scenes).
- **A4.** JS equals C++ (`--compare`, which exits 1 on any difference). Baseline: 1782 of 1782 equal (rev 2); rev 4's core tier, the 3 new scenes included, 141 of 141.
- **A5.** Every `completes: true` scene completes in every order: 829 scenes (rev 4), those with a completing witness or oracle member (822 realised by A and by A_μ, 7 by F only: the K1 completion list). This is also the review's regression check: the completion count must not drop with the planner on. A5 under A with σ further upstream (every line at least 3 m before the seam, family A3; rerun in rev 4 with σ per approach): all 438 completing A members that use a line still complete within each scene's step budget (200 steps for most); the other 384 complete with no line at all.
- **A6. Exogenous stays exogenous.**
  - The 174 unavoidable gap-band scenes have no model contact.
  - The C-ON2 fixture counts stay at {0, 1, 1} and {0, 2, 2}.
  - The C-ON2u cases are unchanged.
  - `restore-committed` has no model contact (section 6.6).
- **A7.** The targeted matrix (18 files plus the scenario generator) passes unchanged, except as listed in section 13. Every todo C-MZ1 closes becomes a test.
- **A8.** Frames are bit-identical to 4ca6a5c in every scene with no cross-approach co-involvement, and in pre-g27 runs.
- **A9.** `JUNCTION_G27_INVARIANTS=throw` gives 0 hits. The full tier takes at most 2× the baseline: 72 s JS over the five chunks on core 12.
- **A10.** Each C-LV1 core scene, and each of the 12 c-aq6 scenes with b-feeder at 29.99 m, reports exactly one `merge_standoff` episode. Completion is required only where a completing member exists (A5).
- **A11. Throughput.** In the `throughput` family, all 12 vehicles complete by the bound: baseline + 10 %, i.e. 624, 624 and 488 steps (H10). The oracle's alternating plan finishes in 348 in every mode; this is reported as the reference, not required.
- **A12. No brake/brake into a solvable merge.** In every scene with a completing witness or oracle member, the `arbitration` diagnostic never shows two cross-approach involved bodies, both with κ = 1, both assigned B on the same step. Conversely, in c-cd1 at 17 m tier 3 assigns B to b-feeder and c-ramp (5.5).
- **A13. No size cap.** The `many` (10 vehicles) and `throughput` (12) scenes run without a truncation or `merge_tier2_bound` diagnostic; the closed-prefix size per approach and the candidate count per component are logged every step (rev 4), the committed count stays within the 5.4 bound, and no corpus step is `merge_arbitration_unknown` (the hard limit); the DP's choice equals brute force on the MZ-4 random instances. The class-1 closure (5.4, I2) stands only if this holds.
- **A14. Lookahead equality (rev 5; rev 5.1).** For every step at which a tier-2 plan is committed, and on both backends: the real run's frames of the dependency closure from that step to the end tick equal the lookahead's reference frames **bit for bit**, unless an exogenous input changed in between (counted and listed; it invalidates the plan and opens an input episode, 6.2). The comparison runs at every replayed step (4.2); a difference is an invariant failure. Checked over the corpus in every order, on the 12.6 limiter and GS fixtures, and on a replay fixture (a plan whose real run reaches its end tick through several replayed steps). Tier-1 bodies keep the robust containment test (every realised position inside the robust [lo, hi]; measured 0 violations in 54.7 M checks at `5be511a`). Exact checkpoint round trips stay bit-identical at every step of every corpus scene (MZ-7; no longer the lookahead's mechanism). Zero unpredicted takes (5.7). **Gate:** A14 on the corpus is part of A16 (i), run on the MZ-4 prototype; MZ-6 starts once A16 (i) passes.
- **A15. K8 and successor (rev 3; rev 4.2 visibility).** The "K8 b" test (an obstructing body's follower does not inherit its precedence) and the MZ-6 shuffle test pass; the C1 throw is evaluated after the end-of-step take pass. Rev 4.2: the shuffle and the four GS fixtures, every order, both backends, with `arbitration.rows_read` proving that members read only step-start state (section 8). **Gate:** A15 is part of A16 (ii), the integration acceptance after MZ-6.
- **A16. The lookahead gate (rev 5.1, D7; rev 5.2: split by dependency).** Two parts, in this order:
  - **A16 (i), prototype prerequisites** (on the MZ-4 corpus prototype with `fork()`; no dependence on MZ-6's A15 or MZ-7's restore). **MZ-6 starts only when (i) passes.**
    1. A14 over the corpus in every order, the 12.6 limiter fixtures and the replay fixture, both backends, zero differences in every cause class;
    2. fork coverage for each feature class the corpus and fixtures hold: fork-then-step equals step bit for bit for K_max steps, both backends (4.2), and a world with an uncovered class makes the fork refuse (unknown → tier 3, never a partial fork);
    3. identical frames under two different budget clocks (different `lookahead_ms` readings) and under machine load: wall time never changes frames (D2); the joint check's charges (4.2) identical across both runs;
    4. `arbitration.late_involvement` = 0 over the corpus (D3);
    5. end-point proofs: every verified plan ends at exactly one end point, clearance (every member cleared, k* = the first step start after clearance, end kind `clear`) or `held_rest` (k* = the first clone step start at which the certificate held, end kind `held_rest`); no plan is verified otherwise; a lookahead at K_max at neither end point is unknown. **Positive `held_rest` cases (rev 5.5), each must verify with end kind `held_rest` and the expected k*:**
       - (P1) one member held at rest behind σ by a harness zero-speed cap, the other member already cleared, nothing else whose reach set meets the closure; certificate at clone step 0;
       - (P2) the same, reached at k > 0, after the other member clears inside the lookahead;
       - (P3) two members, both harness-held at rest behind σ;
       - (P4) a held member with a non-member queue at rest behind it (rest by car-following is allowed for non-members; condition 1 binds members only) and no joiner;
       - (P5) a geometrically separate lane with traffic and a spawn point whose reach sets are disjoint from the closure (excluded by geometry although present);
       - (P6) certificate reused over real steps from k*, each re-validation probe charged to B_steps; then the hold lifts and the component is re-arbitrated before motion;
       - and, measured rather than required, the five harness-capped corpus scenes (c-aq6, c-lv1, c-cd1, c-on2, m3): per scene, whether `held_rest` applies and, where not, the first condition that fails. **Expected outcome (rev 5.7, F4):** condition 1 stays strict, so a held body whose front is already past σ does not qualify; where that is the case in these scenes, `held_rest` does not apply, the searches stay unknown → tier 3, and the scenes remain measure-only.

       Further end-point cases: an inconclusive end inside the closure is unknown; an unplanned component outside the closure that enters it is unknown. **`held_rest` (rev 5.3):** a plan ends `held_rest` only when conditions 1–4 of 4.2 hold; **counterexamples where it must not apply:** a pending event during the hold (an engine-scheduled action, a signal transition, a demand spawn that could enter, a timer expiry), rest chosen by the arbiter or by car-following, a body that could join the closure; the hold lifting is an exogenous change that re-arbitrates before motion; a certificate reused across steps is invalidated by any precondition change. **Rev 5.4:** the tick-dependency inventory is audited from the code (every tick read in the step goes through an inventoried accessor; a lint test fails otherwise), and one counterexample per inventory entry (a signal plan, a running timer, periodic demand, a scheduled action, an age-keyed lock rule) where `held_rest` must not apply; counterexamples for a crossing or lateral swept body, a walker reaching a crossing, and a body with a mutable route upstream; an extra step with a contact or overrun rejects the certificate; (rev 5.5) a spawn on a lane unconnected to the closure whose lane-change or crossing reach meets the closure disqualifies; a key written by an outside component and read by a member only at a later step is caught by the read-key bound; the probe forks from clone step k and never re-fires a consumed command; a probe that does not fit the budget leaves the certificate unproven; an undecidable condition leaves the lookahead unknown. A K_max run with no change is a smoke test only, never the proof;
    6. the closure covers shared state across steps: in every fork, no member read (`rows_read`) touches an entry written, at that step or any earlier one (writer logs), by a component outside the closure;
    7. one-shot commands: consumed or pending at the fork point; each fires exactly once in the real run and exactly once within each independent fork (candidate lookahead, joint lookahead, re-search); a `held_rest` probe fires zero commands and never re-fires a consumed one (rev 5.6); the joint check's downgrade phase terminates within J_max + C + 2 joint lookaheads and never re-searches a component after a downgrade (a fixture where two components downgrade in turn);
    8. input-change counterexamples without restore: an exogenous level change in mid-plan (a cap, a grip drop, a failure) and a harness scene action invalidate the plan before motion and re-arbitrate; an engine-internal scheduled event does **not** invalidate (the fork already played it), and its onset is classified as before, with U8's table-4 rows kept (a scheduled or incident closure that begins stays exogenous under U8; 4.2, interpretation 10).
  - **A16 (ii), integration acceptance** (after MZ-6 and MZ-7 land; gates MZ-9 and Task 7):
    1. A1, A3, A4, A5 and A15 with the lookahead on, in every order, on both backends, including A14 on the GS fixtures in every order;
    2. input-change counterexamples with a restore, and per-pair onset on actual history (6.3, 6.6; MZ-7's `merge_episodes`): a contact after the change is exogenous only if never avoidable since the change;
    3. a checkpoint round trip that restores mid-replay (between `since` and `end_tick`) and continues bit for bit against the uninterrupted run, both backends (MZ-7);
    4. (rev 5.4) a checkpoint round trip after a `held_rest` plan has reached k*: the restored run re-validates the certificate on the restored state, keeps the plan, and continues bit for bit, both backends; and when the hold lifts after the restore, re-arbitration happens before motion as in the uninterrupted run;
    5. (rev 5.4) the A10 re-check of section 7 with B edges enabled: exactly one stagnation episode per C-LV1 core scene and per each of the 12 c-aq6 scenes, both backends; until it passes B edges stay diagnostic.

## 12. Corpus, oracle and the 4ca6a5c baseline

### 12.1 Modules
- `research/corridor-merge-corpus.mjs` holds the scenes as data and the runner. Checks: contact, modelPhysical, reported, order, completes, throws, throughput. CLI as in rev 1; `--compare` exits 1 on differences.
- `research/corridor-merge-corpus.test.mjs`:
  - one test per core scene, in every order;
  - the 36 failing at baseline are todos naming their checks (rev 4: 33 plus `prefix-break`);
  - one G26 todo;
  - the full tier under `MERGE_CORPUS_FULL=1`.
  - rev 3: five arbiter-level todos (tier 3 all-B in c-cd1 at 17 m, three modes; K8 b; MZ-6 shuffle); rev 4: three more ("prefix closure", three modes). Their bodies fail at 4ca6a5c by construction.
- `research/corridor-merge-oracle.mjs` and `.test.mjs`: the oracle (section 12.5). `research/corridor-merge-oracle-results.mjs`: the generated results, keyed by scene id. `research/corridor-merge-oracle-sigma.mjs` (rev 4): the generated σ table, from `corridor-merge-oracle-sigma-gen.mjs` run against the MZ-3 module. `research/corridor-merge-bracket-probe.mjs` (rev 4.1): the rollout-level Lemma L probe (4.2).
- Core plus oracle tests (rev 4): 166 tests in about 94 s under `thermal-run 12 82`. Result: 120 pass, 0 fail, 45 todo, 1 skipped.

### 12.2 Families (141 core, 1785 full)
Rev 1's 104 named scenes, plus the rev-2 additions:

| family | scenes | what |
|---|---|---|
| `r7-three` | 3 | round-7 three-car scenes. b-feeder 29.6@5 + b2 14.6@8 + c-ramp 14.9@10 (exclusive, hold 15); b-feeder 29.9@2 + b2 21.5@6 + c-ramp 14.95@10 (exclusive hold 8, and approach_following hold 15). At exclusive hold 15 the second scene is not restorable: b-feeder and b2 are inside one zone's regions |
| `r8-i1` | 4 | review I1 variants, `unreported: "none"` explicit |
| `r8-c1` | 9 | the 9 of the 19 scan8 C1 scenes (r7 contact-free, r8 contact) not already in c-aq6c |
| `many` | 6 | 5+5 at 10 m/s and 6+4 at 8 m/s on 120 m approaches |
| `cross` | 6 | two merges in series; `e-out1` is shared by both regions |
| `restore-committed` | 3 | section 6.6 |
| `prefix-break` (rev 4) | 3 | review of rev 3, I1: b-lead 25 m at 4 m/s (stoppable before σ), b-follow 16 m at 10 m/s (not), c-ramp 18 m at 8 m/s; hold 10; three modes (5.4) |
| `throughput` | 3 | 6+6 at 20 m headway, 200 m approaches |
| `r6-cramp6` (full) | 180 | round 6: c-ramp at 6 m/s; holds 6–14; offsets 0.1 and 1; b-feeder at 29.99 or 24; release 0, 40 or never |

### 12.3 Expectations (rev 4)
| expectation | scenes (full) |
|---|---|
| contact none: witness (a contact-free historical run) | 1155 |
| contact none: analysis (C-OR2 overrun, seam-hold; each also confirmed by the oracle) | 9 |
| contact none: oracle (no witness; a contact-free member of F or A) | 333 (rev 3: 330; plus `prefix-break`) |
| exogenous-only: neither F nor A has a contact-free member (H1: the families are finite) | 287 |
| exogenous-only: analysis (C-ON2 unavoidable, also none in F and A) | 1 |
| completes required (a completing witness or oracle member, steps ≥ 150) | 829 |

**Each expectation is labelled with the minimal control family that realises it** (field `realised` of each corpus row; rev 4 adds A_μ, family A whose members also keep the margin μ = 10⁻⁶ m between bodies on different lanes):

| expectation | realised by A_μ (a passing plan) | A only by bodies held for good (a stand-off: tier 3's B) | F only (K1) | witness only |
|---|---|---|---|---|
| contact none (1497) | 1443 | 43 (the 15 G26 scenes of C-LV1 and c-aq6, and 28 others, c-cd1 at 17 m and m3 among them) | 11 | 0 |
| completes (829) | 822 | – | 7 | 0 |

- A_μ equals A on every scene (the oracle test asserts it over the whole results map), so the A column of rev 3 is the A_μ column of rev 4 plus the 3 `prefix-break` scenes.
- The oracle never weakens a row. No expectation rests on a witness alone.
- The results are **bound to scene ids** (`corridor-merge-oracle-results.mjs`, a generated map of six characters per scene: F, A, A_μ and the three kinds; a scene without an entry throws).

### 12.4 Baseline at 4ca6a5c (JS, every order; counts are failing scenes per check; rev 4 expectations)

| family | scenes | pass | contact | model physical | unreported | order | completes | throws | throughput | G26 stand-off |
|---|---|---|---|---|---|---|---|---|---|---|
| probe5 | 12 | 12 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| review-c1 | 9 | 9 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-aq6 | 24 | 20 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 12 |
| c-lv1 | 3 | 2 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 3 |
| af3 | 8 | 8 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-cd1 | 9 | 6 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-aq2 | 7 | 7 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-af2 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-or2 | 2 | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-on2 | 2 | 2 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-aq6b | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| c-aq6c | 10 | 7 | 0 | 0 | 0 | 3 | 0 | 0 | 0 | 0 |
| seam-hold | 5 | 0 | 5 | 0 | 0 | 3 | 5 | 0 | 0 | 0 |
| i3 | 2 | 0 | 2 | 1 | 0 | 2 | 2 | 0 | 0 | 0 |
| m3 | 1 | 0 | 0 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| c-aq7-regress | 6 | 0 | 6 | 0 | 0 | 6 | 6 | 0 | 0 | 0 |
| r7-three | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| r8-i1 | 4 | 4 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| r8-c1 | 9 | 5 | 0 | 0 | 0 | 4 | 0 | 0 | 0 | 0 |
| many | 6 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| cross | 6 | 6 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| restore-committed | 3 | 0 | 3 | 0 | 0 | 1 | 0 | 0 | 0 | 0 |
| prefix-break (rev 4) | 3 | 0 | 3 | 3 | 0 | 3 | 3 | 0 | 0 | 0 |
| throughput | 3 | 3 | 0 | 0 | 0 | 0 | 0 | 0 | 0 | 0 |
| grid288 | 288 | 174 | 86 | 2 | 0 | 20 | 96 | 0 | 0 | 0 |
| platoon774 | 450 | 294 | 90 | 6 | 0 | 87 | 75 | 0 | 0 | 0 |
| gapband726 | 726 | 635 | 0 | 0 | 0 | 91 | 0 | 0 | 0 | 0 |
| r6-cramp6 | 180 | 175 | 3 | 0 | 0 | 2 | 0 | 0 | 0 | 0 |
| **all** | **1785** | **1383** | **202** | **12** | **0** | **228** | **187** | **0** | **0** | **15** |

- **Runtime:** 72.2 s JS in five chunks on core 12 (Tctl ≤ 81 °C). The one-process full run trips the 82 °C guard, so chunks are the procedure.
- **JS vs C++:** equal on 1782 of 1782 (native `f9973cb3…`). Platoon774 was compared against the rev-1 C++ run of the same engine because the thermal guard stopped the rev-2 C++ chunk; its frames are unchanged.

- **Rev 4 rerun.** The full tier in JS, every order, in one process (141.5 s on core 12, Tctl ≤ 75 °C), gives the table above: the rev-3 counts plus the 3 `prefix-break` scenes, which fail contact (model: b-follow runs into the held b-lead at step 13), model physical, order and completes. The core tier was rerun in JS and in C++ (native `f9973cb3…`): 0 of 141 differ, and `--compare` against the rev-3 JS core run differs only in the 3 new scenes (0 of 138 old scenes changed). The rev-4 expectations (A_μ added) move no other row.
- **Rev 3 rerun.** Frames are unchanged (the engine is unchanged): the core tier and platoon774 were rerun in JS, every order, and `--compare` against the rev-2 runs gives 0 of 138 and 0 of 450 differing; the core tier in C++ (native as in rev 2) equals the JS run, 0 of 138 differing. Only expectations moved: two approach_following platoon scenes (H=12, bf=29.6/5, b2 = 21.6/8 and 17.6/10, cf=17.9) went from "exogenous-only" to "none" (a partial stand-off), and both fail contact at 4ca6a5c; the 6 `cross` scenes became "none" and "completes", and 4ca6a5c passes them.

Readings:
- **Contact (202),** by the minimal family of the "none" expectation:

  | | model contact at 4ca6a5c | exogenous per pair at 4ca6a5c |
  |---|---|---|
  | realised by an A passing plan | 47 (rev 4: 44 plus `prefix-break`) | 100 |
  | realised by A only as a stand-off | 7 | 10 |
  | realised by F only (K1) | 0 | 7 |
  | exogenous-only (no member in F or A) | 31 | – |

  171 scenes have a contact-free member; in 117 of them the contacts are exogenous per pair at baseline: no single follower could stop, but a joint plan avoids the contact. This is the value of a joint arbitration over a per-pair rule. The 31 model contacts with no member are the section 6.6 question.
- **Completes (187).** Scenes with a completing witness or oracle member that 4ca6a5c leaves incomplete.
- **Throughput.** 4ca6a5c completes the 6+6 streams by steps 567, 567 and 443. The oracle's alternating plan finishes by 348.

### 12.5 The oracle (MZ-0; rev 3: family A, partial stand-offs, two targets, id-bound results; rev 4: σ per approach, P_i release, A_μ, AL)
- **Question per scene.** Does a contact-free joint trajectory exist in a stated control family, from the scene's initial state and under the scene's own external actions?
- **Method.** The real engine (JS solver) plays the scene with its merge zones removed and with `testUncontrolledSeams: true`, so there is no bare-junction arbitration. Everything else is the engine's:
  - discrete solver;
  - capability braking (a speed cap below the current speed brakes at capability, measured at 4.0 m/s²);
  - car-following onto the target lane;
  - I-5 detection and the footprint audit.

  Control acts only through external speed caps, combined with the scene's caps by the minimum. A contact-free member is therefore a physically realizable trajectory of the lawful solver. Mode and hold are rules, so they do not enter F; the answer depends on the physics key, which gives 589 keys for 1782 scenes. Rev 4's family A reads σ, which depends on the mode's region rows and the hold, so A's results are keyed by physics key plus layout signature (`sigmaSignature`). Positions, lines and clearances are in **route coordinates** per vehicle (rev 3), so one region or two in series are handled alike.
- **Family F** (rev 2, kept as the reference).
  - **Passing orders:** per region, interleavings of the FIFO approach queues.
  - **Yielders:** each body whose latest earlier body is of another approach takes one of 23 controls until that body's rear is past its seam:
    - LINE(d), d ∈ {0, 0.5, 1, 1.5, 2, 2.5, 3, 4, 5, 6, 8} m before its seam (closed-loop `stationarySafeSpeed`);
    - BRAKE;
    - SLOW(c), c ∈ {1, 2, 3, 4, 6} m/s;
    - HOLD(t), t ∈ {10, 20, 30, 40, 60, 90} steps, open-loop.
  - **Leader timing (LEAD):** the first body is free, or capped at c ∈ {0, 2, 5, 8} for t ∈ {2, 4, 7, 10, 15} steps. Step-end corner poses depend on the leader's phase.
  - **Stand-offs:** every approaching body stops for good (BRAKE or LINE(d)). **Partial stand-offs (rev 3):** a proper subset stops for good, the rest are free (up to 4 approaching vehicles).
  - Grids: heuristic H12.
- **Family A (rev 4): the arbiter's own choices, made playable** (review of rev 3, I3: rev 3's A offered lines beyond the arbiter's one choice and released on j alone):
  - P = FREE;
  - a yielder takes **Y(σ, P_i) = LINE(seam − σ)** when σ is reachable at capability from the start state (the arbiter takes the farthest reachable line, and every line is bounded by σ, so the line *is* σ), and **Y_B(P_i) = BRAKE** otherwise;
  - σ per target and approach from MZ-3 compileSafeLines (`corridor-merge-oracle-sigma.mjs`; 0.89 m before the seam for af3's feeder and cross's ramp2, 2.315 m elsewhere, 4.6);
  - **release on P_i**: when every body of the predecessor set (each earlier body of another approach in the region's order) has cleared, its rear past its seam by the yielder's gap (1.7 m);
  - B = a stand-off or partial stand-off with BRAKE or LINE(seam − σ);
  - no SLOW, HOLD or LEAD.

  Rev 4's A gives codes identical to rev 3's A on every one of the 1782 old scenes.
  - **Mixed P / yield (rev 4.1; Codex).** Tier 2 lets a body ordered after its predecessor proceed (a time-separated plan), so A now also enumerates, per order, every mix of P and yield over its yielders (yield first; all-P is the "free" member). On all 1785 scenes, at μ = 0 and μ = 10⁻⁶ m, this changes no result and no kind: found, complete and kind are identical, and only the member found first changes in the 3 `cross/*/tight` scenes (now "… e-out1:P/d-ramp2"). The results module is unchanged.
- **A_μ (rev 4):** A whose members must also keep the margin μ between every pair of bodies on **different lanes** (each footprint lengthened by μ, `footprintsOverlap`), as tier 2 does (4.2). Emitted at μ = 10⁻⁶ m. **Rev 5:** tier 2 no longer keeps a margin (its verdict is the engine's detector on the lookahead), so A_μ is moot; it is kept as a record and equals A on every scene. Family A's contents are unchanged by the lookahead.
- **AL (rev 4):** A plus F's LEAD timing of the order's first body. It isolates LEAD's share of the K1 list.
- **Family A3:** A with σ moved to at least 3 m before the seam, for the A5 check.
- **Two targets (rev 3, `cross`).** Regions are taken upstream first; the downstream region's queue from the upstream target is the upstream order. A vehicle can yield in both regions, each control against its own seam of that region. LEAD is not used there. **Validation** (oracle test "two targets"): the all-free member touches in both `cross` scenes; the found member is contact-free and completes; and every region-2 yielder's front stays behind its line until its predecessor clears, checked frame by frame. The single-region path through the same code reproduces every rev-2 F result except the 4 scenes the partial stand-offs add (1772 of 1772 single-region scenes otherwise identical).
- **Answer.** "found" (with whether it completes, and the kind of member: passing plan, stand-off, partial stand-off), "none" (every member played, none contact-free) or "unknown" (budget or a throw).
- **Results** (rev 4, 1785 scenes; A and A_μ about 15 s each on core 12, F reused from rev 3 plus the 3 new scenes):

  | family | found | of which complete | none | unknown |
  |---|---|---|---|---|
  | F | 1497 | 829 | 288 | 0 |
  | A | 1497 | 822 | 288 | 0 |
  | A_μ (μ = 10⁻⁶ m) | 1497 | 822 | 288 | 0 |

  - **Rev 2 → rev 3, F:** the 6 `cross` scenes went from unknown to found and complete; 4 platoon scenes went from none to found (partial stand-offs), 2 of them the lost witnesses below.
  - **Rev 3 → rev 4:** the 3 `prefix-break` scenes are found and complete in F, A and A_μ, each by the single order b-lead, b-follow, c-ramp (c-ramp at σ). Nothing else moved.
  - **Recall against history:** every one of the 1155 witness scenes is found by F and by A. All 571 scenes with a completing witness are completed by F; A completes 567 of them (the other 4 are on the K1 list).
  - **The two lost witnesses** (`platoon:{exclusive, predictive_zipper} H=12 bf=29.6/5 b2=17.6/10 cf=17.9`) are recovered by the partial stand-off "b2 and c-ramp brake for good, b-feeder free". That is exactly the historical runs: b2 and c-ramp overran exogenously at step 0, stayed back, and only b-feeder completed.
  - **Analyses:** all 9 analysis scenes are confirmed, 8 with completion.
- **Sensitivity to μ (rev 4; why μ is numerical only).** A_μ against A, same scenes:

  | μ | scenes | found | complete |
  |---|---|---|---|
  | 0 (A) | 1782 (rev-3 set) | 1494 | 819 |
  | 10⁻⁶ m | 1785 | 1497 (= A) | 822 (= A) |
  | 0.1 m | 1782 | 1458 | 748 |
  | 1.7 m (the gap) | first 135 core scenes only (the run was stopped by the 82 °C guard) | 82 (A: 125) | 19 (A: 97) |

  At 0.1 m the losses are spread over grid (found 270 → 264, complete 260 → 248), platoon (364 → 352, 345 → 319), gap band (found 552 → 534) and r6-cramp6 (complete 114 → 87). A margin of the gap removes most completing plans, including members the engine's own obstacle rule produces (`c-on2/avoidable`: c-ramp's capability stop short of the resting b-feeder; oracle test "A_mu"). So μ must stay at the numerical scale (4.2, H13).
- **The K1 list: what F finds and A does not** (kept separate, as the review asked). Unchanged in rev 4 (A with σ per approach and P_i release, and A_μ): 11 scenes, all needing a LEAD timing shift of the order's first body:

  | scene | F's member | A's best | AL's member (A + LEAD) |
  |---|---|---|---|
  | grid {exclusive, approach_following} H=10 off=1 bf=28.5@0.5 | b-feeder capped at 0 for 15 steps, c-ramp LINE(3) behind it | stand-off (all brake) | b-feeder capped at 0 for 15 steps, c-ramp Y_B behind it; contact-free |
  | grid {exclusive, approach_following} H=8 off=3 bf=28.5@0.5 | the same | stand-off (all brake) | the same |
  | platoon {exclusive, predictive_zipper, approach_following} H=10 and H=12, bf=29.6/5 b2=17.6/10 cf=17 (6 scenes; the 4 exclusive and zipper ones have a completing historical witness) | b-feeder capped at 8 for 15 steps, c-ramp LINE(3) behind b2; **completes** | partial stand-off (b2 and c-ramp brake); does not complete | b-feeder capped at 8 for 15 steps, c-ramp Y_B behind b2; **completes** |
  | platoon approach_following H=12 bf=28/10 b2=22/8 cf=17.9 | b-feeder capped at 0 for 2 steps, c-ramp LINE(3) behind b2; **completes** | stand-off; does not complete | b-feeder capped at 0 for 2 steps, c-ramp Y_B behind b2; **completes** |

  **AL recovers all 11** (4 contact-free, the 7 platoon scenes completing), with A's own yield actions. So the whole K1 gap is the leader-timing action, nothing else (Q12). The 4 grid scenes are the ones the reviewer named; no member of either family completes them, so completion is not required. The 7 platoon scenes require completion that only a LEAD shift achieves, and 4 of them were completed by the historical engine itself (witness "2"). A5 will fail on them unless A gains a leader-timing action (risk K1, Q12). They stay required.
- **A5 with σ upstream of seam − 3 (rerun in rev 4):** every one of the 438 scenes whose completing A member uses a line also completes in A3, within the scene's own step budget.
- **Limits.**
  - "none" is relative to F and A and is not proof of unavoidability. The **288** "none" scenes (the 287 without a witness plus the C-ON2 unavoidable analysis scene) stay "exogenous-only" (H1) pending a separate exogeneity proof (6.6).
  - One processing order is played.
  - Routes must not branch (the corpus has none that do).
- **Hook proof** (rev 2, unchanged engine). With the hook off:
  - every scene of the rev-1 corpus in every order gives frame hashes equal to before (1568 of 1568);
  - 519 bare-seam scenes (merge zone removed, default world) give hashes equal to 0d0c863.

  The oracle tests check that the default and `false` give the same result and that `true` changes the result.
- **Results bound to ids.** `node research/corridor-merge-oracle.mjs --emit research/corridor-merge-oracle-results.mjs --mu 0.000001 --from-F … --from-A … --from-Amu …` writes the map from per-family JSON runs; it throws if a full-tier scene lacks any of the three results. The oracle tests check that the map has exactly the full tier's ids and that a fresh F, A and A_μ search reproduces every core entry.
- **The σ table.** `node research/corridor-merge-oracle-sigma-gen.mjs <research dir of the MZ-3 module> <label>` regenerates `corridor-merge-oracle-sigma.mjs` (54 layout signatures). Generated at `g27-1b-mzi` `ed17c2d` (σ per lane's admitted types); identical to the values at `9a46390`.

### 12.6 Limiter fixtures (rev 4; rev 5: lookahead-equality fixtures for A14)
The corpus has no signals, walkers or occluders, so the time-varying limiters of 4.2 are not exercised by it. MZ-2 adds one fixture per limiter class, each a two-approach merge (feeder 30 m, ramp 30 m, out 70 m, exclusive, hold 10) with a committed feeder body and a stoppable ramp body, and each must pass A14 (rev 5: lookahead equality) with zero locked-input changes:

| fixture | limiter | what it checks |
|---|---|---|
| `limiter-signal` | `yieldApproachLimit` / `flashingYellowLimit` | a signal on `out` downstream of the seam changes phase inside the horizon (green → yellow at step 15). The clone steps the controller's plan, so the run equals the lookahead through the phase change; no locked input changes |
| `limiter-walker` | `crossingPreviewLimit` | a walker reaches a crossing on `out` 20 m downstream of the seam at a forecast step inside the horizon. The clone steps the walker; the run equals the lookahead |
| `limiter-fog` | `visibilityLimit` | fog (a locked input, constant) and a slow vehicle ahead on `out` that occludes the feeder body's sight. The clone computes occlusion itself; the run equals the lookahead |

Each fixture also has a negative control: the same scene with that limiter disabled in the clone must make the lookahead differ from the run (otherwise the fixture does not exercise it). Rev 5: the fixtures test A14's lookahead equality; the clone steps the signal plan, walkers and occlusion itself. **The implementer's first run under rev 4 showed why they matter** (`5be511a`, shadow without these limiters): flashing yellow 129 violations (max 41.7 m), walker 74 (6.19 m), local fog 199 (32.6 m).

**GS fixtures (rev 4.1; MZ-2 and MZ-6).** Each in both processing orders; pass: identical frames in both orders and A14 (rev 5: lookahead equality, the clone run in the same order as the real step).

| fixture | what it checks |
|---|---|
| `gs-lane-change` | an outside body in a lane change (`occupyLaneChange` rows) beside a member on the target lane |
| `gs-waiting-area` | an outside waiting-area body (`waitingAreaExtent` rows, a different extent from the snapshot row) next to a member |
| `gs-cut-in` | an outside body that cuts in ahead of a member during the step (its first row on the member's lane); the cut-in is model, played by the clone (rev 5; was bracketed) |
| `gs-static-row` | a leader whose in-step row would be static where the snapshot row is moving (the 373 measured cases): the member's speed must not depend on the order | The fixtures' exact positions are set by MZ-2 so that the limiter binds within the horizon; this table fixes their purpose and pass condition, not their numbers.



## 13. Behaviour changes to existing fixtures (justified)
- **C-AQ2 (both tests).** c-ramp waits at its clearance line (λ ≤ σ, outside b-feeder's swept path) instead of the seam.
  - Kept: "front never past its seam until the release" and "released at the rear + gap".
  - Added: "c-ramp's resting body has no overlap with b-feeder's remaining path".
- **C-OR2 "stop".** The assertion "at rest on its seam (front 30)" pinned the R4 violation. It is replaced by "at rest at its clearance line, outside b-feeder's path; merge_queue". "overrun" becomes contact-free.
- **C-AQ6.** No assertion pinned the boundary. Frames change: c-ramp gets Y_B behind the static b-feeder where σ is unreachable (rev 3, 5.5: no line beyond σ), and Y(σ) where it is reachable. C-LV1 stays a todo; `merge_standoff` is asserted.
- **C-AQ4, C-AQ5, C-AQ6b, C-AQ6c, review C1, C-AF3/C-AQ5, the M1 zipper pacing test.** Assertions unchanged; frames may change in the last digits (bisection on new geometry). The M1 1e-6 tolerance must hold.
- **Todos that become tests:** M3, M3/I3, both I3 scenes, C-CD1 at 17 m, seam-hold, c-aq7-regress, r8-c1 (approach_following), restore-committed (after section 6.6), and the rev-3 arbiter todos (tier 3 all-B at c-cd1 17 m, K8 b, MZ-6 shuffle). C-LV1 stays a todo.
- **Unchanged:** the C-ON2 test, the native C-AF1 fixtures, and the oracle tests.

## 14. Rule changes against signed rulings
**No signed ruling's text changes.**
- 1b-AF and 1b-AG: the holder keeps the record; a free record goes to the best R2 key among the actual entrants, resolved in an end-of-step pass over sorted ids (5.7). This is their order-independence clause applied.
- 1b-AP: by feasibility, with the tier-2 clause on Y_B (5.2).
- 1b-AQ / C-AQ1: the release.
- 1b-AR: out of scope.
- U8, R24, R36 and table 4: counting is unchanged; section 6.6 applies table 4.8.
- U9: the overrunner enters, logs, and takes the reservation, and ranks first by 5.2 (a). Rev 4 applies U9's take in the end-of-step pass even while the holder has not released (5.7 (1)).

Interpretations, logged for veto:
1. **Physical obstruction (5.2). Ruled** by the controller in the rev-2 review: obstruction handling, not a U9 change, under three conditions, now written into 5.2:
   - (a) only when ℓ_j(i) = −∞ at step start **and** the holder can still stop short; otherwise U9's contact clause governs;
   - (b) j's precedence covers only clearing i's path; j's same-approach followers do not inherit it (test "K8 b");
   - (c) the reservation stays with i.

   Anything beyond these conditions goes to the user. C-LV1, where both bodies obstruct each other, remains a stand-off.
2. **C-ON2's per-pair extension** to never-owner exogenous overrunners (R1).
3. **C-AQ6/6a withdrawn** (R4). Section 5.5 shows the C-ON2 14 m case stays contact-free.
4. **Section 6.6 (ruled in the rev-2 review):** the onset of an overrun is from the restore (exogenous) only if the constraint was already active at the restore **and** the contact was never avoidable since; a later onset or a once-avoidable contact stays model (table 4.8 applied).
5. **Exogenous input episode (rev 3, 6.2).** A contact after a change of a locked input is judged "never avoidable since the change". This is the Q1 answer made implementable; it adds an episode kind, not a counting rule (U8, R24, R36 unchanged).
6. **Class-1 bodies that can stop (rev 4, 5.4; review of rev 3, I2). Conditional.** The design enumerates them with the closed prefixes, so R2's "valid commitments first" holds whenever feasible. Only if A13 shows a corpus component above the hard limit does the fallback apply: a class-1 body that can still stop before σ **yields at σ** to an unordered committed body of another approach. That would let a stoppable commitment holder yield to an unstoppable non-holder, which 1b-AP ("a stoppable vehicle yields to an unstoppable one") supports and R2 class 1 does not; logged here for veto before MZ-4 relies on it.
7. **"The holder keeps the record" applies to non-overrun entrants only (rev 4, 5.7 (1); Codex).** Rev 3's sentence read as if it overrode U9 in a true overtake (an overrunner passing the holder). Rev 4 restricts it to co-entries and the K8 obstructing body, and U9's take applies as written. U9's text and 1b-AF's are unchanged; rev 3's own sentence is narrowed.
8. **Missed predictions are model (rev 4, 5.7 (1); Codex).** An unpredicted take is classified like any other event (section 6) and never opens an exogenous episode. This narrows nothing signed: it removes rev 3's "exogenous event" label, which no ruling supported.
9. **Unplanned components outside the closure (rev 5.1, D4; accepted as the prototype rule, rev 5.2, with the shared-state closure of 4.2).** Inside a fork, a component outside the members' dependency closure that has neither a committed nor a tier-1 plan plays the no-enumeration shape of 5.4's hard limit, and the lookahead ends inconclusive if it enters the closure. The ruling did not fix what such a component plays; this keeps the fork deterministic without a nested search. Logged for veto.
10. **Harness channel versus engine schedules (rev 5.1, D5; accepted, rev 5.2).** Only harness-channel inputs invalidate plans and open input episodes. U8's table-4 onset rows (census task 7: a scheduled or incident closure that begins is exogenous) are **not** narrowed: an overrun at the onset of a scheduled closure keeps its signed exogenous onset. D5 governs the lookahead's invalidation and input episodes only. Logged for veto, because D5's wording ("never for an engine-internal schedule") read alone would narrow that row.

**Task 7.** Nothing is loosened. The corpus adds every-order checks, oracle expectations and throughput bounds: 333 no-witness scenes are now held to "none" (rev 4: 330 plus `prefix-break`), and 829 scenes must complete, against 521 in rev 1. The 11 K1 scenes stay required although A cannot realise them. T3s carried into 7E: none new; C-LV1, C-PC2 and the restoreFlow caveat stay where they were ruled.

**For the user (observations, not requests).**
- C-MZ1 rev 3 is larger than rev 2: the shadow rollout, the fixpoint and the end-of-step take pass. Rev 4 adds the bracket (two shadow rollouts per plan instead of one), the limiter fixtures and the prefix closure. Rev 5 replaces the bracket with an engine lookahead (cost model in 4.2, placeholders until MZ-4 measures them); rev 5.1 needs a new world fork on both backends with per-class coverage (D1), so tier 2 is unavailable on 7C networks until their classes are covered (K12). If implementing it moves the Task 7 date, that is the user's schedule decision.
- **Q12: recommendation to defer option 1, pending the user's veto (rev 5.7; prototype `g27-1b-mzi` `172c73f`, `docs/superpowers/research/2026-12-03-c-mz1-q12-evidence.md` there).** In the ten round-8 C1 scenes the brake plan (c-ramp Y_B behind b-feeder) is rejected in 10 of 10 (overlap or model physical overrun at clone steps 12–20); a yielding plan (c-ramp first, b-feeder yielding at its line) verifies in 10 of 10; and the real run resolves every scene in tier 1, with no contact, no tier 2, no tier 3 and no stand-off (predictive involvement, 2.2 (c)). So the corpus holds no stagnation case for option 1. **Recommendation:** defer option 1. Its trigger conditions stay recorded: the priority vehicle slows briefly **only** when the original plan is proven stagnant or unable to complete, the slowing candidate must itself pass the safety and completion verification, and neither a timeout nor an external hold triggers it. **Before Q12 closes:** verify that the 7 K1 scenes that A5 requires to complete do complete. Re-raise option 1 for sign-off only if 7C shows a proven endogenous stagnation or a completion failure. (The harness-capped scenes c-aq6, c-lv1, c-cd1, c-on2 and m3 are a separate case: b-feeder is capped at 0 until step 40 by a harness scene action, rev 5.3's searches ended unknown at K_max, and `held_rest` is measured there, expected not to apply where the held front is past σ, F4.)
- **Q12 will reach the user after MZ-4 if A fails the 7 K1 completions.** Rev 4 measured that A plus a leader-timing action (AL) realises all 11 K1 scenes, so the action is sufficient. It changes who adapts in a merge (the priority body slows briefly), which is behaviour, not arbitration. **If the user declines Q12, the user must explicitly accept the 7 platoon scenes as A5 failures, 4 of which the historical engine completed (witness "2"):** `platoon:{exclusive, predictive_zipper} H={10, 12} bf=29.6/5 b2=17.6/10 cf=17`. Declining is not silently allowed: the scenes stay required until the user rules.

## 15. Heuristics register
| id | heuristic | why acceptable | check |
|---|---|---|---|
| H1 | oracle "none" in F and A → held to "exogenous-only" only | the families are finite; Task 7's zero-model gate applies anyway; the 288 wait for a separate exogeneity proof | Q9: refine F where model contacts persist |
| H2 | grip constant over the horizon (U1) | signed; re-evaluated every step | K5 |
| H3 | K_max = 30 s | corpus pairs resolve in ≤ 15 s (throughput ≤ 57 s total, per pair less); unresolved = infeasible (conservative) | capped-pair count |
| H4 | *(withdrawn: N_max)* | DP has no size cap | A13 |
| H5 | tier-3 objective: closing speed, then later impact, ties B | ΔV predicts injury; reached only after tiers 1–2 | fallback steps recorded |
| H6 | W_s = 1 s, T_s = 60 s | reporting only | A10 |
| H7 | robust hi: free rollout to cruise | conservative (an upper bound; the shadow handles everything below it) | – |
| H8 | integer arrival steps | exact ties → 1b-AG | – |
| H9 | *(rev 3: superseded)* the same-route leader bound of rev 2's lo^K | replaced by the shadow rollout, which runs the solver itself (4.2) | A14 |
| H10 | throughput bound = baseline + 10 % | no-regression margin for step-level timing | A11 |
| H11 | >4 vehicles: 8 sampled orders, not n! | n! is out of reach for 10–12 | the sample includes approach-block orders |
| H12 | the oracle's grids (F: D, SLOW, HOLD, LEAD; partial stand-offs up to 4 vehicles). Rev 4's A has no grid: one control per yielder (σ or Y_B) | span the seam-to-protrusion range and the scenes' timings; recall 1155/1155 witness scenes, 571/571 completing ones | Q9 |
| H13 | *(rev 5: retired)* the tier-2 margin μ | the verdict is the engine's own detector on frames bit-equal to the run's (4.2); the A_μ oracle family stays as a record (= A at 10⁻⁶ m) | – |
| H14 | (rev 4) hard limit 10⁴ candidates per component in tiers 2 and 3, counted at run time; above it `merge_arbitration_unknown` (locks kept, tier-1-shaped yields, contacts classified normally); `merge_tier2_bound` still reported at compile time | exact below it; the corpus needs ≤ 1280 for committed prefixes, ≤ 17 920 worst case with the class-1 closure (5.4), measured by A13 | A13 |
| H15 | (rev 4) the cross-region loop returns the first fixpoint reached, not the least restrictive one | terminates and is sound (2.3); optimality across regions is not needed for safety | the `cross` family; rounds logged |
| H16 | *(rev 5: retired)* the bracket of outside leaders | tier 2 no longer bounds; the lookahead runs them (4.2) | – |
| H18 | (rev 5; rev 5.1; rev 5.5) whole-world fork lookahead to clearance or a `held_rest` certificate, unknown at K_max; budget in counts only (B_steps, B_cand per component and step, J_max per step), values from the prototype | exact where it verifies; over budget, inconclusive or a refused fork → unknown → tier 3, never a silent pass; wall time diagnostic only | A14, A16; cost table of 4.2 |
| H19 | (rev 5; rev 5.1 D6) the joint check: fixed order, a final joint lookahead, re-search of the first failing component up to J_max, then demotion of unverified plans to tier 3 and re-verification of the final set | exact for the final plans; the order can pick a different (still verified) plan than a joint search would | logged per step; A16 (i) 3 |
| H21 | (rev 5.3; rev 5.4) `held_rest` scoped to the easily verified case: harness zero-speed holds only; a closure closed against lane-graph joiners, crossing and lateral swept bodies, walkers, rerouting and cross-step shared state; every tick-dependency inventory entry inert; a safe, bit-identical extra step | sound by determinism, the inventory (tick independence by construction) and the fixed point; conservative: anything undecidable stays unknown | A16 (i) 5 counterexamples |
| H20 | (rev 5.1, D3) predictive involvement: one free step at hi_1 before σ becomes unreachable | involves a body while it can still yield; one step is the smallest margin that makes "first involved with κ = 1" an exogenous-only event | `arbitration.late_involvement` = 0 (A16 (i) 4) |
| H17 | (rev 4.1; rev 5.7 F3) tier 2 places the tail (bodies after the closed prefixes) last; replay appends a stoppable newcomer as tail under the three conditions of 4.2 | feasible by Lemma 2 and 1b-AP's direction; completeness over interleaved plans not proven | oracle A enumerates all interleavings; A1/A5 expose a gap; MZ-4 logs it |

## 16. Implementation plan (test-first; each task ends with the corpus core in every order, JS and C++)
- **MZ-0 (done).** Corpus (`154ea04`), oracle and hook (`1b7badd`); rev 3 adds family A, partial stand-offs, two targets and the id-bound results; rev 4 (`effc7ac`) adds σ per approach, P_i release, A_μ, AL, the σ table and its generator, and the `prefix-break` family.

**Module changes rev 4 implies on `g27-1b-mzi`** (rev 4 edits none of them; the implementer makes them):

| module | change | section |
|---|---|---|
| `corridor-merge-envelopes.mjs`, `corridor-merge-containment.mjs` (MZ-2) | **rev 5:** robust envelopes only (tier 1); the bracketed shadow, the snap branches, the possible-leader set and the Lemma L tests are retired. The containment harness becomes the A14 lookahead-equality harness (real frames vs lookahead frames, by cause) | 4.2, 11 A14 |
| new `corridor-merge-lookahead.mjs` (MZ-4) | **rev 5.1:** the lookahead on the world fork (refusal → unknown); exogenous levels held, one-shot commands once; candidate applied through the output channels; replay-mode arbiter (tier 1, else the committed plan; no nesting); the dependency closure per clone step, inconclusive only inside it, unplanned outside components; end points clearance or `held_rest` (rev 5.3), K_max → unknown; verdict from the engine's detector; counted budget (B_steps, B_cand, J_max), wall time diagnostic; joint check per D6; commitment with end tick and reference frames, re-anchoring; divergence check per replayed step (R27 throw); invalidation before motion on an exogenous change; cost counters for the 4.2 table | 4.2, 5.3, 5.4 |
| `corridor-world.mjs` and the native core (MZ-6 prerequisite) | **rev 5.1, D1:** a new whole-world `fork()` on both backends, independent of `checkpointExactFlow`; per-class coverage with a refusal for uncovered classes; the coverage-gate fixtures | 4.2, 11 A16 |
| `corridor-merge-lookahead.mjs` (MZ-4), rev 5.3 | the `held_rest` certificate (conditions 1–4; rev 5.4: the tick-dependency inventory with inertness predicates and its lint test, widened closedness, the extra-step safety check), its re-validation at each real step start, invalidation (exogenous for a hold change, endogenous otherwise); `end_kind` in the lock rows | 4.2, 10 |
| liveness (MZ-8), rev 5.3; rev 5.4 | tier-3 B potential-contact edges, diagnostic only until the A10 re-check passes; one stagnation episode across edge types, recorded in `merge_standoffs` | 7, 11 A16 (ii) 5 |
| MZ-3 involvement | **rev 5.1, D3:** criterion (c) predictive (one free step at hi_1); `arbitration.late_involvement` | 2.2, 4.6 |
| `corridor-merge-lines.mjs` (MZ-3) | `crossingPath` swept to max(region end, seam + the largest yielder gap of the admitted types) + L/2 (the release point); corpus σ unchanged | 4.6 |
| `corridor-merge-arbiter.mjs` (MZ-4) | prefix closure (m_a = 1 + index of the last committed or class-1 body); one yield action per head in tier 2 (Y(σ) if reachable, else Y_B); the runtime candidate count and `merge_arbitration_unknown` above 10⁴; the cross-region loop as a meet per (body, region) with predecessor-set union; exact cross-region cycle detection, no cycle breaking; diagnostics `arbitration.prefix` and candidate counts; μ = 10⁻⁶ m on different-lane pairs only. **Rev 4.1:** order edges of earlier rounds as lower bounds (orders must extend E_R) and the intra-region cycle check; no disjoint-window pruning; tail-last logged (H17); the class-1 extension in tiers 2–3 only (tier 1 bars only bodies ahead of the last committed one); μ boxes inflated on all four sides | 2.3, 5.4, 11 A13 |
| `corridor-merge-locks.mjs` (MZ-5) | none beyond rev 3: locks are already per (body, target), so a predecessor set from the loop's union is a set of that region's bodies | 2.3, 5.6 |
| world integration (MZ-6) | the end-of-step pass applies U9's take for an overrun entrant even while the holder has not released; an unpredicted take is classified as a model event. **Rev 4.1:** component Jacobi (members read outside bodies' step-start rows; outside in-step rows invisible to members); the GS fixtures. **Rev 4.2:** Jacobi over all shared state (crossing, emergency-seam, region and path reservations, overrun settle, walker and crossing state); the `visible_n` boundary, `roomAhead` / `nativeRoadClearance` limits; `rows_read` extended to reservations | 5.7 (1), 5.7 (4), 8, 12.6 |
| native core (MZ-6), longitudinal.cpp / .h, node_binding.cpp | ABI 3: `visible_limit` in `nearest_interval` and the single query, `VisibleLimit` per batch part, the `leader_braking` column, step-start copies from the audit; ABI 2 → 3 in C++ and JS; native rebuild | 8 |

- **MZ-1. Geometry** (GO; in progress on `g27-1b-mzi`). Swept-span sets for both tiers (4.3, rev 3); `offset_m` as a lateral shift.
  - Tests: swept and pose-sampled sets agree per span up to the corner closure; the corner-protrusion pose is present; agreement with `snapshot()`; a sloped span.
- **MZ-2. Envelopes** (rev 5: robust only). Robust rollouts with b ≤ 0 guards (0 violations measured). The shadow and its bracket are retired (4.2).
  - Tests: robust containment over the corpus in every order, both backends; the A14 lookahead-equality harness (with MZ-4's lookahead).
- **MZ-3. Lines, σ, involvement, κ** (GO; in progress). Rev 3 deltas: σ per scene fleet from the guard's mode-dependent region rows, restoreFlow refuses a type without σ (4.6); static-body lines capped at σ (already so in the implementation). Rev 4 delta: the crossing path to the release point (4.6).
  - Tests: no handed-out line beyond σ; the stopped body at ℓ is outside the partner's path; σ moves upstream for a 1 m hold.
- **MZ-4. Arbiter core** (tier 1 in progress; tier 2 is now the lookahead, rev 5). Tier-1 DP (exact state, P_i checks), tier-2 enumeration over the closed prefixes verified by the whole-world fork lookahead (`corridor-merge-lookahead.mjs`), replay of committed plans with the divergence check, the D6 joint check, the hard limit and the counted budget, tier 3, the cross-region loop (meet) and cycle report, the held-line clamp.
  - Tests: input shuffles give identical output; DP = brute force on random instances (≤ 4 bodies per approach, 2–3 approaches); tier order; the Critical-1 example chooses P/P; the reviewer's a1, b1, a2 counterexample is not chosen as P/P/P; the C1 construction (h through on `out` at 10 m/s, i a committed feeder body following h, j a committed ramp body) is not accepted as "j first, then i at P" unless the bracket separates them; 1b-AP with the Y_B clause; K8 (a)–(c) including "K8 b"; tier 3 all-B at c-cd1 17 m; "prefix closure" on `prefix-break`; the hard limit on a synthetic component; closed-prefix sizes and candidate counts on the corpus (the I2 gate); the 11 K1 scenes measured (Q12).
- **MZ-5. Locks** (GO; in progress). Rev 3 deltas: predecessor sets; exclusion does not release; a new predecessor with an equally restrictive plan is taken; `commitLocks` once after the fixpoint; the checkpoint row of section 10.
- **MZ-6. World integration** (starts once A16 (i) passes on the MZ-4 prototype; accepted by A16 (ii) together with MZ-7; rev 5.2). StartHeld map before motion; end-of-step take pass over sorted ids, C1 throw after it; packed occupancy sorted by (from, owner key); sweep metadata with front_1 = max(min(hi_1, line), lo_1); in-step rows invisible to the component; cross-region fixpoint.
  - ABI 3 as specified in section 8 (ruled); stop for the native rebuild. Tests: "MZ-6 shuffle" and the GS fixtures with `rows_read` (A15).
- **MZ-7. Onset and checkpoint.** `merge_episodes` (merge and input kinds), the section 6.6 restore onset under its two conditions, per-pair checks, `merge_locks` in the rev-3 format (rev 5: plus the committed plan's end point k*), `merge_standoffs`, exact-restore validation. **Rev 5.1:** the exact checkpoint is **not** the lookahead's mechanism (the fork is, D1). MZ-7 keeps rev 5's bit-identical exact round trip at every step of every corpus scene, both backends (no longer a tier-2 prerequisite), and adds the mid-replay round trip of A16 (ii) 3: `end_tick` ≥ `since`, null for tier-1 rows, reference frames regenerated after restore.
  - **Prerequisite (rev 5.7, F2; an engine defect, fixed, not a spec change).** An exact restore must continue the live run's events and their attribution. The prototype (`172c73f`) found that once two bodies overlap without a registered contact, the live run lets the follower overrun (a physical `queue_overrun`) while a world restored from the same checkpoint registers the overlap as an exogenous merge-guard contact (source "restore") and stops both: 24 mismatches of 90 steps in `restore-committed`, 0 elsewhere, JS = native. The fix goes in the step path both share (no restore-only branch). **Gate:** the exact round trip at every step of every corpus scene, `restore-committed` included, both backends, has **0** mismatches before MZ-7 closes.
- **MZ-8. Liveness reporting.**
- **MZ-9. Removal and fixtures.** Delete the AQ2–AQ6c paths; apply section 13.
  - Targeted matrix one file at a time; full corpus chunks in JS and C++; pre-g27 hashes.
- **MZ-10. Independent review** (code, not this design's conclusions) and a census part.

## 17. Risks
- **K1. A is poorer than F, measured.** 11 scenes (12.5): 4 grid scenes whose "none" A realises only as a stand-off, and 7 platoon scenes whose completion only F's LEAD timing achieves (4 of them completed by the historical engine). A plus LEAD (AL) realises all 11, so LEAD is the whole gap. A1 and A5 expose them; the remedy is a richer A (Q12) or the user's explicit acceptance of the failures, never a weaker acceptance by the design.
- **K2. Tier-2 cost.** Exponential in the closed-prefix size, bounded by geometry (5.4): ≤ 1280 candidates in the corpus for committed prefixes, ≤ 17 920 worst case with the class-1 closure, out of reach at freeway speeds. Reported at compile time above 10⁴ and guarded at run time by the hard limit (H14); freeway merges need a time-window DP first.
- **K3.** ABI: sweep metadata and the in-step row mark (sections 5.7 and 8). The successor-owner map no longer crosses the ABI.
- **K4.** Ownership semantics change on takeover ticks. R1 keeps the classification.
- **K5.** Grip change within the horizon. A locked-input change: re-evaluated, an input episode, classified honestly.
- **K6.** Fixture churn, bounded by A8.
- **K7.** Exact-restore relaxation must not admit an unexplained co-occupancy (negative test).
- **K8 (ruled).** Obstruction handling under conditions (a)–(c) of 5.2; anything beyond goes to the user.
- **K9 (rev 5; rev 5.1).** The shadow had to track the solver exactly. The lookahead *is* the engine, so a limiter added later is included automatically. The remaining requirement is that the fork carries all state; a class whose state is not carried must refuse (D1), and the per-class gate (A16 (i) 2) checks it. A new engine feature adds a fork class and its gate fixture.
- **K10 (materialised; rev 5 changes the approach).** Lemma L failed on the rest-snap branch, across leader switches, through static in-step rows, and (at `2cbb559`) through the own-position and own-speed non-monotonicity and the stateful queue start. No envelope fix was sound; tier 2 became the engine lookahead (4.2).
- **K11 (rev 5).** Lookahead cost. A whole-world fork per candidate can be expensive on large networks. Mitigations: replay (paid once per plan), lexicographic order (stop at the first verified candidate), the counted budget with unknown → tier 3, and local clones once their closure is proven (4.2, future work). Rev 5.1's end point (every member cleared) lengthens K_end against rev 5's chained end point. The cost table is filled from the implementer's prototype.
- **K12 (rev 5.1).** Fork coverage. Until a feature class passes its gate, worlds holding it get no tier 2 (unknown → tier 3). On 7C networks with signals, walkers, lane changes or physical actors that can be most merges; A1/A5 on those networks then depend on tier 3, which the corpus does not exercise. MZ-6 reports the classes covered and the share of components that fell to tier 3 by refusal.

## 18. Open questions, with recommendations
- **Q1.** Is tier 2's zero-order hold of external inputs enough without a lookahead of the scene's future external caps?
  - *Recommendation:* yes. Future caps are inputs outside the snapshot by definition. A change of a locked input re-arbitrates and opens an exogenous input episode (6.2), and a contact that follows is judged "never avoidable since the change" (6.3). Rev 3 makes this implementable; rev 2 could not, because 6.3 step 2 required a merge episode.
- **Q3.** Follower rule. *Recommendation:* keep C-CD1.
- **Q4.** Liveness thresholds. *Recommendation:* 1 s and 60 s.
- **Q5.** Look-ahead grip. *Recommendation:* no (U1).
- **Q6.** Jacobi scope. *Recommendation:* region-local plus pre-written sweeps, with in-step rows invisible to the component.
- **Q7.** Arrival. *Recommendation:* integer free-rollout arrival from the pre-step snapshot.
- **Q8.** In-step tunnelling at freeway speeds. *Recommendation:* swept unions in both planner and detector (G12).
- **Q9.** The 288 scenes with no member in F or A, and the 31 model contacts without a member.
  - *Recommendation:* refine F only where a model contact persists after MZ-7's section 6.6 onset fix, adding 2-D timing (SLOW × LEAD) for those scenes. The 288 stay exogenous-only pending a separate exogeneity proof.
- **Q10.** `merge_standoff` in the 7E liveness inventory. *Recommendation:* yes, as a diagnostic count.
- **Q11.** Should the throughput acceptance target the oracle's 348 rather than baseline + 10 %?
  - *Recommendation:* no for 7C (no-regression only). Record the gap for the flow-validation phase, after micro.
- **Q12. Leader timing in A (the K1 list).**
  - *Recommendation:* do not add it before MZ-4 measures the 11 scenes. If A fails the 7 completions, the candidate is a tier-2 action for the first body of π, "proceed under a cap c for t steps" (F's LEAD), justified by the corner-pose phase. Rev 4 measured it as sufficient (AL realises all 11). Because it makes the priority body adapt to the merging one, it is behaviour, not arbitration, and goes to the controller and then the user before it is adopted.
  - *If declined:* the user must explicitly accept the 7 platoon scenes as A5 failures, including the 4 the historical engine completed (14, "For the user").
- **Q13. Freeway merges.** *Recommendation:* out of 7C scope; a time-window tier-2 DP is designed when freeway merges enter the corpus (K2).
- **Q14 (rev 4). Rings of merges.** *Recommendation:* detect and report (`merge_standoff` with `cycle`), no resolution in C-MZ1; resolving rings goes with G26's liveness work. Decided on the recommendation, logged for veto (2.3).

## 19. Changelog, finding by finding

### 19.1 Rev 1 (0d0c863) → rev 2 (61ea788)
| review finding | resolution | where |
|---|---|---|
| **C1** robust P + closing-speed fallback brakes both committed bodies into the merge (grid exclusive H=10 off=3 bf=28.5@3) | tier 2 (known-constraint envelopes, time-separated plans) before tier 3; the example chooses P/P (the oracle's "free" member is contact-free and completes); acceptance A12 | 4.2, 5.3, 11 |
| **C2a** ≤8 completeness only over the locked domain | lock relaxation for an infeasible component before tier 3; completeness over the full A | 5.4, 5.6 |
| **C2b** P with mid-way stops excludes time-shifted plans; define a rich family and argue completeness | family A = {P, Y(λ, j), Y_B(j), B} with event-triggered release (dominates timed holds); time-separated plans in tier 2; completeness per tier over A, the gap to the oracle's F measured by A1 | 5.1, 5.4 |
| **C2c** >8 greedy and the fallback can pick a contact | N_max withdrawn (DP, no cap, A13); tier 3 only when tiers 1–2 are empty (a component of bodies that cannot avoid each other), reported as a fallback | 5.4, 5.5 |
| **C2d** interlock can hold forever | π is a total order with event-triggered releases; locks release on the predecessor's clearance or departure; obstruction and downstream holds reported (stand-off, starvation) | 5.6, 7 |
| **C2e** σ gaps while the entry line stays selectable | σ over every crossing path, target-lane sweep, path-conflict and other merge regions; every handed-out line (entry, holds) bounded by σ; involvement as soon as σ is unreachable | 4.6 |
| **C2f** R4 when too late → brake at capability | explicit: κ = 1 → P or Y_B/B, never a line inside the path | 4.6, 5.1 |
| **C2g** AQ6/6a withdrawal must not revive the C-ON2 14 m model contact | shown: tier 2 stops c-ramp short of the static b-feeder; B stops at or before any reachable line; the oracle confirms `c-on2/avoidable` contact-free | 5.5 |
| **C3a** C-AF1 / StartHeld 2 first-writer-wins | the arbiter writes StartHeld and successor owners before motion; `reserve` and C++ only read | 5.7 (1) |
| **C3b** cross-region shared vehicles | component composition, downstream-first, known constraints upstream; corpus family `cross` | 2.3, 12.2 |
| **C3c** `reserve` take vs arbitrated hold undefined; two rank-Infinity overrunners → last processed wins; rebuilt records have no rank (`keptRank`) | successor owner = first of π among possible entrants; ranks finite and recomputed per step | 5.7 (1–2) |
| **C3d** native `nearest_interval` tie → first index | rows packed sorted by (from, owner key) in JS and C++; equal-from test | 5.7 (3) |
| **C3e** pre-written sweeps lack leader metadata and lateral bounds | metadata defined (lo_1 speed, capability, step-start offset/width; stationary for held bodies); ABI 3 if a column is missing | 5.7 (4), 8 |
| **C3f** freeze candidates and data; arrival from the pre-step snapshot | frozen inputs listed; arrival steps from the snapshot only | 3, 5.2 |
| **I4** swept-span boxes protrude L/2 past corners, more conservative than the detector | robust tier keeps the swept sets (the detector does see protruding poses, so clipping is unsafe); tier 2 and partner-known lines use pose-sampled detector poses; regression check = A5 over 820 completing scenes | 4.3 |
| **I5** global class 0 can reverse U9 | class 0 withdrawn; R2 order (commitment, lead arrival, key); 1b-AP by feasibility; physical obstruction = obstacle handling per the ruling; flagged for the controller | 5.2, 14 |
| **I6a** Q9 oracle a precondition; unknown stays unknown | oracle built and run (MZ-0); 126 of the 413 no-witness scenes found (111 completing), 287 none, 0 unknown; `cross` unknown | 12.5 |
| **I6b** A10 must require completion on witness scenes | A5 requires completion on all 820 scenes with a completing witness or oracle member; C-LV1 has none (oracle), stand-off reported | 7, 11 |
| **I6c** specify per-pair onset checks | section 6.3 steps 1–4; section 6.6 restore onset finding | 6 |
| **I6d** add families: round-7 three-car, round-6 c-ramp 6 m/s (holds 6–14, release 0/40/never), round-8 I1 with explicit unreported expectation, all 10 round-8 C1 scenes, >8 vehicles, cross-region, throughput | added (`r7-three`, `r6-cramp6`, `r8-i1`, `r8-c1` with all 19 scan8 scenes covered together with c-aq6c, `many`, `cross`, `throughput`), plus `restore-committed` found on the way | 12.2 |
| **M1** `--compare` must exit non-zero | exits 1 on any difference or missing scene (verified) | 12.1 |
| **M2** braking ≤ 0 guards | every rollout and line search branches on b ≤ 0 (coast, lines unreachable, κ = 1); the oracle refuses a measured b ≤ 0 | 3 |

### 19.2 Rev 2 (61ea788) → rev 3
Review of rev 2 (reviewer and Codex), the controller's rulings, and the addendum from the code review of MZ-1/3/5 (`g27-1b-mzi`).

| finding | resolution | where |
|---|---|---|
| **Critical: tier 2 unsound.** lo^K is the idealised free rollout, not a lower bound; the endogenous limiters (lateral/lane-change, caution, visibility, stopApproach, yieldApproach, incident, crossingPreview, mergeYieldCaps, requested/passage caps, openingFactors), the preferred-braking approach to room and the moving-leader headway are ignored; counterexample π = a1, b1, a2 all P → model contact; P3/P4 false | lo^K = hi^K = the shadow rollout of the engine's own law (the motion's `solveLongitudinal`, every limiter along the path, the π-predecessor on the target lane as headway leader, robust lo for leaders outside the component); avoidance margin μ = standstill gap (H13); headway-sized margin considered and rejected | 4.2, 5.8, 15 |
| — MZ-2's containment test over the whole horizon | A14: realised = shadow at every step to resolution, over the corpus in every order; locked-input changes counted | 4.2, 11, 16 |
| — lock inputs; exogenous input episode; "never avoidable since the change"; Q1 implementable | locked inputs per tier-2 plan; input episode (starts at the change, covers bodies whose plan depended on the changed input); 6.3 steps 2–3 accept it and test from the change | 4.2, 5.6, 6.2, 6.3, 18 Q1 |
| **Important: DP state** keyed by (last body, action, release step) plus chain leader | tier 1: exact state (k-vector, last approach), since P_i, λ_i and separation are functions of it; tier 2: memo key (k-vector, ℓ, a_ℓ, r_ℓ, chain leader with trajectory digest, digests of every uncleared body), merged only on equality | 5.4 |
| — justify consecutive-pair checking or check every earlier cross body still in the region | both: Lemma 1 (target-lane FIFO under event release) justifies it in tier 1; rev 3 checks the whole predecessor set P_i anyway, and releases on P_i | 5.1, 5.4 |
| — prove the cost bounds (Codex: exponential entries, full enumeration in the fallback) | tier 1 O(Π(n_a+1)·A²·T); tiers 2–3 exponential only in the committed count, Lemma 3 (committed = FIFO prefix) and the geometric bound m_a ≤ ⌊(d_stop+L)/(L+gap)⌋+1; table (corpus ≤ 1280 candidates; freeway out of reach, reported, H14, K2) | 5.4, 5.5, 17 |
| — the clearance-tick trajectory is not in the state, so adjacency checks can miss pairs | every tier-2 candidate is verified by the joint shadow rollout over every cross pair; no per-pair summary | 5.4 |
| **Important: cross-region composition** | monotone fixpoint: re-validate after restrictions, actions only escalate, terminates in ≤ Σ(|Λ_i|+3) rounds; tier 1 forced at a downstream point whose re-validation fails | 2.3 |
| **Important: successor owner.** 5.7(1) "first of π" contradicts K8 | the holder keeps the record; a free record goes to the best R2 key among the actual entrants | 5.7 (1), 14 |
| **Important: straddling entrants** | resolved in an end-of-step pass over sorted ids, never in the per-vehicle loop; the C1 throw after the pass | 5.7 (1), 8 |
| Codex: a delayed rights-taking must be predicted | predicted takes rank in class 1 from the plan's start (5.2 (a′)) | 5.2 |
| Codex: pre-written sweeps must not truncate an overrun | front_1 = max(min(hi_1, line), lo_1) | 5.7 (4) |
| Codex: R4 contradicts κ/Y_B | R4's "brake at capability" is Y_B for a yielder (definite release); B only in tier 3 | 4.6, 5.1 |
| Codex: show static-body lines satisfy σ | they did not; withdrawn: static-body lines are capped at σ, Y_B where unreachable; C-ON2 14 m stays contact-free (Y_B stops at about 28.4 m, first touch at 30.01) | 4.6, 5.5 |
| Codex: prove > 8 vehicles and interlock handling | acyclicity of the wait-for graph (every edge to an earlier π position; mutual obstruction = reported stand-off), progress by induction on π, fixpoint termination, size via the committed-count bound; `many` and `throughput` have one committed body per approach | 5.4 |
| Oracle: label each expectation with its minimal control family | `realised` per row: A / A-B (stand-off) / F / witness; counts in 12.3 | 12.3, corpus |
| Oracle: rerun restricted to A-equivalent controls (FREE, BRAKE, LINE(d ≥ seam − σ), event release) | family A; results F 1494 found (826 complete), A 1494 (819) | 12.5 |
| Oracle: keep "found only in F\A" as a K1 list (known: the 4 grid bf=28.5@0.5 scenes) | 11 scenes: the 4 grid ones (A only as a stand-off) and 7 platoon completions (LEAD only) | 12.5, 17 K1, 18 Q12 |
| Oracle: A5 completion with σ upstream of seam − 3, within the budget | family A3: 524 of 524 completing A members with a line still complete; 295 need no line | 11 A5, 12.5 |
| Oracle: recover the 2 lost historical witnesses | partial stand-offs ("b2 and c-ramp brake, b-feeder free"), which is what the historical runs did | 12.5, oracle test |
| Oracle: bind results to scene ids | generated `corridor-merge-oracle-results.mjs` (id → F, A, kinds); throws on a missing id; tests check the id set and a fresh core search | 12.3, 12.5 |
| Oracle: a test that tier 3 picks all-B on c-cd1/*/17 | oracle test (no passing plan of A is contact-free; every contact-free member holds b-feeder and c-ramp); arbiter test as an MZ-4 todo | 5.5, tests |
| Oracle: `cross` unknown until a two-target validation exists | two-target oracle and its validation test; all 6 found and complete | 12.5, oracle test |
| **K8 ruling** (a) only at ℓ = −∞ at step start and the holder can stop short, else U9's contact clause; (b) followers do not inherit, with a test; (c) the reservation stays with i | written into 5.2 and 14; test "K8 b" (todo until MZ-4) | 5.2, 14, tests |
| **Restore onset** (table 4.8): exogenous only if the constraint was active at the restore and the contact never avoidable | 6.6 rewritten with the two conditions | 6.6, 14 |
| Minor: in-step occupy rows invisible to their own component or identical; MZ-6 shuffle test | rule in 5.7 (4); test "MZ-6 shuffle" (todo) | 5.7, tests |
| Minor: σ from the scene's fleet or the global worst case | the scene's fleet (the lanes' admitted types) | 4.6 |
| Ledger: the 287 "none" scenes stay exogenous-only pending a separate exogeneity proof | stated | 6.6, 12.5, 15 H1 |
| Addendum 1: swept boxes are not more conservative than pose sampling | agreed: swept boxes for both tiers; the tiers differ in intervals only; `offset_m` as a lateral shift | 4.3, 16 MZ-1 |
| Addendum 2: 5.5 contradicts R4 | fixed with Y_B (see the Codex static-line row) | 5.5 |
| Addendum 3: excluded bodies must not release locks | excluded bodies stay as static or known obstacles; exclusion does not release | 2.2, 5.6 |
| Addendum 4: lock checkpoint format | `[id, target, action, line, [predecessors], since]`; release steps recomputed, not stored | 10 |
| Addendum 5: commitLocks once after the fixpoint; held lines clamped to min(λ′, λ_lock) | stated | 2.3, 5.6 |
| Addendum 6: region extents from the mode-dependent region rows; σ for every admissible type, or restore rejects | both: compiled for the lanes' admitted types, and restoreFlow refuses a type without a σ row | 4.6 |
| Addendum 7: bit-exactness of the arbitration in JS | confirmed JS-only; no native recomputation; a future one must take JS trigonometry as input; the shadow uses the motion's own solver backend | 8 |
| Implementer fixes (no spec change needed): lineReachable at capability ≤ 0, a new predecessor with an equally restrictive plan, `since` ≤ tick, `bodyAt` with a restored-local pose | recorded where they touch the text (5.6, 10) | 5.6, 10 |

### 19.3 Rev 3 (67e79ae) → rev 4
Review of rev 3 (reviewer and Codex), as relayed by the controller. Oracle and corpus `effc7ac`.

| finding | resolution | where |
|---|---|---|
| **Critical C1: outside leaders.** A leader outside the component entered the shadow at robust lo, and the result served as both bounds (lo^K = hi^K); construction: h through on `out` at 10 m/s, i a committed feeder body following h, j a committed ramp body; tier 2 accepts "j, then i at P" and i touches j (model) | bracketed shadow: lo^K with outside leaders at robust lo (read at step start), hi^K at robust hi (read at step end); separation tested over [lo^K, hi^K] per step; lo^K = hi^K only when the whole leader chain is inside the component; Lemma L (leader monotonicity) stated, property-tested in MZ-2; the construction is an MZ-4 test | 4.2, 5.8 P3, 11 A14, 16 |
| — μ cannot fix C1 | agreed; after the bracket μ covers only numerics (bisection, overlap tolerance, backends) | 4.2, 15 H13 |
| **Critical: unlocked time-varying limiters** (`yieldApproachLimit`, `flashingYellowLimit`, `crossingPreviewLimit`, visibility) | signal plan stepped inside the shadow (a phase change is model behaviour; only an external override is a locked input); walker preview and occlusion bracketed; weather a locked input; table of limiter classes | 4.2 |
| — one fixture per limiter class | `limiter-signal`, `limiter-walker`, `limiter-fog`, each with a negative control, specified as an MZ-2 deliverable; **not built in rev 4** | 12.6, 16 |
| **Codex (same Critical): Gauss–Seidel in-step updates** | Lemma GS: an outside body's row read during motion is its step-start or step-end row, both inside [robust lo at step start, robust hi at step end], which the bracket feeds in; by Lemma L the follower stays in [lo^K, hi^K] in any processing order. Rows of bodies inside the component are invisible to it (5.7 (4)). No shared read timing is needed | 4.2 |
| **μ: same-lane rest-snap gap on the boundary** | μ applies to pairs on different lanes only | 4.2, 4.3, 15 H13 |
| — μ strictly smaller than the gap; H13 error bound | μ = 10⁻⁶ m, 100 × the largest numerical term (bisection ≈ 10⁻¹² m, overlap 10⁻⁸ m); sensitivity measured (0.1 m: complete 819 → 748; 1.7 m: 97 → 19 of 135 core scenes) | 4.2, 12.5, 15 H13 |
| **I1: Lemma 3 assumed, not ensured** | replaced by the prefix closure m_a = 1 + index of the last committed body; corpus family `prefix-break` (b-lead stoppable, b-follow not; 4ca6a5c: model rear-end at step 13 in JS and C++; oracle: one contact-free order, b-lead, b-follow, c-ramp); oracle test and MZ-4 todo "prefix closure" | 5.4, 12.2, 12.4, tests |
| **I2: class-1 uncommitted bodies** | preferred option taken: the closure extends to class-1 bodies (enumerated with their R2 key); affordability is a measured gate (A13); if a corpus component exceeds the hard limit, the fallback (a class-1 body that can stop yields at σ) applies and is logged as interpretation 6 | 5.4, 14 (6), 11 A13 |
| **I3: family A fidelity — σ per approach** | σ read per (target, approach) from compileSafeLines (generated table and generator): 0.89 m for af3's feeder and cross's ramp2, 2.315 m elsewhere | 4.6, 12.5, oracle |
| — A restricted to d = seam − σ when reachable, BRAKE otherwise | done; one control per yielder | 12.5, oracle test "family A" |
| — add A_μ (69 of 174 "free" members break μ; grid H=10 off=3 bf=28.5@3 at step 8 → b-feeder P, c-ramp Y_B) | A_μ added (different-lane pairs); at μ = 10⁻⁶ m A_μ = A on all 1785 scenes, and the example stays P/P; at μ = 1.7 m the oracle reproduces the reviewer's P/Y_B | 5.3, 12.3, 12.5, oracle tests |
| — fix 5.3 and any P/P expectations; A12 survives | 5.3 updated; no expectation changed (no P/P expectation depends on a gap-sized μ); A12 unchanged | 5.3, 11 A12 |
| — A releases on j, the arbiter on P_i | the oracle's A now releases on P_i (codes identical on the 1782 old scenes) | 5.1, 12.5 |
| — A existence ≠ the arbiter's lexicographic pick | stated | 5.1 |
| — re-run the oracle; update the expectations and K1 | rerun: F 1497/829, A 1497/822, A_μ 1497/822; expectations 12.3; K1 unchanged (11 scenes) | 12.3, 12.5 |
| **I4: Lemma 2's premise (region end ≥ seam + gap)** | confirmed for every corpus layout (region end = seam + 4 m in every mode, gap 1.7 m; `crossingPath` already adds L/2); made structural by sweeping the crossing path to the release point (MZ-3 change) | 4.6, 5.4, 16 |
| **Codex: missed predictions listed as exogenous** | an unpredicted take is a model event, classified by section 6; A14 counts missed takes | 5.7 (1), 14 (8) |
| **Codex: the domain needs a hard limit** | runtime candidate count; above 10⁴ → `merge_arbitration_unknown` (locks kept, tier-1-shaped yields, contacts classified normally) | 5.4, 15 H14 |
| **Codex: cross-region convergence and cycle-breaking unproven** | convergence proved by the meet per (body, region) in a finite lattice (sets only grow), soundness by re-validation in the last round; cycle-breaking withdrawn, cycles detected and reported, liveness not claimed (Q14) | 2.3, 5.4, 7, 18 Q14 |
| **Codex: U9 "overrunner takes the reservation" vs "the holder keeps the record"** | resolved without changing U9: the holder keeps the record only against non-overrun entrants (co-entries, the K8 obstructing body); an overrun entrant takes it per U9; K8's j is past the entry line at step start, so no U9 take | 5.7 (1), 14 (7) |
| **Minor: section 3's b ≤ 0 "even at rest"** | aligned with MZ-3: a moving body is committed and reaches no line ahead; a body at rest is static, lines at or ahead of its front reachable, not committed | 3 |
| **Minor: shadow backend** | the shadow always uses the JS reference solver; A4 and A14 under both backends cover native motion | 4.2, 8 |
| **Minor: K1/Q12 acceptance** | if Q12 is declined, the user must explicitly accept the 7 platoon scenes (4 historically completed) as A5 failures | 14, 18 Q12 |
| **Minor: use A + LEAD to isolate LEAD's effect in K1** | family AL: all 11 K1 scenes recovered (4 contact-free, 7 completing), with A's own yields | 5.1, 12.5, 17 K1 |
| Implementer (`ed17c2d`): σ per lane's admitted types | the σ table regenerated at `ed17c2d`; identical to `9a46390` | 4.6, 12.5 |

### 19.4 Rev 4 (b4b43ab) → rev 4.1
Review of rev 4 (reviewer and Codex) and the implementer's first A14 measurement (`g27-1b-mzi` `5be511a`), as relayed by the controller.

| finding | resolution | where |
|---|---|---|
| **Critical: Lemma L false on the rest-snap branch** (leader at 0 → roll at 0.1 m/s; leader at 0.001 → room/headway; lo^K below the realised position by up to 1 cm per step) | rule 1: wherever a bracketed leader's lo speed is 0, both branches (snap and no snap) are evaluated, lo^K takes the lower, hi^K the higher; the μ ≥ 0.01 m alternative is not taken (the error accumulates: up to 4.4 cm over a rollout in the probe) | 4.2 |
| — per-step monotonicity does not give multi-step monotonicity | stated (next speed decreases with own position); Lemma L is now a rollout-level claim, evidenced by a rollout-level property test, not an induction; probe `corridor-merge-bracket-probe.mjs`: 0 violations in 80 000 rollouts with rule 1, against 4.4 cm / 3.6 cm without | 4.2, 12.1 |
| — MZ-2 property test with leaderSpeed ∈ {0, ε}, movingLimit < REST_SNAP, at rollout level; A14 tests rest-snap and branch boundaries explicitly | specified | 4.2, 11 A14, 16 |
| **Implementer: bracket leader switch** (b2 at hi pulls c2 in earlier; c3 then follows the slower b3; 12 cases, 0.0115 m) | rule 2: lo^K / hi^K take the most / least restrictive leader over the set of possible target-lane leaders S_k(i) | 4.2, 15 H16 |
| **Important: Lemma GS precondition** (in-step rows carry no leader metadata: headway 0, limit ∞; harmless only while the appended row's `from` equals the snapshot row's; breaks for waiting-area extents, lane-change rows, cut-ins; order dependence inside I_R) | precondition and scope stated; replaced by **component Jacobi**: members read outside bodies' step-start rows, outside in-step rows are invisible to members (structural, as the implementer's 373 static-row cases up to 0.64 m/s require); a cut-in is model, bracketed when pending at step start, otherwise classified model and counted | 4.2, 5.7 (4), 16 |
| — fixtures: a lane changer and a waiting-area body next to a component, both orders | `gs-lane-change`, `gs-waiting-area`, `gs-cut-in`, `gs-static-row` | 12.6 |
| **Implementer: in-step component rows** (4 730 violations, 0.227 m) | stated explicitly: must be 0 after MZ-6; reported as their own cause until then | 4.2, 11 A14 |
| **Implementer: limiter fixtures** (flashing yellow 41.7 m, walker 6.19 m, fog 32.6 m without the limiters in the shadow) | confirms rev 4's rule (signal plan in the shadow, walkers and occlusion bracketed); recorded as the negative-control evidence | 12.6 |
| **Codex: μ = 10⁻⁶ has no error bound; lengthening does not cover lateral error** | error budget < 1.2 · 10⁻⁸ m (shadow point error ≤ 10⁻⁹ by A14, overlap 10⁻⁸, bisection 1.1 · 10⁻¹², pose rounding < 10⁻¹¹); boxes inflated by μ on all four sides | 4.2, 4.3, 15 H13 |
| **Codex: the predecessor-set union can form a ring inside one region** | order edges of earlier rounds are lower bounds (orders must extend E_R), so no intra-region ring forms; defensive check (report, throw under invariants); no silent contact, since every final plan is shadow-validated or a reported tier-3 plan | 2.3 |
| **Codex: tail pruning unproved** | the disjoint-window "exact pruning" is dropped; tail-last placement is stated as a restriction (completeness over tail-last plans only, H17), justified by Lemma 2 and 1b-AP's direction, measured through the oracle | 5.4, 15 H17 |
| **Codex: family A omits mixed P / yield** | added to the oracle (`FAMILIES.A.mixed`); on all 1785 scenes at μ = 0 and 10⁻⁶ m no result or kind changes (only the first member of the 3 `cross/*/tight` scenes); results module unchanged | 12.5, oracle and tests |
| **Codex: §12.5 "none" should be 288** | fixed (287 without a witness plus the C-ON2 unavoidable analysis scene) | 12.5 |
| Implementer: lineReachable (a body past the line at low speed counted as reachable; fixed `c15dbf4`) | a line behind the front is never reachable; σ table identical at `c15dbf4` | 4.6 |
| Implementer: tier 1 bars only bodies ahead of the last committed one; a stoppable class-1 body may yield in tier 1 | confirmed: the class-1 extension applies to tiers 2–3 enumeration only | 5.4 |
| Implementer: K8 brute-force comparator (the obstructor's raised rank whenever the holder is next in its own lane; followers keep their keys) | recorded | 5.2 |
| Implementer: DP = brute force (3000 random + 2422 snapshots); A13 max prefix 2, max candidates 162; shadow bit-exact (K9) | recorded as evidence; the I2 gate passes on the corpus so far | 5.4, 4.2 |

### 19.5 Rev 4.1 (343e3c3) → rev 4.2
The reviewer's focused check of rev 4.1, as relayed by the controller (MZ-6 GO once A14 passes on both backends with zero violations in every cause class, after these items).

| finding | resolution | where |
|---|---|---|
| **I1.** S_k(i)'s wording ("not certainly behind another body of the set") prunes the nearest leader (i front 0, d rear [10, 12], c rear [30, 32] → S = {c}; lo^K too fast) | exclude b only if some b′ is certainly ahead of i and certainly behind b (hi(rear_b′) < lo(rear_b), lo(rear_b′) > hi(front_i)); keep every other body that can reach ahead of i, order relative to i not fixed included; per-step argument min_S f(lo) ≤ f(r) ≤ max_S f(hi) stated; composition over steps rests on the property test | 4.2 rule 2 |
| — widen the property test | profiles and comfort traits, `leaderHeadwayForSpeed`, `openingFactors`, the stateful queue-start response, a three-body S swap | 4.2 |
| **I2.** Component Jacobi must cover all in-step shared state, not only occupancy | table of the shared state members read at step-start value (crossing, emergency-seam, region and path reservations, overrun settle, walker and crossing state); snapshot or versioned reads; C++ batch arrays audited, step-start copies where needed; `arbitration.rows_read` extended to reservations | 5.7 (4) |
| **I3.** JS/C++ visibility mechanism | `visible_n` per segment at the boundary (after the snapshot rows, the pre-written sweeps and pre-motion convergence sweeps); `roomAhead` scans `[0, visible_n)` for members (strict `<` kept) and passes the limit to `nativeRoadClearance`; `nearest_interval` gets a per-query `visible_limit`; members' own in-step rows fall outside automatically; append-only invariant asserted | 8 |
| — ABI 3 (controller's ruling: adopt, with the sweep metadata and the successor map) | ABI 3 row layout specified (interval stride 9 with `leader_braking`, road stride 10, query stride 7 with `visible_limit`, batch part `VisibleLimit`, step-start copies; merge rows and states unchanged); the successor map stays JS | 8, 16 |
| — test | the MZ-6 shuffle and the four GS fixtures, every order, both backends, `rows_read` only below `visible_n` for members | 8, 11 A15 |

### 19.6 Rev 4.2 (18a6530) → rev 5
The implementer's A14 on `g27-1b-mzi` `2cbb559` (ledger: "MZ-2 A14 not passing (K10); tier 2 → C-MZ1 (c) engine lookahead"; outputs `a14-41-js.txt`, `a14-41-native.txt`, `a14-mt--corners.txt`) showed that the bracket is unsound. The engine's next speed falls as the body's own position rises, and under low-speed headway and opening it is not monotone in its own speed either; the queue-start hold depends on when the body asked. Measured: `many` 6+4@8 12 violations (max 1.74 cm); corners variant Lemma L 111 failures (max 4.8 mm); queue start breaks the two-leader case 6 times (max 0.15 m). Ruling (Codex-advised): tier 2 becomes an engine lookahead.

| ruling item | resolution | where |
|---|---|---|
| 1. lookahead replaces the bracket | whole-world exact-checkpoint clone at the arbitration point, on the run's backend; exogenous inputs held at step-start (these are the plan's locked inputs); candidate applied through the arbiter's output channels; clone steps k ≥ 1 run the arbiter in replay mode (tier 1, else the committed plan; no nested lookahead; a new tier-2 search ends it inconclusive). Horizon: until (a) every member has cleared or (b) tier 1 is feasible for every component holding a member (the provably safe continuation, since tier 1 is sound), capped at K_max = 30 s. Candidates in the 5.3 lexicographic order; the first verified one is the plan, stored with its end point k* and replayed on later steps. Several tier-2 components: decided in fixed order, then one joint lookahead, bounded re-search. Over budget (B_steps, B_ms) → `merge_arbitration_unknown` → tier 3 | 4.2, 5.3, 5.4, 5.8, 10 |
| 2. Lemma L / GS; tier 1 | Lemma L, the bracket, the snap branches, the possible-leader set and μ (H13, H16) are retired; robust tier 1 is unchanged (0 in 54.7M checks). The GS fixtures stay, as order-invariance and lookahead-equality tests | 4.2, 12.6, 15 |
| 3. A14 | lookahead equality: the run equals the lookahead bit-for-bit for the plan's members unless an exogenous input changed; robust containment for tier 1; exact checkpoint round trip at every step of every corpus scene; zero unpredicted takes | 11 |
| 4. local clones | allowed only with a proof that the dependency set over the horizon is closed; obligations listed (bodies via robust envelopes, cut-ins and spawns, shared state, RNG streams, processing order, bit-equality against the whole-world clone); future work | 4.2 |
| 5. component Jacobi, `visible_n` | not needed for lookahead equality (the clone runs the same processing order), kept for A3/A15; the clone runs the same Jacobi rules and the same `visible_n` | 4.2, 8 |
| 6. cost | C_plan ≈ N_tried · (R + K_end · W); values TBD until MZ-4 measures them (H18, H19) | 4.2, 15 |
| 7. oracle family | unchanged: A still models P / Y / Y_B / B with mixed P; the arbiter's tier-2 verdict is now the engine's, so A_μ is moot (kept as a record, = A at 10⁻⁶ m) | 12.5, 15 |
| — C-ON2 | stays per pair: a miss, a timeout or endogenous re-planning is not exogenous | 4.2, 6 |
| — implementation | new `corridor-merge-lookahead.mjs` (MZ-4); MZ-2 robust only plus the A14 equality harness; MZ-7 exact checkpoint round trip prerequisite and `merge_locks` end tick | 16, 17 |

### 19.7 Rev 5 (0cae93d) → rev 5.1
Rulings from the Codex and reviewer reviews of rev 5 (logged in the ledger for user veto). Evidence: the reviewer verified in `research/corridor-world.mjs` that the exact checkpoint needs `supportsMigration` (false for most 7C feature classes), that C-150 refuses physical actors, and that `#exactState` lacks `motion.queueStartStates`, the `walkerApproaches` forecasts and sensor and driver state (C1); and that a wall-time budget makes frames depend on load (C2).

| ruling | resolution | where |
|---|---|---|
| **D1** fork, not the migration checkpoint | a new whole-world fork on both backends; coverage table by feature class, physical actors included; gate: fork-then-step = step bit for bit per class; an uncovered class refuses → unknown → tier 3 | 4.2, 8, 16, 17 K9/K12 |
| **D2** counted budget | B_steps, B_cand per component and step, J_max per step; wall time diagnostic only; a watchdog aborts loudly and never changes frames | 4.2, 15 H18, 11 A16 (3) |
| **D3** end point; predictive involvement | the lookahead ends only when every member has cleared; K_max → unknown; rev 5's chained end point dropped, so tier 2 no longer leans on tier 1's P3; involvement (c) one free step at hi_1 ahead; `arbitration.late_involvement`, target 0 | 2.2, 4.2, 4.6, 5.3, 5.4, 5.8, 15 H20 |
| **D4** inconclusive only in the closure | dependency closure (shared bodies, leader chains, region overlap), per clone step; outside components play committed or tier-1 plans; an unplanned outside component that enters the closure → inconclusive | 4.2, 14 (9) |
| **D5** exogenous change, divergence, harness channel | invalidation before motion and re-arbitration; onset per pair on actual history; replayed frames compared with the reference every step, divergence an invariant failure (R27 throw, model); only harness-channel inputs are exogenous, engine schedules never; U8's table-4 rows untouched | 4.2, 5.8 P4, 6.2, 14 (10) |
| **D6** joint check | fixed order; final joint lookahead; re-search of the first failing component up to J_max; demotion and re-verification of the final set with fallbacks; unverified → unknown | 4.2, 15 H19 |
| **D7** MZ-6 gate | A16 (nine items) | 11, 16 |
| **D8** minors | handover at the start of k*; one-shot commands once; tier-3 metrics from robust envelopes only; `end_tick` ≥ `since`, null for tier-1 rows; reference frames regenerated after restore | 4.2, 5.5, 10 |
| — 288 | the "neither family finds a member" count reads 288 (287 without a witness plus the C-ON2 analysis scene) in 6.6, H1 and Q9; 12.3's 287 row stays, as it splits the analysis scene out | 6.6, 15, 18 |

### 19.8 Rev 5.1 (fdef3fb) → rev 5.2
Codex's review of rev 5.1: (a) MZ-4 corpus prototype GO; (b) world `fork()` GO; (c) MZ-6 NO-GO until the gate dependencies are untangled. Interpretations 9 and 10 accepted.

| item | resolution | where |
|---|---|---|
| 1. A16 versus U8 | A16 (i) 8 and the 4.2 exogeneity bullet: an engine-scheduled event does not invalidate a plan, and its onset keeps U8's table-4 rows (a scheduled or incident closure that begins stays exogenous); nothing reads it as model because of D5 | 4.2, 11 A16 |
| 2. closure over shared state | the closure is also closed under read/write dependencies on keyed shared state (occupancy, holds and lines, locks, gates, region and path owners), from robust one-step envelopes; checked by `rows_read` | 4.2, 11 A16 (i) 6 |
| 3. joint-check charging | re-searches spend the component's own B_steps / B_cand and one J_max; joint lookaheads spend a per-step B_joint; all counts, so deterministic; B_joint spent → unverified plans unknown → tier 3; endogenous invalidation of committed plans next to a new tier-3 component | 4.2 |
| 4. A16 split | (i) prototype prerequisites (no A15, no MZ-7 restore), MZ-6 starts after (i); (ii) integration acceptance after MZ-6 and MZ-7 | 11, 16 |
| 5. k* | the first step start after clearance | 4.2, 10 |
| 6. one-shot commands | consumed or pending recorded at the fork point; fired once across real run, lookahead, joint lookaheads and re-searches | 4.2, 11 A16 (i) 7 |

### 19.9 Rev 5.2 (0602d64) → rev 5.3
Evidence: the MZ-4 prototype (`g27-1b-mzi` `aba5eca`). In c-aq6, c-lv1, c-cd1, c-on2 and m3 a harness scene action caps b-feeder at 0 until step 40; the input is held, so b-feeder never clears and every search ran to K_max = 300, unknown → tier 3 (c-aq6 1152 of 1296 searches, c-lv1 294 of 324, c-cd1 306 of 678, c-on2 64 of 88, m3 98 of 108). In the round-8 C1 scenes the brake-plan candidate is rejected in all 10 (contact at steps 14–20), and brake/brake stops both cars without contact, but neither clears (unknown). Ruling: Codex's recommendation, adopted by the controller as a delegated ruling, logged for veto.

| item | resolution | where |
|---|---|---|
| 1. `held_rest`, conditional sound end point | conditions: harness zero-speed hold of every uncleared member at rest behind σ (chosen rest excluded); closure closed (joiners, queues, swept bodies, shared state); safe and unchanged in its complete state over one fork step (not a repeated pose); P3 over the whole closure via determinism and tick independence (assumption T); a hold lift is exogenous, D5 re-arbitrates before motion | 4.2, 5.3, 5.8, 10, 15 H21 |
| 2. scope | only with no pending event during the hold (engine schedules, signal transitions, spawns that could enter, timer expiries, state changes without motion); otherwise the clearance end point; certificate re-checked and reused each step, invalidated by any precondition change | 4.2 |
| 3. stand-off | chosen rest is stagnation: tier-3 B gets wait-for edges, a proven cycle at rest W_s = 10 steps records one `merge_standoff` per episode in `merge_standoffs`; the component stays unknown → tier 3; no new behaviour; Q12 pending in 14 with the evidence | 7, 14 |
| 4. A16 (i) | `held_rest` end-point proofs, the pending-event counterexample and the other must-not-apply cases, tick independence | 11 |

### 19.10 Rev 5.3 (3420537) → rev 5.4
Codex's review of rev 5.3: GO for the MZ-4 prototype round 2 only.

| finding | resolution | where |
|---|---|---|
| **Critical: `held_rest`** — K_max steps without change do not prove T; lane-route reachability is not enough; the extra step's safety unchecked | tick independence by construction: an explicit tick-dependency inventory (signal plans, absolute-tick timers, periodic demand, scheduled actions, age-keyed rules, tick-keyed RNG), inertness predicates, a lint test on tick reads; closedness adds crossing and lateral swept bodies, walkers and crossings, rerouting (lane-graph reachability ignoring routes); the extra step must have no contact, overlap or overrun; undecidable → not verified (unknown at K_max) | 4.2, 15 H21, 11 A16 (i) 5 |
| shared-state closure across steps | dependencies over the remaining horizon, writer logs per entry; the check covers writes at earlier steps | 4.2, 11 A16 (i) 6 |
| one-shot commands per fork | each independent fork starts from the real step's record and fires each pending command once within itself | 4.2, 11 A16 (i) 7 |
| joint check: irreversible downgrade, final re-verification, bound | search phase (≤ J_max re-searches) strictly before a downgrade phase; D monotone; every non-final round adds ≥ 1; ≤ J_max + C + 2 joint lookaheads; only the final combination's joint lookahead verifies; no re-search after a downgrade | 4.2, 11 A16 (i) 7 |
| §7 / A10: one episode across edge types | stagnation episode defined over any mix of predecessor, obstruction and potential-contact edges; B edges diagnostic until the per-scene A10 re-check passes | 7, 11 A16 (ii) 5, 14 |
| minor: handover by `end_kind` | `clear` hands over at k*; `held_rest` re-validates each step, no handover | 4.2, 10 |
| minor: restore after `held_rest` | A16 (ii) 4 | 11 |

### 19.11 Rev 5.4 (1a6338c) → rev 5.5
Codex's check of rev 5.4: MZ-4 round 2 GO; MZ-6 NO-GO until these are closed.

| item | resolution | where |
|---|---|---|
| 1. condition 2: unconnected lanes, lateral entry | geometric reach sets for every body and spawn point in the world (longitudinal, lane-change and filtering adjacency, crossing paths, reroutes, every emitted type); exclusion only when disjoint from the closure's geometry; physics takeover disqualifies | 4.2 |
| 2. cross-step closure: future reads | upper bounds R̄ and W̄ over the remaining horizon from robust envelopes widened by d_read (an inventoried read range with a lint); the writer log only supplements them; reach sets for the unbounded `held_rest` horizon | 4.2 |
| 3. one-shot commands in the probe | the probe forks at clone step k with that step's record; no new commands; no recursive certificate or lookahead; real-step re-validation forks from the real state | 4.2 |
| 4. probe charging, cost bound | probes to the component's B_steps (B_joint inside a joint lookahead); over budget → certificate unproven, never kept; cost model with N_probe and C_step using J_max + C + 2 | 4.2 |
| 5. A16 (i) contradiction | end points stated as exactly clearance or `held_rest` (4.2, 5.4, H18, module row); A16 (i) 5 lists positive cases P1–P6 and the measured corpus scenes | 4.2, 5.4, 11, 15, 16 |

### 19.12 Rev 5.5 (e8667e5) → rev 5.6
Codex's check of rev 5.5: MZ-6 GO once these wording fixes are made and the revised A16 (i) passes in full.

| item | resolution | where |
|---|---|---|
| 1. condition 2 would block P4 | longitudinal and geometric exclusion apply only to bodies outside the closure; a non-member queue inside the closure is covered by conditions 3–4 | 4.2 |
| 2. non-spatial keys | explicit per-class bounds for lock rows, holds and lines, owner records and reservations, episode records, gates and controllers, RNG streams, counters; a shared-key inventory with a lint; uninventoried state is a key of every component | 4.2 |
| 3. the probe and one-shot commands | the probe fires zero commands; 4.2 (2) and A16 (i) 7 list only candidate, joint and re-search forks as firing once | 4.2, 11 |
| 4. cost bound | C_step adds P_J probes per joint lookahead and H re-validation probes per step; B_joint sizing includes probes | 4.2 |
| 5. precedence | all members cleared → end kind `clear`; `held_rest` needs at least one uncleared member | 4.2 |

### 19.13 Rev 5.6 (91135dd) → rev 5.7
The MZ-4 prototype's round-2 findings (`g27-1b-mzi` `172c73f`: the "Round-2 findings" header of `research/corridor-merge-lookahead.mjs` and `docs/superpowers/research/2026-12-03-c-mz1-q12-evidence.md`), reviewed by Codex.

| finding | resolution | where |
|---|---|---|
| **F1** tier 3 picked B/B in `restore-committed` (robust braking treated as certain; the cap lifts past the merge point; 6 of 6 runs contact) | tier-3 envelopes and metrics model each command where it is applied and released (seam or merge point), plans compared on them; table 4.8 onset stays per pair (6.6) | 5.5 |
| **F3** a newcomer to a committed component (c-cd1's b2) ends the lookahead inconclusive | replay appends it as tail only if it can stop before σ, is consistent with FIFO, the closed prefixes and the locks, and joins the same replay verification with the closure recomputed; else the fork is unknown and the real run re-arbitrates before motion | 4.2, 15 H17 |
| **F4** `held_rest` in the capped scenes | condition 1 strict (a front past σ never qualifies); the capped scenes stay measure-only, expected not to apply there | 4.2, 11 A16 (i) 5 |
| **F2** exact restore re-attributes an unregistered overlap as an exogenous "restore" contact (24 of 90 steps in `restore-committed`) | an engine defect, fixed in the shared step path; MZ-7 prerequisite: 0 round-trip mismatches at every step of every corpus scene, `restore-committed` included | 16 MZ-7 |
| **Q12** | recommend deferring option 1 (brake plan rejected 10/10, a yielding plan verifies 10/10, real run tier 1 with no stand-off); trigger conditions kept; check the 7 K1 completions before closing; re-raise only on proven endogenous stagnation or a completion failure in 7C. Section 7's brake/brake two-cycle example corrected to the measurement | 7, 14 |

## References (used by name; no SUMO source read)
- Allen, Shin, Cooper (1978), post-encroachment time.
- Bellman (1957), dynamic programming.
- Dresner and Stone (2008), autonomous intersection management.
- Erdmann and Lozano-Pérez (1987), prioritized planning.
- Gabauer and Gabler (2008), ΔV and injury.
- Gottschalk, Lin and Manocha (1996), OBBTree / separating axes.
- Hayward (1972), time-to-collision.
- Holt (1972), wait-for graphs.
- Mayne, Rawlings, Rao and Scokaert (2000), recursive feasibility in MPC.
- Mayne, Seron and Raković (2005), tube-based robust MPC.
- Nagel and Schreckenberg (1992), parallel update.
- Shalev-Shwartz, Shammah and Shashua (2017), responsibility-sensitive safety.
- Sharon et al. (2015), conflict-based search.
