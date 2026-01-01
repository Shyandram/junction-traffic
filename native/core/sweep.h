#pragma once

#include "contact.h"

#include <cstddef>
#include <vector>

namespace junction {

struct SweepBody {
    double x, y, z, yaw;
    double vx, vy, vz, yaw_rate;
    double length, width, height;
    bool use_outline_centroid;
    const double* outline;
    std::size_t vertex_count;
};

struct SweepResult {
    double time;
    PlaneVector normal;
    double x, y, z;
    double width;
    double depth;
};

bool sweep_convex(const SweepBody& first, const SweepBody& second, double horizon, double tolerance, SweepResult& result);

struct SweepPiece {
    std::vector<double> vertices;
    std::vector<PlaneVector> seams;
};

using SweepShape = std::vector<SweepPiece>;

bool sweep_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    double horizon, SweepResult& result);
bool overlap_shape(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result);
void shape_contact_point(const SweepBody& a, const SweepShape& shape_a, const SweepBody& b, const SweepShape& shape_b,
    SweepResult& result);
double normal_speed_at(const SweepBody& a, const SweepBody& b, PlaneVector point, PlaneVector normal) noexcept;

}  // namespace junction
