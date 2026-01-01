#include "broad_phase.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <utility>

namespace junction {
namespace {

constexpr double uint32_range = 4294967296.0;
constexpr double largest_exact_cell = 9007199254740991.0;
constexpr std::uint64_t legacy_pair_multiplier = 1000000;

enum Field : std::size_t { X, Y, Z, Height, VerticalSpeed, Radius, IsStatic, IgnoreIndex };

// Match the JS bitwise hash, including bucket collisions and insertion order.
std::uint32_t to_uint32(double value) noexcept {
    const double reduced = std::fmod(std::trunc(value), uint32_range);
    return static_cast<std::uint32_t>(reduced < 0.0 ? reduced + uint32_range : reduced);
}

bool valid_bound(double cell) noexcept {
    return std::isfinite(cell) && std::abs(cell) <= largest_exact_cell;
}

std::uint32_t circle_gate(const double* first, const double* second) noexcept {
    const double radius = first[Radius] + second[Radius];
    const double distance = std::hypot(first[X] - second[X], first[Y] - second[Y]);
    // Math.hypot and the platform library can round the same distance differently by an ulp.
    const double allowance = 8.0 * std::numeric_limits<double>::epsilon() * std::max({1.0, distance, std::abs(radius)});
    if (std::abs(distance - radius) <= allowance) return 2;
    return distance > radius ? 0 : 1;
}

}  // namespace

void collect_candidate_pairs(const double* bodies, std::size_t count, double cell_size, BroadPhaseScratch& scratch) {
    auto& [indices, cells, seen, pairs] = scratch;
    indices.clear();
    seen.clear();
    pairs.clear();
    std::size_t cell_count = 0;
    for (std::size_t index = 0; index < count; ++index) {
        const auto* body = bodies + index * broad_phase_input_stride;
        const double x0 = std::floor((body[X] - body[Radius]) / cell_size);
        const double x1 = std::floor((body[X] + body[Radius]) / cell_size);
        const double y0 = std::floor((body[Y] - body[Radius]) / cell_size);
        const double y1 = std::floor((body[Y] + body[Radius]) / cell_size);
        if (!valid_bound(x0) || !valid_bound(x1) || !valid_bound(y0) || !valid_bound(y1)) continue;
        for (double x = x0; x <= x1; ++x) {
            for (double y = y0; y <= y1; ++y) {
                const auto key = to_uint32(x * 73856093.0) ^ to_uint32(y * 19349663.0);
                const auto entry = indices.emplace(key, cell_count);
                if (entry.second) {
                    if (cell_count == cells.size()) cells.emplace_back();
                    else cells[cell_count].clear();
                    ++cell_count;
                }
                cells[entry.first->second].push_back(static_cast<std::uint32_t>(index));
            }
        }
    }

    for (std::size_t index = 0; index < cell_count; ++index) {
        const auto& cell = cells[index];
        for (std::size_t i = 0; i < cell.size(); ++i) {
            for (std::size_t j = i + 1; j < cell.size(); ++j) {
                const auto a = cell[i], b = cell[j];
                const auto* first = bodies + a * broad_phase_input_stride;
                const auto* second = bodies + b * broad_phase_input_stride;
                if (first[IsStatic] != 0.0 && second[IsStatic] != 0.0) continue;
                const auto key = std::min(a, b) * legacy_pair_multiplier + std::max(a, b);
                if (!seen.insert(key).second) continue;
                const bool ignored = first[IgnoreIndex] == b || second[IgnoreIndex] == a;
                const double first_top = first[Z] + first[Height], second_top = second[Z] + second[Height];
                const bool height_separated = !std::isnan(first[Z]) && !std::isnan(second[Z]) &&
                    !std::isnan(first_top) && !std::isnan(second_top) &&
                    std::min(first_top, second_top) <= std::max(first[Z], second[Z]) && first[VerticalSpeed] == second[VerticalSpeed];
                const auto gate = height_separated ? 0 : circle_gate(first, second);
                if (gate != 0 || ignored) {
                    pairs.push_back(a);
                    pairs.push_back(b);
                    pairs.push_back(gate);
                }
            }
        }
    }
}

std::vector<std::uint32_t> collect_candidate_pairs(const double* bodies, std::size_t count, double cell_size) {
    BroadPhaseScratch scratch;
    collect_candidate_pairs(bodies, count, cell_size, scratch);
    return std::move(scratch.pairs);
}

}  // namespace junction
