#include "damage.h"

#include <algorithm>
#include <array>
#include <cmath>

namespace junction {
namespace {

// Match EDGE_M, MERGE_M and MAX_STATIONS in physics/structure.js.
constexpr double edge = 0.05;
constexpr double merge_distance = 0.02;
constexpr std::size_t max_stations = 160;

double* station(double* rows, std::size_t index) noexcept {
    return rows + index * crush_station_stride;
}

void insert_station(double* rows, std::size_t& count, double coordinate) noexcept {
    if (coordinate <= rows[0] + merge_distance || coordinate >= station(rows, count - 1)[0] - merge_distance ||
        count >= max_stations) return;

    std::size_t low = 0, high = count - 2;
    while (low < high) {
        const std::size_t mid = low + (high - low + 1) / 2;
        if (station(rows, mid)[0] <= coordinate) low = mid;
        else high = mid - 1;
    }
    const double* left = station(rows, low);
    double* right = station(rows, low + 1);
    if (coordinate - left[0] < merge_distance || right[0] - coordinate < merge_distance) return;

    const double ratio = (coordinate - left[0]) / (right[0] - left[0]);
    const double energy = left[1] + (right[1] - left[1]) * ratio;
    const double crush = left[2] + (right[2] - left[2]) * ratio;
    std::copy_backward(right, station(rows, count), station(rows, count + 1));
    right[0] = coordinate;
    right[1] = energy;
    right[2] = crush;
    ++count;
}

double update_station(double* row, const CrushImpact& impact) noexcept {
    row[1] += impact.density;
    const double depth = (std::sqrt(2 * impact.stiffness_b * row[1]) - impact.stiffness_a) / impact.stiffness_b;
    const double crush = std::min(impact.maximum, std::max(row[2], std::max(0.0, depth)));
    const double growth = crush - row[2];
    row[2] = crush;
    return growth;
}

}  // namespace

void deposit_structural_crush(double* packet, std::size_t count, const CrushImpact& impact) noexcept {
    double* rows = packet + crush_header_size;
    const double left = impact.center - impact.reach;
    const double right = impact.center + impact.reach;
    for (const double coordinate : std::array<double, crush_station_extra>{left - edge, left, right, right + edge}) {
        insert_station(rows, count, coordinate);
    }

    double growth = 0;
    bool touched = false;
    std::size_t nearest = 0;
    double nearest_distance = std::abs(rows[0] - impact.center);
    const double reach = impact.reach + merge_distance;
    for (std::size_t i = 0; i < count; ++i) {
        double* row = station(rows, i);
        const double distance = std::abs(row[0] - impact.center);
        if (distance < nearest_distance) {
            nearest = i;
            nearest_distance = distance;
        }
        if (distance <= reach) {
            growth = std::max(growth, update_station(row, impact));
            touched = true;
        }
    }
    if (!touched) growth = std::max(growth, update_station(station(rows, nearest), impact));

    packet[0] = static_cast<double>(count);
    packet[1] = growth;
}

double CrushFace::at(double coordinate) const noexcept {
    if (coordinate <= position(0)) return crush(0);
    if (coordinate >= position(count - 1)) return crush(count - 1);
    std::size_t low = 0, high = count - 2;
    while (low < high) {
        const std::size_t mid = low + (high - low + 1) / 2;
        if (position(mid) <= coordinate) low = mid;
        else high = mid - 1;
    }
    const double ratio = (coordinate - position(low)) / (position(low + 1) - position(low));
    return crush(low) + (crush(low + 1) - crush(low)) * ratio;
}

}  // namespace junction
