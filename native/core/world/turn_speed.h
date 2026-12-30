// closed_loop.behaviour.turn_speed (side-acceleration-v1), off unless asked for: the speed a driver takes a curve at is bounded by
// the side acceleration of his class, v^2 / R, and he slows for it before the curve with his ordinary braking. Tyre grip bounds
// the curve speed with or without it (world.cpp road_speed_limit). A class with no figure is left to grip.
#pragma once

#include "world/route.h"

#include <string>
#include <unordered_map>

struct yyjson_val;

namespace junction::world {

// The radius of the turn made of a curved path: kTurnWindowM of path over the largest change of heading within any such stretch
// of it, and never under the tightest radius. A kink is steered straight through. A path that leaves heading as it came, within
// kNotTurnRad, is no turn at all, however it swings between (a connector between lanes that do not line up). 8 m is ASSUMED
// (under the arc of a 6 m corner, so that a real corner keeps its radius), and so is the 15 degrees.
constexpr double kTurnWindowM = 8.0;
constexpr double kNotTurnRad = 15.0 * 3.14159265358979323846 / 180.0;
double turn_radius(const Segment& segment) noexcept;

struct TurnSpeed {
    std::unordered_map<std::string, double> side_mps2;  // by vehicle class; empty: off

    static TurnSpeed parse(yyjson_val* block);
    // The speed a vehicle of `type` with its body from `rear` to `front` may have now; infinity where no curve asks for less than
    // `cruise`. `offset` is how far left of the path it is held.
    double cap(const std::string& type, const Route& route, double rear, double front, double cruise, double braking, double dt,
               double offset) const noexcept;
    // The time such a vehicle, its front at `front`, needs for `gap` m: from `speed` up to `cruise`, held by cap() on the way.
    // Negative where no curve within reach asks for less than `cruise`, so that the estimate without a turn speed stands.
    double eta(const std::string& type, const Route& route, double front, double length, double gap, double speed, double cruise,
               double acceleration, double braking, double offset) const noexcept;
};

}  // namespace junction::world
