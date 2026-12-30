#pragma once

#include "sweep.h"
#include "vehicle.h"

#include <array>
#include <functional>
#include <limits>
#include <optional>

namespace junction {

struct TrailerRollSpec {
    double track, axis_height, inertia, stiffness, damping, maximum_angle, load_sensitivity;
    std::optional<double> collision_floor;
    std::optional<double> center_of_mass_height = std::nullopt;
    bool roll_coupled_hitch = false;
};

enum class TrailerRollPhase { suspension, rocking, grounded };

struct TrailerStaticTilt {
    double suspension_angle;
    std::array<double, 2> wheel_loads;
    bool wheel_lift;
};

// Quasi-static equilibrium of one supported axle group on a tilted table.
// Angle and wheel index use the same left/right convention as TrailerRoll.
std::optional<TrailerStaticTilt> trailer_static_tilt(const TrailerRollSpec& spec, double axle_weight,
    double table_angle) noexcept;

struct StaticTiltSupport {
    double track, weight, axis_height, center_of_mass_height, stiffness, maximum_angle;
};

struct ArticulatedStaticTilt {
    TrailerStaticTilt tractor, trailer;
    double tractor_hitch_moment;
};

// Two equivalent axle groups with prescribed level weights. The hitch transfers
// a pure roll moment before wheel lift. Lift flags mark the limit of the
// supported solution; the clipped loads do not describe motion after lift.
std::optional<ArticulatedStaticTilt> articulated_static_tilt(const StaticTiltSupport& tractor,
    const StaticTiltSupport& trailer, double hitch_stiffness, double table_angle, double hitch_free_angle = 0) noexcept;

struct TrailerRollState {
    double angle = 0, rate = 0, axis_height = 0;
    std::array<double, 2> wheel_loads{};
    std::optional<double> collision_floor;
    TrailerRollPhase phase = TrailerRollPhase::suspension;
    std::array<double, 2> axis_offset{}, axle_offset{};
    double axle_angle = 0;
    bool rollover_enabled = false, over_center = false;
    double axle_track = 0;
    double road_bank = 0;
    std::array<double, 2> contact_pivot() const noexcept;
};

struct TrailerRoadPitch {
    double angle = 0, rate = 0, axle = 0;
    PlaneVector rate_gradient{};
    double rate_yaw_arm = 0;
    double inverse_inertia = 0, axis_height = 0, sprung_inverse_mass = 0;
    double rate_at(PlaneVector velocity, double yaw_rate) const noexcept {
        return rate_gradient.x * velocity.x + rate_gradient.y * velocity.y + rate_yaw_arm * yaw_rate;
    }
    std::array<double, 3> pivot(const TrailerRollState& roll) const noexcept;
    std::array<double, 3> point(const TrailerRollState& roll, std::array<double, 3> local) const noexcept;
    std::array<double, 3> direction(std::array<double, 3> local) const noexcept;
};

SweepBody trailer_roll_footprint(SweepBody body, const TrailerRollState& roll,
    double lower = -std::numeric_limits<double>::infinity(),
    double upper = std::numeric_limits<double>::infinity()) noexcept;
std::optional<std::array<double, 2>> trailer_roll_contact_heights(
    const SweepBody& body, const TrailerRollState& roll, double x, double y, double time, double lower, double upper) noexcept;

class TrailerRoll {
public:
    TrailerRoll(const TrailerRollSpec& spec, double axle_load, const TrailerRollState& previous, double width = 0,
        double height = 0, bool road_contacts = false);

    double angle = 0, rate = 0;
    const TrailerRollSpec& spec() const noexcept { return spec_; }
    double axle_load() const noexcept { return axle_load_; }

    void advance(double dt, double support_ratio = 1, std::optional<std::array<double, 2>> independent_support = std::nullopt) noexcept;
    void project_angle(double change) noexcept;
    void set_road_bank(double bank) noexcept { road_bank_ = bank; }
    void defer_ground_projection() noexcept { defer_ground_projection_ = true; }
    void set_road_slopes(double longitudinal, double lateral, double length) noexcept;
    void project_road_profile(const std::function<double(const TrailerRollState&)>& depth);
    TrailerRollState state() const noexcept;
    double tyre_force(double slip, double axle_stiffness, double friction, double load) const noexcept;
    double energy(bool include_suspension = true) const noexcept;
    double inertia() const noexcept;
    double minimum_inertia() const noexcept;
    double contact_axis_height() const noexcept;
    double contact_axis_lateral() const noexcept;
    double tyre_lever() const noexcept;
    std::array<double, 2> axis_motion(bool supported_roll = false) const noexcept;
    double maximum_axis_vertical_inverse_mass() const noexcept;
    bool grounded() const noexcept { return phase_ == TrailerRollPhase::grounded; }

private:
    void advance_suspension(double dt, double support_ratio, bool allow_lift = true,
        std::optional<std::array<double, 2>> independent_support = std::nullopt) noexcept;
    void advance_rocking(double dt, double support_ratio) noexcept;
    std::array<double, 2> rocking_lever(double travel, double side) const noexcept;
    TrailerRollSpec spec_;
    double axle_load_, moment_limit_;
    TrailerRollPhase phase_;
    bool road_contacts_;
    bool defer_ground_projection_ = false;
    double road_bank_ = 0;
    double lift_angle_ = 0;
    std::array<double, 2> ground_travel_{};
    std::array<std::array<double, 2>, 4> lifted_corners_{};
    double center_lateral_ = 0, center_height_ = 0, pivot_inertia_ = 0, transition_inertia_ = 0;
};

struct VerticalHitchSpec {
    double stiffness, damping;
    double heave_stiffness, heave_damping;
    double pitch_stiffness, pitch_damping, pitch_inertia;
    std::optional<double> collision_floor = std::nullopt;
    bool tractor_suspension_axle_loads = false;
};

struct RollHitchSpec {
    double stiffness, damping, tractor_axis_height;
    double free_angle = 0;
    bool valid() const noexcept;
    double compression(double relative_angle) const noexcept;
    double energy(double relative_angle) const noexcept;
    double torque(double relative_angle, double relative_rate) const noexcept;
    double step_limit(const TrailerRoll& trailer, double tractor_inertia) const noexcept;
    void kick(double tractor_angle, double& tractor_rate, double tractor_inertia, TrailerRoll& trailer, double dt) const noexcept;
};

struct TractorRollState {
    double angle, rate, road_bank, axis_height, deflection;
};

struct TractorSuspensionState {
    double heave = 0, heave_rate = 0, pitch = 0, pitch_rate = 0;
    double pitch_axis_height = 0;
    std::optional<double> collision_floor = std::nullopt;
};

struct ArticulationCab {
    double rear;
    std::optional<double> width = std::nullopt;
    bool spatial_normal = false;
};

SweepBody tractor_pitch_footprint(SweepBody body, const TractorSuspensionState& pitch,
    double lower = -std::numeric_limits<double>::infinity(),
    double upper = std::numeric_limits<double>::infinity(), const ArticulationCab* cab = nullptr) noexcept;
std::optional<std::array<double, 2>> tractor_pitch_contact_heights(
    const SweepBody& body, const TractorSuspensionState& pitch, double x, double y, double time, double lower, double upper,
    const ArticulationCab* cab = nullptr) noexcept;

class VerticalHitch {
public:
    VerticalHitch(const VerticalHitchSpec& spec, double tractor_mass, double pitch_arm,
        const TractorSuspensionState& previous = {});

    TractorSuspensionState state;
    void advance(TrailerRoll& roll, double dt) noexcept;
    void set_road_reference(double pitch, double pin_height_offset, double pin_speed_offset,
        double trailer_roll_scale = 1, bool supported_roll = false) noexcept;
    double road_pitch() const noexcept { return road_pitch_; }
    double displacement() const noexcept;
    double speed() const noexcept;
    double horizontal_offset() const noexcept;
    double horizontal_derivative() const noexcept;
    double inverse_pitch_inertia() const noexcept { return inverse_pitch_; }
    double inverse_heave_mass() const noexcept { return inverse_mass_; }
    double force(const TrailerRoll& roll) const noexcept;
    std::optional<VehicleSuspensionReaction> axle_load_reaction() const noexcept;
    double tractor_energy() const noexcept;
    double coupling_energy(const TrailerRoll& roll) const noexcept;
    double energy(const TrailerRoll& roll) const noexcept { return tractor_energy() + coupling_energy(roll); }

private:
    friend class PhysicsWorld;
    struct TrailerResponse {
        double& vertical_rate;
        double& pitch_rate;
        double inverse_mass, inverse_pitch, pitch_arm;
    };
    double step_limit(const TrailerRoll& roll, double trailer_inverse_mass = 0) const noexcept;
    void suspend(double dt) noexcept;
    void kick(TrailerRoll& roll, double dt, const TrailerResponse* trailer = nullptr) noexcept;
    VerticalHitchSpec spec_;
    double inverse_mass_, inverse_pitch_, pitch_arm_;
    double road_pitch_ = 0, pin_height_offset_ = 0, pin_speed_offset_ = 0;
    double trailer_roll_scale_ = 1;
    bool supported_roll_ = false;
};

}  // namespace junction
