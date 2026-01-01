#pragma once

// closed_loop.freeway.cooperative_yield (register V-05, spec F-16) and closed_loop.freeway.weave_priority (V-07, spec F-19).
// Both are the simplest unsigned forms, default off; the rules and their parameters are written in
// docs/superpowers/research/2026-12-08-v04-weave-probe.md section 4. Plan docs/superpowers/plans/2026-12-08-v04-freeway-cpp.md Task 9.

#include "world/freeway.h"
#include "world/lane_change.h"
#include "world/route.h"

#include <string>
#include <unordered_map>
#include <vector>

namespace junction::world {

struct Agent;

// V-05. Agent id -> speed cap for the step. A follower on the target lane of a waiting required transfer, within the zone's own length
// behind the waiter's target point, may not go faster than `speed - yield_decel_mps2 x dt`, so the yield alone never brakes harder than
// the zone's yield_decel_mps2. A waiter counts while its current block is `target_follower`. Never for a follower that has a required
// transfer, a lane change or a lane-change intent of its own, or that is already inside the relative-braking-v1 gap of its own leader.
using YieldCaps = std::unordered_map<std::string, double>;
YieldCaps compute_yield_caps(const std::vector<Agent>& agents, double dt);

// V-07. Opposed required zones (A to B and B to A, same vehicle type) form a weave; the lane with the lower posted speed limit is the weave
// lane (F1-C10: the whole weave lane takes the entrance ramp's limit) and a vehicle waiting on it has priority. A pair with equal or
// missing limits has no priority. While a priority vehicle waits (blocked, not in a lane change), a vehicle blocked in the opposed zone
// that has no missed-exit continuation takes its own lane as the continuation (the V-08 own-lane form): it no longer hold-stops and, at the
// hold station, the existing counted missed_exit runs.
class WeavePriority {
public:
    void build(const FreewaySwitches& freeway, const std::vector<LaneChangeZoneInput>& zones, const std::vector<LaneInput>& lanes);
    void apply(std::vector<Agent>& agents) const;
    bool empty() const noexcept { return priority_zones_.empty(); }

private:
    // zone id of the through-lane to weave-lane zone -> ids of the weave-lane to through-lane zones (the priority ones)
    std::unordered_map<std::string, std::vector<std::string>> priority_zones_;
};

}  // namespace junction::world
