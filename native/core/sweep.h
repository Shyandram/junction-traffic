#pragma once

#include "contact.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <optional>
#include <vector>

namespace junction {

struct LongitudinalCrush {
    struct HeightLayer;
    using LateralSpan = std::array<double, 2>;
    using LateralSpans = std::array<std::optional<LateralSpan>, 2>;
    using DepthProfile = std::vector<std::array<double, 2>>; // lateral station and absolute shortening
    double front = 0, rear = 0;
    LateralSpans contact_spans{};
    bool localized = false;
    std::array<DepthProfile, 2> depth_profiles{};
    std::vector<HeightLayer> height_layers{};

    bool applied() const noexcept { return front > 0 || rear > 0 || !height_layers.empty(); }
    double length_after(double length) const noexcept { return length - front - rear; }
    double center_offset() const noexcept { return (rear - front) / 2; }
    std::array<double, 8> outline(double length, double width) const noexcept {
        const double x1 = length / 2 - front, x0 = -length / 2 + rear, y = width / 2;
        return {x1, -y, x1, y, x0, y, x0, -y};
    }
    std::optional<std::array<double, 4>> local_face(bool forward, double width) const noexcept;
    bool has_local_face(bool forward, double width) const noexcept;
    double depth_at(bool forward, double width, double lateral) const noexcept;
    double peak_in_contact(bool forward, double width, const std::optional<LateralSpan>& span) const noexcept;
    void add_shortening(bool forward, double width, const std::optional<LateralSpan>& span, double shortening, double limit,
        std::optional<double> transition_depth = std::nullopt);
    double peak_across_height(bool forward, double width, const std::optional<LateralSpan>& lateral,
        const std::optional<std::array<double, 2>>& height) const noexcept;
    void add_height_shortening(bool forward, double width, const std::optional<LateralSpan>& lateral,
        const std::optional<std::array<double, 2>>& height, double shortening, double limit,
        std::optional<double> transition_depth = std::nullopt);
    LongitudinalCrush full_height_profile() const;
    std::vector<HeightLayer> height_sections(double roof) const;
    LongitudinalCrush envelope(double width) const noexcept;
};

struct LongitudinalCrush::HeightLayer {
    double lower, upper;
    LongitudinalCrush profile;
};

struct FrontPlanform {
    double corner_width, corner_setback;
    // Distance the whole front shell sits behind the box front, for a front overhang shorter than the box allows.
    double front_inset = 0;
    // Distance the tail sits behind the box rear, for a rear overhang longer than the box allows. The collision shell
    // is then laid out on a box this much longer at both ends (shell_length), with its front inset by the same amount,
    // so the front face stays put. Outlines and bands take that shell length; mass and inertia keep the box.
    double rear_outset = 0;
    double shell_length(double length) const noexcept { return length + 2 * rear_outset; }
    static constexpr std::size_t corner_segments = 8;
    using Outline = std::array<double, 2 * (2 * (corner_segments + 1) + 2)>;

    bool fits(double length, double width) const noexcept {
        return corner_width > 1e-6 && corner_width < width / 2 - 1e-6 &&
            corner_setback > 1e-6 && corner_setback < length / 2 && front_inset >= 0 && front_inset < length / 2 &&
            rear_outset >= 0 && rear_outset < length / 2;
    }
    Outline outline(double length, double width, const LongitudinalCrush& crush,
        double nose_setback = 0, double rear_setback = 0) const noexcept;
    static double front_x_at(const Outline& outline, double lateral) noexcept;
};

struct FrontPlanformBand {
    struct CenterRecess {
        double inner_half_width, mouth_half_width, depth;
        double lateral_offset = 0;

        bool fits(double half_length, double flat_half_width) const noexcept {
            return inner_half_width > 1e-6 && mouth_half_width > inner_half_width + 1e-6 &&
                std::abs(lateral_offset) + mouth_half_width < flat_half_width - 1e-6 &&
                depth > 1e-6 && depth < half_length;
        }
    };
    double upper_height;
    FrontPlanform corners;
    double nose_setback = 0;
    std::optional<CenterRecess> center_recess = std::nullopt;
    double side_inset = 0;
    double rear_setback = 0;

    double width_at_band(double width) const noexcept { return width - 2 * side_inset; }
    bool fits(double length, double width) const noexcept {
        return side_inset >= 0 && corners.fits(length, width_at_band(width)) &&
            nose_setback >= 0 && nose_setback < length / 2 && rear_setback >= 0 && rear_setback < length / 2 &&
            nose_setback + rear_setback < length - 1e-6;
    }

    bool recess_fits(double length, double width) const noexcept {
        return !center_recess || center_recess->fits(std::min(length / 2 - nose_setback, (length - nose_setback - rear_setback) / 2),
            width_at_band(width) / 2 - corners.corner_width);
    }
};

struct SweepPiece {
    std::vector<double> vertices;
    std::vector<PlaneVector> seams;
    bool omit_swept_seams = false;
};

using SweepShape = std::vector<SweepPiece>;

struct FrontSweepBand {
    double lower, upper;
    FrontPlanform::Outline outline;
    std::vector<double> recessed_boundary{};
    SweepShape pieces{};
    std::size_t local_front_vertices = 0;

    double front_x_at(double lateral) const noexcept;
};

std::vector<FrontSweepBand> front_sweep_bands(const FrontPlanform& base, const std::vector<FrontPlanformBand>& bands,
    double length, double width, double height, const LongitudinalCrush& crush);
std::vector<FrontSweepBand> localized_box_bands(double length, double width, double height, const LongitudinalCrush& crush);

struct SweepBody {
    double x, y, z, yaw;
    double vx, vy, vz, yaw_rate;
    double length, width, height;
    bool use_outline_centroid;
    const double* outline;
    std::size_t vertex_count;
    const std::vector<FrontSweepBand>* front_bands = nullptr;
    double upright_pole_tip_diameter = 0;
};

const FrontSweepBand* front_band_at(const SweepBody& body, double height) noexcept;
SweepBody sweep_band_at(SweepBody body, double height) noexcept;

struct SweepResult {
    double time;
    PlaneVector normal;
    double x, y, z;
    double width;
    double depth;
    std::optional<double> normal_z = std::nullopt;
    std::optional<std::size_t> fixed_piece = std::nullopt;
};

bool sweep_convex(const SweepBody& first, const SweepBody& second, double horizon, double tolerance, SweepResult& result);

bool sweep_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    double horizon, SweepResult& result);
bool overlap_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result);
void shape_contact_point(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result, double support_depth = 0);
double normal_speed_at(const SweepBody& a, const SweepBody& b, PlaneVector point, PlaneVector normal) noexcept;

}  // namespace junction
