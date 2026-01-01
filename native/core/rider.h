#pragma once

#include "contact.h"

#include <array>

namespace junction {

enum class RiderOutcome { Stayed, FellWithBike, ThrownOver, ThrownAside };
enum class RiderImpact { Front, Rear, Side };
enum class RiderOther { Object, Pedestrian, TwoWheeler, Heavy, Vehicle };
enum class RiderPhase { Attached, Airborne, Sliding, Rest };

struct RiderState {
    RiderOutcome outcome = RiderOutcome::Stayed;
    RiderPhase phase = RiderPhase::Attached;
    double x = 0, y = 0, z = 0, yaw = 0;
    double vx = 0, vy = 0, vz = 0, ground_z = 0;
    double pitch = 0, roll = 0, pitch_rate = 0, roll_rate = 0, airtime = 0;
    unsigned crashes = 0;
};

constexpr double rider_slide_mu = 0.65;
std::array<double, 4> rider_outcome_weights(double closing, RiderImpact impact, RiderOther other);
RiderOutcome choose_rider_outcome(double closing, RiderImpact impact, RiderOther other, double draw);
void launch_rider(RiderState& person, RiderOutcome outcome, PlaneVector before, PlaneVector after,
    PlaneVector away, double closing, const std::array<double, 3>& draws);
void step_rider(RiderState& person, double dt, double mu);

}  // namespace junction
