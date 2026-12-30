#pragma once

#include "guardrail_dynamics.h"
#include "articulation_contact.h"
#include "rollover.h"
#include "sweep.h"
#include "vehicle.h"
#include "wheel_road.h"

#include <array>
#include <cmath>
#include <string>
#include <vector>

namespace junction {

struct GuardrailPostAxisMotion {
    double displacement = 0, velocity = 0, peak = 0;
};

struct GuardrailPostMotion {
    GuardrailPostAxisMotion weak, strong;
};

inline SpatialTiltPivot guardrail_post_pivot(std::array<double, 3> base, double yaw, const GuardrailPostMotion& motion,
    double reference_height, double depth) noexcept {
    const double c = std::cos(yaw), s = std::sin(yaw), lever = reference_height + depth;
    base[2] -= depth;
    return {base, {(c * motion.weak.displacement - s * motion.strong.displacement) / lever,
        (s * motion.weak.displacement + c * motion.strong.displacement) / lever},
        {(c * motion.weak.velocity - s * motion.strong.velocity) / lever,
        (s * motion.weak.velocity + c * motion.strong.velocity) / lever}};
}

enum class GuardrailPostAxis { weak, strong };
using GuardrailPostCrackState = std::array<bool, 2>;

struct GuardrailPostSpec {
    double stiffness, failure_force;
    struct Geometry {
        double length, width, height, lateral_offset, base_offset, stump_height;
        std::optional<double> stump_failure_work = std::nullopt;
        struct WeakAxisContact {
            double mass, contact_stiffness, damping;
            GuardrailPostCurve curve;
            std::optional<double> reference_height = std::nullopt;
            std::optional<double> soil_pivot_depth = std::nullopt;
        };
        std::optional<WeakAxisContact> weak_axis_contact = std::nullopt;

        std::array<double, 3> base_position(const std::array<double, 3>& anchor, double yaw,
            double weak = 0, double strong = 0) const noexcept {
            const double c = std::cos(yaw), s = std::sin(yaw);
            std::array<double, 3> base{anchor[0] - s * lateral_offset, anchor[1] + c * lateral_offset, anchor[2] + base_offset};
            if (weak != 0 || strong != 0) {
                base[0] += c * weak - s * strong;
                base[1] += s * weak + c * strong;
            }
            return base;
        }
    };
    std::optional<Geometry> geometry = std::nullopt;
    std::optional<double> connector_failure_force = std::nullopt;
    std::optional<double> fractured_stiffness = std::nullopt;
    std::optional<GuardrailPostCurve> force_displacement_curve = std::nullopt;
    bool curve_end_fractures = true;

    bool connector_fails_first(bool fractured) const {
        return connector_failure_force && (fractured || *connector_failure_force <= failure_force);
    }
    double attachment_failure_force(bool fractured) const {
        return connector_fails_first(fractured) ? *connector_failure_force : failure_force;
    }
};

struct GuardrailVehicleGeometry {
    struct WheelAssembly {
        double mass, separation_work;
        bool unsprung_vertical = false;
        std::optional<VehicleTyreCompliance> tyre_compliance = std::nullopt;
        std::optional<VehicleTyreCompliance> beam_tread_compliance = std::nullopt;
        std::optional<VehicleWheelSpinSpec> spin_dynamics = std::nullopt;
        bool spatial_release = false;
        bool release_lane_road = false;
        bool record_road_support = false;
    };
    double wheel_diameter, wheel_width, chassis_width, chassis_clearance;
    double chassis_front_extension = 0, chassis_rear_extension = 0;
    bool chassis_follow_suspension = false;
    std::optional<VehicleAxleSuspension> axle_suspension = std::nullopt;
    std::optional<WheelAssembly> wheel_assembly = std::nullopt;
    std::optional<double> chassis_rear_clearance = std::nullopt;
    bool released_beam_contacts = false;
    bool chassis_front_planform = false;

    std::array<double, 2> chassis_end_clearances(double front_axle, double rear_axle) const noexcept {
        if (!chassis_rear_clearance) return {chassis_clearance, chassis_clearance};
        const double slope = (chassis_clearance - *chassis_rear_clearance) / (front_axle + rear_axle);
        return {chassis_clearance + slope * chassis_front_extension,
            *chassis_rear_clearance - slope * chassis_rear_extension};
    }
};

struct GuardrailWheelState {
    PlaneVector mass_center{};
    unsigned detached = 0;
    std::optional<UnsprungWheelState> unsprung = std::nullopt;
    std::optional<WheelSpinStates> spin = std::nullopt;
    std::optional<WheelRoadSupportHistory> road_support = std::nullopt;
};

struct GuardrailSuspensionGeometry {
    struct TreadPatch {
        std::array<double, 3> normal;
        double plane, compression;
    };
    struct WheelPose {
        // Offset from the untilted vehicle origin to the bottom of the tread.
        std::array<double, 3> offset;
        double yaw;
        std::optional<double> vertical_rate = std::nullopt;
        std::optional<double> tyre_compression = std::nullopt;
        std::optional<double> suspension_travel = std::nullopt;
        std::optional<TreadPatch> beam_tread_patch = std::nullopt;
        std::optional<VehicleWheelSpinState> spin = std::nullopt;
        std::optional<WheelRoadSupportState> road_support = std::nullopt;
    };
    std::array<double, 3> body_pivot;
    double wheel_diameter, wheel_width;
    std::array<std::optional<WheelPose>, 4> wheels{};
    std::optional<double> wheel_rim_radius = std::nullopt;
};

struct ReleasedWheel {
    using Vector = PoleFall::Vector;
    ReleasedWheel(Vector center, Vector velocity, double yaw, VehicleWheelSpinState spin,
        double yaw_rate, double diameter, double width, double mass, double transverse_inertia, double spin_inertia,
        double ground_z, double friction, double rolling_resistance, double release_time);
    PoleFall motion;
    double diameter, width, radius;
    std::shared_ptr<const SpatialFrontHull> hull;
    SweepBody envelope() const noexcept;
    SpatialContactShape shape() const noexcept;
};

struct GuardrailPanelFold {
    double station, half_span, lower_offset, upper_offset, plastic_work;

    bool operator==(const GuardrailPanelFold& other) const {
        return station == other.station && half_span == other.half_span && lower_offset == other.lower_offset &&
            upper_offset == other.upper_offset && plastic_work == other.plastic_work;
    }
};

inline constexpr double guardrail_panel_base_fraction = 0.56;

struct GuardrailProfile {
    // At each station, left and right edges at the bottom of the collision envelope.
    using Station = std::array<std::array<double, 3>, 2>;
    std::vector<Station> stations;
    std::array<bool, 2> joined{};
    bool flexible_span = false;
    std::optional<double> next_joint_rest_angle = std::nullopt;
    std::optional<ReleasedGuardrailPlasticState> next_joint_plastic = std::nullopt;
    std::optional<std::array<double, 3>> panel_up = std::nullopt;
    std::array<std::optional<std::array<double, 3>>, 2> end_panel_up{};
    std::optional<std::array<double, 3>> next_joint_rotation;
    double next_joint_gap = 0;
    std::optional<SpatialGuardrailPlasticState> next_joint_spatial_plastic = std::nullopt;
    std::optional<GuardrailPanelFoldSpec> fold_spec = std::nullopt;
    std::vector<GuardrailPanelFold> panel_folds{};
    std::vector<std::array<double, 3>> station_panel_up{};
    std::vector<double> material_stations{};
    std::optional<double> panel_depth = std::nullopt;

    double depth(double height) const noexcept { return panel_depth.value_or(height * (1 - guardrail_panel_base_fraction)); }
    double bottom(double height) const noexcept { return panel_depth ? height - *panel_depth : height * guardrail_panel_base_fraction; }
    double middle(double height) const noexcept {
        return panel_depth ? height - *panel_depth / 2 : height * ((1 + guardrail_panel_base_fraction) / 2);
    }

    std::array<double, 3> panel_direction(std::size_t station) const {
        if (station == 0 && end_panel_up[0]) return *end_panel_up[0];
        if (station + 1 == stations.size() && end_panel_up[1]) return *end_panel_up[1];
        if (!station_panel_up.empty()) return station_panel_up[station];
        return panel_up.value_or(std::array<double, 3>{0, 0, 1});
    }

    bool operator==(const GuardrailProfile& other) const {
        return joined == other.joined && stations == other.stations &&
            flexible_span == other.flexible_span && next_joint_rest_angle == other.next_joint_rest_angle &&
            next_joint_plastic == other.next_joint_plastic && next_joint_spatial_plastic == other.next_joint_spatial_plastic &&
            panel_up == other.panel_up &&
            end_panel_up == other.end_panel_up && next_joint_rotation == other.next_joint_rotation &&
            next_joint_gap == other.next_joint_gap && panel_folds == other.panel_folds &&
            station_panel_up == other.station_panel_up && panel_depth == other.panel_depth;
    }
};

SweepBody guardrail_envelope(const GuardrailProfile& profile, double yaw, double height);

struct ReleasedGuardrailRoll {
    struct Section {
        std::u16string id;
        std::array<double, 3> center;
        double yaw, length, width, height, mass, yaw_inertia;
        GuardrailProfile profile;
    };

    ReleasedGuardrailRoll(std::array<double, 3> base, double yaw, std::array<double, 3> dimensions,
        double mass, double friction, GuardrailProfile profile, std::shared_ptr<const WheelRoadSurface> road = nullptr);
    ReleasedGuardrailRoll(PoleFall reference, std::vector<Section> parts);

    PoleFall motion;
    GuardrailProfile local_profile;
    mutable GuardrailProfile world_profile;
    std::shared_ptr<const SpatialHullPieces> hulls;
    std::shared_ptr<const std::vector<Section>> sections;
    double height = 0, radius = 0, mass = 0;

    double yaw() const noexcept;
    const GuardrailProfile& profile() const;
    void transform_profile(const GuardrailProfile& local, GuardrailProfile& world, double section_height = 0) const;
    std::array<double, 3> world_point(std::array<double, 3> local) const;
    std::array<double, 3> local_point(std::array<double, 3> world) const;
    void seal_end(std::size_t side, const GuardrailProfile::Station& seam, std::array<double, 3> world_up);
    const GuardrailProfile& panel(std::size_t member) const;
    double fold_panel(std::size_t member, std::array<double, 3> point, std::array<double, 3> inward, double energy,
        GuardrailPanelFold& updated);
    SweepBody envelope() const;

private:
    void set_shape();
    std::shared_ptr<const std::vector<std::array<double, 3>>> vertices_;
};

}  // namespace junction
