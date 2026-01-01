# MZ-6 A6: core corpus re-baseline for the approach-queue order (2026-12-05)

Controller ruling (2026-12-05, STOP 1 of A6): adopt the queue-order fix and re-baseline the core rows it changes. The reference is the core corpus round trip
(`node research/corridor-merge-lookahead.mjs --tier core --round-trip`), JS and native (runner 30, addon from cd939fd; native/ unchanged since).
The old reference is 6cd630b (Stage A); the new one is e0614fd (A6).

## The bug

`regionProblems` ordered each approach queue by the body's `front`. `front` is measured along the body's own route, and each route starts on the lane where its body
entered the network. So bodies on the same approach that entered from different lanes were compared on different scales, and the queue order could invert the physical order.
In cross/*/loose, at steps 13 and 14, e-out1 (route starts on out1) is already on out2 with its front 18 m along its route. b-feeder (route starts on feeder) is still on the
feeder with its front 1.2 m into out1, which is 31 m along its own route. The old order put b-feeder first. The fix orders by the front's position on the approach lane
(`approachFront = front - offset of the approach lane on the route`). When all routes start on their approach (the rest of the corpus), this is the same order.

## Changed rows (identical on JS and native)

| row | order | before: tier-1 decisions, frames, round-trip steps | after |
|---|---|---|---|
| cross/exclusive/loose | listed | 72, ea84823c3e19702c, 153 | 54, ba02fc218ce3cc05, 142 |
| cross/exclusive/loose | reversed | 72, c12a2cb7b7ed5bfb, 153 | 54, 3f49cb494b165c0a, 142 |
| cross/predictive_zipper/loose | listed | 72, ea84823c3e19702c, 153 | 54, ba02fc218ce3cc05, 142 |
| cross/predictive_zipper/loose | reversed | 72, c12a2cb7b7ed5bfb, 153 | 54, 3f49cb494b165c0a, 142 |
| cross/approach_following/loose | listed | 72, ea84823c3e19702c, 153 | 54, ba02fc218ce3cc05, 142 |
| cross/approach_following/loose | reversed | 72, c12a2cb7b7ed5bfb, 153 | 54, 3f49cb494b165c0a, 142 |

- All 6 rows end `end` before and after the fix: 0 contacts, 0 searches, 0 equality checks, 0 divergences, 0 stand-offs, 0 unreported overlaps. The run ends 11 steps earlier.
- The cross family summary changes only in its round-trip count, 1824 → 1758.
- Every other core row (and every other family summary) is byte-identical to the 6cd630b reference on JS, apart from wall times. On native the diff is the same 22 lines, and the new native output equals the new JS output. The new references are `runs/mzi-a6/D-core-{js,native}.txt` on runner 30; the old ones are kept as `D-core-{js,native}-6cd630b.txt`.
