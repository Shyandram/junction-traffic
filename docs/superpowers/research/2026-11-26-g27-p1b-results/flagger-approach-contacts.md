# G27 Phase 1b Task 3 flagger approach contacts

2026-11-28, replayed at `8962739` with Node 22.23.2. The six T1 sets contain 40 seed-runs in each arm. The fixture gate passes in `pre-g27` (1 flagger vs 4 none) and fails in `off` (12 vs 11). The new obstruction and same-direction totals pass (3 vs 6 and 0 vs 4). The three K3-L1 seed-runs contribute 3 vs 2, leaving 9 vs 9 across the other 37 seed-runs. K3-L1 covers liveness only. Both severe approach contacts fall within K3-L1, so omitting those runs would also omit the two fastest contacts.

## Replay findings

| `off` approach contact | Flagger | None |
| --- | ---: | ---: |
| Same pair at the exact eight-second pass-through deadline | 6 | 3 |
| Pass-through mover contacts a different vehicle within 1.05–1.55 s | 2 | 1 |
| Neither signature in the prior 14 s | 4 | 7 |
| Touch / minor / severe | 3 / 7 / 2 | 5 / 6 / 0 |

The engine reports all 23 events as `head_on` based on the difference in heading. Both parties were attentive at impact in all 23 replays. Earlier attention remains unclassified.

**Pass-through deadline.** In [engine.js](../../../../studio/sandbox/engine.js#L766), a stopped wait cycle with no physical exit found by the short probe grants one member eight seconds to ignore its immediate blocker for both following and collision detection. When the deadline expires, the [contact detector](../../../../studio/sandbox/engine.js#L2894) evaluates the pair again. Flagger tuning seed 2 illustrates the sequence. The pair's boxes were separate when the exemption started at 225.00 s. They began overlapping at 227.15 s and remained overlapped, with 0.531 m penetration at 232.95 s. Contact was emitted at 233.00 s. The exemption caused detection to wait for the deadline in this case. The overlap was real in the model, and the other-vehicle contacts are separate from the exemption's expiry. The deadline signatures in the remaining runs establish timing and participant identity. Continuous overlap was checked for the tuning seed 2 example.

The exact-deadline flagger runs were tuning seeds 2 and 3, heldout seed 4 twice, stress1200 seed 5, and stress1500_600 seed 11. The exact-deadline none runs were tuningCalm seed 7, heldout seed 13, and heldoutCalm seed 8. Different-vehicle contacts followed the maneuver for flagger heldout seed 6 and stress1200 seed 2, and for none stress1200 seed 11. The same-pair rule predates Task 3. Task 3 changed the draws and lengths that produce the encounters. Measuring the contribution of each input change requires a separate experiment.

**Heavy-vehicle swing.** Under flagger in heldoutCalm seed 8, two pairs made contact at 480.30 s (6.85 m/s relative speed) and 527.70 s (7.63 m/s). Both pairs were beyond the work-zone envelope. Their centers were on their respective sides of the road, and a yawed 11.11 m vehicle's footprint reached across. At 480.30 s the queued truck was steering away from a different oncoming vehicle at the moment its body contacted the passing car. At 527.70 s the westbound truck braked at 6 m/s² in the last step while the eastbound truck was creeping behind its queue. The latter was a glancing contact with a normal closing speed of 0.086 m/s and 450 J dissipated. The existing `severity` label uses relative speed. A static check with the engine’s separating-axis test gave 4.0 cm and 2.1 cm overlap at the captured poses, rounded to 0.01 m and 0.01 rad. Aligning only the eastbound truck’s yaw with the lane removed the overlap in both snapshots. This isolates the footprint effect at those poses. The existing rear-axle arm replayed seed 8 with zero flagger approach contacts. The rear-axle arm changes trajectories. Attributing the result to a specific controller change and measuring the other T1 runs remain open.

## Decision

Keep the existing summed gate and Task 3 open. The preferred behavior trial is to require a geometry-checked escape from opposing wait cycles on a flagger approach. Evaluate the proposed motion against the entire conflicting corridor, including third vehicles and the end of the planned clearance, before allowing it. Restrict the trial to the new behavior arm and to the relevant segment approach. Re-run all six T1 sets and check liveness as well as contacts because removing the timed escape can strand traffic. Record whether the severe seed-8 events survive and evaluate an approach swept-body constraint or the G26 arm separately if they do.

If the controller correction belongs in a separate work item, keep the gate red while the contact and liveness work is pursued there. Adopting the existing rear-axle arm for the flagger harness is a wider validation and baseline decision. It requires checking both arms across all six T1 sets in addition to the isolated seed above. A deadline-only adjustment can shift or hide a contact and would leave the different-vehicle and swept-body cases unaddressed without further evidence. This diagnosis adds only this research note.

## Reproduce

Run from the Phase 1b worktree. The targeted sum test intentionally exits 1. The three module tests passed 14/14.

```sh
node --test --test-name-pattern='summed|contacts.*none' studio/sandbox/directors.test.mjs
node --test studio/sandbox/g27-legacy-goldens.test.mjs studio/sandbox/g27-stop-line.test.mjs studio/sandbox/g27-streams.test.mjs
```

The read-only replay below matched the approach fixture in all six sets across 40 seed-runs per arm. Optionally append a set, seed, arm and kinematics to the first line to isolate an event. For the rear-axle comparison use `node --input-type=module - heldoutCalm 8 flagger rear-axle <<'JS'` on that line. Each output row records matching events in the prior 14 seconds. `samePairDelays.includes(8)` is the deadline signature. A `differentPairDelays` value at most 1.55 s identifies the quick different-vehicle contacts above.

```sh
node --input-type=module - <<'JS'
import { DT, SandboxWorld } from './studio/sandbox/engine.js';
import { SCENARIOS, settingsFor } from './studio/sandbox/scenarios.js';
import { T1_SETS, contactClass, t1Zone } from './studio/sandbox/regress/director-t1.mjs';

const [onlySet, onlySeed, onlyArm, kinematics] = process.argv.slice(2);
const scene = SCENARIOS.find(item => item.id === 'obstacle');
const seconds = value => +value.toFixed(2);
for (const [set, [seeds, extra, duration]] of Object.entries(T1_SETS)) {
  if (onlySet && set !== onlySet) continue;
  for (const seed of seeds) {
    if (onlySeed && seed !== +onlySeed) continue;
    for (const arm of ['flagger', 'none']) {
      if (onlyArm && arm !== onlyArm) continue;
      const settings = { eastRate: 900, westRate: 900, fidelity: 'detailed', maxFrames: 0,
        ...extra, seed, trafficControl: arm, behaviourLegacy: 'off' };
      if (kinematics) settings.kinematics = kinematics;
      const world = new SandboxWorld(scene, settingsFor(scene, settings));
      const zone = t1Zone(world, seed, arm);
      let recentlyResolved = [];
      for (let tick = 0; tick < duration / DT; tick++) {
        const { events } = world.step({ observe: false });
        recentlyResolved = recentlyResolved.filter(row => seconds(world.time - row.at) <= 14);
        for (const event of events) {
          if (event.type === 'deadlock_resolved') {
            recentlyResolved.push({ at: world.time, mover: event.agent_id, blocker: event.through_agent_id });
          }
          if (event.type !== 'contact' || contactClass(world, zone, event) !== 'approach') continue;
          const ids = event.agent_ids;
          const delay = row => seconds(world.time - row.at);
          console.log(JSON.stringify({ set, seed, arm, t: seconds(world.time), ids, kind: event.kind,
            severity: event.severity, relativeSpeed: event.relative_speed_mps,
            distracted: ids.some(id => world.agents.get(id)?.distractedUntil > world.time),
            samePairDelays: recentlyResolved.filter(row => ids.includes(row.mover) && ids.includes(row.blocker)).map(delay),
            differentPairDelays: recentlyResolved.filter(row => ids.includes(row.mover) && !ids.includes(row.blocker)).map(delay) }));
        }
      }
    }
  }
}
JS
```

## Developer prototype comparison

Two temporary trials used the same seed definitions, contact detector, and T1 liveness and safety measurements. The first required a clear forward creep corridor for new-arm opposing waits on a flagger approach. It kept collision detection active. In the 40 flagger replays, obstruction, same-direction and approach totals were 3, 0 and 3, respectively. The earlier `none` totals are 6, 4 and 11. The approach-contact count fell, but six previously live runs became non-live. One previously non-live run recovered. The original liveness limit is 165 s.

| Set | Baseline flagger approach | Checked forward approach | Baseline non-live seeds | Checked forward non-live seeds |
| --- | ---: | ---: | --- | --- |
| tuning | 2 | 0 | — | 3 |
| tuningCalm | 0 | 0 | — | — |
| heldout | 3 | 0 | 8 | 4, 6, 8 |
| heldoutCalm | 3 | 2 | 8 | 8 |
| stress1200 | 3 | 1 | 3 | 2, 5 |
| stress1500_600 | 1 | 0 | — | 11 |
| **Total** | **12** | **3** | **3 runs** | **8 runs** |

All 40 runs passed the per-run safety and phase-invariant checks. The aggregate approach arithmetic is 3 vs 11 for the trial. The liveness regression rejects the forward-only trial. The new fixture gate still reads the census baseline and remains red at 12 vs 11.

The second trial used a lateral move in addition to the checked forward creep. It considered a stationary out-of-lane member of a mutual opposing wait after 10 s and reused the existing point-mass shuffle toward its own lane. It checked the candidate’s next yawed pose against adjacent bodies before issuing the maneuver. For nearby moving vehicles, this prototype projected their previous ground velocity by one tick.

| Set and seed | Baseline approach | Lateral trial approach | Lateral trial liveness |
| --- | ---: | ---: | --- |
| heldout 4 | 2 | 0 | Pass |
| heldout 6 | 1 | 0 | Pass |
| tuning 3 | 1 | 0 | Pass |
| stress1200 2 | 1 | 0 | Pass |
| stress1200 5 | 1 | 1 | Fail, 259.60 s B entry gap and 2 dead go phases |
| stress1500_600 11 | 1 | 0 | Pass |
| heldoutCalm 8 | 2 | 1 | Fail, 167.05 s B demand wait and 173.00 s B entry gap |

Each measured lateral run passed the per-run safety and phase-invariant checks. The lateral trial recovered liveness in five of the six forward-only regressions. Stress1200 seed 2 gained one obstruction contact and one distracted violation. In stress1200 seed 5 the original pair came into contact at 468.05 s after the lateral trial first selected it at 461 s. The trial approved the shuffle at the contact tick while the opposing truck accelerated and continued steering (pre-integration lateral speed 0.48 m/s). The prediction held that truck’s yaw fixed when extrapolating its position, so the two next poses actually integrated were outside the pairwise clearance check. The lateral trial remains a developer option for further study. The joint safety and liveness criteria remain open.

For a safety claim, the checked plan must account for both parties’ actual same-tick yaw and any third vehicle or pedestrian moving into the corridor. It must also protect the transition back to normal acceleration or steering when the candidate maneuver is refused or ends. The fixed relative-speed forecast in this trial does not establish those conditions. The rear-axle controller needs its own feasible retreat because the point-mass shuffle cannot be carried over as a geometric assumption. Both the full six-set lateral totals and Task 3’s remaining safety gates still need verification.

The local launcher stages the recorded census snapshot and either trial in a private temporary directory. Use it from the g27-p1b worktree. The prototype lasts only for the replay. Heldout 4 produced byte-identical T1 result rows under the original lateral probe and a repeat through the launcher. Tuning seed 2 produced byte-identical result rows with lateral mode and baseline in the no-flagger off arm and the legacy flagger arm. Three controlled placement tests passed, including a blocked escape with a third vehicle, and the legacy golden, stream and stop-line regression tests passed 14/14.

```sh
bash .verification/g27-p1b/flagger-approach-prototype/run.sh baseline heldout flagger off 4
bash .verification/g27-p1b/flagger-approach-prototype/run.sh forward heldout flagger off 4
bash .verification/g27-p1b/flagger-approach-prototype/run.sh lateral heldout flagger off 4
```

### Moving-body envelope trial

The private `envelope` mode computes the next position and yaw after all normal steering and acceleration decisions. For each potentially intersecting pair it compares the union of current and next oriented footprints using axis-aligned bounds plus a conservative corner-rotation allowance. It declines a nearby moving body whose pose it cannot predict, such as a sliding wreck or a pedestrian. Two geometry controls fail under a fixed-yaw forecast and pass under the envelope. With tracing enabled, 4,276 anticipated poses across the selected runs matched the engine’s actual pre-contact integration.

| Set and seed | Earlier lateral approach | Envelope approach | Envelope liveness |
| --- | ---: | ---: | --- |
| heldout 4 | 0 | 1 | Pass |
| heldout 6 | 0 | 0 | Pass |
| tuning 3 | 0 | 0 | Pass |
| stress1200 2 | 0 | 1 | Pass |
| stress1200 5 | 1 | 1 | Pass, 81.40 s B entry gap and 0 dead go phases |
| stress1500_600 11 | 0 | 0 | Pass |
| heldoutCalm 8 | 1 | 1 | Fail, 167.05 s B demand wait and 173.00 s B entry gap |

The envelope preserves all five earlier liveness recoveries and also restores stress1200 seed 5. It rejects the approach move by east-51 at 468.05 s that the earlier prototype allowed. One approach contact remains in that run. The envelope never activates in heldoutCalm seed 8, where the residual follows a different mechanism. All seven selected runs pass the original per-run safety and phase-invariant checks. Stress1200 seed 2 loses the obstruction contact introduced by the earlier lateral trial. The original fixture gates still apply when evaluating the full sets.

```sh
node --test .verification/g27-p1b/flagger-approach-prototype/envelope.test.mjs
JUNCTION_APPROACH_ENVELOPE_TRACE=1 bash .verification/g27-p1b/flagger-approach-prototype/run.sh envelope stress1200 flagger off 5
```

The full 40-run envelope comparison matched all repeated seed rows. It reduced the flagger approach total from 12 to 6 while passing every per-run safety and phase-invariant check. Obstruction and same-direction counts stayed at 3 and 0. The measured totals are therefore below the unchanged `none` totals in each class (3 ≤ 6, 0 ≤ 4, and 6 ≤ 11).

| Set | Envelope obstruction | Envelope same-direction | Envelope approach | Envelope non-live |
| --- | ---: | ---: | ---: | --- |
| tuning | 1 | 0 | 0 | — |
| tuningCalm | 0 | 0 | 0 | — |
| heldout | 1 | 0 | 1 | 8 |
| heldoutCalm | 0 | 0 | 2 | 8 |
| stress1200 | 1 | 0 | 3 | — |
| stress1500_600 | 0 | 0 | 0 | — |
| **Total** | **3** | **0** | **6** | **2 runs** |

Both non-live runs belong to the existing K3-L1 list. The other known failure, stress1200 seed 3, now passes liveness, so adopting the candidate would require a corresponding review of the exact K3-L1 list. Tuning seed 2 matched the baseline result byte-for-byte in the legacy flagger and new no-flagger scope tests, with zero prototype moves. The working tree’s engine, tests, fixtures, and public behavior flag are at the census snapshot. Its approach gate still reports 12 vs 11.

These results support an implementation review of the checked movement. Before a change can ship, the tested movement needs a sign-off on braking and distraction behavior, coverage of the turn and abort handoffs, a decision for rear-axle mode, and the unchanged Task 3 regression suite. The two residual liveness runs still need their own diagnosis or an existing applicable ruling.

### Private constructor integration

The separate `seam` launcher mode enables the prototype through a constructor-only `approachEscape: { verify: true }` option. The engine records opposing wait requests after its ordinary deadlock scan, decides all vehicle and pedestrian controls, checks escape geometry before integration, and then asserts the predicted positions and yaw against the integrated values. This places the experimental command at the same point as the replay hook without monkey-patching engine methods. The option is inactive by default and under legacy or rear-axle kinematics. The contact detector and its impulses still use the integrated bodies. The patch adds 183 lines and removes 13 across the engine, director query and dedicated helper. Its test and harness changes add 52 and remove 4.

The independent constructor-path rerun matched all 40 recorded envelope result rows exactly, with every pose assertion enabled. It retained 3 obstruction, 0 same-direction and 6 approach contacts, zero new liveness failures, and the same two existing non-live runs. Four controlled placement tests passed, including an explicit default-off check. The normal-path legacy, stream and stop-line checks passed 14/14.

The original summed tests passed on candidate fixture counts generated into a private copy. The existing `t1Check` assertions rejected stress1200 seed 3 with its old liveness exception because the seed now meets the unchanged threshold. The same check passed when that seed ran without the exception. Heldout seed 8 still passed through the liveness-only exception, with its safety checks applied. Any later adoption would keep the thresholds and restore a meaningful exact list by reviewing removal of stress1200 seed 3 and regenerating the candidate’s per-set pins. The repository’s current test, pin and exception files stay at the census snapshot.

```sh
bash .verification/g27-p1b/flagger-approach-prototype/run.sh seam stress1200 flagger off 5
```

### The two remaining liveness failures

Both seed-8 runs keep the work segment empty at the failed B release decisions. The immediate reason is insufficient exit room from an A-bound body standing out of lane on the approach. The moving-body prototype made zero escape requests in either run, consistent with its scope on opposing wait pairs.

| Case | First rejected B release | B exit room | First blocking vehicle | Outcome |
| --- | ---: | ---: | --- | --- |
| heldout 8 | 164.65 s | 2.876 m | east-27 | Repeated A-only release, no later B entry by 600 s |
| heldoutCalm 8 | 165.95 s | 1.814 m | east-27 | Rejected again at 216.45 s with east-21 limiting room to 2.306 m. B releases at 268.85 s |

**Heldout.** East-24 and east-26 rear-end outside the segment at 156.05 s. East-27 starts borrowing around the new east-26 wreck on the next tick. At 165 s east-27 waits longitudinally for east-14, while east-14’s swerve around the parked truck is refused by east-27 in the lateral window. East-14 is about 0.482 m past its stop position and short of the work segment’s entry. East-27 is about 1.802 m short of the stop line and keeps B’s run-out below the existing one-car-plus-gap requirement. The cycle survives maneuver expiry and nine unproductive A releases.

At 222 s both drivers are stationary with 0.484 m actual bumper gap. The original `passOption` refuses east-14’s pass. Omitting east-27 from that one diagnostic evaluation reopens the same swerve around the parked truck. Omitting the unrelated east-22 instead leaves the refusal. The live simulation follows the original decision. This is the same-side lateral and longitudinal cycle D77 E-b would detect. A D77 Y1 or Y2 recovery needs geometric clearance over the movement, including the third bodies behind and beside the two riders.

**HeldoutCalm.** A rear-end at 153.85 s initiates the same first wreck pass. East-27 clears after the next A release. East-29 then follows the upstream wreck route. By its start at 165.95 s, east-27’s tail has already passed its own obstruction end at 150.106 m and is at 161.807 m. East-15 starts a separate pass around the illegal truck at 170.85 s. The two passes have different obstruction ends, 148.543 m for east-29’s start and 173.956 m for east-15’s. The pair rear-ends at 175.20 s. D76’s same-cluster precedence would not prohibit this sequence.

East-21 borrows around east-15’s wreck on the next pass attempt at 175.45 s. Its combined obstacle cluster reaches the parked truck. In its blocked homeward move at 184 s, east-22 occupies the target side with longitudinal extents overlapping by 0.407 m in the lateral check. East-22 waits for the parked truck, so that pair does not form the D77 E-b cycle. D77-3′ is relevant to investigating the non-cyclic same-obstruction case. The measured occupied window leaves no demonstrated Y1 path, and safe reversal remains unverified. East-21 ultimately clears when A is released again. B’s 167.05 s demand wait and 173.00 s entry gap exceed the existing 165 s limit despite zero dead go phases.

D78 F3 can prioritize a live side with a narrow exit. At these decisions the native one-car-plus-gap check rejects B outright. The D78 question 8 run-out recovery is the applicable design decision for moving or returning an out-of-lane hold. D82’s commitment revocation and D83’s pedestrian wait chain are outside the observed causes. This trace leaves the movement rules and gate thresholds at the measured baseline.

The private launcher checks the exact native phase choices and performs the diagnostic neighbor removal with the original pass decision still used for motion.

```sh
bash .verification/g27-p1b/flagger-approach-prototype/run.sh residual heldout
bash .verification/g27-p1b/flagger-approach-prototype/run.sh residual heldoutCalm
```

### Private D77 Y1 trial

The Y1 trial uses the existing swerve target and acceleration only during a stable same-side wait cycle with a single directly queued, stationary follower and a live go on that approach. The candidate and follower remain upstream of the entry line. Four controls passed, including clearance, an initially clear third body moving into the sweep, an actual follower overlap, and a held direction. The archived independent heldout replay was byte-identical, and the 14 normal-path checks passed.

In heldout seed 8, eight accepted steps at 179.60–179.95 s clear the original east-14/east-27 cycle. Dead go phases fall from 9 to 0 and A/B completions improve from 7/6 to 13/9. The T1 contact categories are all zero. A separate full-event audit counted six ordinary contact events, including four minor events and two touches. One distracted violation appears later in the shifted replay. The original hard safety checks pass. Calm seed 8 is identical to the comparator.

Heldout seed 8 still fails the liveness gate. B closes for run-out at 255.50 s. West-19 waits behind west-18, west-17 and west-16, whose leader check holds for east-60. East-60 is stationary out of lane about 30.802 m before its own stop and held by flagger control. At 600 s west-19 still extends 1.773 m inside the work segment, so the ordinary occupancy gate retains the closing phase. The Y2 probe found inadequate clearance over the starting sweep and performed no reverse. The local artifact `.verification/g27-p1b/flagger-approach-prototype/d77-y1-results/` contains the executable patch, controls, replay metrics and closing trace.

An independent clearance audit traces east-60 back to its approved wreck borrow at 206.50 s. Its nominal return pose already overlaps three queued vehicles. At closing there is no certified retreat and return available before another vehicle occupies its path. A private causal intervention kept native queue and stop commands through the remainder of the specific A release. Heldout seed 8 then passed with 29/25 completions, 77.40/129.60 s entry gaps, and zero T1-classified contacts. The raw event stream counted four minor contacts, including one new late rear-end outside the T1 classes. The calm control exactly reproduced its events and metrics. A one-tick veto only delayed launch by 0.10 s and introduced a new rear-end touch. A strict static proof of an unavoidable blocked return passed controlled tests and never triggered in six full replays. Current occupancy of the moving queue cannot prove a later return remains unavailable. The longer phase replay establishes the causal effect of deferring this one borrow. It requires a general admission criterion before production. Replays and every contact record are archived under `.verification/g27-p1b/flagger-approach-prototype/east60-clearance/`.

A separate private admission rule requires a currently clear return pocket before the native stop for a new optional borrow around an upstream wreck. The rule leaves the queue and retries intact while a pocket is unavailable. Six controls passed, and both heldout and heldoutCalm seed 8 reached their existing liveness thresholds. The full 40-pair matrix rejected the rule. T1 obstruction contacts rose from 3 to 10 against the unchanged no-flagger limit of 6. HeldoutCalm seed 10 acquired a 189.50 s entry gap and a dead go, and stress1200 seed 11 acquired a dead go. Raw contacts fell from 427 to 377 across the matrix, and severe contacts from 28 to 12. These totals leave the specific hard gates unsatisfied. The newly severe obstruction in tuning seed 5 followed an unrelated earlier denial, establishing a downstream interaction. Exact reruns reproduced the heldout recovery and calm regression. Queue position and return-window length differ between the recovery and regression cases, without a validated decision criterion. [Full local matrix](../../../../.verification/g27-p1b/flagger-approach-prototype/return-pocket-admission/README.md)

### Checked D77 Y1 follow-up

A fresh private seam snapshot implemented the proposed two-vehicle lateral wait edge and Y1 hold only for an existing swerve refused by a directly queued stationary same-route follower. It preserved the leader’s normal longitudinal command, the original target, the flagger phase, and the pre-entry bound. Both bodies’ actual next poses were checked against the full same-tick envelope before committing commands. The clear-move control and the moving-body, existing-overlap, and held-direction refusal controls passed. The independent heldout replay matched byte for byte.

Heldout seed 8 cleared the original east-14/east-27 cycle with eight checked ticks from 179.60 to 179.95 s. Completed trips rose from 7/6 to 13/9 by direction and dead go phases fell from nine to zero. All contact classes stayed at zero. The shifted run recorded one distracted violation at 292.25 s and passed the existing hard safety checks. Liveness still failed because B’s subsequent closing could not clear. At 285 s the native wait chain ran from west-19 through west-18, west-17, and west-16 to the held out-of-lane east-60 and its flagger stop. At 600 s west-19’s rear was still 1.773 m inside the segment. Calm seed 8 reproduced the comparator, with one approach contact and no D77 activation.

A read-only Y2 check on the original pair found 2.429 m of rear space to east-58 and about 0.493 m starting corner clearance from east-14. The latter is below the proposed 0.5 m swept clearance floor, so a reverse maneuver was not attempted. The Y1 result isolates and clears the original wait cycle, with the later run-out and occupancy mechanism still open. No gate threshold, exception, or default setting changed. The patch, controls, measurements and native closing chain are archived in the local `.verification/g27-p1b/flagger-approach-prototype/d77-y1-results/` artifact.

## 交接時原通行方向的清空對照

在原清空判定已通過、下一方向出口受前一方向實際借道車占用時，隔離候選最多增加一次常規放行。達到原最低綠、實際放了一趟、確認相關車已回道或離開後，才允許進入正常關閉流程。原停車、車隊承諾及交接清空照舊。濕地 heldout 8 的兩向最長入場空檔 73.75／161.30 s，通過原門檻。乾地 heldoutCalm 8 仍有 B 向 180.35 s 空檔，因碰撞後原承諾車隊未排空，真正可交接時已由另一車占用出口。原本通過的 heldout 4 降至 11／18 趟，兩向空檔達 304.50／354.15 s，因此淘汰此通用規則。抽樣舊規則精確一致。這些實驗保留原安全與活性門檻。 [逐步重跑](../../../../.verification/g27-p1b/flagger-approach-prototype/handoff-owner-drain/README.md)

## 乾地交接碰撞前的借道收斂

原 heldoutCalm 8 於 175.20 s 的重度接觸發生在兩輛機車的不同借道軌跡匯合。後車在 174.80 s 仍加速，延遲觀測的前車側偏 0.395 m，實際已為 1.072 m；直到 174.95 s 原規則才全力煞車，剩餘車身間距約 1.3 m。私有候選以既有跟車計算，只有同一受控方向中兩個可觀測借道軌跡匯合並進入煞停範圍才降低後車原加速度。首次介入於 173.70 s，原偵測步兩外框分離 4.408 m，承諾車隊依原規則排空。乾地兩向入場空檔 78.75／135.70 s，原活性閘門通過，仍有新的一次進入段輕觸。另一 heldout 8 的舊堵塞完全相同。五個選定控制保留實際接觸，兩個舊模式亦完全重現。候選仍需較廣安全與活性驗證。 [逐步重跑](../../../../.verification/g27-p1b/flagger-approach-prototype/calm-cross-borrow-contact/README.md)

將借道制動與前一方向的清空對照合跑，兩個原 seed 8 殘留與舊的 heldout 4 反例均通過原活性，三組 T1 接觸均為零。原 40 組樣本全過硬安全，彙總分類為障礙 3／上限 6、同向 0／4、進入 3／11、對向 0。活性僅 39／40。原本活的 tuningCalm 2 在 154.05 s 的額外 B 放行後，A 最長入場間隔 182.10 s，原上限 165 s。該趟無借道制動或提早結束，原 A 入場空檔為 90.95 s。負例借道車的當步等待鏈通向靜止路錐。其餘五次有等待依賴的額外放行也各有靜止鏈尾，所在重播仍通過；該觀測本身無法區分。門檻照舊，聯合候選仍未驗收。

新增前車列靜止條件只管可選的再次放行。借道車的同向前方等待鏈若沿原速度靜止界限到實體阻礙，保留原方向選擇。原 40 組硬安全及活性皆通過，接觸分類障礙 3／6、同向 0／4、進入 3／11。唯一改變的 tuningCalm 2 恢復兩方向空檔 90.95／76.20 s。 40 組獨立重跑逐位元組一致，40 組舊模式逐事件一致且私有規則均無觸發。再把 S-53 合入隔離引擎，兩個精確場景的狀態、事件與協定雜湊完整一致；四個選定旗手場景全結果亦一致，S-53 零觸發。 [原 40 組](../../../../.verification/g27-p1b/flagger-approach-prototype/stationary-owner-queue/README.md) · [聯合引擎驗證](../../../../.verification/g27-p1b/combined-stationary-s53/README.md)

正式接合前演練把旗手與 S-53 同時開啟，重跑全部 40 個原旗手、40 個無旗手對照。旗手數值、活性與事件都與獨立候選相同；無旗手精確固定值照舊；兩臂 S-53 零觸發。原 `t1Set` 和 `t1Check` 逐條照舊檢查：五個集合的凍結資料與試驗結果不符。僅在另一個隔離副本更新四個 off 進入接觸固定值及移除三個已失效的活性例外後，六集合與彙總皆過，未動門檻、原始舊模式、及無旗手基準。兩選項都關的原測試延續既有結果；兩選項開的 R1/R2 通過，警察 K3-S1/S2 保留獨立待解。 [接合演練](../../../../.verification/g27-p1b/adoption-readiness/README.md)
