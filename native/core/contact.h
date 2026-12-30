#pragma once

#include <array>
#include <cstddef>
#include <optional>

namespace junction {

class PoleFall;

struct PlaneVector {
    double x;
    double y;
};

struct ContactBody {
    PlaneVector position;
    PlaneVector velocity;
    double yaw_rate;
    double inverse_mass;
    double inverse_inertia;
    PlaneVector roll_left{};
    double roll_axis_z = 0, roll_rate = 0, inverse_roll_inertia = 0;
    PlaneVector tilt_pivot{};
    double vertical_velocity = 0, inverse_vertical_mass = 0;
    PlaneVector elevation_gradient{};
    double elevation_yaw_arm = 0;
    double roll_axis_vertical = 0;
    std::array<double, 3> guided_pitch_axis{}, guided_pitch_pivot{};
    PlaneVector guided_pitch_gradient{};
    double guided_pitch_yaw_arm = 0;
    double pitch_rate = 0, inverse_pitch_inertia = 0;

    double guided_pitch_rate() const noexcept {
        return guided_pitch_gradient.x * velocity.x + guided_pitch_gradient.y * velocity.y + guided_pitch_yaw_arm * yaw_rate;
    }
};

struct ContactResult {
    double normal_impulse;
    double tangent_impulse;
    double closing_speed;
    double dissipated_energy;
    bool applied;
    ContactBody first;
    ContactBody second;
};

ContactResult solve_contact_impulse(ContactBody first, ContactBody second, PlaneVector point,
    PlaneVector normal, double restitution, double friction, double height = 0) noexcept;
PlaneVector contact_point_velocity(const ContactBody& body, PlaneVector point, double height) noexcept;
PlaneVector contact_roll_arm(const ContactBody& body, PlaneVector point, double height) noexcept;
std::array<double, 3> spatial_contact_velocity(const ContactBody& body, PlaneVector point, double height) noexcept;
double contact_point_inverse_mass(const ContactBody& body, PlaneVector point, double height,
    std::array<double, 3> direction, std::array<double, 3> impulse_direction) noexcept;
// Generalized velocity order is x, y, yaw, vertical, roll, pitch.
std::array<double, 6> contact_normal_jacobian(const ContactBody& body, PlaneVector point, double height,
    std::array<double, 3> normal) noexcept;
void apply_contact_point_impulse(ContactBody& body, PlaneVector point, double height, std::array<double, 3> impulse) noexcept;

struct CompliantContactSample {
    double compression;
    double closing;
    double force;
};

CompliantContactSample sample_compliant_contact(double mass, double speed, double stiffness,
    double restitution, double time) noexcept;

// Isolated normal contact. Stiffnesses and yield force describe the whole contact patch.
struct CampbellMaterial {
    struct LoadDrop { double compression, retained_force_fraction; };
    double yield_force, crush_stiffness, unloading_stiffness;
    std::optional<LoadDrop> load_drop = std::nullopt;

    double lost_loading_force() const noexcept;
    double residual_at_peak(double peak) const noexcept;
};

struct CampbellWidthScaling {
    double reference_width, minimum_width;
};

class CampbellContact {
public:
    CampbellContact(double mass, double speed, double yield_force, double crush_stiffness, double unloading_stiffness);
    CampbellContact(double mass, double speed, const CampbellMaterial& material);
    CompliantContactSample at(double time) const noexcept;
    double duration() const noexcept { return release_time_; }
    double peak_time() const noexcept { return peak_time_; }
    double peak_compression() const noexcept { return peak_compression_; }
    double residual_compression() const noexcept { return residual_compression_; }

private:
    struct LoadingBranch { double time, compression, closing, force; };
    std::optional<LoadingBranch> after_drop_;
    double speed_, yield_force_;
    double elastic_frequency_, elastic_impedance_, crush_frequency_, crush_impedance_;
    double yield_time_, yield_compression_ = 0, speed_at_yield_ = 0;
    double peak_time_, peak_force_, peak_compression_, residual_compression_ = 0;
    double rebound_speed_, release_time_;
};

struct HorizontalContactWork {
    double energy, impulse;
};

struct UnsprungContact {
    double* vertical_rate;
    double inverse_mass, road_rate;
    struct Spin {
        double* rate;
        double inverse_inertia;
        std::array<double, 3> jacobian;
    };
    std::optional<Spin> spin = std::nullopt;
};

struct NormalContactCompliance {
    struct Plasticity {
        double yield_force, loading_stiffness, permanent_compression, permanent_limit;
        double predicted_permanent_compression = 0, plastic_work = 0;
    };
    double stiffness, damping, compression, limit, interval;
    double predicted_compression = 0;
    double elastic_energy_change = 0;
    double bottoming_work = 0;
    double bottoming_impulse = 0;
    std::optional<Plasticity> plasticity = std::nullopt;
};

struct GuidedRailContact {
    struct Node {
        double* rate = nullptr;
        double weight = 0, inverse_mass = 0;
    };
    PlaneVector axis;
    std::array<Node, 2> nodes;

    PlaneVector velocity() const noexcept;
    double inverse_mass(PlaneVector first, PlaneVector second) const noexcept;
    void impulse(PlaneVector value) const noexcept;
};

struct GroupContact {
    std::size_t first;
    std::size_t second;
    PlaneVector point;
    PlaneVector normal;
    double restitution;
    double friction;
    bool active = false;
    double normal_impulse = 0.0;
    double tangent_impulse = 0.0;
    double initial_normal_speed = 0.0;
    double initial_tangent_speed = 0.0;
    double dissipated_energy = 0.0;
    bool persistent = false;
    double height = 0;
    double dissipated_normal_energy = 0;
    PoleFall* first_pole = nullptr;
    PoleFall* second_pole = nullptr;
    std::optional<double> normal_z = std::nullopt;
    std::optional<HorizontalContactWork> horizontal_work = std::nullopt;
    std::optional<UnsprungContact> second_wheel = std::nullopt;
    std::optional<GuidedRailContact> first_rail = std::nullopt;
    std::optional<NormalContactCompliance> normal_compliance = std::nullopt;
    PlaneVector spatial_horizontal_impulse{};
};

// A frictionless horizontal pin. The roll arms are the horizontal pin motion per radian of body roll.
struct PinJoint {
    std::size_t first, second;
    PlaneVector first_arm, second_arm;
    int stop_side = 0;
    PlaneVector first_roll_arm{}, second_roll_arm{};
    PlaneVector second_pitch_arm{};
};

// A spherical pin on two spatial rigid bodies. The world-space anchor locations stay fixed during a velocity solve.
struct SpatialPinJoint {
    using Vector = std::array<double, 3>;
    SpatialPinJoint(PoleFall& first, PoleFall& second, Vector first_anchor, Vector second_anchor) noexcept;
    double solve() const noexcept;

private:
    PoleFall* first_;
    PoleFall* second_;
    Vector first_anchor_, second_anchor_;
    std::array<Vector, 3> inverse_response_{};
};

struct PinCorrection {
    PlaneVector linear;
    double angular;
};

struct HitchYawCushion {
    double engagement_angle, stiffness, damping;
    double step_limit(double inverse_yaw_mass) const noexcept;
    bool valid(double stop_angle, double inverse_yaw_mass) const noexcept;
};

struct CompressionCushionImpulse {
    double impulse = 0, damping_work = 0;
};

struct ArticulationStopState {
    double angle, limit, impulse;
    bool engaged;
    struct Cushion {
        double engagement_angle, compression, moment, impulse, damping_work;
    };
    std::optional<Cushion> cushion = std::nullopt;
};

struct ArticulationHitchState {
    std::array<double, 3> tractor_point, trailer_point, tractor_velocity, trailer_velocity;
    std::optional<double> vertical_force = std::nullopt;
    std::optional<double> roll_moment = std::nullopt;
    struct RollCoupling { double free_angle, compression, stored_energy; };
    std::optional<RollCoupling> roll_coupling = std::nullopt;
};

PlaneVector pin_impulse(const ContactBody& first, const ContactBody& second,
    PlaneVector first_arm, PlaneVector second_arm, PlaneVector relative_error) noexcept;
PinCorrection limited_pin_position(const ContactBody& first, const ContactBody& second,
    const PinJoint& joint, PlaneVector error, double angle, double limit) noexcept;
double solve_pin_velocity(ContactBody* bodies, const PinJoint& joint) noexcept;
double solve_pin_stop_velocity(ContactBody* bodies, const PinJoint& joint, double& stop_impulse) noexcept;
CompressionCushionImpulse compression_cushion_impulse(double spring_impulse, double damping_times_step,
    double loading_rate, double inverse_mass) noexcept;
CompressionCushionImpulse apply_hitch_yaw_cushion(ContactBody* bodies, const PinJoint& joint,
    const HitchYawCushion& cushion, double angle, double dt) noexcept;
std::array<ContactBody, 2> spatial_pin_position(ContactBody first, ContactBody second, PinJoint joint,
    const GroupContact& contact, double depth) noexcept;
void spatial_contact_position(ContactBody* bodies, std::size_t count, const PinJoint* pins, std::size_t pin_count,
    const GroupContact& contact, double depth) noexcept;

void solve_spatial_contact_friction(ContactBody* bodies, GroupContact& contact, double normal_impulse, int iterations,
    const PinJoint* pin = nullptr, double* stop_impulse = nullptr);
void solve_contact_group(ContactBody* bodies, GroupContact* contacts, std::size_t count, int iterations,
    const PinJoint* pins = nullptr, std::size_t pin_count = 0, double* stop_impulses = nullptr,
    const SpatialPinJoint* spatial_pins = nullptr, std::size_t spatial_pin_count = 0);

}  // namespace junction
