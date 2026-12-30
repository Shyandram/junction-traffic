#pragma once

#include "sweep.h"

#include <array>
#include <cstddef>
#include <memory>
#include <optional>
#include <vector>

namespace junction {

struct ArticulationRoadStrip;
struct SpatialContactShape;
class WheelRoadSurface;

constexpr std::size_t rollover_state_size = 13;
constexpr std::size_t rollover_settings_size = 10;
constexpr std::size_t rollover_result_size = 3;

// State: center, orientation (wxyz), linear velocity and world angular momentum.
// Settings: inverse mass, body inverse inertia diagonal, half extents, ground height, friction, restitution.
// Result: accumulated ground impulse, greatest penetration before correction, last contact count.
void advance_rollover_body(double* state, const double* settings, std::size_t substeps, double dt, double* report) noexcept;

struct PoleAttachmentMass {
    struct Tube {
        std::array<double, 3> axis_m;  // Full length vector between the cap centers.
        double diameter_m, inner_diameter_m = 0;
        bool valid() const noexcept;
    };
    double mass_kg;
    std::array<double, 3> position_m;  // Shaft-local position relative to its base.
    std::optional<std::array<double, 3>> size_m = std::nullopt;  // Full diameters of a solid ellipsoidal housing.
    std::optional<Tube> tube = std::nullopt;
    bool has_surface() const noexcept { return size_m || tube; }
};

struct ReleasedPoleContactSpec {
    struct CrushLaw {
        double yield_force, loading_stiffness;
        bool height_banded = false;
    };
    double stiffness, damping, compression_limit;
    std::optional<CrushLaw> crush = std::nullopt;
    bool subsequent_impacts = false;
};

struct ReleasedPoleContactState {
    struct Crush {
        double elastic_compression = 0, plastic_work = 0, bottoming_impulse = 0;
        std::array<double, 2> permanent_shortening{};
    };
    double start_time_s;
    double compression = 0, peak_compression = 0;
    std::array<double, 3> point{}, normal_force_on_pole{}, normal_impulse_on_pole{};
    std::optional<double> last_load_time_s = std::nullopt;
    std::optional<Crush> crush = std::nullopt;
    bool subsequent_impact = false;
    std::size_t active_patches = 1;
};

struct PoleSlipbase {
    std::array<double, 3> top_center_m;
    std::array<double, 2> size_m;
    double ground_z_m, yaw_rad;
};

struct PoleSlipbaseUpper {
    std::array<double, 3> size_m;
    double mass_kg, corner_cut_m = 0;
    double slot_width_m = 0, slot_depth_m = 0;
    bool valid() const noexcept;
    std::vector<PlaneVector> outline_m() const;
};

struct PoleSlipbaseClamps {
    struct Bolt {
        std::array<double, 2> position_xy_m;
        double preload_n;
    };
    double sliding_friction, release_travel_m, lift_clearance_m;
    std::vector<Bolt> bolts;
    // Friction of the plate-to-plate support contact. Unset keeps the pole's ground friction (earlier behaviour).
    std::optional<double> plate_friction = std::nullopt;
    bool valid() const noexcept;
};

struct PoleSlipbaseClampHistory {
    std::vector<std::optional<double>> exit_s;
    double release_time_s;
    double friction_work_j = 0, hold_down_impulse_ns = 0;
    bool engaged() const noexcept;
};

struct PoleBendSpec {
    double station_fraction, stiffness, damping, yield_moment;
    bool valid() const noexcept;
};

struct PoleGroundCompliance {
    double stiffness, damping, compression_limit;
    bool valid() const noexcept;
};

struct PoleGroundCompression {
    double compression = 0, peak_compression = 0, damping_work = 0;
    double settling_time = 0;
    std::array<bool, 4> loaded{};
};

struct PoleBendMode {
    PoleBendSpec material;
    double hinge, intercept, linear, inertia;
    struct State {
        PlaneVector angle{}, rate{}, permanent{};
        double plastic_work = 0;
    } state;

    double weight(double station) const noexcept;
    double slope(double station) const noexcept;
    State predict(double dt) const noexcept;
    std::array<double, 3> deform(std::array<double, 3> point, PlaneVector angle) const noexcept;
};

// A released pole uses the rollover solver's spatial pose and ground contact.
class PoleFall {
public:
    using Vector = std::array<double, 3>;
    using GroundEdge = std::array<Vector, 2>;

    PoleFall(Vector base, double yaw, Vector dimensions, double mass, double ground_friction,
        std::optional<double> ground_z = std::nullopt, double release_time = 0,
        std::optional<double> tip_diameter = std::nullopt, const std::vector<PoleAttachmentMass>& attachments = {},
        const std::optional<PoleSlipbaseUpper>& upper_plate = std::nullopt);
    void advance(double dt, std::optional<double> step_start = std::nullopt) noexcept;
    Vector center() const noexcept;
    Vector base() const noexcept;
    Vector tip() const noexcept;
    Vector velocity() const noexcept;
    Vector angular_velocity() const noexcept;
    Vector velocity_at(Vector point) const noexcept;
    double yaw() const noexcept;
    double pitch() const noexcept;
    double kinetic_energy() const noexcept;
    double angular_momentum_z() const noexcept { return state_[12]; }
    double ground_impulse() const noexcept { return ground_impulse_; }
    std::optional<double> base_ground_contact_s() const noexcept { return ground_contacts_[0]; }
    std::optional<double> tip_ground_contact_s() const noexcept { return ground_contacts_[1]; }
    std::optional<double> shaft_ground_contact_s() const noexcept { return ground_contacts_[2]; }
    std::optional<double> attachment_ground_contact_s() const noexcept { return ground_contacts_[3]; }
    std::optional<double> first_slipbase_contact_s() const noexcept { return ground_contacts_[4]; }
    std::optional<double> last_slipbase_contact_s() const noexcept { return last_slipbase_contact_s_; }
    double slipbase_impulse() const noexcept { return slipbase_impulse_; }
    const std::optional<PoleSlipbase>& slipbase() const noexcept { return slipbase_; }
    const std::optional<PoleSlipbaseClampHistory>& slipbase_clamp_history() const noexcept { return slipbase_clamp_history_; }
    void set_slipbase(Vector top_center_m, double yaw_rad, std::array<double, 2> size_m,
        const std::optional<PoleSlipbaseClamps>& clamps = std::nullopt);
    double angular_inverse_mass_z() const noexcept;
    double angular_inverse_mass(Vector axis) const noexcept;
    double inverse_mass_at(Vector point, Vector direction, Vector impulse_direction) const noexcept;
    bool moving() const noexcept;
    void apply_impulse(Vector point, Vector impulse) noexcept;
    void apply_angular_impulse(Vector impulse) noexcept;
    Vector relative_rotation(const PoleFall& next, double rest_yaw) const noexcept;
    Vector relative_rotation_increment(const PoleFall& next, std::array<double, 4>& previous) const noexcept;
    void set_planar_velocity(double vx, double vy, double yaw_rate) noexcept;
    void set_planar_position(double x, double y) noexcept;
    SweepBody footprint() const noexcept;
    SweepBody footprint(double lower, double upper) const noexcept;
    double angular_sweep_speed() const noexcept;
    std::array<Vector, 3> axes_at(double time = 0) const noexcept;
    std::array<double, 4> orientation() const noexcept;
    void rotate_about_local_axle(double angle) noexcept;
    void set_wheel_rolling_resistance(double coefficient) noexcept { wheel_rolling_resistance_ = coefficient; }
    void set_ground_vertices(std::shared_ptr<const std::vector<Vector>> vertices) noexcept { ground_vertices_ = std::move(vertices); }
    void set_ground_edges(std::shared_ptr<const std::vector<GroundEdge>> edges) noexcept { ground_edges_ = std::move(edges); }
    bool uses_mapped_road() const noexcept { return pole_lane_road_; }
    void set_road_strip(std::shared_ptr<const ArticulationRoadStrip> road) noexcept { road_strip_ = std::move(road); }
    const ArticulationRoadStrip* road_strip() const noexcept { return road_strip_.get(); }
    void set_road_surface(std::shared_ptr<const WheelRoadSurface> road, std::size_t segment) noexcept {
        road_surface_ = std::move(road);
        road_segment_ = segment;
    }
    const WheelRoadSurface* road_surface() const noexcept { return road_surface_.get(); }
    void set_mapped_road_surface(std::shared_ptr<const WheelRoadSurface> road) noexcept;
    void set_ground_compliance(const PoleGroundCompliance& compliance);
    const std::optional<PoleGroundCompression>& ground_compression() const noexcept { return ground_compression_; }
    void enable_spatial_contacts(const std::vector<PoleAttachmentMass>& attachments = {});
    void enable_bending(const PoleBendSpec& spec, const std::vector<PoleAttachmentMass>& attachments,
        const std::optional<PoleSlipbaseUpper>& upper_plate);
    const std::optional<PoleBendMode>& bending() const noexcept { return bending_; }
    Vector bend_station() const noexcept;
    Vector bending_velocity_at(Vector point, double time = 0) const noexcept;
    double bending_sweep_speed() const noexcept;
    bool spatial_contacts() const noexcept { return static_cast<bool>(contact_geometry_); }
    SpatialContactShape spatial_shape() const noexcept;
    double spatial_gravity() const noexcept;
    bool has_attachment_mass() const noexcept { return inverse_inertia_products_.has_value(); }
    Vector supported_translation(Vector shift) const noexcept;
    void translate(Vector shift, bool wake = false) noexcept;
    void translate_supported(Vector shift, bool wake = false) noexcept;
    void correct_ground_penetration() noexcept;
    // Recenter a subset of a rigid body while retaining the original rigid velocity field and attitude.
    void rebase(Vector local_center, double mass, Vector inertia) noexcept;
    void set_spatial_motion(Vector velocity, Vector angular_momentum) noexcept;

private:
    Vector axis() const noexcept;
    Vector shaft_reference() const noexcept;
    Vector inverse_inertia(Vector momentum) const noexcept;
    void set_attachment_mass(double mass, const std::vector<PoleAttachmentMass>& attachments,
        const std::optional<PoleSlipbaseUpper>& upper_plate);
    std::array<double, rollover_state_size> state_{};
    std::array<double, rollover_settings_size> settings_{};
    Vector center_offset_;
    std::optional<Vector> inverse_inertia_products_;  // xy, xz, yz in shaft coordinates.
    std::optional<double> tip_radius_;
    double ground_impulse_ = 0;
    double release_time_;
    double elapsed_ = 0;
    std::array<std::optional<double>, 5> ground_contacts_{};
    std::optional<PoleSlipbase> slipbase_;
    std::optional<double> last_slipbase_contact_s_;
    double slipbase_impulse_ = 0;
    std::optional<PoleSlipbaseClamps> slipbase_clamps_;
    std::optional<PoleSlipbaseClampHistory> slipbase_clamp_history_;
    std::shared_ptr<const std::vector<Vector>> ground_vertices_;
    std::shared_ptr<const std::vector<GroundEdge>> ground_edges_;
    struct ContactGeometry;
    std::shared_ptr<const ContactGeometry> contact_geometry_;
    struct UpperPlateGeometry;
    std::shared_ptr<const UpperPlateGeometry> upper_plate_;
    std::shared_ptr<const ArticulationRoadStrip> road_strip_;
    std::shared_ptr<const WheelRoadSurface> road_surface_;
    std::size_t road_segment_ = 0;
    std::optional<double> wheel_rolling_resistance_;
    bool precise_ground_;
    bool pole_lane_road_ = false;
    bool settled_ = false;
    std::optional<PoleBendMode> bending_;
    std::optional<PoleGroundCompliance> ground_compliance_;
    std::optional<PoleGroundCompression> ground_compression_;
};

}  // namespace junction
