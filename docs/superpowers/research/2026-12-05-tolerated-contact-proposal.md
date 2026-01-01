# Tolerated-Contact Proposal: Relaxing Zero-Contact Conservatism

**Date:** 2026-12-05  
**Status:** Proposal (for user decision)  
**Context:** User decision (2026-12-05) removes zero model contacts as a hard gate and allows selected, physically benign contact conditions to be treated as non-collisions so traffic flow avoids artificial deadlocks, needless stops, and overly slow merges.

---

## 1. Where Zero-Contact Machinery Costs Realism Today

The current engine enforces strict zero planar overlap (`1e-8` m tolerance) across every pair in scope. Six concrete mechanisms translate that constraint into stalls, deadlocks, or heavy workaround complexity:

1. **Binary rollback and lane closure (`#applyContacts`, C-CD1, 5b′)**  
   `footprintsOverlap` (`research/planar-footprints.mjs`) treats any positive separating-axis overlap between two rectangular footprints (with overlapping z-spans) as a full contact. `#applyContacts` (`research/corridor-world.mjs`) bisects the follower back to its last clear pose, forces `speed = 0`, emits `vehicle_contact`, and opens a `closed` road incident (`#openContactIncident`, C-58) that blocks the occupied lane ranges until cleared. A centimetre-level low-speed graze freezes the queue.

2. **Safe lines ($\sigma_i$) and corner car-following (`5a`, `#16`, C-AQ7, `1b-AP`)**  
   Because vehicles take the yaw of the polyline span holding their centre, a turning car protrudes up to $L/2 = 2.315\text{ m}$ past a 90° corner (`2026-12-02-g27-1b-merge-zone-arbitration-design.md` §4.3, §4.6). To prevent any corner overlap:
   - $\sigma_i$ pushes merge hold lines up to $2.315\text{ m}$ (or $0.89\text{ m}$ on `af3`/`ramp2`) upstream of the seam.
   - `5a` (`cornerClearance`) and `#16` (`census-task-7.md`) treat any binding corner clearance as a stationary wall with zero leader-travel credit, slowing followers (e.g. `c-s2` behind `a-s` and `trip-12` on A05 hairpin).
   - `1b-AP` option B + C1 (`bareJunctionPlan`) refuses to release creeping contenders whose swept paths touch: across 100 two-body and 392 three-body creeping restores, zero safe releases were found (`census-task-7.md`), yielding `merge_standoff` instead of natural creeping negotiation.
   - On split-rejoin geometry (`metro:exit`), Spec 4.6 initially produced $\sigma_i = -\infty$, causing every tier-2 search to end `inconclusive` and stalling the `detour` load scene for ~190 steps at up to $115\text{ s/step}$ (`2026-12-03-c-mz1-mz6-integration-plan.md` §10.1–10.2).

3. **Capability braking holds (`Y_B`, `B`, `held_rest`)**  
   When $\sigma_i$ is unreachable ($\kappa = 1$) or no tier-1/2 plan verifies, vehicles fall back to `0` m/s capability braking caps (`Y_B` or tier-3 `B`). Because `held_rest` only certifies externally capped vehicles held strictly behind $\sigma_i$ with inert tick dependencies (`held_rest verified = 0` in audited full-tier runs; integration plan §9), internally braked stand-offs (`c-aq6`, `c-lv1`) remain in repeated tier-3 `B` holds and emit `merge_standoff` after $W_s = 10$ steps.

4. **K1 stagnation and `LEAD` search overhead (`2026-12-03-c-mz1-q12-evidence.md`)**  
   Under family `A`, 6 of 7 required K1 platoon scenes (`bf=29.6/5 b2=17.6/10 cf=17`) fail completion in every order because zero-contact lookahead rejects every candidate (either a `b2`/`c-ramp` stand-off from step 34 or a step-19 `b2->b-feeder` corner contact under `5a`/`5b′`). Only adding `LEAD(8, 15)` restores 7/7 completion, at the cost of up to 64 candidates and +569 lookahead steps per search (`c-cd1`). Similarly, adding even $\mu = 0.1\text{ m}$ margin in the oracle drops `found` ($1782 \to 1458$) and `complete` ($819 \to 748$; design spec §12.5).

5. **`gap_intrusion` diagnostics under B3 (`2026-12-03-c-mz1-mz6-integration-plan.md` §11.2)**  
   Mode-1 `gap_intrusion` (`plannedSpeed * dt > room + tolerance` without physical overrun) increased from 114 events / 25 plays to 124 / 26 on the core corpus after B3 component Jacobi wrote pre-motion sweeps with worst-case `lo_1` braking metadata (and appeared transiently in `1b-AM` exit acceleration). Using `gap_intrusion` to reject tier-2 candidates (open MZ-7 item) would discard physically clean merges.

6. **Censored followers and throughput loss**  
   Strict hold/clearance blocks depress throughput and censor followers before exit—for example, `freeway/exit-queued` seed 4 remains censored (`28.8 veh·s`, `ego_blocked`; `census-task-7.md`), and in `load-benchmark` without C-MZ1 arbitration only 470–471 of 896 vehicles complete versus 762 with arbitration enabled (integration plan §10).

---

## 2. Proposed Tolerated-Contact Conditions

All geometric terms reuse quantities already computed in `corridor-world.mjs`:
- **Overlap depth ($d_{\text{pen}}$):** minimum separating-axis penetration depth across the four body face normals (`refusePlanarFlowOverlaps`, `closingOrder`).
- **Normal closing speed ($v_{n,\text{rel}}$):** $(\mathbf{v}_f - \mathbf{v}_l) \cdot \hat{\mathbf{n}}$, where $\hat{\mathbf{n}}$ points from follower toward leader along the least-penetration axis (`closingOrder`).
- **Contact geometry:** classified from $|\hat{\mathbf{n}} \cdot \mathbf{u}_f|$ and $|\hat{\mathbf{n}} \cdot \mathbf{u}_l|$ (aligned longitudinal front/rear vs lateral flank vs oblique/corner).

| # | Name | Condition ($d_{\text{pen}}$, $v_{n,\text{rel}}$, geometry, speed regime) | Starting Values & Basis | Reporting & Handling | What It Unblocks | Key Risk |
|---|---|---|---|---|---|---|
| 1 | **`corner_graze`** (Polyline corner-swing graze) | Corner/oblique contact ($|\hat{\mathbf{n}} \cdot \mathbf{u}_f| < 0.7$ or yaw change at span vertex); trailing/waiting body slow or stopped ($v_f \le 1.5\text{ m/s}$); $d_{\text{pen}} \le 0.35\text{ m}$; $v_{n,\text{rel}} \le 0.5\text{ m/s}$ (includes negative/separating). | $0.35\text{ m}$, $0.5\text{ m/s}$, $1.5\text{ m/s}$ `[assumption]`: spans polyline corner protrusion artefact (up to $L/2 = 2.315\text{ m}$ chord error; observed overlaps $0.075\text{ m}$ in `restoreFlow` and a few cm in K1 `b2/b-feeder`). | Emit `tolerated_touch` (`kind: "corner_graze"`, `counts_as_collision: false`). No `vehicle_contact`, no road incident, no full stop; cap follower to $\max(0, v_l)$ if $v_{n,\text{rel}} > 0$. | K1 step-19 `b2/b-feeder` contact without requiring `LEAD`; `5a`/`#16` corner slowdowns; `C-OR2`/`C-AQ7` and Class A seam-swing contacts. | High-angle side impact briefly below $0.5\text{ m/s}$; mitigated by $v_f \le 1.5\text{ m/s}$ cap. |
| 2 | **`creep_kiss`** (Low-speed standstill/creep kiss) | Front-to-rear ($|\hat{\mathbf{n}} \cdot \mathbf{u}_f| \ge 0.7$, $\mathbf{u}_f \cdot \mathbf{u}_l > 0.7$); leader stopped or creeping ($v_l \le 1.0\text{ m/s}$), follower $v_f \le 1.5\text{ m/s}$; $d_{\text{pen}} \le 0.15\text{ m}$; $v_{n,\text{rel}} \le 1.0\text{ m/s}$. | $v_{n,\text{rel}} \le 1.0\text{ m/s}$: US FMVSS 581 / UN ECE R42 $2.5\text{ mph}$ ($1.12\text{ m/s}$) no-damage bumper impact limit. $d_{\text{pen}} \le 0.15\text{ m}$ `[assumption]`: elastic compression + 1-tick step ($1.5\text{ m/s} \times 0.1\text{ s}$). | Emit `tolerated_touch` (`kind: "creep_kiss"`, `counts_as_collision: false`). Clamp follower speed to $\le v_l$ for the tick without opening a C-58 road incident so queue discharge resumes. | Queue-discharge overshoots, rolling stops, and low-speed `restore-committed` tail contacts that currently freeze lanes indefinitely. | Follower leaning into stopped queue tick after tick; cap consecutive kiss ticks (see §4). |
| 3 | **`lateral_brush`** (Parallel flank graze) | Side-to-side ($|\hat{\mathbf{n}} \cdot \mathbf{u}_f| < 0.5$ and $|\hat{\mathbf{n}} \cdot \mathbf{u}_l| < 0.5$); moving or standstill (any tangential speed); $d_{\text{pen}} \le 0.20\text{ m}$; $v_{n,\text{rel}} \le 0.5\text{ m/s}$. | $0.20\text{ m}$, $0.5\text{ m/s}$ `[assumption]`: represents wing-mirror / lateral-buffer overlap of rigid rectangular boxes during parallel merging or filtering. | Emit `tolerated_touch` (`kind: "lateral_brush"`, `counts_as_collision: false`). No longitudinal speed rollback and no road incident. | Converging bare movements (`1b-AR`, `freeway/exit-queued`), curved merges, and lateral filtering squeezes without false gridlocks. | Unchecked lateral drift deepening into overlap; strict $0.20\text{ m}$ ceiling routes deeper overlaps to `vehicle_contact`. |
| 4 | **`standoff_crawl`** (Yielded stand-off release) | Oblique/corner pass past a stationary yielded partner ($v_l \le 0.1\text{ m/s}$), moving body creeping ($v_f \le 1.5\text{ m/s}$); $d_{\text{pen}} \le 0.40\text{ m}$; $v_{n,\text{rel}} \le 0.8\text{ m/s}$; non-head-on ($\mathbf{u}_f \cdot \mathbf{u}_l > -0.7$). | $0.40\text{ m}$, $0.8\text{ m/s}$, $v_f \le 1.5\text{ m/s}$ `[assumption]`: covers the $\le 0.4\text{ m}$ swept-corner intrusion when releasing one side of a `1b-AP` C1 / `C-LV1` stand-off. | Emit `tolerated_touch` (`kind: "standoff_crawl"`, `counts_as_collision: false`). Priority crawler proceeds at cap $\le 1.5\text{ m/s}$ while held partner remains at $0\text{ m/s}$ until cleared. | `1b-AP` C1 creeping deadlocks (100 two-body, 392 three-body restores), `C-LV1` mutual obstruction, and `c-aq6` 29.99 m nose-to-nose stand-offs. | Partner moving simultaneously; requires active hold (`0` cap) on the stationary body. |
| 5 | **`gap_encroachment`** (Moving-leader buffer trim) | Zero body overlap ($d_{\text{pen}} \le 0$); `gap_intrusion` (`plannedSpeed * dt > room`) behind a moving leader ($v_l > 1.0\text{ m/s}$) with `canStopBefore(contactRoom)` still true and $v_{n,\text{rel}} \le 1.5\text{ m/s}$. | $d_{\text{pen}} \le 0$, $v_l > 1.0\text{ m/s}$, $v_{n,\text{rel}} \le 1.5\text{ m/s}$ `[assumption]`: reflects transient headway compression in real car-following when a leader accelerates away. | Keep existing `gap_intrusion` diagnostic only (not a `tolerated_touch`, never a tier-2 lookahead rejection). | Prevents MZ-7 from rejecting valid tier-2 plans (124 events / 26 plays under B3, `c-aq6c`, `1b-AM`) over harmless standstill-gap encroachments. | Tighter margin if leader suddenly emergency-brakes; safe because physical `contactRoom` stopping still holds. |

---

## 3. What Still Counts as a Real Collision

Every condition outside §2 remains a full collision (`vehicle_contact`), triggers rollback/stop, opens a `road_incident` (`#openContactIncident`, C-58), and increments `collisionCounts`:

- **Any vehicle–pedestrian overlap** (`leader_kind: "pedestrian"`, `1b-AK`, `C-PI3`, `external_physics` pedestrian contacts): zero tolerance.
- **Excessive penetration or closing speed**: $d_{\text{pen}}$ or $v_{n,\text{rel}}$ above the applicable §2 ceiling—including all high-speed rear-end, head-on ($\mathbf{u}_f \cdot \mathbf{u}_l \le -0.7$), and T-bone impacts, where normal closing speed determines $\Delta V$ and injury severity (Gabauer & Gabler 2008, cited in design spec §5.5).
- **Fast front-to-body impact**: follower speed $v_f > 1.5\text{ m/s}$ with frontal normal alignment ($|\hat{\mathbf{n}} \cdot \mathbf{u}_f| \ge 0.5$).
- **Exogenous physics or deep restore overlaps**: `source: "external_physics"` contacts and `restoreFlow` overlaps exceeding `corner_graze` / `creep_kiss` bounds.
- **Persistent or deepening touches**: a `tolerated_touch` pair that remains overlapped beyond a short consecutive-tick limit or deepens past $d_{\text{max}}$ escalates to `vehicle_contact`.

---

## 4. Minimal Questions for the User

1. **Pedestrian zero-tolerance:** Confirm that **all** vehicle–pedestrian overlaps stay real collisions (zero tolerated-touch exemptions for walkers).
2. **Lookahead & oracle acceptance (A1/A5, MZ-7):** Should `tolerated_touch` count as acceptable in tier-2 lookahead verification (allowing K1 and `C-LV1` scenes to verify without `LEAD`), and should `gap_intrusion` against a moving leader (`gap_encroachment`) be excluded from tier-2 rejection?
3. **Escalation cap on persistence:** If the same pair triggers `tolerated_touch` (`creep_kiss` or `standoff_crawl`) for more than $N$ consecutive ticks (suggested starting value: $N = 5$ ticks $= 0.5\text{ s}$ `[assumption]`), should it escalate to a `vehicle_contact` incident?

---

## 5. Controller recommendations (2026-12-06, no Codex review; adopted unless the user vetoes)

1. Pedestrians: yes, zero tolerance. Every vehicle–pedestrian overlap stays a real collision.
2. Lookahead: a `tolerated_touch` counts as acceptable in tier-2 verification. `gap_encroachment` behind a moving leader is never grounds for rejection, which closes the MZ-7 "gap_intrusion policy" item.
3. Persistence: a pair in `creep_kiss` or `standoff_crawl` for more than N = 5 consecutive ticks (0.5 s), or one that deepens past its ceiling, escalates to `vehicle_contact`. [assumption]
4. The starting values in §2 are used as written and marked [assumption]. Under completion-first they are not tuned before implementation.
