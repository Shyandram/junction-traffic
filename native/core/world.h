#pragma once

#include "broad_phase.h"
#include "sweep.h"
#include "components.h"
#include "ragdoll.h"
#include "rider.h"
#include "vehicle.h"

#include <memory>

#include <array>
#include <map>
#include <string>
#include <vector>

namespace junction {

constexpr std::size_t physics_body_stride = 19;
constexpr std::size_t physics_material_stride = 4;
constexpr std::size_t physics_contact_stride = 41;
constexpr std::size_t physics_damage_input = 50;

// The world owns contact and damage state throughout the rigid substep.
class PhysicsWorld {
public:
    using ContactRow = std::array<double, physics_contact_stride>;

    void set_ids(const std::vector<std::u16string>& ids);
    void sync(const double* states);
    void read(double* states) const;
    void set_effect_kind(std::size_t index, int kind);
    void clear_effects(std::size_t index);
    void start_pedestrian_impact(RagdollSpec spec);
    std::vector<double> advance_pedestrian_impact(double time, bool run, const double* points);
    std::vector<double> ragdolls() const;
    std::vector<double> riders() const;
    void set_shape(std::size_t index, SweepShape shape);
    void set_damage(std::size_t index, const double* data, std::size_t length);
    const std::vector<double>& damage_changes();
    std::size_t size() const noexcept { return bodies_.size(); }

    void begin_step(double restitution, double friction, bool accounting, const double* overrides, std::size_t count, const double* config);
    void sync_vehicles(const double* rows);
    void read_vehicles(double* rows) const;
    bool set_vehicle_faults(std::size_t index, const double* rows, std::size_t count);
    bool step_vehicle(double dt, double time, bool integrate);
    const std::vector<double>& step_world(double dt, double substep, bool tyres);

private:
    enum Field { X, Y, Z, Yaw, VX, VY, VZ, YawRate, Length, Width, Height, InvMass, InvInertia, Static,
        Ignore, Loose, Slide, Convex };
    using Pair = std::pair<std::size_t, std::size_t>;
    struct Material { double restitution, friction; };
    struct Damage {
        std::array<std::array<double, 3>, 4> stiffness{};
        std::array<double, 4> crush{}, energy{}, width_energy{}, pressure{};
        double delta_v = 0, max_delta_v = 0, impacts = 0;
        bool enabled = false, pedestrian = false, disabled = false, bent = false;
        std::array<double, 3> wheel_part{};
        double mass = 0, inertia = 0, a = 0, b = 0, track = 0, max_steer = 0;
        bool lean = false;
        unsigned detached = 0;
        double length = 0, width = 0, version = 0;
        bool structural = false, geometry_changed = false, parts_changed = false, changed = false;
        std::array<std::vector<double>, 4> stations;
        std::array<double, structural_component_size> parts{};
    };
    struct Body {
        std::u16string id;
        std::array<double, physics_body_stride - 1> state{};
        SweepShape shape;
        std::unique_ptr<Damage> damage;
        std::unique_ptr<VehicleState> vehicle;
        int effect_kind = -1; // Front profile index, or a special body kind.
        std::unique_ptr<PedestrianImpact> ragdoll;
        std::unique_ptr<RiderState> rider;

        SweepBody sweep() const noexcept;
        ContactBody contact() const noexcept;
        void apply(const ContactBody& result) noexcept;
    };
    struct Candidate {
        Pair pair;
        std::u16string key;
        bool resolved = false;
    };
    struct Hit {
        std::size_t candidate;
        double at;
        SweepResult geometry;
    };
    struct Sustained {
        SweepResult hit{};
        double energy = 0;
        double impulse = 0;
    };

    using Balance = std::array<double, 5>;
    Balance measure(const Body& body) const;
    void exchange(int kind, const Balance& before, const Balance& after);
    void impact_damage(ContactRow& row, Pair pair, const SweepResult& hit, double energy, double impulse, bool sustained);
    void structural_damage(std::size_t index, int zone, double lx, double ly, double width, double energy, double time);
    void detach_wheel(std::size_t index, unsigned wheel, double time);
    int contact_kind(Pair pair, PlaneVector normal) const;
    void advance_dynamics(double dt, bool tyres);
    std::size_t begin_substep(double dt);
    const std::vector<double>& advance_substep();
    const std::vector<double>& sustained_contacts();
    void move(double dt);
    void sweep_pair(std::size_t index);
    void solve_group();
    void start_rider(Body& bike, const Body& other, PlaneVector toward, double closing, PlaneVector before, PlaneVector after);
    void start_ragdoll(Pair pair, PlaneVector normal, double closing, PlaneVector first, PlaneVector second);
    void separate();
    void sustain(Pair pair, const SweepResult& hit, double jn, double jt, double energy);
    void record(Pair pair, const SweepResult& hit, double jn, double jt, double closing, double energy, double relative);
    Material material_for(Pair pair) const;
    Pair ordered(Pair pair) const;

    std::vector<Body> bodies_;
    std::unique_ptr<PedestrianImpact> pedestrian_impact_;
    Material material_{};
    bool accounting_ = false, damage_enabled_ = false, deform_ = true, detach_ = true;
    double time_ = 0, origin_x_ = 0, origin_y_ = 0;
    std::vector<double> changes_, step_output_;
    std::array<Balance, 4> exchanges_{};
    std::array<bool, 4> exchanged_{};
    std::vector<double> due_faults_;
    std::map<Pair, Material> materials_;
    std::map<Pair, Sustained> sustained_;
    std::vector<double> broad_phase_rows_;
    BroadPhaseScratch broad_phase_;
    std::vector<Candidate> candidates_;
    std::vector<Hit> hits_, group_;
    std::vector<unsigned char> involved_;
    std::vector<ContactBody> contact_bodies_;
    std::vector<GroupContact> constraints_;
    std::vector<double> relative_;
    std::vector<double> output_;
    double dt_ = 0;
    double elapsed_ = 0;
    int iterations_ = 0;
    bool resweep_ = false;
    bool finished_ = true;
};

}  // namespace junction
