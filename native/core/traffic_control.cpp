#include "traffic_control.h"

#include <algorithm>
#include <cmath>
#include <limits>
#include <vector>

namespace junction {
namespace {

enum CandidateField { Tick, HeadingX, HeadingY, Rolling, Emergency, NameStart, NameLength };

int priority(const double* candidate) noexcept {
    return (candidate[Rolling] != 0.0 ? 2 : 0) + (candidate[Emergency] != 0.0 ? 0 : 1);
}

bool id_precedes(const double* first, const double* second, const double* identities, std::size_t start,
        std::size_t length) noexcept {
    const auto first_length = static_cast<std::size_t>(first[length]);
    const auto second_length = static_cast<std::size_t>(second[length]);
    const auto first_start = static_cast<std::size_t>(first[start]);
    const auto second_start = static_cast<std::size_t>(second[start]);
    for (std::size_t index = 0; index < std::min(first_length, second_length); ++index) {
        if (identities[first_start + index] != identities[second_start + index]) {
            return identities[first_start + index] < identities[second_start + index];
        }
    }
    return first_length < second_length;
}

std::size_t select_group(const double* candidates, std::size_t count, const double* identities, double tolerance) noexcept {
    const auto row = [&](std::size_t index) { return candidates + index * all_way_candidate_stride; };
    int best_priority = priority(row(0));
    double best_tick = row(0)[Tick];
    for (std::size_t index = 1; index < count; ++index) {
        const int rank = priority(row(index));
        const double tick = row(index)[Tick];
        if (rank < best_priority || (rank == best_priority && tick < best_tick)) {
            best_priority = rank;
            best_tick = tick;
        }
    }
    const auto eligible = [&](const double* candidate) { return priority(candidate) == best_priority && candidate[Tick] == best_tick; };
    std::size_t unblocked = count, first = count;
    for (std::size_t index = 0; index < count; ++index) {
        const double* candidate = row(index);
        if (!eligible(candidate)) continue;
        if (first == count || id_precedes(candidate, row(first), identities, NameStart, NameLength)) first = index;
        bool must_yield = false;
        for (std::size_t other_index = 0; other_index < count; ++other_index) {
            const double* other = row(other_index);
            if (eligible(other) && candidate[HeadingX] * other[HeadingY] - candidate[HeadingY] * other[HeadingX] > tolerance) {
                must_yield = true;
                break;
            }
        }
        if (!must_yield && (unblocked == count || id_precedes(candidate, row(unblocked), identities, NameStart, NameLength))) unblocked = index;
    }
    return unblocked == count ? first : unblocked;
}

}  // namespace

void select_all_way_heads(const double* candidates, const double* group_sizes,
        std::size_t group_count, const double* identities, double heading_tolerance, double* output) noexcept {
    std::size_t start = 0;
    for (std::size_t group = 0; group < group_count; ++group) {
        const auto count = static_cast<std::size_t>(group_sizes[group]);
        output[group] = static_cast<double>(start + select_group(candidates + start * all_way_candidate_stride,
            count, identities, heading_tolerance));
        start += count;
    }
}

void select_unsignalized_releases(const double* candidates, std::size_t count, const double* group_modes,
        std::size_t group_count, const double* identities, const double* blockers, double* output) {
    enum Field { Group, Arrival, Distance, Stationary, AltEligible, LastPass, IdStart, IdLength, EdgeStart, EdgeCount };
    const auto row = [&](std::size_t index) { return candidates + index * unsignalized_candidate_stride; };
    const auto waiting_before = [&](const double* first, const double* second) {
        if (first[Arrival] != second[Arrival]) return first[Arrival] < second[Arrival];
        return id_precedes(first, second, identities, IdStart, IdLength);
    };
    const auto alternation_before = [&](const double* first, const double* second) {
        if (first[LastPass] != second[LastPass]) return first[LastPass] < second[LastPass];
        if (first[Distance] != second[Distance]) return first[Distance] < second[Distance];
        return waiting_before(first, second);
    };
    for (std::size_t group = 0; group < group_count; ++group) output[group] = -1.0;
    std::vector<std::size_t> stopped;
    for (std::size_t index = 0; index < count; ++index) {
        const double* candidate = row(index);
        const auto group = static_cast<std::size_t>(candidate[Group]);
        if (group_modes[group] != 0.0) {
            if (candidate[AltEligible] == 0.0) continue;
            const double previous = output[group];
            if (previous < 0.0 || alternation_before(candidate, row(static_cast<std::size_t>(previous)))) {
                output[group] = static_cast<double>(index);
            }
        } else if (candidate[Stationary] != 0.0 && candidate[EdgeCount] > 0.0) stopped.push_back(index);
    }
    if (stopped.empty()) return;

    // In the stopped graph, a direct blocker can reach a head precisely when
    // it is reachable from that head on the reverse edges. One search per
    // candidate checks all of its direct blockers, including those outside a cycle.
    std::vector<std::vector<std::size_t>> predecessors(count);
    for (std::size_t index = 0; index < count; ++index) {
        const double* candidate = row(index);
        if (candidate[Stationary] == 0.0) continue;
        const auto begin = static_cast<std::size_t>(candidate[EdgeStart]);
        const auto end = begin + static_cast<std::size_t>(candidate[EdgeCount]);
        for (std::size_t edge = begin; edge < end; ++edge) {
            if (blockers[edge] < 0.0) continue;
            const auto target = static_cast<std::size_t>(blockers[edge]);
            if (row(target)[Stationary] != 0.0) predecessors[target].push_back(index);
        }
    }
    std::stable_sort(stopped.begin(), stopped.end(), [&](std::size_t a, std::size_t b) { return waiting_before(row(a), row(b)); });
    std::vector<std::size_t> reached(count, 0), pending;
    for (const std::size_t head : stopped) {
        const double* candidate = row(head);
        const auto group = static_cast<std::size_t>(candidate[Group]);
        if (output[group] >= 0.0) continue;
        const std::size_t stamp = head + 1;
        pending.clear();
        pending.push_back(head);
        reached[head] = stamp;
        for (std::size_t cursor = 0; cursor < pending.size(); ++cursor) {
            for (const auto node : predecessors[pending[cursor]]) {
                if (reached[node] == stamp) continue;
                reached[node] = stamp;
                pending.push_back(node);
            }
        }
        const auto begin = static_cast<std::size_t>(candidate[EdgeStart]);
        const auto end = begin + static_cast<std::size_t>(candidate[EdgeCount]);
        bool all_return = true;
        for (std::size_t edge = begin; edge < end; ++edge) {
            if (blockers[edge] < 0.0 || reached[static_cast<std::size_t>(blockers[edge])] != stamp) {
                all_return = false;
                break;
            }
        }
        if (all_return) output[group] = static_cast<double>(head);
    }
}

void plan_single_lane_sections(const double* rows, std::size_t count, double tick, double* output) noexcept {
    enum Input { Ready, Busy, Response, Uphill, LastServed, Uncontrolled, Committed, ConvoyLimit, WasOccupied,
        LastClear, ClearanceTicks, ReadySince0, ReadySince1, Eta0, Eta1 };
    const auto has = [](int mask, int side) { return side >= 0 && (mask & (1 << side)) != 0; };
    const auto preferred = [](int mask, int previous) {
        if ((mask & 1) && previous != 0) return 0;
        if (mask & 2) return 1;
        return mask & 1 ? 0 : -1;
    };
    for (std::size_t index = 0; index < count; ++index) {
        const double* row = rows + index * single_lane_input_stride;
        const int ready = static_cast<int>(row[Ready]);
        const int busy = static_cast<int>(row[Busy]);
        const int response = static_cast<int>(row[Response]);
        const int previous = static_cast<int>(row[LastServed]);
        const bool uncontrolled = row[Uncontrolled] != 0.0;
        const double last_clear = row[WasOccupied] != 0.0 && !busy ? tick : row[LastClear];
        const int in_use = busy == 1 ? 0 : busy == 2 ? 1 : -1;
        const int waiting = in_use < 0 ? -1 : 1 - in_use;
        const int priority = has(response, waiting) ? waiting : preferred(response, previous);
        int permission = -1;
        bool reset = false;

        if (in_use >= 0) {
            if (has(ready, in_use) && !has(response, waiting) &&
                    (!has(ready, waiting) || (!uncontrolled && row[Committed] < row[ConvoyLimit]))) permission = in_use;
        } else if (!busy && (last_clear < 0.0 || tick - last_clear >= row[ClearanceTicks])) {
            const int uphill = static_cast<int>(row[Uphill]);
            if (priority >= 0) permission = priority;
            else if (has(ready, uphill)) permission = uphill;
            else if (uncontrolled && ready == 3) {
                if (row[ReadySince0] != row[ReadySince1]) permission = row[ReadySince0] < row[ReadySince1] ? 0 : 1;
                else if (row[Eta0] != row[Eta1]) permission = row[Eta0] < row[Eta1] ? 0 : 1;
                else permission = preferred(ready, previous);
            } else permission = preferred(ready, previous);
            reset = permission >= 0;
        }

        double* decision = output + index * single_lane_output_stride;
        decision[0] = permission;
        decision[1] = priority;
        decision[2] = last_clear;
        decision[3] = reset ? 1.0 : 0.0;
    }
}

void plan_zipper_merges(const double* observations, std::size_t count, const double* prefer_rival,
        std::size_t groups, const double* identities, double* output) noexcept {
    enum Field { Group, Kind, Approach, Measure, Requested, IdStart, IdLength };
    enum Observation { Downstream, Clearing, Claim };
    enum Forecast { Winner, Clearance, Prior };
    const auto row_at = [&](std::size_t index) { return observations + index * zipper_observation_stride; };
    const auto result_for = [&](std::size_t group) { return output + group * zipper_forecast_stride; };
    for (std::size_t group = 0; group < groups; ++group) {
        double* result = result_for(group);
        result[Winner] = -1;
        result[Clearance] = std::numeric_limits<double>::infinity();
        result[Prior] = -1;
    }
    for (std::size_t index = 0; index < count; ++index) {
        const double* row = row_at(index);
        double* result = result_for(static_cast<std::size_t>(row[Group]));
        if (row[Kind] == Clearing) result[Clearance] = row[Measure];
        if (row[Kind] == Downstream && (result[Prior] < 0 ||
                row[Measure] < row_at(static_cast<std::size_t>(result[Prior]))[Measure])) {
            result[Prior] = static_cast<double>(index);
        }
    }

    // A downstream observation can follow a claim in traversal order. Rank only after all are known.
    for (std::size_t index = 0; index < count; ++index) {
        const double* row = row_at(index);
        if (row[Kind] != Claim) continue;
        const auto group = static_cast<std::size_t>(row[Group]);
        double* result = result_for(group);
        if (result[Winner] < 0) {
            result[Winner] = static_cast<double>(index);
            continue;
        }
        const double* best = row_at(static_cast<std::size_t>(result[Winner]));
        const double prior = result[Prior] < 0 ? -1 : row_at(static_cast<std::size_t>(result[Prior]))[Approach];
        const bool repeats = row[Approach] == prior;
        const bool best_repeats = best[Approach] == prior;
        const auto ranks_first = [&]() {
            if (prefer_rival[group] != 0 && repeats != best_repeats) return !repeats;
            // ETAs within 1e-6 s are one arrival (float residue of a stop); mirrors ZIPPER_ETA_TIE_S in corridor-merge-guard.mjs.
            if (std::abs(row[Measure] - best[Measure]) >= 1e-6) return row[Measure] < best[Measure];
            if (repeats != best_repeats) return !repeats;
            if (row[Requested] != best[Requested]) return row[Requested] < best[Requested];
            return id_precedes(row, best, identities, IdStart, IdLength);
        };
        if (ranks_first()) result[Winner] = static_cast<double>(index);
    }
}

namespace {

enum PathField {
    PathGroup, PathSide, PathOwner, EntryGap, ExitGap, Speed, Cruise, Acceleration, EntryEta, ExitEta, PathStatus
};
enum PathCandidate { Distant, OtherOwner, CheckClearance, Blocked, Ready };

double arrival_time(double gap, double speed, double cruise, double acceleration) noexcept {
    if (gap == 0) return 0;
    const double to_cruise = std::max(0.0, (cruise - speed) / acceleration);
    const double acceleration_distance = (speed + cruise) / 2 * to_cruise;
    if (gap < acceleration_distance) {
        return gap / ((speed + std::sqrt(speed * speed + 2 * acceleration * gap)) / 2);
    }
    return to_cruise + (gap - acceleration_distance) / std::max(cruise, speed);
}

}  // namespace

void prepare_path_conflict_forecast(double* candidates, std::size_t count, double lookahead) noexcept {
    for (std::size_t index = 0; index < count; ++index) {
        double* row = candidates + index * path_candidate_stride;
        row[EntryEta] = arrival_time(row[EntryGap], row[Speed], row[Cruise], row[Acceleration]);
        row[ExitEta] = std::numeric_limits<double>::infinity();
        if (row[EntryEta] > lookahead) row[PathStatus] = Distant;
        else if (row[PathOwner] >= 0 && row[PathOwner] != row[PathSide]) row[PathStatus] = OtherOwner;
        else {
            row[PathStatus] = CheckClearance;
            row[ExitEta] = arrival_time(row[ExitGap], row[Speed], row[Cruise], row[Acceleration]);
        }
    }
}

void select_path_conflict_entries(const double* candidates, std::size_t count,
        std::size_t groups, double dt, double* output) noexcept {
    enum Decision { Demand, Preferred, Best0, Best1 };
    const auto row_at = [&](std::size_t index) { return candidates + index * path_candidate_stride; };
    const auto result_for = [&](std::size_t group) { return output + group * path_decision_stride; };
    for (std::size_t group = 0; group < groups; ++group) {
        double* decision = result_for(group);
        decision[Demand] = 0;
        decision[Preferred] = decision[Best0] = decision[Best1] = -1;
    }
    for (std::size_t index = 0; index < count; ++index) {
        const double* row = row_at(index);
        if (row[PathStatus] == Distant) continue;
        double* decision = result_for(static_cast<std::size_t>(row[PathGroup]));
        const auto side = static_cast<int>(row[PathSide]);
        decision[Demand] = static_cast<int>(decision[Demand]) | (1 << side);
        if (row[PathStatus] != Ready) continue;
        double& best = decision[Best0 + side];
        if (best < 0 || row[EntryEta] < row_at(static_cast<std::size_t>(best))[EntryEta]) {
            best = static_cast<double>(index);
        }
    }
    for (std::size_t group = 0; group < groups; ++group) {
        double* decision = result_for(group);
        if (decision[Best0] < 0 || decision[Best1] < 0) continue;
        const double* first = row_at(static_cast<std::size_t>(decision[Best0]));
        const double* second = row_at(static_cast<std::size_t>(decision[Best1]));
        if (first[PathOwner] < 0 && second[PathOwner] < 0 &&
                first[EntryEta] < second[ExitEta] + dt && second[EntryEta] < first[ExitEta] + dt) {
            decision[Preferred] = first[EntryEta] <= second[EntryEta] + dt ? 0 : 1;
        }
    }
}

std::size_t predict_priority_approaches(const double* transitions, const double* vehicles, std::size_t count,
        double roundabout_distance, double tolerance, double* output, std::size_t capacity) noexcept {
    enum Transition { Entry, DirectLimit, RoundaboutLimit, Ring };
    enum Vehicle { RouteStart, RouteCount, Front, CurrentSpeed, CruiseSpeed, AvailableAcceleration };
    enum Flag { Record = 1, Continue = 2, Circulating = 4 };
    std::size_t written = 0;
    for (std::size_t index = 0; index < count; ++index) {
        const double* vehicle = vehicles + index * priority_vehicle_stride;
        const auto start = static_cast<std::size_t>(vehicle[RouteStart]);
        const auto length = static_cast<std::size_t>(vehicle[RouteCount]);
        if (!length) continue;
        const auto transition_at = [&](std::size_t step) { return transitions + (start + step) * priority_transition_stride; };
        std::size_t first = 0;
        while (first < length && !(transition_at(first)[Entry] + tolerance >= vehicle[Front])) ++first;
        if (first == length) continue;
        const auto publish = [&](std::size_t step, double distance, int flags) {
            if (written < capacity) {
                double* row = output + written * priority_approach_stride;
                row[0] = static_cast<double>(index);
                row[1] = static_cast<double>(step);
                row[2] = distance;
                row[3] = (flags & Record) != 0 ? arrival_time(distance, vehicle[CurrentSpeed], vehicle[CruiseSpeed],
                    vehicle[AvailableAcceleration]) : 0;
                row[4] = flags;
            }
            ++written;
        };
        const double* next = transition_at(first);
        const double distance = std::max(0.0, next[Entry] - vehicle[Front]);
        const bool direct = distance <= next[DirectLimit];
        const bool on_ring = distance <= roundabout_distance && next[Ring] == 3;
        if (!direct && !on_ring) continue;
        publish(first, distance, (direct ? Record : 0) | (on_ring ? Continue : 0));
        if (!on_ring) continue;
        for (std::size_t step = first + 1; step < length; ++step) {
            const double* transition = transition_at(step);
            const double remaining = std::max(0.0, transition[Entry] - vehicle[Front]);
            if (remaining > roundabout_distance || (transition[Ring] != 2 && transition[Ring] != 3)) break;
            const bool record = remaining <= transition[RoundaboutLimit];
            publish(step, remaining, Continue | (record ? Record | Circulating : 0));
        }
    }
    return written;
}

}  // namespace junction
