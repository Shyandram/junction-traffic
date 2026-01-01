#include "world/freeway_gap_seek.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction::world {

namespace {

// First step k (time k x dt, k >= 1) at which the policy's speed profile is accepted; infinity if none inside the horizon or the window.
double time_to_accept(const GapSeekParams& p, const GapSeekAccepts& accepts, GapSeekChoice policy) {
    const int steps = static_cast<int>(std::floor(p.horizon_s / p.dt + 1e-9));
    double progress = 0.0;
    for (int k = 1; k <= steps; ++k) {
        const double elapsed = k * p.dt;
        double speed = p.speed;
        if (policy == GapSeekChoice::Accelerate) speed = std::min(std::max(p.cruise, p.speed), p.speed + p.acceleration * elapsed);
        else if (policy == GapSeekChoice::Decelerate) speed = std::max(0.0, p.speed - p.deceleration * elapsed);
        progress += speed * p.dt;
        if (progress > p.window_m) break;  // the attempt window of the zone has closed
        if (accepts(progress, speed, elapsed)) return elapsed;
    }
    return std::numeric_limits<double>::infinity();
}

}  // namespace

GapSeekChoice choose_gap_seek(const GapSeekParams& params, const GapSeekAccepts& accepts) {
    GapSeekChoice best = GapSeekChoice::None;
    double best_time = std::numeric_limits<double>::infinity();
    for (const GapSeekChoice policy : {GapSeekChoice::Keep, GapSeekChoice::Accelerate, GapSeekChoice::Decelerate}) {
        const double t = time_to_accept(params, accepts, policy);
        if (t < best_time) { best_time = t; best = policy; }
    }
    return best;
}

}  // namespace junction::world
