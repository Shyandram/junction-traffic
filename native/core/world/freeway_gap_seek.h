#pragma once

// closed_loop.freeway.gap_seeking "target-gap-v1" (register V-18): target-gap choice for a required lane change that is blocked by the gap rule.
// The rule and its values are written in docs/superpowers/research/2026-12-08-v04-gap-seeking.md section 2. This file holds the choice only: the
// lane-change planner supplies the acceptance test (its own target_gap rule), and the world applies the chosen deceleration as a speed cap.

#include <functional>

namespace junction::world {

// The three candidate gaps, one per speed policy of the agent: keep speed (the adjacent gap as it drifts), accelerate (move up to a forward gap),
// decelerate (drop back to a backward gap). None = no candidate is accepted inside the look-ahead.
enum class GapSeekChoice { None, Keep, Accelerate, Decelerate };

struct GapSeekParams {
    double speed = 0.0;          // ego speed at the step start (m/s)
    double cruise = 0.0;         // desired speed, the ceiling of the accelerate policy
    double acceleration = 0.0;   // profile acceleration of the accelerate policy
    double deceleration = 0.0;   // min(2, braking), the deceleration of the decelerate policy
    double dt = 0.0;             // prediction step (the simulation step)
    double horizon_s = 0.0;      // look-ahead
    double window_m = 0.0;       // ego progress that still keeps the attempt window of the zone open
};

// accepts(progress_m, speed_mps, time_s): would the gap rule accept the ego `progress_m` further along, at `speed_mps`, `time_s` from now, with the
// other vehicles advanced at their current speeds.
using GapSeekAccepts = std::function<bool(double progress_m, double speed_mps, double time_s)>;

// The candidate with the smallest finite time to accept; ties go to Keep, then Accelerate, then Decelerate.
GapSeekChoice choose_gap_seek(const GapSeekParams& params, const GapSeekAccepts& accepts);

}  // namespace junction::world
