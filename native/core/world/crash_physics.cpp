#include "world/crash_physics.h"

#include "../ragdoll.h"
#include "../world.h"  // junction::PhysicsWorld (the top-level physics world; "world.h" would find the traffic world's header)
#include "world/world.h"
#include "yyjson.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <set>
#include <stdexcept>

namespace junction::world {
namespace {

constexpr const char* kVersion = "world-v1";
constexpr const char* kTypes[] = {"car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle"};
// VehicleState::Spec order (native/core/vehicle.h), the package keys of research/crash-physics-specs.mjs.
constexpr const char* kSpecKeys[crash_spec_fields] = {"mass", "inertia", "a", "b", "wheelbase", "track", "cg_height", "front",
    "max_steer", "steer_rate", "power", "brake_front", "drive_front", "lean", "cda", "rolling", "cornering_front", "cornering_rear",
    "pitch_stiffness", "pitch_damping", "pitch_inertia", "roll_stiffness", "roll_damping", "roll_inertia"};
constexpr std::size_t kSpecMass = 0, kSpecInertia = 1, kSpecA = 2, kSpecB = 3, kSpecTrack = 5, kSpecMaxSteer = 8, kSpecLean = 13;

// The rest rule of the legacy post-crash path (world.cpp:7050): below both thresholds the vehicle stops (register K-28).
constexpr double kRestSpeedMps = 0.05;
constexpr double kRestYawRateRadS = 0.02;

[[noreturn]] void fail(const std::string& message) { throw std::runtime_error("closed_loop.crash_physics: " + message); }

double wrap_angle(double angle) noexcept { return std::atan2(std::sin(angle), std::cos(angle)); }

double number(yyjson_val* object, const char* key, const std::string& where) {
    yyjson_val* value = yyjson_obj_get(object, key);
    if (!value || !yyjson_is_num(value) || !std::isfinite(yyjson_get_num(value))) fail(where + ": missing field " + key);
    return yyjson_get_num(value);
}

// Row layouts shared with physics/native-world.js (CONTACT_STRIDE 41, BODY_STRIDE 19) and physics/native-vehicle.js (VEHICLE_INPUT 64).
constexpr std::size_t kHeader = 5;
constexpr const char* kZones[] = {"front", "rear", "left", "right"};

struct Slot {
    enum Kind { Actor, Object, Stepped } kind;
    std::size_t index;  // into physics_actors_, physics_objects_ or the stepped list
    std::string id, type;
    bool fixed = false;
    bool vehicle = false;
    bool person = false;
    std::array<double, physics_body_stride> body{};
    std::array<double, physics_damage_input> damage{};
    const std::array<double, crash_spec_fields>* spec = nullptr;
    double mass = 0;
};

}  // namespace

CrashState::CrashState(const CrashState& other)
    : dynamics(other.dynamics), impact_loss_j(other.impact_loss_j), sustained_loss_j(other.sustained_loss_j), ragdolls(other.ragdolls),
      riders(other.riders), decided(other.decided), live(other.live), orphaned(other.orphaned || !other.ragdolls.empty() || !other.decided.empty()) {}

CrashState& CrashState::operator=(const CrashState& other) {
    if (this != &other) *this = CrashState(other);
    return *this;
}

CrashState::~CrashState() = default;

void write_crash_rows(yyjson_mut_doc* doc, yyjson_mut_val* root, const std::vector<CrashRiderRow>& riders, const std::vector<CrashRagdollRow>& ragdolls) {
    const auto zero = [](double v) { return v == 0.0 ? 0.0 : v; };
    const auto add_vec = [&](yyjson_mut_val* parent, const char* key, const std::array<double, 3>& v) {
        auto* arr = yyjson_mut_obj_add_arr(doc, parent, key);
        for (const double c : v) yyjson_mut_arr_add_real(doc, arr, zero(c));
    };
    if (!ragdolls.empty()) {  // physics/ragdoll.js readState order; the body bounds are projected by the display (mapping doc 7.5)
        auto* rows = yyjson_mut_obj_add_arr(doc, root, "ragdolls");
        for (const auto& r : ragdolls) {
            auto* item = yyjson_mut_arr_add_obj(doc, rows);
            yyjson_mut_obj_add_strcpy(doc, item, "id", r.id.c_str());
            yyjson_mut_obj_add_real(doc, item, "height_m", r.height);
            yyjson_mut_obj_add_real(doc, item, "mass_kg", r.mass);
            yyjson_mut_obj_add_real(doc, item, "heading_rad", zero(r.heading));
            yyjson_mut_obj_add_real(doc, item, "ground_z_m", zero(r.ground_z));
            yyjson_mut_obj_add_str(doc, item, "physics_state", r.settled ? "settled" : "moving");
            yyjson_mut_obj_add_real(doc, item, "time_s", zero(r.time));
            yyjson_mut_obj_add_real(doc, item, "clock_s", zero(r.clock));
            yyjson_mut_obj_add_real(doc, item, "start_time_s", zero(r.start_time));
            yyjson_mut_obj_add_bool(doc, item, "miss", r.miss);
            if (r.contact_time < 0) yyjson_mut_obj_add_null(doc, item, "contact_time_s");
            else yyjson_mut_obj_add_real(doc, item, "contact_time_s", zero(r.contact_time));
            yyjson_mut_obj_add_real(doc, item, "peak_speed_mps", zero(r.peak_speed));
            if (r.has_footprint) {
                auto* box = yyjson_mut_obj_add_obj(doc, item, "footprint_m");
                add_vec(box, "min", r.footprint_min);
                add_vec(box, "max", r.footprint_max);
            }
            for (const auto* chain : {&r.points, &r.previous}) {
                auto* points = yyjson_mut_obj_add_arr(doc, item, chain == &r.points ? "points_m" : "previous_points_m");
                for (const auto& p : *chain) {
                    auto* point = yyjson_mut_arr_add_arr(doc, points);
                    for (const double c : p) yyjson_mut_arr_add_real(doc, point, zero(c));
                }
            }
        }
    }
    if (!riders.empty()) {  // the vocabulary of physics/native-world.js riders()
        auto* rows = yyjson_mut_obj_add_arr(doc, root, "riders");
        for (const auto& r : riders) {
            auto* item = yyjson_mut_arr_add_obj(doc, rows);
            yyjson_mut_obj_add_strcpy(doc, item, "id", r.id.c_str());
            yyjson_mut_obj_add_str(doc, item, "type", "pedestrian");
            yyjson_mut_obj_add_strcpy(doc, item, "source_vehicle_id", r.vehicle_id.c_str());
            yyjson_mut_obj_add_str(doc, item, "rider_role", "operator");
            yyjson_mut_obj_add_strcpy(doc, item, "outcome", r.outcome.c_str());
            yyjson_mut_obj_add_strcpy(doc, item, "phase", r.phase.c_str());
            yyjson_mut_obj_add_str(doc, item, "physics_state", r.phase == "rest" ? "settled" : "moving");
            add_vec(item, "position_m", r.position);
            add_vec(item, "velocity_mps", r.velocity);
            yyjson_mut_obj_add_real(doc, item, "yaw_rad", zero(r.yaw));
            yyjson_mut_obj_add_real(doc, item, "pitch_rad", zero(r.pitch));
            yyjson_mut_obj_add_real(doc, item, "roll_rad", zero(r.roll));
            yyjson_mut_obj_add_real(doc, item, "airtime_s", zero(r.airtime));
        }
    }
}

bool CrashPhysics::ragdolling(const CrashState& state, const std::string& id) {
    return std::any_of(state.ragdolls.begin(), state.ragdolls.end(), [&](const CrashRagdollRow& row) { return row.id == id; });
}

void CrashPhysics::observe(const World& world, const CrashState& state, std::vector<CrashRiderRow>& riders, std::vector<CrashRagdollRow>& ragdolls) {
    const auto has_actor = [&](const std::string& id) {
        return std::any_of(world.physics_actors_.begin(), world.physics_actors_.end(), [&](const auto& pa) { return pa.id == id; });
    };
    for (const auto& row : state.ragdolls) if (has_actor(row.id)) ragdolls.push_back(row);
    for (const auto& row : state.riders) if (has_actor(row.vehicle_id)) riders.push_back(row);
}

CrashPhysicsConfig parse_crash_physics(yyjson_val* block) {
    if (!yyjson_is_obj(block)) fail("expected object");
    CrashPhysicsConfig config;
    config.present = true;
    bool has_version = false;
    yyjson_val* specs = nullptr;
    yyjson_val* environment = nullptr;
    yyjson_val* kinds = nullptr;
    std::size_t idx = 0, max = 0;
    yyjson_val* key = nullptr;
    yyjson_val* val = nullptr;
    yyjson_obj_foreach(block, idx, max, key, val) {
        const std::string k(yyjson_get_str(key), yyjson_get_len(key));
        if (k == "version") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != kVersion) fail("unsupported version");
            has_version = true;
        } else if (k == "vehicle_specs") {
            specs = val;
        } else if (k == "environment") {
            environment = val;
        } else if (k == "effect_kinds") {
            kinds = val;
        } else if (k == "lying_bounds") {
            if (!yyjson_is_str(val) || std::string(yyjson_get_str(val), yyjson_get_len(val)) != "ragdoll-v1") fail("lying_bounds must be \"ragdoll-v1\"");
            config.lying_bounds = true;
        } else {
            fail("unsupported " + k);
        }
    }
    if (!has_version) fail("missing version");
    if (!yyjson_is_obj(specs)) fail("missing vehicle_specs");
    for (const char* type : kTypes) {
        if (!yyjson_is_obj(yyjson_obj_get(specs, type))) fail(std::string("vehicle_specs: missing vehicle type ") + type);
    }
    yyjson_obj_foreach(specs, idx, max, key, val) {
        const std::string type(yyjson_get_str(key), yyjson_get_len(key));
        if (!yyjson_is_obj(val)) fail("vehicle_specs: missing vehicle type " + type);
        auto& row = config.specs[type];
        for (std::size_t i = 0; i < crash_spec_fields; ++i) row[i] = number(val, kSpecKeys[i], "vehicle_specs." + type);
    }
    if (!yyjson_is_obj(environment)) fail("missing environment");
    yyjson_val* surface = yyjson_obj_get(environment, "surface");
    if (!yyjson_is_str(surface) || std::string(yyjson_get_str(surface), yyjson_get_len(surface)) != "dry") {
        fail("environment: surface must be dry");
    }
    config.mu_peak = number(environment, "mu_peak", "environment");
    config.mu_slide = number(environment, "mu_slide", "environment");
    if (!(config.mu_peak > 0) || !(config.mu_slide > 0)) fail("environment: mu_peak and mu_slide must be positive");
    if (!yyjson_is_obj(kinds)) fail("missing effect_kinds");
    for (const char* type : {"car", "motorcycle", "bicycle", "bus", "heavy_vehicle", "articulated_vehicle", "pedestrian"}) {
        yyjson_val* kind = yyjson_obj_get(kinds, type);
        if (!kind) fail(std::string("effect_kinds: missing ") + type);
        const double value = yyjson_is_num(kind) ? yyjson_get_num(kind) : -1.0;
        if (!(value >= 0 && value <= 7) || value != std::floor(value)) fail(std::string("effect_kinds: ") + type + " must be an integer from 0 to 7");
        config.effect_kinds[type] = static_cast<int>(value);
    }
    return config;
}

void CrashPhysics::step(World& world, const CrashPhysicsConfig& config, CrashState& state, const std::vector<CrashStepped>& stepped,
    double dt, int64_t origin_ns, const CrashHooks& hooks, const std::function<std::size_t(std::size_t)>& promote,
    std::vector<WorldEvent>& events) {
    if (state.orphaned) throw std::logic_error("crash_physics: a copy of a world with live ragdolls or riders cannot step");
    auto& actors = world.physics_actors_;
    auto& objects = world.physics_objects_;
    const auto spec_for = [&](const std::string& type) -> const std::array<double, crash_spec_fields>& {
        const auto found = config.specs.find(type);
        if (found == config.specs.end()) fail("vehicle_specs: no spec for vehicle type " + type);
        return found->second;
    };

    // 1. The bodies of this step, in a fixed order: physics actors, physics objects, then the agents that may be hit.
    std::vector<Slot> slots;
    slots.reserve(actors.size() + objects.size() + stepped.size());
    const auto place = [&](Slot& slot, const Vec3& position, double yaw, double vx, double vy, double rate, double length, double width,
                           double height, double mass, double inertia) {
        auto& row = slot.body;
        row = {1, position[0], position[1], position[2], yaw, vx, vy, 0, rate, length, width, height,
            slot.fixed ? 0.0 : 1 / mass, slot.fixed ? 0.0 : 1 / inertia, slot.fixed ? 1.0 : 0.0, -1, 0, config.mu_slide, 0};
    };
    const auto equip = [&](Slot& slot, double mass, double inertia, const std::array<double, 4 * 3>& stiffness,
                           const std::array<double, 4>& crush, const std::array<double, 4>& energy,
                           const std::array<double, 4>& width_energy, double max_delta_v, double impacts, bool disabled) {
        slot.vehicle = true;
        slot.spec = &spec_for(slot.type);
        const auto& spec = *slot.spec;
        auto& d = slot.damage;
        d = {1, 0, mass, inertia, spec[kSpecA], spec[kSpecB], spec[kSpecTrack], spec[kSpecMaxSteer], spec[kSpecLean] != 0 ? 1.0 : 0.0,
            0, 0, 0, 0, 0, -1, -1, -1, -1};
        std::copy(stiffness.begin(), stiffness.end(), d.begin() + 18);
        std::copy(crush.begin(), crush.end(), d.begin() + 30);
        std::copy(energy.begin(), energy.end(), d.begin() + 34);
        std::copy(width_energy.begin(), width_energy.end(), d.begin() + 38);
        d[42] = 0;
        d[43] = max_delta_v;
        d[44] = impacts;
        d[45] = disabled ? 1.0 : 0.0;
        slot.mass = mass;
    };
    const auto stiffness_of = [&](const std::string& type) {
        std::array<double, 12> rows{};
        for (int zone = 0; zone < 4; ++zone) {
            const auto row = hooks.stiffness(type, zone);
            std::copy(row.begin(), row.end(), rows.begin() + zone * 3);
        }
        return rows;
    };
    const std::array<double, 4> none{};
    for (std::size_t i = 0; i < actors.size(); ++i) {
        const auto& pa = actors[i];
        Slot slot{Slot::Actor, i, pa.id, pa.type};
        slot.fixed = !pa.internal_physics;  // an external body is owned by its feed: an immovable obstacle here
        slot.person = pa.type == "pedestrian";
        // A person is a movable body (the PhysicsWorld starts a ragdoll only on a body that is not fixed); it does not spin (register K-92).
        if (slot.person) slot.fixed = false;
        const double height = hooks.height(pa.profile);
        const bool still = slot.fixed;
        place(slot, pa.position_m, pa.yaw_rad, still ? 0.0 : pa.velocity_mps[0], still ? 0.0 : pa.velocity_mps[1],
            still ? 0.0 : slot.person ? 0.0 : pa.yaw_rate_rad_s, pa.profile.length_m, pa.profile.width_m, height, pa.mass_kg, pa.inertia_kg_m2);
        if (slot.person) {
            slot.body[13] = 0;  // InvInertia
            if (CrashPhysics::ragdolling(state, pa.id)) slot.body[0] = 0;  // the PhysicsWorld owns the pose of a ragdoll
        }
        if (pa.internal_physics) {
            const auto& g = pa.damage;
            equip(slot, pa.mass_kg, pa.inertia_kg_m2, stiffness_of(pa.type), {g.crush_front, g.crush_rear, g.crush_left, g.crush_right},
                {g.energy_front, g.energy_rear, g.energy_left, g.energy_right},
                {g.width_energy_front, g.width_energy_rear, g.width_energy_left, g.width_energy_right}, g.max_delta_v_mps,
                static_cast<double>(g.impacts), g.disabled);
        }
        slots.push_back(std::move(slot));
    }
    for (std::size_t i = 0; i < objects.size(); ++i) {
        const auto& obj = objects[i];
        Slot slot{Slot::Object, i, obj.id, "object"};
        slot.fixed = true;
        place(slot, obj.position_m, obj.yaw_rad, 0, 0, 0, obj.length_m, obj.width_m, obj.height_m, 1, 1);
        slots.push_back(std::move(slot));
    }
    for (std::size_t i = 0; i < stepped.size(); ++i) {
        if (stepped[i].excluded) continue;
        const auto& agent = *stepped[i].agent;
        const auto& from = *stepped[i].start;
        const auto& to = *stepped[i].end;
        Slot slot{Slot::Stepped, i, agent.id, agent.type};
        const double mass = hooks.mass(agent.type);
        const double inertia = mass * (agent.profile.length_m * agent.profile.length_m + agent.profile.width_m * agent.profile.width_m) / 12.0;
        place(slot, from.position_m, from.yaw_rad, (to.position_m[0] - from.position_m[0]) / dt, (to.position_m[1] - from.position_m[1]) / dt,
            wrap_angle(to.yaw_rad - from.yaw_rad) / dt, agent.profile.length_m, agent.profile.width_m, hooks.height(agent.profile), mass, inertia);
        equip(slot, mass, inertia, stiffness_of(agent.type), none, none, none, 0, 0, false);
        slots.push_back(std::move(slot));
    }

    // 2. One PhysicsWorld step: tyres on, every vehicle a wreck without driver input, accounting on, no deformation or detaching.
    if (!state.world) state.world = std::make_shared<PhysicsWorld>();
    PhysicsWorld& world_step = *state.world;
    std::vector<std::u16string> ids;
    ids.reserve(slots.size());
    for (const auto& slot : slots) ids.emplace_back(slot.id.begin(), slot.id.end());
    world_step.set_ids(ids);
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (slots[i].kind == Slot::Object) continue;
        const auto kind = config.effect_kinds.find(slots[i].type);
        if (kind != config.effect_kinds.end()) world_step.set_effect_kind(i, kind->second);
    }
    std::vector<double> bodies(slots.size() * physics_body_stride), tyres(slots.size() * vehicle_input_stride, 0.0);
    for (std::size_t i = 0; i < slots.size(); ++i) {
        const auto& slot = slots[i];
        std::copy(slot.body.begin(), slot.body.end(), bodies.begin() + i * physics_body_stride);
        if (slot.vehicle) {
            world_step.set_damage(i, slot.damage.data(), slot.damage.size());
            double* row = tyres.data() + i * vehicle_input_stride;
            std::size_t at = 0;
            row[at++] = 1;
            for (const double value : *slot.spec) row[at++] = value;
            const auto known = state.dynamics.find(slot.id);
            for (std::size_t j = 0; j < 9; ++j) row[at++] = known == state.dynamics.end() ? 0.0 : known->second[j];
            for (const double value : {config.mu_peak, config.mu_slide, 0.0, 0.0, 0.0, 0.0}) row[at++] = value;  // road, grade, wind, ABS off
            for (const double value : {0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0}) row[at++] = value;  // control: none; disabled
            row[at++] = std::numeric_limits<double>::quiet_NaN();                                // no steering fault
            for (int corner = 0; corner < 4; ++corner) for (const double value : {0.0, 1.0, 0.0, 0.0}) row[at++] = value;
        } else if (slot.person) {
            const std::array<double, physics_damage_input> person{0, 1};
            world_step.set_damage(i, person.data(), person.size());
        }
    }
    world_step.sync(bodies.data());
    world_step.sync_vehicles(tyres.data());
    const double config_rows[] = {1, 0, 0, 0, 0, 0};  // damage on, deform off, detach off, time 0, origin 0
    world_step.begin_step(hooks.restitution, hooks.friction, true, nullptr, 0, config_rows);
    const auto& rows = world_step.step_world(dt, dt / hooks.substeps, true);

    // 3. Contact rows become the traffic world's contact events; the ledger accumulates the PhysicsWorld accounting.
    std::set<std::size_t> touched;
    for (std::size_t at = kHeader; at + physics_contact_stride <= rows.size(); at += physics_contact_stride) {
        const double* row = rows.data() + at;
        const int mode = static_cast<int>(row[0]);
        if (mode == 6) state.sustained_loss_j += row[13];
        if (mode == 0 || mode == 1 || mode == 2 || mode == 6) {
            touched.insert(static_cast<std::size_t>(row[1]));
            touched.insert(static_cast<std::size_t>(row[2]));
        }
        if (mode != 0) continue;
        state.impact_loss_j += row[13];
        WorldEvent ev;
        ev.type = "contact";
        ev.is_contact = true;
        ev.agent_ids = {slots[static_cast<std::size_t>(row[1])].id, slots[static_cast<std::size_t>(row[2])].id};
        ev.has_position = true;
        ev.position_m = Vec3{row[4], row[5], row[6]};
        const double length = std::hypot(row[7], row[8]);
        if (length > 0.0) {
            ev.has_normal_xy = true;
            ev.normal_xy = {row[7] / length, row[8] / length};
        }
        static const char* const kinds[] = {"object", "pedestrian", "rear_end", "head_on", "side"};
        ev.kind = kinds[static_cast<int>(row[15])];
        ev.contact_time_ns = origin_ns + static_cast<int64_t>(std::llround(row[3] * 1e9));
        ev.relative_speed_mps = row[14];
        ev.has_closing_speed = true;
        ev.closing_speed_mps = row[12];
        ev.has_normal_impulse = true;
        ev.normal_impulse_ns = row[10];
        ev.has_tangent_impulse = true;
        ev.tangent_impulse_ns = row[11];
        ev.has_dissipated_energy = true;
        ev.dissipated_energy_j = row[13];
        double max_dv = 0.0;
        for (int side = 0; side < 2; ++side) {
            const double* d = row + 29 + side * 6;
            ExternalPhysicsContactDamage& out = ev.contact_damage[static_cast<std::size_t>(side)];
            if (d[0] == 0.0) continue;
            out.present = true;
            out.zone = kZones[static_cast<int>(d[0]) - 1];
            out.crush_m = d[1];
            out.energy_j = d[2];
            out.delta_v_mps = d[3];
            out.disabled = d[4] != 0.0;
            out.has_newly_disabled = true;
            out.newly_disabled = d[5] != 0.0;
            max_dv = std::max(max_dv, d[3]);
        }
        if (max_dv > 0.0) ev.severity = hooks.severity(max_dv);
        ev.has_contact_damage = true;
        events.push_back(std::move(ev));
    }

    // 4. The agents a contact touched become physics actors; the solved state overwrites the actors.
    std::vector<double> solved(slots.size() * physics_body_stride), output(slots.size() * vehicle_output_stride, 0.0);
    world_step.read(solved.data());
    world_step.read_vehicles(output.data());
    std::vector<std::size_t> actor_of(slots.size(), std::numeric_limits<std::size_t>::max());
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (slots[i].kind == Slot::Actor) actor_of[i] = slots[i].index;
        else if (slots[i].kind == Slot::Stepped && touched.count(i)) actor_of[i] = promote(slots[i].index);
    }
    std::vector<double> changes = world_step.damage_changes();
    for (std::size_t i = 0; i < slots.size(); ++i) {
        if (actor_of[i] == std::numeric_limits<std::size_t>::max() || !slots[i].vehicle) continue;
        auto& pa = actors[actor_of[i]];
        if (!pa.internal_physics) continue;
        const double* now = solved.data() + i * physics_body_stride + 1;  // x y z yaw vx vy vz r
        pa.position_m = Vec3{now[0], now[1], now[2]};
        pa.yaw_rad = wrap_angle(now[3]);
        double vx = now[4], vy = now[5], rate = now[7];
        if (std::hypot(vx, vy) <= kRestSpeedMps && std::abs(rate) <= kRestYawRateRadS) vx = vy = rate = 0.0;
        pa.velocity_mps = Vec3{vx, vy, 0.0};
        pa.yaw_rate_rad_s = rate;
        if (vx != 0.0 || vy != 0.0 || rate != 0.0) pa.moving = true;
        const double* tyre = output.data() + i * vehicle_output_stride;
        if (tyre[0] != 0.0) std::copy(tyre + 1, tyre + 10, state.dynamics[slots[i].id].begin());
    }
    for (std::size_t at = 0; at < changes.size();) {
        const std::size_t body = static_cast<std::size_t>(changes[at]);
        const double* d = changes.data() + at + 1;  // mass inertia disabled dv peak impacts detached bent version geometry parts
        const double* crush = d + 11 + 4;
        const double* energy = crush + 4;
        const double* width_energy = energy + 4;
        if (d[9] != 0.0 || d[10] != 0.0) throw std::logic_error("crash_physics: unexpected geometry or part change");
        at += 1 + 11 + 16;
        for (int face = 0; face < 4; ++face) at += 1 + static_cast<std::size_t>(changes[at]) * 3;
        if (actor_of[body] == std::numeric_limits<std::size_t>::max()) continue;
        auto& pa = actors[actor_of[body]];
        auto& g = pa.damage;
        double* const crush_field[] = {&g.crush_front, &g.crush_rear, &g.crush_left, &g.crush_right};
        double* const energy_field[] = {&g.energy_front, &g.energy_rear, &g.energy_left, &g.energy_right};
        double* const width_field[] = {&g.width_energy_front, &g.width_energy_rear, &g.width_energy_left, &g.width_energy_right};
        double* const share_field[] = {&g.front, &g.rear, &g.left, &g.right};
        for (int zone = 0; zone < 4; ++zone) {
            *crush_field[zone] = crush[zone];
            *energy_field[zone] = energy[zone];
            *width_field[zone] = width_energy[zone];
            *share_field[zone] = std::min(1.0, crush[zone] / hooks.stiffness(pa.type, zone)[2]);
        }
        g.max_delta_v_mps = d[4];
        g.impacts = static_cast<int64_t>(d[5]);
        g.severity = hooks.severity(g.max_delta_v_mps);
        g.disabled = g.disabled || d[2] != 0.0;
    }

    // 5. Ragdolls and riders (Task 5b): the persistent world's rows become the stream rows and events.
    static const char* const outcomes[] = {"stayed", "fell_with_bike", "thrown_over", "thrown_aside"};
    static const char* const phases[] = {"attached", "airborne", "sliding", "rest"};
    state.live = false;
    state.ragdolls.clear();
    constexpr std::size_t kRagdollRow = 5 + 37;  // index, height, mass, heading, ground z, then the PedestrianImpact state
    const auto ragdoll_rows = world_step.ragdolls();
    for (std::size_t at = 0; at + kRagdollRow <= ragdoll_rows.size(); at += kRagdollRow) {
        const double* r = ragdoll_rows.data() + at;
        const std::size_t body = static_cast<std::size_t>(r[0]);
        CrashRagdollRow row;
        row.id = slots[body].id;
        row.height = r[1];
        row.mass = r[2];
        row.heading = r[3];
        row.ground_z = r[4];
        const double* v = r + 5;  // time, clock, start, miss, settled, contact time, peak speed, five points, five previous points
        row.time = v[0];
        row.clock = v[1];
        row.start_time = v[2];
        row.miss = v[3] != 0.0;
        row.settled = v[4] != 0.0;
        row.contact_time = v[5];
        row.peak_speed = v[6];
        for (std::size_t i = 0; i < 5; ++i) {
            for (std::size_t axis = 0; axis < 3; ++axis) {
                row.points[i][axis] = v[7 + i * 3 + axis];
                row.previous[i][axis] = v[22 + i * 3 + axis];
            }
        }
        if (!row.settled) state.live = true;
        if (slots[body].kind == Slot::Actor) {  // the pedestrian follows its body (the events are the ones of a fed pedestrian)
            auto& pa = actors[slots[body].index];
            const double* now = solved.data() + body * physics_body_stride + 1;
            const bool was_moving = pa.moving;
            pa.position_m = Vec3{now[0], now[1], now[2]};
            pa.yaw_rad = now[3];
            pa.velocity_mps = Vec3{now[4], now[5], now[6]};
            pa.moving = !row.settled;
            if (config.lying_bounds && row.settled) {  // V7-04: the real body, the extent of the five joint points plus their radii
                const auto radii = ragdoll_radii();
                const double scale = row.height / 1.75;
                for (std::size_t axis = 0; axis < 3; ++axis) {
                    row.footprint_min[axis] = std::numeric_limits<double>::infinity();
                    row.footprint_max[axis] = -std::numeric_limits<double>::infinity();
                    for (std::size_t j = 0; j < 5; ++j) {
                        row.footprint_min[axis] = std::min(row.footprint_min[axis], row.points[j][axis] - radii[j] * scale);
                        row.footprint_max[axis] = std::max(row.footprint_max[axis], row.points[j][axis] + radii[j] * scale);
                    }
                }
                row.has_footprint = true;
                const Vec3 centre{(row.footprint_min[0] + row.footprint_max[0]) / 2, (row.footprint_min[1] + row.footprint_max[1]) / 2, row.footprint_min[2]};
                world.project_box(centre, 0.0, row.footprint_max[0] - row.footprint_min[0], row.footprint_max[1] - row.footprint_min[1],
                    row.footprint_max[2] - row.footprint_min[2], pa.occupied, pa.blocked_lane_ids);
            } else {
                world.project_box(pa.position_m, pa.yaw_rad, pa.profile.length_m, pa.profile.width_m, hooks.height(pa.profile), pa.occupied, pa.blocked_lane_ids);
            }
            if (pa.moving || was_moving) {
                WorldEvent ev;
                ev.type = pa.moving ? "pedestrian_physics_motion" : "pedestrian_physics_settled";
                ev.agent_id = pa.id;
                ev.has_position = true;
                ev.position_m = pa.position_m;
                ev.blocked_lane_ids = pa.blocked_lane_ids;
                events.push_back(std::move(ev));
            }
        }
        state.ragdolls.push_back(std::move(row));
    }
    state.riders.clear();
    std::set<std::string> riding;
    constexpr std::size_t kRiderRow = 13;  // index, outcome, phase, x, y, z, yaw, vx, vy, vz, pitch, roll, airtime
    const auto rider_rows = world_step.riders();
    for (std::size_t at = 0; at + kRiderRow <= rider_rows.size(); at += kRiderRow) {
        const double* r = rider_rows.data() + at;
        const auto& bike = slots[static_cast<std::size_t>(r[0])];
        const std::string outcome = outcomes[static_cast<int>(r[1])], phase = phases[static_cast<int>(r[2])];
        const auto known = state.decided.find(bike.id);
        if (known == state.decided.end() || known->second.first != outcome) {
            WorldEvent ev;
            ev.type = "rider_outcome";
            ev.agent_id = bike.id;
            ev.agent_type = bike.type;
            ev.rider_outcome = outcome;
            ev.has_position = true;
            ev.position_m = Vec3{r[3], r[4], r[5]};
            events.push_back(std::move(ev));
        }
        state.decided[bike.id] = {outcome, phase};
        riding.insert(bike.id);
        if (r[2] == 0.0) continue;  // a rider who stayed on the bike has no row of their own
        if (r[2] == 1.0 || r[2] == 2.0) state.live = true;
        CrashRiderRow row;
        row.id = bike.id + "-rider";
        row.vehicle_id = bike.id;
        row.outcome = outcome;
        row.phase = phase;
        row.position = {r[3], r[4], r[5]};
        row.yaw = r[6];
        row.velocity = {r[7], r[8], r[9]};
        row.pitch = r[10];
        row.roll = r[11];
        row.airtime = r[12];
        state.riders.push_back(std::move(row));
    }
    for (auto it = state.decided.begin(); it != state.decided.end();) it = riding.count(it->first) ? std::next(it) : state.decided.erase(it);
}

}  // namespace junction::world
