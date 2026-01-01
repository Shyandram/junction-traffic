#pragma once

#include <array>
#include <cstddef>
#include <vector>

namespace junction {

constexpr std::size_t crush_header_size = 2;
constexpr std::size_t crush_station_stride = 3;
constexpr std::size_t crush_station_extra = 4;

struct CrushImpact {
    double center, reach, density, stiffness_a, stiffness_b, maximum;
};

// Header (count, largest growth), then rows (position, energy per metre, crush).
// The caller provides space for up to four new station rows.
void deposit_structural_crush(double* packet, std::size_t count, const CrushImpact& impact) noexcept;

constexpr std::size_t crush_face_count = 4;
constexpr std::size_t crush_profile_stride = 2;

struct CrushFace {
    // Interleaved position and local crush depth, in increasing position order.
    const double* profile;
    std::size_t count;
    double position(std::size_t i) const noexcept { return profile[i * crush_profile_stride]; }
    double crush(std::size_t i) const noexcept { return profile[i * crush_profile_stride + 1]; }
    double at(double coordinate) const noexcept;
};

struct CrushPoint { double x, y; };
using CrushPolygon = std::vector<CrushPoint>;

// Front, rear, left, right. Empty means the original rectangular outline is still valid.
std::vector<CrushPolygon> reconstruct_crushed_outline(const std::array<CrushFace, crush_face_count>& faces,
    double length, double width);

}  // namespace junction
