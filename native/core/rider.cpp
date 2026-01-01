#include "rider.h"

#include <algorithm>
#include <cmath>
#include <numeric>

namespace junction {
namespace {

constexpr double gravity = 9.81;
constexpr double half_pi = 1.5707963267948966;

}  // namespace

// The sandbox's illustrative outcome weights, in RiderOutcome order.
std::array<double, 4> rider_outcome_weights(double speed, RiderImpact impact, RiderOther other) {
    if (other == RiderOther::Pedestrian) {
        if (speed < 4) return {0.8, 0.2, 0, 0};
        return {0.3, 0.55, 0.15, 0};
    }
    if (speed < 2) return {0.85, 0.15, 0, 0};
    if (speed < 5) {
        if (impact == RiderImpact::Side) return {0.35, 0.4, 0, 0.25};
        if (impact == RiderImpact::Front) return {0.35, 0.45, other == RiderOther::Heavy ? 0.0 : 0.2, 0};
        return {0.5, 0.5, 0, 0};
    }
    if (impact == RiderImpact::Side) return {0.05, 0.35, 0, 0.6};
    if (impact == RiderImpact::Rear) return {0.25, 0.55, 0.2, 0};
    if (other == RiderOther::Heavy) return {0.05, 0.75, 0, 0.2};
    return {0.05, 0.25, 0.7, 0};
}

RiderOutcome choose_rider_outcome(double closing, RiderImpact impact, RiderOther other, double draw) {
    const auto weights = rider_outcome_weights(closing, impact, other);
    double pick = draw * std::accumulate(weights.begin(), weights.end(), 0.0);
    RiderOutcome outcome = RiderOutcome::Stayed;
    for (std::size_t i = 0; i < weights.size(); ++i) {
        if (weights[i] <= 0) continue;
        outcome = static_cast<RiderOutcome>(i);
        pick -= weights[i];
        if (pick < 0) break;
    }
    return outcome;
}

void launch_rider(RiderState& person, RiderOutcome outcome, PlaneVector before, PlaneVector after,
    PlaneVector away, double closing, const std::array<double, 3>& draws) {
    person.outcome = outcome;
    if (outcome == RiderOutcome::Stayed) return;
    person.phase = RiderPhase::Airborne;
    const auto [a, b, c] = draws;
    const PlaneVector heading{std::cos(person.yaw), std::sin(person.yaw)};
    const PlaneVector lateral{-heading.y, heading.x};
    const double side = away.x * lateral.x + away.y * lateral.y >= 0 ? 1 : -1;
    if (outcome == RiderOutcome::ThrownOver) {
        const double horizontal = std::max(std::hypot(before.x, before.y), std::hypot(after.x, after.y)) * (0.65 + 0.25 * a);
        person.vx = heading.x * horizontal;
        person.vy = heading.y * horizontal;
        person.vz = 2.2 + 2.3 * b;
        person.z = person.ground_z + 1.0;
        person.pitch_rate = -(2.5 + 2 * c);
    } else if (outcome == RiderOutcome::ThrownAside) {
        const double push = closing * (0.3 + 0.3 * a);
        person.vx = after.x + away.x * push;
        person.vy = after.y + away.y * push;
        person.vz = 1.4 + 1.6 * b;
        person.z = person.ground_z + 0.9;
        person.roll_rate = side * (2 + 2 * c);
    } else {
        const double drift = 0.4 + 0.6 * a;
        person.vx = after.x * (0.9 + 0.1 * b) + lateral.x * side * drift;
        person.vy = after.y * (0.9 + 0.1 * c) + lateral.y * side * drift;
        person.vz = 0.6;
        person.z = person.ground_z + 0.6;
        person.roll_rate = side * 3;
    }
}

void step_rider(RiderState& person, double dt, double mu) {
    if (person.phase == RiderPhase::Airborne) {
        person.vz -= gravity * dt;
        person.x += person.vx * dt;
        person.y += person.vy * dt;
        person.z += person.vz * dt;
        person.pitch = std::clamp(person.pitch + person.pitch_rate * dt, -half_pi, half_pi);
        person.roll = std::clamp(person.roll + person.roll_rate * dt, -half_pi, half_pi);
        person.airtime += dt;
        if (person.z > person.ground_z || person.vz > 0) return;
        person.z = person.ground_z;
        person.vz = 0;
        person.vx *= 0.7;
        person.vy *= 0.7;
        if (std::hypot(person.vx, person.vy) > 0.3) person.yaw = std::atan2(person.vy, person.vx);
        person.phase = RiderPhase::Sliding;
    } else if (person.phase == RiderPhase::Sliding) {
        const double speed = std::hypot(person.vx, person.vy);
        const double next = std::max(0.0, speed - mu * gravity * dt);
        if (speed > 0) {
            person.x += (person.vx + person.vx * next / speed) / 2 * dt;
            person.y += (person.vy + person.vy * next / speed) / 2 * dt;
            person.vx *= next / speed;
            person.vy *= next / speed;
        }
        if (next > 0.05) return;
        person.vx = person.vy = 0;
        person.phase = RiderPhase::Rest;
    }
}

}  // namespace junction
