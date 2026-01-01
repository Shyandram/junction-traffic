#pragma once

// closed_loop.crash_physics = { "version": "world-v1", "vehicle_specs": { <type>: { 24 spec fields } }, "environment": { ... } }
// (register V6-01, K-27, K-28; plan docs/superpowers/plans/2026-12-09-v06-sandbox-cpp.md Task 5a).
//
// Absent by default: the traffic world then keeps its simplified post-crash path (a single impulse plus constant drag), byte for byte.
// Present, the substep loop of that path is replaced by one junction::PhysicsWorld step per traffic step (tyre slip, crush damage, one
// impulse solver for every contact). The package carries the tyre specification (JS library values, research/crash-physics-specs.mjs):
// the core has no table of its own and rejects a block with a missing type or field. Vehicle-to-vehicle crashes only: pedestrians and
// riders are plain rigid bodies in Task 5a. Task 5b (this file) adds the pedestrian ragdoll and the motorcycle rider: the PhysicsWorld is kept
// across traffic steps (it owns those bodies' state), and its ragdolls() and riders() rows become observation.ragdolls[] and
// observation.riders[] plus the event rider_outcome. The effect kind of each body type is carried by the package (register K-92).
// Mapping from the legacy fields to the PhysicsWorld rows: docs/superpowers/research/2026-12-09-v06-t5a-mapping.md.

#include <array>
#include <cstddef>
#include <cstdint>
#include <functional>
#include <map>
#include <memory>
#include <string>
#include <vector>

struct yyjson_val;
struct yyjson_mut_doc;
struct yyjson_mut_val;

namespace junction {
class PhysicsWorld;
}

namespace junction::world {

struct Agent;
struct Pose;
struct VehicleProfile;
struct WorldEvent;
class World;

constexpr std::size_t crash_spec_fields = 24;

struct CrashPhysicsConfig {
    bool present = false;
    std::map<std::string, std::array<double, crash_spec_fields>> specs;  // by corridor vehicle type, VehicleState::Spec order
    double mu_peak = 0, mu_slide = 0;
    bool lying_bounds = false;                // lying_bounds = "ragdoll-v1" (V7-04): a settled ragdoll's occupancy box is its real joint extent
    std::map<std::string, int> effect_kinds;  // PhysicsWorld effect kind by body type (the six traffic types and "pedestrian"), K-92
};

// Throws std::runtime_error "closed_loop.crash_physics: ..." for an unknown key or version, a missing vehicle type, spec field or
// environment value, or a non-numeric value.
CrashPhysicsConfig parse_crash_physics(yyjson_val* block);

// A rider who has left the bike (PhysicsWorld::riders(), the vocabulary of physics/native-world.js riders()).
struct CrashRiderRow {
    std::string id, vehicle_id, outcome, phase;
    std::array<double, 3> position{}, velocity{};
    double yaw = 0, pitch = 0, roll = 0, airtime = 0;
};

// A struck pedestrian (PhysicsWorld::ragdolls(): five joint points, foot to head, and the solver clock).
struct CrashRagdollRow {
    std::string id;
    double height = 0, mass = 0, heading = 0, ground_z = 0;
    bool settled = false, miss = false;
    double time = 0, clock = 0, start_time = 0, contact_time = -1, peak_speed = 0;
    std::array<std::array<double, 3>, 5> points{}, previous{};
    bool has_footprint = false;  // lying_bounds on and settled: the box the pedestrian occupies (joint points plus radii)
    std::array<double, 3> footprint_min{}, footprint_max{};
};

// What survives from one traffic step to the next. World::fork copies it: the PhysicsWorld holds the ragdoll and rider state, is not
// copyable, and so is not copied. A copy of a state with live bodies is `orphaned` and refuses to step (a loud failure, never a silent loss).
struct CrashState {
    CrashState() = default;
    CrashState(const CrashState& other);
    CrashState& operator=(const CrashState& other);
    CrashState(CrashState&&) noexcept = default;
    CrashState& operator=(CrashState&&) noexcept = default;
    ~CrashState();

    std::map<std::string, std::array<double, 9>> dynamics;  // tyre slip, steer, pitch and roll state by vehicle id
    double impact_loss_j = 0;     // PhysicsWorld accounting: energy dissipated by impacts (contact rows of mode 0)
    double sustained_loss_j = 0;  // and by sustained resting contacts (mode 6)
    std::shared_ptr<junction::PhysicsWorld> world;  // kept across steps, created on the first step
    std::vector<CrashRagdollRow> ragdolls;
    std::vector<CrashRiderRow> riders;   // phase != attached
    std::map<std::string, std::pair<std::string, std::string>> decided;  // rider outcome and phase last reported, by vehicle id
    bool live = false;       // a ragdoll is still moving or a rider is airborne or sliding: the world must keep stepping
    bool orphaned = false;   // copied while live
};

// Repo values the adapter reuses without copying them (register K-28); built by the traffic world.
struct CrashHooks {
    double (*mass)(const std::string& type);
    std::array<double, 3> (*stiffness)(const std::string& type, int zone);  // a, b, max crush of a body zone (front, rear, left, right)
    std::string (*severity)(double delta_v);
    double (*height)(const VehicleProfile& profile);
    double restitution;
    double friction;
    int substeps;
};

// A traffic agent that moved this step and has not collided: a candidate to be hit by a crashed vehicle.
struct CrashStepped {
    const Agent* agent;
    const Pose* start;
    const Pose* end;
    bool excluded;  // already promoted, or in a tolerated_touch pair this step
};

// Writes `ragdolls` and `riders` onto the observation object `root` when there are rows (nothing is written otherwise).
void write_crash_rows(yyjson_mut_doc* doc, yyjson_mut_val* root, const std::vector<CrashRiderRow>& riders, const std::vector<CrashRagdollRow>& ragdolls);

struct CrashPhysics {
    // The rows of the last step, for the persons that still exist as physics actors.
    static void observe(const World& world, const CrashState& state, std::vector<CrashRiderRow>& riders, std::vector<CrashRagdollRow>& ragdolls);
    // True while the person with this id is a ragdoll: the physics world owns the pose, a feed row is ignored.
    static bool ragdolling(const CrashState& state, const std::string& id);

    // Replaces the substep loop of the legacy post-crash path. `promote(i)` turns stepped agent i into a physics actor and returns its
    // index; the adapter calls it for every stepped agent a contact touched, then overwrites the actor with the solved state.
    static void step(World& world, const CrashPhysicsConfig& config, CrashState& state, const std::vector<CrashStepped>& stepped,
        double dt, int64_t origin_ns, const CrashHooks& hooks, const std::function<std::size_t(std::size_t)>& promote,
        std::vector<WorldEvent>& events);
};

}  // namespace junction::world
