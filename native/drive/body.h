// One road user or loose object of a step, by the fields of the core's frame (native/core/world/stream.cpp build_observation): what the
// frame leaves out is null, or NaN for a number.
#pragma once

#include "world/world.h"

#include <limits>
#include <string>
#include <vector>

namespace junction::drive {

constexpr double kNone = std::numeric_limits<double>::quiet_NaN();

struct Body {
    const std::string* id = nullptr;
    const char* type = "object";
    const std::string* lane = nullptr;
    const std::string* movement = nullptr;
    const std::string* crosswalk = nullptr;
    const std::string* wait = nullptr;
    double x = 0, y = 0, z = 0, yaw = 0, vx = 0, vy = 0, vz = 0;
    double s = kNone, lateral = kNone;
    double length = 0, width = 0, height = kNone;
    double speed = 0;
    std::size_t row = 0;  // its place in the frame's agents or physics_objects
    bool loose = false;   // of physics_objects
    bool walker = false;
};

// In the frame's order: agents, then physics_objects.
std::vector<Body> bodies_of(const world::Observation& observation);

}  // namespace junction::drive
