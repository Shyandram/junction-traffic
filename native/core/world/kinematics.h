#pragma once

#include "world/profile.h"

#include <array>
#include <cstddef>
#include <limits>
#include <optional>
#include <vector>

namespace junction::world {

using KinPoint = std::array<double, 2>;

// G26 stations follow a planar lane reference, with positive offset to its
// left. The end segments continue past either end for axle and body projection.
class KinPath {
public:
    explicit KinPath(const std::vector<KinPoint>& points);

    struct Pose {
        KinPoint position;
        double yaw;
    };

    struct Projection {
        double s;
        double d;
        double yaw;
        bool clamped;
    };

    Pose pose(double s) const noexcept;
    Projection project(double x, double y, double from, double to) const noexcept;
    double signed_curvature(double s) const noexcept;
    bool straight_window(double from, double to) const noexcept;

private:
    struct Segment {
        KinPoint start;
        KinPoint delta;
        double s;
        double length_squared;
        double yaw;
    };

    std::size_t segment_at(double s) const noexcept;

    std::vector<Segment> segments_;
    double length_ = 0.0;
};

struct KinGeometry {
    double length;
    double width;
    double wheelbase;
    double overhang_front;
    double overhang_rear;
    double front;  // Rear axle to front bumper.
    double centre; // Rear axle to the nominal body centre.
    double steer_rate;
    double kappa_max;
    double ratio;
    double psi_cap;
    std::optional<double> phi_max;
};

std::optional<KinGeometry> vehicle_geometry(const VehicleProfile& profile, double length, double width, double ratio) noexcept;

struct KinState {
    double x = 0.0;     // Rear axle position in world coordinates.
    double y = 0.0;
    double theta = 0.0; // World yaw, counter-clockwise positive.
    double kappa = 0.0;
    double s_r = 0.0;
    double e_r = 0.0;
    double theta_e = 0.0;
    double s_out = 0.0; // Projected body centre.
    double d_out = 0.0;
    double v_r = 0.0;
};

KinState create_kin_state(const KinGeometry& geom, const KinPath& path, double s, double d) noexcept;

struct KinStepInput {
    double average_speed;      // Signed longitudinal path speed in m/s.
    double desired_curvature; // Inverse metres, including any feed-forward from the caller.
    double dt;
    double friction = std::numeric_limits<double>::infinity();
};

KinState kin_step(KinState state, const KinGeometry& geom, const KinPath& path, const KinStepInput& input) noexcept;

std::array<KinPoint, 4> body_corners(const KinGeometry& geom, const KinState& state) noexcept;

struct OutlineRange {
    double lo;
    double hi;
    double s_lo;
    double s_hi;
};

OutlineRange outline_range(const KinGeometry& geom, const KinState& state, const KinPath& path) noexcept;

struct TrailingBound {
    double c_max;
    double psi_star;
};

struct LeadingBound {
    double o_max;
    double psi;
};

// Closed-form body sweep bounds for straight roads.
TrailingBound trailing_bound(const KinGeometry& geom, double psi0) noexcept;
LeadingBound leading_bound_max(const KinGeometry& geom) noexcept;

struct RecoveryInput {
    double offset;
    double heading_error;
    double curvature;
    double feed_forward;
    double curvature_limit;
    double path_curvature;
    double average_speed;
};

struct RecoveryLanding {
    double landing;
    bool capped;
    std::size_t pieces;
};

RecoveryLanding recovery_landing(const RecoveryInput& input, const KinGeometry& geom) noexcept;

}  // namespace junction::world
