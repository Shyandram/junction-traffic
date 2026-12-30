#include "longitudinal.h"
#include "filtering.h"
#include "world/reaction.h"

#include <algorithm>
#include <cmath>
#include <iterator>
#include <limits>
#include <stdexcept>

namespace junction {
namespace {

double minimum(double first, double second) noexcept {
    if (std::isnan(first) || std::isnan(second)) {
        return std::numeric_limits<double>::quiet_NaN();
    }
    if (first == second) {
        return std::signbit(first) ? first : second;
    }
    return first < second ? first : second;
}

double maximum(double first, double second) noexcept {
    return -minimum(-first, -second);
}

enum RoadQueryColumn { query_segment, query_offset, query_min, query_max, query_clearance, query_curve, query_visible };

bool laterally_separated(const double* row, double min, double max, double clearance, double tolerance, double require_curve) noexcept {
    return !std::isnan(min) && (require_curve == 0.0 || row[curve_column] != 0.0) &&
        (row[lateral_max_column] + clearance <= min + tolerance ||
         row[lateral_min_column] - clearance >= max - tolerance);
}

bool credited_owner(double owner, const double* credits, std::size_t count) noexcept {
    for (std::size_t index = 0; index < count; ++index) if (credits[index] == owner) return true;
    return false;
}

// `raw` (optional): set to the nearest row's distance to its rear, offset + from - front, the standstill gap not subtracted (R22 contact rooms). The room is
// that distance minus the gap, evaluated in the same order as before ((offset + from - front) - gap), so it is unchanged; `raw` is never formed as room + gap,
// which rounds differently (A4: JS roomAhead forms raw directly).
int nearest_interval(const double* intervals, std::size_t count, const IntervalQuery& query,
        double& room, const double* credits = nullptr, std::size_t credit_count = 0,
        std::size_t stride = interval_stride, bool detached_credits = false, double* raw = nullptr,
        const double* ignored = nullptr, std::size_t ignored_count = 0) noexcept {
    int nearest = -1;
    const bool apply_credits = credit_count > 0 && query.offset == query.front;
    // ABI 3: a member query searches only the rows below its visibility limit (the boundary's row count); +infinity searches every row
    if (query.visible_limit < static_cast<double>(count)) count = static_cast<std::size_t>(query.visible_limit);
    for (std::size_t index = 0; index < count; ++index) {
        const double* row = intervals + index * stride;
        if (row[owner_column] == query.owner || query.offset + row[until_column] < query.front - query.tolerance) continue;
        if (ignored_count && credited_owner(row[owner_column], ignored, ignored_count)) continue;
        if (apply_credits && (detached_credits || row[from_column] <= query.tolerance) &&
            credited_owner(row[owner_column], credits, credit_count)) continue;
        if (laterally_separated(row, query.lateral_min, query.lateral_max, query.clearance, query.tolerance, query.require_curve)) continue;
        const double distance = query.offset + row[from_column] - query.front;
        const double gap = distance - query.gap;
        if (gap < room) {
            room = gap;
            nearest = static_cast<int>(index);
            if (raw) *raw = distance;
        }
    }
    return nearest;
}

double moving_leader_speed(const LongitudinalAdvanceInput& input) noexcept {
    if (input.leader_headway == 0.0) return std::numeric_limits<double>::infinity();
    const double step = input.step;
    const double leader_reduction = maximum(input.preferred_braking, input.leader_braking) * step;
    const double leader_steps = std::floor(input.leader_speed / leader_reduction);
    const double leader_distance = maximum(0.0, step * leader_steps *
        (input.leader_speed - leader_reduction * (leader_steps + 1.0) / 2.0));
    const double budget = input.spacing + leader_distance;
    if (budget == 0.0) return 0.0;
    const double reduction = input.preferred_braking * step;
    const double scaled_budget = budget / (reduction * step);
    const double linear = input.leader_headway / step - 0.5;
    const double twice_scaled = 2.0 * scaled_budget;
    const double steps = std::floor(twice_scaled / (std::hypot(linear, std::sqrt(twice_scaled)) + linear));
    const double speed = reduction * steps;
    const double remaining = budget - speed * (input.leader_headway + step * (steps - 1.0) / 2.0);
    return speed + maximum(0.0, remaining) / (input.leader_headway + steps * step);
}

}  // namespace

double stationary_safe_speed(double room, double braking, double dt, double tolerance) noexcept {
    const double step = braking * dt;
    return room <= tolerance ? 0.0 : std::sqrt(step * step + (2.0 * braking) * room) - step;
}

double leader_braking_speed(
    double gap, double leader_speed, double leader_braking, double braking, double dt, double headway) noexcept {
    const double leader_reduction = std::max(braking, leader_braking) * dt;
    const double leader_steps = std::floor(leader_speed / leader_reduction);
    const double budget = gap + std::max(0.0, dt * leader_steps *
        (leader_speed - leader_reduction * (leader_steps + 1.0) / 2.0));
    if (budget == 0.0) return 0.0;
    const double reduction = braking * dt;
    const double scaled_budget = budget / (reduction * dt);
    const double linear = headway / dt - 0.5;
    const double steps = std::floor(
        2.0 * scaled_budget / (std::hypot(linear, std::sqrt(2.0 * scaled_budget)) + linear));
    const double speed = reduction * steps;
    const double remaining = budget - speed * (headway + dt * (steps - 1.0) / 2.0);
    return speed + std::max(0.0, remaining) / (headway + steps * dt);
}

LongitudinalResult solve_longitudinal(const LongitudinalInput& input) noexcept {
    const double braking_step = input.braking * input.step;
    const double obstacle_speed = stationary_safe_speed(input.stopping_room, input.preferred_braking, input.step, input.tolerance);
    const double safe_speed = minimum(obstacle_speed, input.leader_safe_speed);
    const double bounded_speed = minimum(input.free_speed, maximum(maximum(0.0, input.speed - braking_step), safe_speed));
    const double next_speed = minimum(bounded_speed, input.paced_speed);
    return {bounded_speed, next_speed, next_speed * input.step > input.room + input.tolerance};
}

LongitudinalAdvanceResult advance_longitudinal_vehicle(const LongitudinalAdvanceInput& input) noexcept {
    const double leader_limit = moving_leader_speed(input);
    // The response buffer belongs in the safe-speed calculation, while the
    // movement and capability limits continue to use the actual tick duration.
    // v0.3 interaction: with a buffer the limit is about room / (step + buffer), so speed and room would shrink geometrically and never reach
    // rest (a stop sign never counts the full stop). Under half a rest-snap step of room (rest_snap_mps * step / 2, 5 mm) the room counts as
    // used up: the car holds at rest, which the brake ramp can always do from the speed left there (under rest_snap_mps / 2 / (step + buffer)).
    const double buffered_tolerance = input.rest_snap_mps > 0
        ? std::max(input.tolerance, 0.5 * input.rest_snap_mps * input.step) : input.tolerance;
    const double obstacle_limit = input.stationary_response_s > 0
        ? stationary_safe_speed(input.stopping_room, input.preferred_braking,
            input.step + input.stationary_response_s, buffered_tolerance)
        : std::numeric_limits<double>::infinity();
    const auto plan = solve_longitudinal({input.speed, input.free_speed, input.room, input.stopping_room,
        input.braking, input.preferred_braking, input.step, input.tolerance,
        minimum(leader_limit, obstacle_limit), input.paced_speed});
    // Rules 1b-M, 1b-R, 1b-S: a follower held by the gap bound to a leader at exact rest (the bound is under rest_snap_mps) rolls the
    // remaining room at a constant low speed and stops exactly (see corridor-longitudinal.mjs); rest_snap_mps 0 disables it.
    bool has_roll = false;
    double roll_speed = 0.0;
    if (!plan.safety_brake && input.leader_headway != 0.0 && input.leader_speed == 0.0 && leader_limit < input.rest_snap_mps) {
        const double target = input.room <= input.tolerance ? 0.0
            : minimum(minimum(input.rest_snap_mps, input.room / input.step), minimum(input.free_speed, input.paced_speed));
        if (input.speed - input.braking * input.step <= target) {
            has_roll = true;
            roll_speed = target;
        }
    }
    if (input.mode == 1) {
        // Mode 1 ("off", R22): mirrors advanceNoTeleport in corridor-longitudinal.mjs. Nothing clamps to room, nothing teleports.
        const double floor_speed = maximum(0.0, input.speed - input.braking * input.step);
        const bool overrun = floor_speed * input.step > input.contact_room + input.tolerance;
        const double next = overrun ? floor_speed : has_roll ? roll_speed : plan.next_speed;
        if (input.brake_jerk_mps3 > 0 && next < input.speed) {
            const auto brake = world::advance_brake_ramp(input.speed, input.previous_brake_mps2,
                (input.speed - next) / input.step, input.braking, input.brake_jerk_mps3, input.step);
            const bool ramp_overrun = brake.distance_m > input.contact_room + input.tolerance;
            return {plan.bounded_speed, plan.next_speed, brake.speed_mps,
                minimum(input.limit, input.position + brake.distance_m), input.position, false, false,
                ramp_overrun, !ramp_overrun && brake.distance_m > input.room + input.tolerance, brake.brake_mps2};
        }
        const auto free_at = [&](double velocity) { return minimum(input.limit, input.position + velocity * input.step); };
        return {plan.bounded_speed, plan.next_speed, next, free_at(next), free_at(0.0), false,
            overrun ? false : has_roll && roll_speed == 0.0, overrun, !overrun && plan.safety_brake};
    }
    const double speed = plan.safety_brake ? input.room / input.step : has_roll ? roll_speed : plan.next_speed;
    const auto at_speed = [&](double velocity) {
        return minimum(input.limit, input.position + minimum(velocity * input.step, input.room));
    };
    return {plan.bounded_speed, plan.next_speed, speed, at_speed(speed), at_speed(0.0), plan.safety_brake, has_roll && roll_speed == 0.0,
        false, false};
}

int find_nearest_interval(const double* intervals, std::size_t count, const IntervalQuery& query) noexcept {
    double room = std::numeric_limits<double>::infinity();
    return nearest_interval(intervals, count, query, room, nullptr, 0, car_column);
}

void RoadOccupancyIndex::reset() noexcept {
    step_start_sizes_.clear();
    step_start_readers_.clear();
    unseen_.clear();
    for (auto& row : segments_) row.second.clear();
    owner_labels_.clear();
}

void RoadOccupancyIndex::append_owner_labels(std::vector<std::u16string>& labels) {
    owner_labels_.insert(owner_labels_.end(), std::make_move_iterator(labels.begin()), std::make_move_iterator(labels.end()));
}

void RoadOccupancyIndex::freeze_segment(std::size_t segment, const std::vector<std::size_t>& order) {
    auto& rows = segments_.at(segment);
    std::vector<double> sorted;
    sorted.reserve(rows.size());
    for (const auto index : order) {
        const auto first = rows.begin() + index * interval_stride;
        sorted.insert(sorted.end(), first, first + interval_stride);
    }
    rows = std::move(sorted);
    step_start_sizes_[segment] = order.size();
}

void RoadOccupancyIndex::add_step_start_reader(double owner) {
    step_start_readers_.insert(owner);
}

bool RoadOccupancyIndex::reads_step_start(double owner) const {
    return step_start_readers_.count(owner) != 0;
}

double RoadOccupancyIndex::visible_limit(std::size_t segment, double owner) const {
    if (!reads_step_start(owner)) return std::numeric_limits<double>::infinity();
    const auto it = step_start_sizes_.find(segment);
    return it == step_start_sizes_.end() ? 0.0 : static_cast<double>(it->second);
}

void RoadOccupancyIndex::choose_motorcycle_filtering(std::size_t segment, double owner, double tracked,
        const FilteringInput& input, double* output) const noexcept {
    const auto found = segments_.find(segment);
    const auto* rows = found == segments_.end() ? nullptr : found->second.data();
    const auto count = found == segments_.end() ? 0 : found->second.size() / interval_stride;
    const auto visible = static_cast<std::size_t>(std::min(static_cast<double>(count), visible_limit(segment, owner)));
    junction::choose_motorcycle_filtering(input, rows, visible, owner, tracked, owner_labels_, output);
}

void RoadOccupancyIndex::reserve(const double* intervals, std::size_t count) {
    for (std::size_t index = 0; index < count; ++index) {
        const double* row = intervals + index * road_interval_stride;
        auto& segment = segments_[static_cast<std::size_t>(row[0])];
        segment.insert(segment.end(), row + 1, row + road_interval_stride);
    }
}

int RoadOccupancyIndex::nearest(std::size_t segment, const IntervalQuery& query) const noexcept {
    const auto found = segments_.find(segment);
    if (found == segments_.end()) return -1;
    const auto& rows = found->second;
    double room = std::numeric_limits<double>::infinity();
    return nearest_interval(rows.data(), rows.size() / interval_stride, query, room);
}

bool RoadOccupancyIndex::admission_blocked(std::size_t segment, const AdmissionQuery& query) const noexcept {
    const auto found = segments_.find(segment);
    if (found == segments_.end()) return false;
    const auto& rows = found->second;
    for (std::size_t index = 0; index < rows.size(); index += interval_stride) {
        const double* row = rows.data() + index;
        if (query.offset + row[until_column] > query.rear - query.gap + query.tolerance &&
            query.offset + row[from_column] < query.front + query.gap - query.tolerance &&
            !laterally_separated(row, query.lateral_min, query.lateral_max, query.clearance, query.tolerance, query.require_curve)) return true;
    }
    return false;
}

RoadRouteNearest RoadOccupancyIndex::nearest_route(const double* sections, std::size_t count, const double* credits,
        std::size_t credit_count, double owner, double front, double gap, double tolerance,
        const double* ignored_owners, std::size_t ignored_count) const noexcept {
    RoadRouteNearest result{-1, -1, std::numeric_limits<double>::infinity()};
    std::vector<double> both;
    if (const auto found = unseen_.find(owner); found != unseen_.end()) {
        both = found->second;
        both.insert(both.end(), ignored_owners, ignored_owners + ignored_count);
        ignored_owners = both.data();
        ignored_count = both.size();
    }
    for (std::size_t index = 0; index < count; ++index) {
        const double* section = sections + index * road_query_stride;
        const auto segment = static_cast<std::size_t>(section[query_segment]);
        const auto found = segments_.find(segment);
        if (found == segments_.end()) continue;
        const auto& rows = found->second;
        const IntervalQuery query{owner, section[query_offset], front, gap, tolerance,
            section[query_min], section[query_max], section[query_clearance], section[query_curve], std::min(section[query_visible], visible_limit(segment, owner))};
        const int nearest = nearest_interval(rows.data(), rows.size() / interval_stride, query, result.room, credits, credit_count, interval_stride, false,
            &result.raw, ignored_owners, ignored_count);
        if (nearest >= 0) {
            result.section_index = static_cast<int>(index);
            result.interval_index = nearest;
        }
    }
    return result;
}

bool RoadOccupancyIndex::route_admission_blocked(const double* sections, std::size_t count,
        double rear, double front, double gap, double tolerance) const noexcept {
    for (std::size_t index = 0; index < count; ++index) {
        const double* section = sections + index * road_query_stride;
        if (admission_blocked(static_cast<std::size_t>(section[query_segment]), {section[query_offset], rear, front, gap, tolerance,
                section[query_min], section[query_max], section[query_clearance], section[query_curve]})) return true;
    }
    return false;
}

void RoadOccupancyIndex::advance_centered_batch(const double* parts, const double* jobs, std::size_t count,
        const double* leaders, double* receiving, const double* gates, const double* movement_owners,
        std::size_t owner_count, const double* conflicts, const double* reservations, const double* paths,
        double* path_states, const double* merges, double* merge_states, double step, double tolerance,
        double* output, double* sweeps) {
    enum Part { Segment, Offset, End, LeaderStart, LeaderCount, LateralClearance, VisibleLimit };  // ABI 3: VisibleLimit
    enum Job {
        PartStart, PartCount, Owner, Position, HalfLength, Gap, Speed, FreeSpeed, Braking, PreferredBraking, Headway,
        Limit, ReceivingKey, GateGap, GateStart, GateCount, ReservationStart, ReservationCount, VehicleLengthWithGap,
        PathStart, PathCount, MergeStart, MergeCount, PacedSpeed, HalfWidth, IsCar, FailureStopFront, HoldStart, RestSnap,
        Mode, ContactRoom, AheadReserve,  // Task 7 (ABI 2); AheadReserve (7D, R12): added to the first open gate's required room
        Member  // ABI 3 (C-MZ1 MZ-6, spec 5.7 (4)): 1 for a component member, which reads the step-start copies of the arrays other jobs write
    };
    enum ContactTerm { ContactCaller = 0, ContactBody, ContactGate, ContactBoundary, ContactPath, ContactMergeQueue, ContactMergeYield, ContactFailure };
    enum Gate { Entry, Exit, CheckStart, RequiredRoom, Movement, ConflictStart, ConflictCount, OutletLength, CreditOccupancy, StorageClosed };
    enum OwnerField { OwnedMovement, OwnerKey, Progress, ReservedLength, ReleasedRear };
    enum ConflictField { OtherMovement, Clearance };
    enum ReservationField { CommitAt, RetainUntil, MovementEntry, ReservedMovement, ReserveOutlet };
    enum PathField { PathKey, PathSide, RegionStart, RegionEnd, PathBlocked, PathRank };  // Ruling 1b-AF: Rank is the step-start ranking (0 owns), +infinity when not a contender
    enum PathState { ActualSide, PreferredSide, PathOwnerRank, PathOwnerOverran };  // PathOwnerRank: -1 for an ordinary owner, else the rank of the overrunner that took the region
    enum MergeField { MergeKey, MergeFrom, MergeUntil, MergeSource, EntryDenied, MergeRank, MergeStartHeld, MergeSeamLine };
    enum MergeState { MergeOwner, OwnerSource, OwnerShared, MergeOwnerRank, MergeOwnerOverran, MergeStartWinner, StartWinnerSource };
    enum ResultFlag {
        BoundaryHold = 1, BoundaryExit = 2, GateHold = 4, DownstreamHold = 8, ConflictHold = 16, PathHold = 32,
        MergeQueue = 64, MergeYield = 128, ZipperPace = 256, FailureHold = 512, StartHeld = 1024, Overrun = 2048, GapIntrusion = 4096
    };
    constexpr double no_reservation = -1;
    // Task 7D (review M-1): `start_distance` is set for an owner this batch inserts (it crossed this step): its front's start-of-step distance to the
    // movement entry, the row it had in the ahead reserve. NaN for the owners the packet brings (the JS reserve already leaves those out).
    struct SignalOwner { double key, progress, reserved_length, released_rear, start_distance; };
    std::unordered_map<std::size_t, std::vector<SignalOwner>> signal_owners;
    for (std::size_t index = 0; index < owner_count; ++index) {
        const double* row = movement_owners + index * centered_owner_stride;
        signal_owners[static_cast<std::size_t>(row[OwnedMovement])].push_back(
            {row[OwnerKey], row[Progress], row[ReservedLength], row[ReleasedRear], std::numeric_limits<double>::quiet_NaN()});
    }
    // ABI 3 (C-MZ1 MZ-6, spec 5.7 (4) audit): the batch arrays a job reads after an earlier job may have written them. A member job reads these step-start
    // copies, never the live values: the movement owners (signal_owners), the path states and the receiving slots. The merge hold of a member already reads
    // only step-start values (MergeStartHeld, MergeSeamLine), and occupancy rows are limited by VisibleLimit.
    bool any_member = false;
    for (std::size_t index = 0; index < count; ++index) any_member = any_member || jobs[index * centered_job_stride + Member] != 0;
    const auto signal_owners_start = any_member ? signal_owners : decltype(signal_owners){};
    std::vector<double> path_states_start, receiving_start;
    if (any_member) {
        std::size_t path_extent = 0, receiving_extent = 0;
        for (std::size_t index = 0; index < count; ++index) {
            const double* job = jobs + index * centered_job_stride;
            if (job[ReceivingKey] >= 0) receiving_extent = std::max(receiving_extent, static_cast<std::size_t>(job[ReceivingKey]) + 1);
            for (std::size_t part = 0; part < static_cast<std::size_t>(job[PathCount]); ++part) {
                const double* path = paths + (static_cast<std::size_t>(job[PathStart]) + part) * centered_path_stride;
                path_extent = std::max(path_extent, (static_cast<std::size_t>(path[PathKey]) + 1) * centered_path_state_stride);
            }
        }
        path_states_start.assign(path_states, path_states + path_extent);
        receiving_start.assign(receiving, receiving + receiving_extent);
    }
    std::vector<double> credits;
    const double infinity = std::numeric_limits<double>::infinity();
    const double absent = std::numeric_limits<double>::quiet_NaN();
    std::size_t used_sweeps = 0;
    for (std::size_t index = 0; index < count; ++index) {
        const double* job = jobs + index * centered_job_stride;
        const double* route = parts + static_cast<std::size_t>(job[PartStart]) * centered_part_stride;
        const auto length = static_cast<std::size_t>(job[PartCount]);
        const auto part_at = [&](std::size_t part) { return route + part * centered_part_stride; };
        const auto index_at = [&](double position) {
            std::size_t first = 0, last = length - 1;
            while (first < last) {
                const auto mid = first + (last - first) / 2;
                if (position < part_at(mid)[End]) last = mid;
                else first = mid + 1;
            }
            return first;
        };

        const bool member = job[Member] != 0;
        const auto& owners_read = member ? signal_owners_start : signal_owners;
        const double front = job[Position] + job[HalfLength];
        const double free_speed = job[FreeSpeed], headway = job[Headway];
        const double horizon = free_speed * step + free_speed * free_speed / (2 * job[PreferredBraking]);
        const double following = headway == 0 ? horizon : horizon + free_speed * (headway - step);
        const double* current = part_at(index_at(job[Position]));
        const auto found_unseen = unseen_.find(job[Owner]);
        const auto* unseen = found_unseen == unseen_.end() ? nullptr : &found_unseen->second;
        const auto clearance = [&](double start, double distance, const std::vector<double>* credited, bool following_lane,
                bool detached_credits = false) {
            RoadRouteNearest result{-1, -1, infinity};
            for (auto section = index_at(start); section < length; ++section) {
                const double* part = part_at(section);
                if (part[Offset] > start + distance + job[Gap]) break;
                const auto found = segments_.find(static_cast<std::size_t>(part[Segment]));
                if (found == segments_.end()) continue;
                const auto& rows = found->second;
                const bool lateral = following_lane && part[Segment] == current[Segment] && !std::isnan(current[LateralClearance]);
                const int nearest = nearest_interval(rows.data(), rows.size() / interval_stride,
                    {job[Owner], part[Offset], start, job[Gap], tolerance, lateral ? -job[HalfWidth] : absent,
                        lateral ? job[HalfWidth] : absent, lateral ? current[LateralClearance] : 0, 0, part[VisibleLimit]}, result.room,
                    credited ? credited->data() : nullptr, credited ? credited->size() : 0, interval_stride, detached_credits, &result.raw,
                    unseen ? unseen->data() : nullptr, unseen ? unseen->size() : 0);
                if (nearest < 0) continue;
                result.section_index = static_cast<int>(section);
                result.interval_index = nearest;
            }
            result.unclamped = result.room;
            result.room = maximum(0, result.room);
            return result;
        };
        const auto nearest = clearance(front, following, nullptr, true);
        const double spacing = nearest.room;
        const int leader_part = nearest.section_index, leader_index = nearest.interval_index;
        double leader_speed = 0, leader_braking = 0, moving_headway = 0;
        if (headway != 0 && leader_part >= 0) {
            const double* part = part_at(static_cast<std::size_t>(leader_part));
            // New sweeps are appended after the input snapshot and represent occupancy only.
            if (leader_index < part[LeaderCount]) {
                const double* meta = leaders + (static_cast<std::size_t>(part[LeaderStart]) + leader_index) * 2;
                if (!std::isnan(meta[1])) {
                    leader_speed = meta[0];
                    leader_braking = meta[1];
                    moving_headway = headway;
                }
            }
        }
        double gate_gap = job[GateGap];
        int gate_flag = GateHold;
        std::size_t blocking_gate = 0;
        const auto gate_start = static_cast<std::size_t>(job[GateStart]);
        const auto gate_count = static_cast<std::size_t>(job[GateCount]);
        const auto gate_at = [&](std::size_t index) { return gates + (gate_start + index) * centered_gate_stride; };
        // Task 7D (R12, U3): `reserve` is the job's AheadReserve for the first open gate (the next untraversed movement, by the packer) and 0 for the others;
        // the same field value, in the same place of the sum, as research/corridor-world.mjs canReceive. It is 0 under "pre-g27".
        // An owner this batch inserted that was strictly nearer the entry at the start of the step is already in `reserve` (it was a row and no owner
        // when JS summed it): it is not charged again as an owner (review M-1), the same total as JS, which leaves current owners out of the reserve.
        const auto can_receive = [&](const double* gate, double reserve) {
            if (gate[StorageClosed] != 0) return false;
            double required = gate[RequiredRoom] + reserve;
            const double reserve_distance = reserve > 0 ? gate[Entry] - (job[Position] + job[HalfLength]) : -infinity;
            const bool reserve_outlet = gate[OutletLength] >= 0;
            const bool credit_occupancy = gate[CreditOccupancy] != 0;
            bool detached_credits = false;
            if (reserve_outlet) {
                credits.clear();
                const auto found = owners_read.find(static_cast<std::size_t>(gate[Movement]));
                if (found != owners_read.end()) {
                    for (const auto& owner : found->second) {
                        if (owner.key == job[Owner]) continue;
                        // A moving vehicle just beyond the mouth can still be charged as storage.
                        // It no longer owns the movement or holds a competing approach.
                        if (owner.released_rear >= 0) {
                            if (!credit_occupancy || owner.released_rear >= required + job[Gap] - tolerance) continue;
                            detached_credits = true;
                        }
                        if (owner.reserved_length == no_reservation) return false;
                        if (owner.start_distance < reserve_distance) {
                            if (credit_occupancy) credits.push_back(owner.key);
                            continue;
                        }
                        required += owner.reserved_length;
                        if (credit_occupancy) credits.push_back(owner.key);
                    }
                }
                if (gate[OutletLength] < required - tolerance) return false;
            }
            return clearance(gate[CheckStart], required, credit_occupancy ? &credits : nullptr, false, detached_credits).room >= required - tolerance;
        };
        for (std::size_t gate_index = 0; gate_index < gate_count; ++gate_index) {
            const double* gate = gate_at(gate_index);
            const auto first_conflict = static_cast<std::size_t>(gate[ConflictStart]);
            const auto end = first_conflict + static_cast<std::size_t>(gate[ConflictCount]);
            bool blocked = false;
            for (auto conflict = first_conflict; conflict < end; ++conflict) {
                const double* opposing = conflicts + conflict * centered_conflict_stride;
                const auto found = owners_read.find(static_cast<std::size_t>(opposing[OtherMovement]));
                if (found == owners_read.end()) continue;
                for (const auto& owner : found->second) {
                    if (owner.released_rear >= 0 || owner.key == job[Owner] || owner.progress > opposing[Clearance] + tolerance) continue;
                    blocked = true;
                    break;
                }
                if (blocked) break;
            }
            if (!blocked && can_receive(gate, gate_index == 0 ? job[AheadReserve] : 0.0)) continue;
            gate_gap = maximum(0.0, gate[Entry] - front);
            gate_flag = blocked ? ConflictHold : DownstreamHold;
            blocking_gate = gate_index;
            break;
        }
        double* slot = job[ReceivingKey] < 0 ? nullptr : receiving + static_cast<std::size_t>(job[ReceivingKey]);
        const double slots_read = !slot ? infinity : member ? receiving_start[static_cast<std::size_t>(job[ReceivingKey])] : *slot;
        const double boundary_room = slot && slots_read == 0 ? maximum(0.0, job[Limit] - job[Position]) : infinity;
        const auto path_start = static_cast<std::size_t>(job[PathStart]);
        const auto path_count = static_cast<std::size_t>(job[PathCount]);
        const auto path_at = [&](std::size_t part) { return paths + (path_start + part) * centered_path_stride; };
        const auto path_state = [&](const double* path) {
            return path_states + static_cast<std::size_t>(path[PathKey]) * centered_path_state_stride;
        };
        double path_room = infinity, path_key = -1;
        for (std::size_t section = 0; section < path_count; ++section) {
            const double* path = path_at(section);
            if (path[RegionStart] > job[Position] + horizon) break;
            // A centre already past the region's start has no line ahead of it (U9; the legacy model never reaches such a state with a held room).
            if (job[Position] >= path[RegionEnd] - tolerance || (job[Mode] == 1.0 && job[Position] > path[RegionStart] + tolerance)) continue;
            const double* state = member ? path_states_start.data() + static_cast<std::size_t>(path[PathKey]) * centered_path_state_stride : path_state(path);
            // 1b-AF: an owner that took the region by overrunning does not hold a vehicle that ranks better than it
            const bool ignored = state[PathOwnerOverran] != 0 && path[PathRank] < state[PathOwnerRank];
            const double owner = state[ActualSide] >= 0 && !ignored ? state[ActualSide] : state[PreferredSide];
            if ((owner >= 0 && owner != path[PathSide]) || path[PathBlocked] != 0) {
                path_room = maximum(0, path[RegionStart] - job[Position]);
                path_key = path[PathKey];
                break;
            }
        }
        const auto merge_start = static_cast<std::size_t>(job[MergeStart]);
        const auto merge_count = static_cast<std::size_t>(job[MergeCount]);
        const auto merge_at = [&](std::size_t region) { return merges + (merge_start + region) * centered_merge_stride; };
        const auto merge_state = [&](const double* region) {
            return merge_states + static_cast<std::size_t>(region[MergeKey]) * centered_merge_state_stride;
        };
        const auto shares_approach = [](const double* region, const double* state) {
            return region[MergeSource] >= 0 && region[MergeSource] == state[OwnerSource];
        };
        const auto merge_conflicts = [&](const double* region, const double* state) {
            if (state[MergeOwner] < 0) {
                // 1b-AF/1b-AG, order independence: with no owner yet a vehicle that ranks behind the step-start winner (a finite rank above 0) is held by that winner
                // as by an owner of rank 0 (the same rule as the JS guard's heldBy)
                const double mine = region[MergeRank];
                return state[MergeStartWinner] >= 0 && std::isfinite(mine) && mine > 0 &&
                    !(region[MergeSource] >= 0 && region[MergeSource] == state[StartWinnerSource]) && state[MergeStartWinner] != job[Owner];
            }
            if (!(!shares_approach(region, state) && (state[OwnerShared] != 0 || state[MergeOwner] != job[Owner]))) return false;
            return !(state[MergeOwnerOverran] != 0 && region[MergeRank] < state[MergeOwnerRank]);  // 1b-AF, as in the JS guard
        };
        double merge_room = infinity, merge_entry_room = infinity, merge_key = -1, merge_entry_key = -1;
        for (std::size_t section = 0; section < merge_count; ++section) {
            const double* region = merge_at(section);
            if (region[MergeFrom] > front + horizon) break;
            if (front >= region[MergeUntil] - tolerance) continue;
            // A front already past the region's start has no line ahead of it (U9; unreachable with a held room in the legacy model).
            // C-AF2/C-AF3 ("off"): the hold reads only the step-start owner, else the step-start winner by rank (MergeStartHeld, decided in JS from the step-start
            // snapshot), never the in-step owner, so it does not depend on the processing order. Legacy keeps the live test.
            if (merge_room == infinity && (job[Mode] != 1.0 || front <= region[MergeFrom] + tolerance) &&
                (job[Mode] == 1.0 ? region[MergeStartHeld] == 1 : merge_conflicts(region, merge_state(region)))) {
                merge_room = maximum(0, region[MergeFrom] - front);
                merge_key = region[MergeKey];
            }
            // C-AQ2 ("off"): a non-owner already inside an approach-following region yields at its own seam (SeamLine >= 0, decided in JS from the step-start snapshot)
            if (merge_room == infinity && region[MergeSeamLine] >= 0) {
                merge_room = maximum(0, region[MergeSeamLine] - front);
                merge_key = region[MergeKey];
            }
            if (merge_entry_room == infinity && region[EntryDenied] != 0 && front <= region[MergeFrom] + tolerance) {
                merge_entry_room = maximum(0, region[MergeFrom] - front);
                merge_entry_key = region[MergeKey];
            }
            if (merge_room != infinity && merge_entry_room != infinity) break;
        }
        const double failure_room = maximum(0, job[FailureStopFront] - job[HalfLength] - job[Position]);
        const double stationary_room = minimum(failure_room,
            minimum(minimum(minimum(boundary_room, gate_gap), path_room), minimum(merge_room, merge_entry_room)));
        const double room = minimum(spacing, stationary_room);
        // Task 7 (R22): the contact room is the nearest distance to a physical contact or a rule line, with the standstill gap not subtracted.
        // `contact` starts at the caller's ContactRoom and takes the smaller term; the first term to reach the minimum wins ties, in the order
        // body, gate, boundary, path, merge queue, merge yield, failure. The winner is returned so JS never infers it from flags.
        // A body ahead is reached at its rear: the raw distance to it (the standstill gap not subtracted), plus the leader's minimum travel this tick. A4: raw is the
        // interval search's own distance, as JS roomAhead forms it (offset + from - front), never the unclamped room plus the gap.
        double contact = job[ContactRoom];
        double winner = ContactCaller, winner_index = -1;
        const auto offer = [&](double value, double code, double at) {
            if (value < contact) { contact = value; winner = code; winner_index = at; }
        };
        if (leader_part >= 0) {
            const double minimum_travel = moving_headway == 0 ? 0.0 : maximum(0.0, leader_speed - leader_braking * step) * step;
            offer(maximum(0.0, nearest.raw + minimum_travel), ContactBody, -1);
        }
        offer(gate_gap, ContactGate, gate_flag == GateHold ? -1 : static_cast<double>(blocking_gate));
        offer(boundary_room, ContactBoundary, -1);
        offer(path_room, ContactPath, path_key);
        offer(merge_room, ContactMergeQueue, merge_key);
        offer(merge_entry_room, ContactMergeYield, merge_entry_key);
        offer(failure_room, ContactFailure, -1);
        if (job[Mode] != 0.0 && job[Mode] != 1.0) throw std::invalid_argument("Invalid centered road batch mode");
        const int mode = static_cast<int>(job[Mode]);
        const auto result = advance_longitudinal_vehicle({job[Speed], free_speed, room,
            moving_headway == 0 ? room : stationary_room, job[Braking], job[PreferredBraking], step, tolerance, job[PacedSpeed],
            spacing, leader_speed, leader_braking, moving_headway, job[Position], job[Limit], job[RestSnap],
            mode, contact});
        // Rule 1b-M: a follower that rolls (not at exact rest) still asks the start response (planned_speed is the speed before the roll).
        // Rule 1b-U: a follower the rest rule holds at exact rest (rest_held) cannot move safely and never asks, whatever its planned speed.
        // Task 7: where the legacy solver set safety_brake (the plan passes the room), mode 1 reports overrun or gap_intrusion; both read the same here.
        const bool exceeds_room = result.safety_brake || result.overrun || result.gap_intrusion;
        const bool start_held = job[HoldStart] != 0 && !result.rest_held &&
            (result.next_speed > tolerance || (!exceeds_room && result.planned_speed > tolerance));
        const double next_position = start_held ? result.held_position : result.next_position;
        const double swept_front = next_position + job[HalfLength];
        const bool exits = failure_room == infinity && slot && *slot > 0 && swept_front >= part_at(length - 1)[End] - tolerance;
        if (exits) --*slot;
        const double rear = job[Position] - job[HalfLength];
        double merge_handover = 0, path_handover = 0;  // U9: the sections (bit i of the job's i-th region row) whose reservation this step took over
        for (std::size_t section = 0; section < merge_count; ++section) {
            const double* region = merge_at(section);
            if (swept_front <= region[MergeFrom] + tolerance) break;
            if (rear >= region[MergeUntil] - tolerance) continue;
            double* state = merge_state(region);
            const bool sharing = state[MergeOwner] >= 0 && shares_approach(region, state);
            const bool rival = state[MergeOwner] >= 0 && !sharing && (state[OwnerShared] != 0 || state[MergeOwner] != job[Owner]);
            const double mine = region[MergeRank];
            const bool overran = job[Mode] == 1.0 && result.overrun;
            const double kept = std::isfinite(mine) ? mine : -1.0;  // the rank an owner record keeps: finite only for a contender
            const auto take = [&](bool took_by_overrun) {
                state[MergeOwner] = job[Owner];
                state[OwnerSource] = region[MergeSource];
                state[OwnerShared] = 0;
                state[MergeOwnerRank] = kept;
                state[MergeOwnerOverran] = took_by_overrun ? 1.0 : 0.0;
                if (section >= 52) throw std::logic_error("Too many merge regions in one native step (limit 52: the handover mask is a double)");
                merge_handover += static_cast<double>(1ULL << section);
            };
            // 1b-AF: an owner that took the region by overrunning is displaced by a better-ranked vehicle (overrunning or not); an overrunner takes the
            // region from another owner only if it outranks that owner's step-start rank (the same rules as the JS guard). C-AF1: an owner that did not
            // overrun is never displaced by rank alone; a co-entry that no overrun explains throws below.
            if (rival && state[MergeOwnerOverran] != 0 && mine < state[MergeOwnerRank]) {
                take(overran);
                continue;
            }
            if (rival) {
                // U9 ("off", mode 1): a vehicle already inside at the start of the tick finds a co-occupant and tolerates it; any other conflict not
                // caused by an overrun is a model error and throws
                if (job[Mode] == 1.0 && job[Position] + job[HalfLength] > region[MergeFrom] + tolerance) continue;
                // C-AQ5 ("off"): the priority body an overrunning owner yields to enters with the owner's hold lifted (StartHeld 2); the owner keeps the reservation
                if (job[Mode] == 1.0 && region[MergeStartHeld] == 2) continue;
                if (!overran) {
                    // Review C1 ("off"): a vehicle the step-start snapshot did not hold (StartHeld != 1: the step-start owner itself or, in approach_following, a
                    // same-approach follower of it) entering a region an overrunner took in this step is tolerated; the in-step owner keeps the reservation (the same
                    // rule as the JS guard's reserve)
                    if (job[Mode] == 1.0 && region[MergeStartHeld] != 1 && state[MergeOwnerOverran] != 0) continue;
                    throw std::logic_error("Overlapping native merge reservations");
                }
                if (state[MergeOwnerRank] >= 0 && mine >= state[MergeOwnerRank]) continue;
                take(true);
                continue;
            }
            if (state[MergeOwner] < 0) {
                state[MergeOwner] = job[Owner];
                state[OwnerSource] = region[MergeSource];
                state[OwnerShared] = 0;
                state[MergeOwnerRank] = job[Mode] == 1.0 ? kept : -1.0;
                state[MergeOwnerOverran] = overran ? 1.0 : 0.0;
            } else if (sharing) {
                if (state[MergeOwner] != job[Owner]) state[OwnerShared] = 1;
            } else state[OwnerSource] = -1;
        }
        // Region occupancy is kept until the next tick, even when the centre passes the entire span now.
        for (std::size_t section = 0; section < path_count; ++section) {
            const double* path = path_at(section);
            if (next_position <= path[RegionStart] + tolerance) break;
            if (job[Position] >= path[RegionEnd] - tolerance) continue;
            double* state = path_state(path);
            auto& owner = state[ActualSide];
            const double mine = path[PathRank];
            const bool overran = job[Mode] == 1.0 && result.overrun;
            const double kept = std::isfinite(mine) ? mine : -1.0;
            const auto handed = [&]() {
                if (section >= 52) throw std::logic_error("Too many path regions in one native step (limit 52: the handover mask is a double)");
                path_handover += static_cast<double>(1ULL << section);
            };
            if (owner >= 0 && owner != path[PathSide]) {
                // 1b-AF: an owner that took the region by overrunning is displaced by a better-ranked vehicle; an overrunner takes the region unless the
                // owner outranks it (the same rules as the JS path conflicts). C-AF1: an owner that did not overrun is never displaced by rank alone.
                if (state[PathOwnerOverran] != 0 && mine < state[PathOwnerRank]) {
                    owner = path[PathSide];
                    state[PathOwnerRank] = kept;
                    state[PathOwnerOverran] = overran ? 1.0 : 0.0;
                    handed();
                    continue;
                }
                if (job[Mode] == 1.0 && job[Position] > path[RegionStart] + tolerance) continue;
                if (!overran) throw std::logic_error("Opposing native path reservations");
                if (state[PathOwnerRank] >= 0 && mine >= state[PathOwnerRank]) continue;
                owner = path[PathSide];
                state[PathOwnerRank] = kept;
                state[PathOwnerOverran] = 1.0;
                handed();
                continue;
            }
            if (owner < 0) {
                state[PathOwnerRank] = job[Mode] == 1.0 ? kept : -1.0;
                state[PathOwnerOverran] = overran ? 1.0 : 0.0;
            }
            owner = path[PathSide];
        }
        const auto reserve_start = static_cast<std::size_t>(job[ReservationStart]);
        const auto reserve_count = static_cast<std::size_t>(job[ReservationCount]);
        for (auto offset = reserve_start; offset < reserve_start + reserve_count; ++offset) {
            const double* reservation = reservations + offset * centered_reservation_stride;
            if (swept_front <= reservation[CommitAt] + tolerance) break;
            if (reservation[ReservedMovement] < 0 || rear >= reservation[RetainUntil] - tolerance) continue;
            auto& owners = signal_owners[static_cast<std::size_t>(reservation[ReservedMovement])];
            const auto found = std::find_if(owners.begin(), owners.end(), [&](const SignalOwner& owner) {
                return owner.key == job[Owner];
            });
            const double progress = job[Position] - reservation[MovementEntry];
            const double reserved = reservation[ReserveOutlet] != 0 ? job[VehicleLengthWithGap] : no_reservation;
            if (found == owners.end()) owners.push_back({job[Owner], progress, reserved, -1,
                reservation[MovementEntry] - (job[Position] + job[HalfLength])});
            else {
                found->progress = progress;
                found->released_rear = -1;
                if (reserved != no_reservation) found->reserved_length = reserved;
            }
        }

        double* state = output + index * centered_result_stride;
        state[0] = start_held ? 0 : result.next_speed;
        state[1] = next_position;
        state[2] = result.planned_speed;
        state[3] = room;
        state[4] = result.safety_brake ? 1 : 0;
        state[5] = leader_part;
        state[6] = leader_index;
        state[7] = static_cast<double>(used_sweeps);
        for (auto section = index_at(rear); section < length; ++section) {
            const double* part = part_at(section);
            if (part[Offset] > swept_front) break;
            const double from = maximum(rear, part[Offset]) - part[Offset];
            const double until = minimum(swept_front, part[End]) - part[Offset];
            if (until <= from) continue;
            const double half_width = std::isnan(part[LateralClearance]) ? absent : job[HalfWidth];
            const double reservation[road_interval_stride]{part[Segment], job[Owner], from, until, -half_width, half_width, 0,
                job[IsCar], job[Speed]};
            reserve(reservation, 1);
            double* sweep = sweeps + used_sweeps++ * centered_sweep_stride;
            sweep[0] = static_cast<double>(section);
            sweep[1] = from;
            sweep[2] = until;
        }
        state[8] = static_cast<double>(used_sweeps) - state[7];
        state[9] = (exits ? BoundaryExit : 0) | (boundary_room != infinity && boundary_room == room ? BoundaryHold : 0) |
            (gate_gap != infinity && gate_gap == room ? gate_flag : 0) | (path_room != infinity && path_room == room ? PathHold : 0) |
            (merge_room != infinity && merge_room == room ? MergeQueue : 0) |
            (merge_entry_room != infinity && merge_entry_room == room ? MergeYield : 0) |
            (failure_room != infinity && failure_room == room ? FailureHold : 0) | (start_held ? StartHeld : 0) |
            (result.overrun ? Overrun : 0) | (result.gap_intrusion ? GapIntrusion : 0) |
            (!exceeds_room && job[PacedSpeed] < result.bounded_speed - tolerance ? ZipperPace : 0);
        // Keep the gate even when a nearer vehicle or boundary determines the motion.
        state[10] = gate_gap;
        state[11] = gate_flag;
        state[12] = contact;
        state[13] = winner;
        state[14] = winner_index;
        state[15] = merge_handover;
        state[16] = path_handover;
    }
}

namespace {

template <typename Emit>
void visit_route_occupancy(const double* geometry, std::size_t count,
        const RouteOccupancyInput& input, Emit emit) noexcept {
    if (count == 0) return;
    enum GeometryField { start, end, pad, radius, envelope };
    std::size_t low = 0, high = count - 1;
    while (low < high) {
        const std::size_t middle = low + (high - low) / 2;
        if (input.start < geometry[middle * route_occupancy_input_stride + end]) high = middle;
        else low = middle + 1;
    }
    const double lateral_low = minimum(input.current_offset, input.next_offset);
    const double lateral_high = maximum(input.current_offset, input.next_offset);
    const double absent = std::numeric_limits<double>::quiet_NaN();
    for (std::size_t part = low; part < count; ++part) {
        const double* row = geometry + part * route_occupancy_input_stride;
        const double offset = row[start], limit = row[end];
        if (offset > input.end) break;
        const double from = maximum(input.start - row[pad], offset) - offset;
        const double until = minimum(input.end + row[pad], limit) - offset;
        if (until <= from) continue;
        const double bound = input.unbounded_lateral != 0.0 ? 0.0 : row[envelope];
        const double reservation[route_occupancy_output_stride]{static_cast<double>(part), from, until, bound,
            bound != 0.0 ? lateral_low - row[radius] : absent,
            bound != 0.0 ? lateral_high + row[radius] : absent,
            bound == 2.0 && input.position >= offset && input.position <= limit ? input.position - offset : absent};
        emit(reservation);
    }
}

}  // namespace

std::size_t project_route_occupancy(const double* geometry, std::size_t count, double* output,
        const RouteOccupancyInput& input) noexcept {
    std::size_t written = 0;
    visit_route_occupancy(geometry, count, input, [&](const double* reservation) {
        double* row = output + written++ * route_occupancy_output_stride;
        for (std::size_t field = 0; field < route_occupancy_output_stride; ++field) row[field] = reservation[field];
    });
    return written;
}

std::size_t project_route_occupancy_batch(const double* geometry, const double* jobs, std::size_t job_count,
        double* output, std::size_t capacity) noexcept {
    std::size_t written = 0;
    for (std::size_t index = 0; index < job_count; ++index) {
        const double* job = jobs + index * route_batch_job_stride;
        const auto count = static_cast<std::size_t>(job[1]);
        if (!count) continue;
        const auto start = static_cast<std::size_t>(job[0]);
        const RouteOccupancyInput input{job[2], job[3], job[4], job[5], job[6], job[7]};
        visit_route_occupancy(geometry + start * route_occupancy_input_stride, count, input, [&](const double* reservation) {
            const std::size_t position = written++;
            if (position >= capacity) return;
            double* row = output + position * route_batch_output_stride;
            row[0] = static_cast<double>(index);
            for (std::size_t field = 0; field < route_occupancy_output_stride; ++field) row[field + 1] = reservation[field];
        });
    }
    return written;
}

}  // namespace junction
