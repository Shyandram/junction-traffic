#pragma once

#include <array>
#include <cstddef>
#include <optional>
#include <string>
#include <vector>

// Articulated bodies of closed_loop.crash_physics.bodies = "articulated-v1": a 15-segment person, the motorcycle as one rigid body and
// the road vehicles as planar movable prisms, solved together with rigid-body XPBD (Müller et al. 2020, "Detailed rigid body simulation
// with extended position based dynamics", SCA) at the old ragdoll's 0.5 ms substep. No muscles, no balance or posture control.
namespace junction::bodies {

using Vec = std::array<double, 3>;
using Quat = std::array<double, 4>;  // w x y z

constexpr double substep = 0.0005;
// At rest: no part has gone further than this speed would take it in this long (the old ragdoll's settle figures). Net motion, not the
// speed of one substep: the solver chatters at 0.3-0.5 rad/s on feet and pelvis that do not move at all.
constexpr double rest_speed = 0.05, rest_after_s = 0.3;
constexpr int segment_count = 15;
constexpr double hand_grip_n = 450;  // one hand, adult male: order of Mathiowetz et al. (1985) grip strength norms (figure assumed)
// Stream order. Frames: x forward, y left, z up when standing; the origin is the segment's centre of mass.
enum Segment { Pelvis, Chest, Head, UpperArmL, ForearmL, UpperArmR, ForearmR, ThighL, ShankL, FootL, ThighR, ShankR, FootR, HandL, HandR };

Vec rotate(const Quat& q, const Vec& v);

struct Pose { Vec x; Quat q; };

struct Sphere { Vec at; double radius, mu; bool tyre; };
struct Box { Vec centre, half; };

// The drawn machine or car of a package's vehicle_bodies (research/measure-vehicle-bodies.mjs), in metres of the mesh `length` long it
// was measured on: a car's side outline, or a motorcycle's contacts, boxes and seated rider from its origin (x forward, z above road).
struct VehicleShape {
    struct Seat { Vec hips, grip, foot; double lean = 0; };  // drawn hip, wrist and ankle targets (left side), trunk lean (rad)
    double length = 0;
    std::vector<std::array<double, 2>> profile;              // [x behind the nose (<= 0), z]
    std::vector<Sphere> spheres;
    std::vector<Box> boxes;
    std::optional<Seat> seat;
    std::vector<std::array<double, 2>> profile_at(double length) const;  // the side outline of a car that long: the mesh is drawn scaled
};

struct Rigid {
    Vec x{}, v{}, w{};
    Quat q{1, 0, 0, 0};
    double inv_mass = 0;
    Vec inv_inertia{};  // diagonal, body frame
    std::vector<Sphere> spheres;
    std::vector<Box> boxes;  // what other bodies can rest on or strike
    bool asleep = false;     // at rest and not integrated until something moving touches it
    double ground = 0;       // height of the road under this body (a plane), from the actor it came from
    double quiet = 0;
    Pose mark{};             // where the quiet time began
    double cg = 0.5;         // a motorcycle: height of the centre of mass above its origin, for the seat and the pose written back
    double reach = 0.2;      // from the centre, where a turn is counted at rest; a measured machine: its farthest contact
    double side = 0;         // and how far left of it the drawn centre plane is
    std::optional<VehicleShape::Seat> seat;  // of a measured machine, already at its size
    Vec point(const Vec& local) const;
    Vec point_velocity(const Vec& world) const;
};

// A road vehicle: planar, pushed back by every body contact. profile is the side outline [x from the front, z] (ragdoll_front).
struct Vehicle {
    std::string id;
    double x = 0, y = 0, z = 0, yaw = 0, vx = 0, vy = 0, rate = 0, length = 4.6, width = 1.8, inv_mass = 0, inv_inertia = 0;
    std::vector<std::array<double, 2>> profile;
    double impulse = 0, closing = 0;  // accumulated normal impulse on bodies and the fastest closing speed
    Vec reaction{};                   // accumulated impulse the vehicle received
    struct Head { double time; Vec at; };  // first head contact: Sim::clock and the point in the vehicle's frame
    std::optional<Head> head = std::nullopt;
    std::optional<double> first_contact = std::nullopt;
    bool measured = false;  // the outline is the drawn car's: nothing goes under it from above or below
};

struct Grip { int body; Vec local; int bike; Vec anchor; double limit, load = 0; bool intact = true; };

struct Human {
    std::string id;
    std::size_t first = 0;  // index of the pelvis in Sim::bodies
    double height = 1.75, mass = 75, ground_mu = 0.6;
    bool held = true;       // carried at its own velocity until something touches it (a walking pedestrian)
    bool asleep = false, gone = false;  // gone: no longer simulated (a rider back in the seat, a body removed)
    double quiet = 0;
    std::array<Pose, segment_count> mark{};  // where the quiet time began
};

// One striker (a vehicle, or the body of a free motorcycle) against one person: normal impulse, first and fastest closing speed.
struct Touch { int vehicle, carrier; std::size_t human; double impulse = 0, first = 0, closing = 0; };

struct Ledger { Vec ground{}, vehicle{}; double ground_normal = 0, vehicle_loss = 0; };

struct Sim {
    std::vector<Rigid> bodies;
    struct Joint { int parent, child; Vec parent_at, child_at, low, high; };
    std::vector<Joint> joints;
    std::vector<Human> humans;
    std::vector<Grip> grips;
    std::vector<Vehicle> vehicles;
    std::vector<std::vector<int>> near;  // by human: the vehicles it can reach this traffic step; a human not listed is tried against all
    std::vector<Touch> touches;  // the caller clears them
    double ground_z = 0, vehicle_mu = 0.3, clock = 0;
    bool drawn = false;  // a measured shape has been in: joint recovery is real motion (step())
    Ledger ledger;

    // Standing at (x, y) facing yaw, moving at velocity. de Leva (1996) male segment data; stature scales lengths.
    std::size_t add_standing(const std::string& id, double x, double y, double yaw, Vec velocity, double height, double mass, double ground_mu);
    // Seated on a motorcycle whose body is bodies[bike]: pelvis over the seat, hands gripping the bar, feet over the board.
    std::size_t add_seated(const std::string& id, int bike, Vec velocity, double height, double mass);
    // A motorcycle whose origin (on the road between the tyres) is at (x, y, ground_z), upright.
    int add_motorcycle(double x, double y, double yaw, Vec velocity, double rate, double mass, const Vec& inertia, double cg_height, double front_axle, double rear_axle,
        const VehicleShape* shape = nullptr, double scale = 1);
    void step(double h = substep);
    void touch(int vehicle, int carrier, std::size_t human, double impulse, double closing);
    void wake(std::size_t body);
    // Drops the humans marked gone and the bodies listed; what stays keeps its order. Returns the new index by old body index (-1: gone).
    std::vector<int> compact(std::vector<char> drop);
    Vec momentum() const;
    double energy() const;  // kinetic plus gravitational of the bodies (not the vehicles)
    double overlap() const;  // deepest a contact sphere of a person sits inside a vehicle or a motorcycle box (m)
};

constexpr double motorcycle_origin_to_cg = 0.5;  // default CoM height (m): Cossalter, Motorcycle Dynamics (2006), 0.4-0.6 m
}  // namespace junction::bodies
