// Pedals and steering for the car of --driven: the core's own vehicle (vehicle.h) moves it, not the route. The tyre
// figures are closed_loop.crash_physics.vehicle_specs.car (research/crash-physics-specs.mjs, library values without a
// source for this car); the road is level (no grade) with the package's friction times the weather's grip.
#pragma once

#include "vehicle.h"

#include <array>
#include <optional>

namespace junction::world {

struct Agent;
struct Scenario;
struct StepActions;
class World;

// steer_rad: the road wheels' angle asked for, left positive; throttle and brake: 0 to 1.
struct DrivenControl {
    double steer_rad = 0, throttle = 0, brake = 0;
};

// Where the car really is, once it is driven by its pedals; `position` and `lateral_offset_m` of the agent are its
// projection on its route.
struct FreePose {
    double x = 0, y = 0, z = 0, yaw = 0, vx = 0, vy = 0;
    bool outside_lane = false;  // part of the body is beyond its lane's lines, or it is in a junction: others see what it covers
    bool left_lane = false;     // all of it is beyond them: its place on the route is not occupied any more
    bool on_route = true;       // false: farther than 5 m (ASSUMED) from its route; the station is held where it left
    bool rejoined = false;      // back this tick: the lines in between were not passed along the route
    double along_mps = 0;       // how fast it goes the way of its route there; 0 when it goes against or across it
};

struct DrivenBody {
    VehicleState vehicle;
    std::array<double, 11> pose{};  // {x, y, z, yaw, vx, vy, vz, yaw_rate, length, width, height}
    DrivenControl control;          // held until the next one
    double astray_m = 0;            // driven since it left its route
};

// Takes over `agent` at `pose` (its pose this step) with the speed it has. Throws without closed_loop.crash_physics.
DrivenBody driven_engage(const Scenario& scenario, const Agent& agent, const std::array<double, 3>& position, double yaw, double height_m);

// One tick of `body`; returns `agent` moved: position, speed, lateral offset and free_pose.
Agent driven_advance(DrivenBody& body, const Scenario& scenario, const Agent& agent, double grip, double time);

// Throws unless every control of the step is for the --driven car, in range, and nothing else is asked of that car.
void driven_check(const Scenario& scenario, const StepActions& actions, bool engaged);

}  // namespace junction::world
