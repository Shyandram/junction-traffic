# MZ-6 B3: core corpus re-baseline for component members (2026-12-05)

Controller ruling (2026-12-05, STOP 3 of Stage B; re-confirmed after the frame-level check; no Codex review, logged for veto): adopt B3's component Jacobi and make its rows the core reference. The reference is the core corpus round trip
(`node research/corridor-merge-lookahead.mjs --tier core --round-trip`), JS and native (runner 30, the ABI 3 addon built from 78f7aaa; `native/` unchanged at a2ad498).
The old reference is 2672098 (unchanged through B1, 78f7aaa); the new one is a2ad498 (B3). On runner 30 the new references are `runs/mzi-a6/D-core-{js,native}.txt`; the old ones are kept as `D-core-{js,native}-2672098.txt`.

## The change

B3 (plan section 11.2) gives the arbiter's component members a one-step pre-written sweep before motion, packs occupancy by (from, request order) and limits each member's reads to the rows below the step's visibility boundary (`visible_n`).
So a member no longer reads a row that a body processed before it wrote during the step, and a member following another member reads that member's pre-written sweep: its metadata is the lowest next speed lo_1 with braking at capability (spec 5.7 (4)), which is the sound worst case for the leader's step.

## Effect (identical on JS and native)

- 87 of 282 plays change (15 play-name prefixes): af3 3, af3-stoppable 3, c-aq6b 6, c-aq6c 1, c-aq7-regress 6, c-cd1 6, c-on2 1, cross 12, i3 2, many 6, r7-three 6, r8-i1 8, restore-committed 3, review-c1 18, throughput 6. The other 195 rows are byte-identical apart from wall times.
- Family summaries: review-c1 round trip 1788 → 1782; r8-i1 936 → 934; c-aq6c cloned 28/46/46 → 28/28/28, candidates 1/2/2 → 1/1/1, K_end 28/32/32 → 28/28/28, round trip 2171 → 2170; restore-committed cloned 316/536/536 → 318/536/536. Every family's plays, thrown, contacts, searches, verified, tier-3, unknown, divergences (0/0/0), late involvement and unreported overlaps are unchanged.
- The new rows are identical on JS and native, and the round trip has no mismatch.

### Classification, from the frames (JS frame dumps of the 87 plays at 78f7aaa and a2ad498, runner 30 `runs/mzi-b3diag`)

| class | plays | what changes |
|---|---|---|
| decision change | 1 | c-aq6c/exclusive/H10/off3/bf28.5@3, reversed: the step-0 tier-2 search's first candidate (b-feeder P, c-ramp P) now verifies (clear, k 28), where it used to be rejected and the second, (P, Y_B), committed (clear, k 32). c-ramp proceeds where it yielded, despawns at step 98 (was 99) and records 4 gap_intrusion events (steps 13–16, reason queue, planned 0.48–0.60 m against allowed 0.09–0.35 m). Largest change 3.0 m in position, 8.4 m/s in velocity. No contact, no overrun, no A14 divergence. |
| frame change with one extra gap_intrusion | 6 | cross/*/tight reversed (5 → 6 events each); restore-committed/* reversed (1 → 2: c-ramp at step 7, planned 0.68 m against allowed 0.42 m; positions and velocities unchanged) |
| frame-only | 80 | positions and velocities (largest 0.002–0.62 m), and in 7 contact fixtures only b-feeder's `wait_reason` on the contact frame. No event, decision, contact or completion change. |

- **Contact fixtures.** The reference has 20 plays that end in contact, all harness-forced tier-3 fixtures (c-cd1 12, c-on2 2, restore-committed 6). B3 changes the frames of 10 (c-cd1 6, c-on2 1, restore-committed 3). In each, the contact is at the same step between the same pair, with the same positions and velocities. c-cd1 and c-on2 differ only in b-feeder's `wait_reason` on the contact frame (none → queue), restore-committed only in the extra gap_intrusion above. No new contact.
- **Earlier despawns.** 8 plays finish one step earlier, c-ramp despawning one step sooner: review-c1/*/29.99 (3 modes, both orders: 6) and r8-i1/approach_following/b221@10 (both orders: 2). (The STOP 3 report said 7; it is 8.) With c-aq6c above, 9 plays despawn earlier; completion counts are unchanged in all 87.
- **gap_intrusion** is the kernel's mode-1 diagnostic for a step whose plan passes the room while the contact room still holds (`advanceNoTeleport`, corridor-longitudinal.mjs): nothing clamps it and it is not an overrun. The new events come from the lo_1 / capability-braking metadata of a member leader's pre-written sweep. Whether tier-2 verification should reject a candidate whose plan produces gap_intrusion is an MZ-7 checkpoint item (plan section 11.2, "gap_intrusion policy"); nothing changes now.

### gap_intrusion across the core corpus (JS; all 282 plays; runner 30 `runs/mzi-b3diag/gap-{78f7aaa,a2ad498}.json`)

Events / plays with at least one event, per family (families with none on either side omitted):

| family | before B3 (78f7aaa) | after B3 (a2ad498) | delta |
|---|---|---|---|
| c-aq6b | 2 / 2 | 2 / 2 | +0 |
| c-aq6c | 4 / 1 | 8 / 2 | +4 |
| cross | 33 / 6 | 36 / 6 | +3 |
| prefix-break | 54 / 6 | 54 / 6 | +0 |
| r8-i1 | 12 / 4 | 12 / 4 | +0 |
| restore-committed | 9 / 6 | 12 / 6 | +3 |
| **total** | **114 / 25** | **124 / 26** | **+10** |

The 7 plays whose count changes are exactly the decision change (0 → 4) and the 6 plays with one extra event. After B4: recorded in the plan (section 11.2, MZ-7 item) when B4 lands.

## Per-play table (87 changed plays)

Columns: play, order, end state, class, frame hash old → new, first differing step, largest position change (m), largest velocity change (m/s), notes.

| play | order | end | class | frames | first diff | max dp | max dv | notes |
|---|---|---|---|---|---|---|---|---|
| review-c1/exclusive/29.6 | listed | end | frame-only | e8d3640386248d9b → 0906e9a54295de5a | 0 | 0.085 | 0.121 |  |
| review-c1/exclusive/29.6 | reversed | end | frame-only | e8d3640386248d9b → 0906e9a54295de5a | 0 | 0.085 | 0.121 |  |
| review-c1/exclusive/29.2 | listed | end | frame-only | 220496f55769a9ff → 61928333fd69a868 | 0 | 0.012 | 0.121 |  |
| review-c1/exclusive/29.2 | reversed | end | frame-only | 220496f55769a9ff → 61928333fd69a868 | 0 | 0.012 | 0.121 |  |
| review-c1/exclusive/29.99 | listed | end | frame-only | 1a696ecff07cd4fc → bf8a7023562dce11 | 0 | 0.619 | 0.214 | despawn c-ramp 112→111 |
| review-c1/exclusive/29.99 | reversed | end | frame-only | 1a696ecff07cd4fc → bf8a7023562dce11 | 0 | 0.619 | 0.214 | despawn c-ramp 112→111 |
| af3/exclusive | listed | end | frame-only | 370107d5d22febee → 6d6541b36d59ddd3 | 15 | 0.002 | 0.013 |  |
| af3-stoppable/exclusive | listed | end | frame-only | 8b5cce48f392f720 → 16c089563caa5d27 | 15 | 0.041 | 0.409 |  |
| c-cd1/exclusive/19.9 | listed | contact | frame-only | 45139c08555b4b62 → ce5bb17c2ff31fdb | 14 | 0.000 | 0.000 | contact fixture: same step and pair; positions and velocities unchanged; only b-feeder's wait_reason on the contact frame (none → queue) |
| c-cd1/exclusive/19 | listed | contact | frame-only | dea5411f05fce344 → 161f4470576bad1a | 17 | 0.000 | 0.000 | contact fixture: same step and pair; positions and velocities unchanged; only b-feeder's wait_reason on the contact frame (none → queue) |
| review-c1/predictive_zipper/29.6 | listed | end | frame-only | e8d3640386248d9b → 0906e9a54295de5a | 0 | 0.085 | 0.121 |  |
| review-c1/predictive_zipper/29.6 | reversed | end | frame-only | e8d3640386248d9b → 0906e9a54295de5a | 0 | 0.085 | 0.121 |  |
| review-c1/predictive_zipper/29.2 | listed | end | frame-only | 220496f55769a9ff → 61928333fd69a868 | 0 | 0.012 | 0.121 |  |
| review-c1/predictive_zipper/29.2 | reversed | end | frame-only | 220496f55769a9ff → 61928333fd69a868 | 0 | 0.012 | 0.121 |  |
| review-c1/predictive_zipper/29.99 | listed | end | frame-only | 1a696ecff07cd4fc → bf8a7023562dce11 | 0 | 0.619 | 0.214 | despawn c-ramp 112→111 |
| review-c1/predictive_zipper/29.99 | reversed | end | frame-only | 1a696ecff07cd4fc → bf8a7023562dce11 | 0 | 0.619 | 0.214 | despawn c-ramp 112→111 |
| af3/predictive_zipper | listed | end | frame-only | 370107d5d22febee → 6d6541b36d59ddd3 | 15 | 0.002 | 0.013 |  |
| af3-stoppable/predictive_zipper | listed | end | frame-only | 8b5cce48f392f720 → 16c089563caa5d27 | 15 | 0.041 | 0.409 |  |
| c-cd1/predictive_zipper/19.9 | listed | contact | frame-only | 45139c08555b4b62 → ce5bb17c2ff31fdb | 14 | 0.000 | 0.000 | contact fixture: same step and pair; positions and velocities unchanged; only b-feeder's wait_reason on the contact frame (none → queue) |
| c-cd1/predictive_zipper/19 | listed | contact | frame-only | dea5411f05fce344 → 161f4470576bad1a | 17 | 0.000 | 0.000 | contact fixture: same step and pair; positions and velocities unchanged; only b-feeder's wait_reason on the contact frame (none → queue) |
| review-c1/approach_following/29.6 | listed | end | frame-only | e8d3640386248d9b → 0906e9a54295de5a | 0 | 0.085 | 0.121 |  |
| review-c1/approach_following/29.6 | reversed | end | frame-only | e8d3640386248d9b → 0906e9a54295de5a | 0 | 0.085 | 0.121 |  |
| review-c1/approach_following/29.2 | listed | end | frame-only | 220496f55769a9ff → 61928333fd69a868 | 0 | 0.012 | 0.121 |  |
| review-c1/approach_following/29.2 | reversed | end | frame-only | 220496f55769a9ff → 61928333fd69a868 | 0 | 0.012 | 0.121 |  |
| review-c1/approach_following/29.99 | listed | end | frame-only | 1a696ecff07cd4fc → bf8a7023562dce11 | 0 | 0.619 | 0.214 | despawn c-ramp 112→111 |
| review-c1/approach_following/29.99 | reversed | end | frame-only | 1a696ecff07cd4fc → bf8a7023562dce11 | 0 | 0.619 | 0.214 | despawn c-ramp 112→111 |
| af3/approach_following | listed | end | frame-only | 370107d5d22febee → 6d6541b36d59ddd3 | 15 | 0.002 | 0.013 |  |
| af3-stoppable/approach_following | listed | end | frame-only | 8b5cce48f392f720 → 16c089563caa5d27 | 15 | 0.041 | 0.409 |  |
| c-cd1/approach_following/19.9 | listed | contact | frame-only | 45139c08555b4b62 → ce5bb17c2ff31fdb | 14 | 0.000 | 0.000 | contact fixture: same step and pair; positions and velocities unchanged; only b-feeder's wait_reason on the contact frame (none → queue) |
| c-cd1/approach_following/19 | listed | contact | frame-only | dea5411f05fce344 → 161f4470576bad1a | 17 | 0.000 | 0.000 | contact fixture: same step and pair; positions and velocities unchanged; only b-feeder's wait_reason on the contact frame (none → queue) |
| c-on2/unavoidable | listed | contact | frame-only | 8484a038ce089b4d → 0e564e8d23cc7801 | 5 | 0.000 | 0.000 | contact fixture: same step and pair; positions and velocities unchanged; only b-feeder's wait_reason on the contact frame (none → queue) |
| c-aq6b/approach_following | listed | end | frame-only | 477311abbcade49b → 950721124c1d1ca0 | 0 | 0.140 | 0.121 |  |
| c-aq6b/approach_following | reversed | end | frame-only | 477311abbcade49b → 950721124c1d1ca0 | 0 | 0.140 | 0.121 |  |
| c-aq6b/exclusive | listed | end | frame-only | d83c4cf040993c39 → 9ef227fe332c27eb | 0 | 0.083 | 0.082 |  |
| c-aq6b/exclusive | reversed | end | frame-only | d83c4cf040993c39 → 9ef227fe332c27eb | 0 | 0.083 | 0.082 |  |
| c-aq6b/predictive_zipper | listed | end | frame-only | d83c4cf040993c39 → 9ef227fe332c27eb | 0 | 0.083 | 0.082 |  |
| c-aq6b/predictive_zipper | reversed | end | frame-only | d83c4cf040993c39 → 9ef227fe332c27eb | 0 | 0.083 | 0.082 |  |
| c-aq6c/exclusive/H10/off3/bf28.5@3 | reversed | end | decision change | 4a1fdd13c40343b4 → e5bb180577b5d1f6 | 0 | 3.010 | 8.375 | despawn c-ramp 99→98; gap_intrusion 0→4 |
| i3/approach_following | listed | end | frame-only | da0183bc7dfa9d47 → 089da6743e67914b | 0 | 0.085 | 0.121 |  |
| i3/approach_following | reversed | end | frame-only | da0183bc7dfa9d47 → 089da6743e67914b | 0 | 0.085 | 0.121 |  |
| c-aq7-regress/exclusive/H12/cf17 | reversed | end | frame-only | 3a0405d1c0989919 → fab52514e06b011a | 2 | 0.049 | 0.400 |  |
| c-aq7-regress/exclusive/H10/cf17 | reversed | end | frame-only | 3a0405d1c0989919 → fab52514e06b011a | 2 | 0.049 | 0.400 |  |
| c-aq7-regress/exclusive/H12/cf17.9 | reversed | end | frame-only | 0fc3d1066f502692 → 92237968d0885ecf | 2 | 0.117 | 0.400 |  |
| c-aq7-regress/predictive_zipper/H12/cf17 | reversed | end | frame-only | 3a0405d1c0989919 → fab52514e06b011a | 2 | 0.049 | 0.400 |  |
| c-aq7-regress/predictive_zipper/H10/cf17 | reversed | end | frame-only | 3a0405d1c0989919 → fab52514e06b011a | 2 | 0.049 | 0.400 |  |
| c-aq7-regress/predictive_zipper/H12/cf17.9 | reversed | end | frame-only | 0fc3d1066f502692 → 92237968d0885ecf | 2 | 0.117 | 0.400 |  |
| r7-three/exclusive/H15/bf29.6@5/b214.6@8/cf14.9@10 | listed | end | frame-only | da0183bc7dfa9d47 → 089da6743e67914b | 0 | 0.085 | 0.121 |  |
| r7-three/exclusive/H15/bf29.6@5/b214.6@8/cf14.9@10 | reversed | end | frame-only | da0183bc7dfa9d47 → 089da6743e67914b | 0 | 0.085 | 0.121 |  |
| r7-three/exclusive/H8/bf29.9@2/b221.5@6/cf14.95@10 | listed | end | frame-only | 82ef4af38f63c6b6 → 312b2e4e1fdeaba0 | 0 | 0.132 | 0.105 |  |
| r7-three/exclusive/H8/bf29.9@2/b221.5@6/cf14.95@10 | reversed | end | frame-only | 82ef4af38f63c6b6 → 312b2e4e1fdeaba0 | 0 | 0.132 | 0.105 |  |
| r7-three/approach_following/H15/bf29.9@2/b221.5@6/cf14.95@10 | listed | end | frame-only | 82ef4af38f63c6b6 → 312b2e4e1fdeaba0 | 0 | 0.132 | 0.105 |  |
| r7-three/approach_following/H15/bf29.9@2/b221.5@6/cf14.95@10 | reversed | end | frame-only | 82ef4af38f63c6b6 → 312b2e4e1fdeaba0 | 0 | 0.132 | 0.105 |  |
| r8-i1/approach_following/b222@8 | listed | end | frame-only | 477311abbcade49b → 950721124c1d1ca0 | 0 | 0.140 | 0.121 |  |
| r8-i1/approach_following/b222@8 | reversed | end | frame-only | 477311abbcade49b → 950721124c1d1ca0 | 0 | 0.140 | 0.121 |  |
| r8-i1/approach_following/b222@5 | listed | end | frame-only | 10c6d510fd98c82f → ad66bebe9031534a | 0 | 0.135 | 0.121 |  |
| r8-i1/approach_following/b222@5 | reversed | end | frame-only | 10c6d510fd98c82f → ad66bebe9031534a | 0 | 0.135 | 0.121 |  |
| r8-i1/approach_following/b221@10 | listed | end | frame-only | b5a98d5c126cde61 → c36bfe0e765423e1 | 0 | 0.142 | 0.121 | despawn c-ramp 113→112 |
| r8-i1/approach_following/b221@10 | reversed | end | frame-only | b5a98d5c126cde61 → c36bfe0e765423e1 | 0 | 0.142 | 0.121 | despawn c-ramp 113→112 |
| r8-i1/approach_following/b220@8 | listed | end | frame-only | 11c9020e39e15b31 → 7c589f793d9860f0 | 0 | 0.135 | 0.121 |  |
| r8-i1/approach_following/b220@8 | reversed | end | frame-only | 11c9020e39e15b31 → 7c589f793d9860f0 | 0 | 0.135 | 0.121 |  |
| many/exclusive/5+5@10 | listed | end | frame-only | dfe9599195aab738 → a1c94619128ac317 | 45 | 0.004 | 0.037 |  |
| many/exclusive/5+5@10 | reversed | end | frame-only | dfe9599195aab738 → a1c94619128ac317 | 45 | 0.004 | 0.037 |  |
| many/predictive_zipper/5+5@10 | listed | end | frame-only | dfe9599195aab738 → a1c94619128ac317 | 45 | 0.004 | 0.037 |  |
| many/predictive_zipper/5+5@10 | reversed | end | frame-only | dfe9599195aab738 → a1c94619128ac317 | 45 | 0.004 | 0.037 |  |
| many/approach_following/5+5@10 | listed | end | frame-only | dfe9599195aab738 → a1c94619128ac317 | 45 | 0.004 | 0.037 |  |
| many/approach_following/5+5@10 | reversed | end | frame-only | dfe9599195aab738 → a1c94619128ac317 | 45 | 0.004 | 0.037 |  |
| cross/exclusive/loose | listed | end | frame-only | ba02fc218ce3cc05 → b1330179053199d3 | 22 | 0.025 | 0.013 |  |
| cross/exclusive/loose | reversed | end | frame-only | 3f49cb494b165c0a → b1330179053199d3 | 9 | 0.025 | 0.016 |  |
| cross/exclusive/tight | listed | end | frame-only | 5d962cd1addc590b → 180e61495ff4788a | 24 | 0.009 | 0.071 |  |
| cross/exclusive/tight | reversed | end | frame + 1 gap_intrusion | f2aff82473e6d97e → 180e61495ff4788a | 5 | 0.009 | 0.018 | gap_intrusion 5→6 |
| cross/predictive_zipper/loose | listed | end | frame-only | ba02fc218ce3cc05 → b1330179053199d3 | 22 | 0.025 | 0.013 |  |
| cross/predictive_zipper/loose | reversed | end | frame-only | 3f49cb494b165c0a → b1330179053199d3 | 9 | 0.025 | 0.016 |  |
| cross/predictive_zipper/tight | listed | end | frame-only | 5d962cd1addc590b → 180e61495ff4788a | 24 | 0.009 | 0.071 |  |
| cross/predictive_zipper/tight | reversed | end | frame + 1 gap_intrusion | f2aff82473e6d97e → 180e61495ff4788a | 5 | 0.009 | 0.018 | gap_intrusion 5→6 |
| cross/approach_following/loose | listed | end | frame-only | ba02fc218ce3cc05 → b1330179053199d3 | 22 | 0.025 | 0.013 |  |
| cross/approach_following/loose | reversed | end | frame-only | 3f49cb494b165c0a → b1330179053199d3 | 9 | 0.025 | 0.016 |  |
| cross/approach_following/tight | listed | end | frame-only | 5d962cd1addc590b → 180e61495ff4788a | 24 | 0.009 | 0.071 |  |
| cross/approach_following/tight | reversed | end | frame + 1 gap_intrusion | f2aff82473e6d97e → 180e61495ff4788a | 5 | 0.009 | 0.018 | gap_intrusion 5→6 |
| restore-committed/exclusive | reversed | contact | frame + 1 gap_intrusion | e01cd0c9304de1e7 → 666fb7ee93340243 | 7 | 0.000 | 0.000 | contact fixture: same step and pair; gap_intrusion 1→2; positions and velocities unchanged |
| restore-committed/predictive_zipper | reversed | contact | frame + 1 gap_intrusion | e01cd0c9304de1e7 → 666fb7ee93340243 | 7 | 0.000 | 0.000 | contact fixture: same step and pair; gap_intrusion 1→2; positions and velocities unchanged |
| restore-committed/approach_following | reversed | contact | frame + 1 gap_intrusion | e01cd0c9304de1e7 → 666fb7ee93340243 | 7 | 0.000 | 0.000 | contact fixture: same step and pair; gap_intrusion 1→2; positions and velocities unchanged |
| throughput/exclusive/6+6@10 | listed | end | frame-only | c217e1e3a6a51c58 → f2efd635d10bc90d | 42 | 0.005 | 0.017 |  |
| throughput/exclusive/6+6@10 | reversed | end | frame-only | c217e1e3a6a51c58 → f2efd635d10bc90d | 42 | 0.005 | 0.017 |  |
| throughput/predictive_zipper/6+6@10 | listed | end | frame-only | c217e1e3a6a51c58 → f2efd635d10bc90d | 42 | 0.005 | 0.017 |  |
| throughput/predictive_zipper/6+6@10 | reversed | end | frame-only | c217e1e3a6a51c58 → f2efd635d10bc90d | 42 | 0.005 | 0.017 |  |
| throughput/approach_following/6+6@10 | listed | end | frame-only | c217e1e3a6a51c58 → f2efd635d10bc90d | 42 | 0.005 | 0.017 |  |
| throughput/approach_following/6+6@10 | reversed | end | frame-only | c217e1e3a6a51c58 → f2efd635d10bc90d | 42 | 0.005 | 0.017 |  |
