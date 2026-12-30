#include "filtering.h"
#include "longitudinal.h"

#include <algorithm>
#include <cmath>
#include <limits>

namespace junction {
namespace {

constexpr double tolerance = 1e-8;
constexpr double infinity = std::numeric_limits<double>::infinity();

bool overlaps(double from, double until, double other_from, double other_until, double clearance) noexcept {
    return from < other_until + clearance - tolerance && until > other_from - clearance + tolerance;
}

bool earlier_identity(double first, double second, const std::vector<std::u16string>& labels) noexcept {
    const auto size = static_cast<double>(labels.size());
    if (first == second || !(first >= 0 && first < size && second >= 0 && second < size)) return false;
    return labels[static_cast<std::size_t>(first)] < labels[static_cast<std::size_t>(second)];
}

bool accepts_leader_class(std::uint32_t mask, double code) noexcept {
    return code >= 0 && code < 32 && ((mask >> static_cast<unsigned>(code)) & 1u) != 0;
}

}  // namespace

void choose_motorcycle_filtering(const FilteringInput& input, const double* occupants, std::size_t count,
    double owner, double tracked, const std::vector<std::u16string>& labels, double* output) noexcept {
    double& offset = output[0];
    double& leader = output[1];
    double& completed = output[2];
    double& gate_gap = output[3];
    double& speed_limit = output[4];
    offset = completed = 0;
    leader = -1;
    gate_gap = speed_limit = infinity;

    const double half_width = input.width / 2;
    const double rear = input.station - input.length / 2;
    const double front = input.station + input.length / 2;
    // v10 D4: an open-ended zone keeps the offset to the stop line (no return margin once riding); a ride still starts a return margin short of it (room to stop
    // at the line). There is no end gate: what stops the rider at the line is the stop line, signal or priority gate every vehicle has, and when that gate lets
    // the movement go the rider goes on with its offset and eases back on the junction movement (D5), never waits to re-centre (v10 fix).
    const bool near_start_end = front >= input.end - input.return_margin - tolerance;
    const bool near_end = input.open_end ? front >= input.end - tolerance : near_start_end;
    const double edge_distance = input.lane_width / 2 - input.edge_clearance - half_width;
    const double edge = edge_distance * input.side;
    double target = 0;

    if (input.offset == 0) {
        if (rear < input.start - tolerance || near_start_end || edge_distance <= tolerance) return;
        const double* candidate = nullptr;
        for (std::size_t index = 0; index < count; ++index) {
            const double* item = occupants + index * interval_stride;
            if (item[owner_column] == owner || item[from_column] < front - tolerance || item[from_column] > front + input.lookahead ||
                !overlaps(-half_width, half_width, item[lateral_min_column], item[lateral_max_column], input.lateral_clearance)) continue;
            if (!candidate || item[from_column] < candidate[from_column] ||
                (item[from_column] == candidate[from_column] && earlier_identity(item[owner_column], candidate[owner_column], labels))) {
                candidate = item;
            }
        }
        const double possible_speed = std::min(input.cruise, input.max_speed);
        // v10 D1: car_column holds a leader-class code (0 none, 1 car, 2 motorcycle, 3 heavy, 4 bicycle); a zone accepts the classes in its mask.
        if (!candidate || !accepts_leader_class(input.leader_mask, candidate[car_column]) || !std::isfinite(candidate[speed_column]) || candidate[speed_column] < 0 ||
            candidate[speed_column] + input.speed_advantage >= possible_speed ||
            overlaps(edge - half_width, edge + half_width, candidate[lateral_min_column], candidate[lateral_max_column],
                input.lateral_clearance)) return;
        if (input.speed > input.max_speed) {
            speed_limit = input.max_speed;
            return;
        }
        leader = candidate[owner_column];
        target = edge;
    } else if (tracked >= 0) {
        double leader_front = -infinity;
        for (std::size_t index = 0; index < count; ++index) {
            const double* item = occupants + index * interval_stride;
            if (item[owner_column] != tracked) continue;
            if (std::isnan(item[until_column]) || item[until_column] > leader_front) leader_front = item[until_column];
        }
        if (leader_front != -infinity) {
            completed = rear >= leader_front + input.longitudinal_clearance - tolerance;
            if (!completed) {
                leader = tracked;
                if (!near_end) target = edge;
            }
        }
    }

    if (input.open_end && input.offset != 0 && front >= input.end - tolerance) target = input.offset;  // v10 fix: at the end of an open zone the offset is held, not returned

    const double travel = input.max_lateral_speed * input.dt;
    const double delta = target - input.offset;
    offset = std::abs(delta) <= travel + tolerance ? target : input.offset + std::copysign(travel, delta);
    if (offset != input.offset) {
        const double lower = std::min(input.offset, offset) - half_width;
        const double upper = std::max(input.offset, offset) + half_width;
        // v10: on a derived zone a row that already overlaps the old position and lies on its far side (away from the centre) is no new conflict for a return (two riders
        // that meet side by side hold each other otherwise); a row on the centre side still blocks.
        const bool returning = input.derived && std::abs(offset) < std::abs(input.offset);
        for (std::size_t index = 0; index < count; ++index) {
            const double* item = occupants + index * interval_stride;
            if (item[owner_column] != owner && overlaps(rear, front, item[from_column], item[until_column], input.longitudinal_clearance) &&
                overlaps(lower, upper, item[lateral_min_column], item[lateral_max_column], input.lateral_clearance) &&
                !(returning && std::isfinite(item[lateral_min_column]) && std::isfinite(item[lateral_max_column]) &&
                    (input.offset < 0 ? -1 : 1) * ((item[lateral_min_column] + item[lateral_max_column]) / 2 - input.offset) > 0 &&
                    overlaps(input.offset - half_width, input.offset + half_width, item[lateral_min_column], item[lateral_max_column], input.lateral_clearance))) {
                offset = input.offset;
                break;
            }
        }
    }
    if (offset == 0) leader = -1;
    if (input.offset != 0 || offset != 0) {
        // derived: no gate for a rider already past the end (it returns when it can), nor for one held abreast of another (held_partner)
        bool yields = input.derived && front > input.end + tolerance;
        for (std::size_t index = 0; input.derived && !yields && input.speed <= 0.05 && index < count; ++index) {
            const double* item = occupants + index * interval_stride;
            yields = item[owner_column] != owner && overlaps(rear, front, item[from_column], item[until_column], 0) &&
                held_partner(item[car_column], item[speed_column], item[lateral_min_column], item[lateral_max_column], input.offset);
        }
        if (!input.open_end && !yields) gate_gap = std::max(0.0, input.end - front);
        speed_limit = input.max_speed;
    }
}

}  // namespace junction
