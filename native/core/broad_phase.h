#pragma once

#include <cstddef>
#include <cstdint>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace junction {

constexpr std::size_t broad_phase_input_stride = 8;

struct BroadPhaseScratch {
    std::unordered_map<std::uint32_t, std::size_t> indices;
    std::vector<std::vector<std::uint32_t>> cells;
    std::unordered_set<std::uint64_t> seen;
    std::vector<std::uint32_t> pairs;
};

// Body rows are x, y, z, height, vz, swept radius, static flag and ignored-body index.
// Output triplets carry ordered body indices and a gate (0 ignore-release only, 1 pass, 2 circle boundary).
void collect_candidate_pairs(const double* bodies, std::size_t count, double cell_size, BroadPhaseScratch& scratch);
std::vector<std::uint32_t> collect_candidate_pairs(const double* bodies, std::size_t count, double cell_size);

}  // namespace junction
