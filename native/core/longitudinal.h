#pragma once

#include <cstddef>
#include <limits>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace junction {

struct LongitudinalInput {
    double speed;
    double free_speed;
    double room;
    double stopping_room;
    double braking;
    double preferred_braking;
    double step;
    double tolerance;
    double leader_safe_speed;
    double paced_speed;
};

struct LongitudinalResult {
    double bounded_speed;
    double next_speed;
    bool safety_brake;
};

double stationary_safe_speed(double room, double braking, double dt, double tolerance) noexcept;
double leader_braking_speed(double gap, double leader_speed, double leader_braking,
    double braking, double dt, double headway) noexcept;

LongitudinalResult solve_longitudinal(const LongitudinalInput& input) noexcept;

struct LongitudinalAdvanceInput {
    double speed;
    double free_speed;
    double room;
    double stopping_room;
    double braking;
    double preferred_braking;
    double step;
    double tolerance;
    double paced_speed;
    double spacing;
    double leader_speed;
    double leader_braking;
    double leader_headway;
    double position;
    double limit;
    // G27 1b rule 1b-M (assumed): REST_SNAP_MPS, a speed in m/s, passed in by the caller (research/corridor-leader-braking.mjs is the
    // one definition); 0 disables the snap ("pre-g27").
    double rest_snap_mps = 0.0;
    // G27 1b Task 7 (R22, R31): mode 0 is the legacy solver, mode 1 is "off" (no clamp to room, no teleport). contact_room is the
    // distance to the first physical contact; +infinity never overruns. Callers that pass neither get the legacy path.
    int mode = 0;
    double contact_room = std::numeric_limits<double>::infinity();
    double stationary_response_s = 0.0;
    double brake_jerk_mps3 = 0.0;
    double previous_brake_mps2 = 0.0;
};

struct LongitudinalAdvanceResult {
    double bounded_speed;
    double planned_speed;
    double next_speed;
    double next_position;
    double held_position;
    bool safety_brake;
    bool rest_held;  // the rest rule holds the follower at exact rest (reported for tests; it does not make the follower ask, rule 1b-U)
    bool overrun;         // mode 1: even braking at capability for one step reaches past contact_room
    bool gap_intrusion;   // mode 1: the planned step passes room (a diagnostic) without overrunning
    double applied_brake_mps2 = 0.0;
};

// Version of the longitudinal layout shared with research/corridor-longitudinal.mjs (LONGITUDINAL_ABI). 2 adds mode and contact_room to the
// single-vehicle call and Mode, ContactRoom and AheadReserve to the centered batch job. 3 (G27 1b C-MZ1 MZ-6, spec section 8) adds the visibility limit:
// visible_limit on each road query section row, VisibleLimit on each centered batch part, and Member on each centered batch job (a member job reads the
// step-start copies of the batch arrays other jobs write: path states, receiving slots and movement owners).
constexpr int longitudinal_advance_abi = 3;

LongitudinalAdvanceResult advance_longitudinal_vehicle(const LongitudinalAdvanceInput& input) noexcept;

struct IntervalQuery {
    double owner;
    double offset;
    double front;
    double gap;
    double tolerance;
    double lateral_min;
    double lateral_max;
    double clearance;
    double require_curve;
    // ABI 3 (C-MZ1 MZ-6, spec section 8): only the first visible_limit rows of the segment are searched (+infinity: all rows). The rows below the limit
    // are the step-start rows and the pre-written sweeps; a component member never reads a row appended during motion.
    double visible_limit = std::numeric_limits<double>::infinity();
};

int find_nearest_interval(const double* intervals, std::size_t count, const IntervalQuery& query) noexcept;

enum RoadIntervalColumn {
    owner_column, from_column, until_column, lateral_min_column, lateral_max_column, curve_column,
    car_column, speed_column, interval_stride
};
constexpr std::size_t road_interval_stride = interval_stride + 1;
constexpr std::size_t road_query_stride = 7;  // ABI 3: visible_limit
constexpr std::size_t centered_part_stride = 7;  // ABI 3: VisibleLimit
constexpr std::size_t centered_job_stride = 33;  // ABI 3: Member
constexpr std::size_t centered_result_stride = 17;
constexpr std::size_t centered_sweep_stride = 3;
constexpr std::size_t centered_gate_stride = 10;
constexpr std::size_t centered_owner_stride = 5;
constexpr std::size_t centered_conflict_stride = 2;
constexpr std::size_t centered_reservation_stride = 5;
constexpr std::size_t centered_path_stride = 6;
constexpr std::size_t centered_path_state_stride = 4;
constexpr std::size_t centered_merge_stride = 8;  // C-AF2 StartHeld, C-AQ2 SeamLine
constexpr std::size_t centered_merge_state_stride = 7;

struct RoadRouteNearest {
    int section_index;
    int interval_index;
    double room;
    // The room before it is clamped at 0 (still minus the standstill gap); +infinity when nothing was found.
    double unclamped = std::numeric_limits<double>::infinity();
    // The nearest body's distance to its rear (offset + from - front, the standstill gap not subtracted), as the interval search formed it; +infinity when
    // nothing was found. R22 contact rooms read it (A4: never unclamped + gap, which rounds differently from JS).
    double raw = std::numeric_limits<double>::infinity();
};

struct AdmissionQuery {
    double offset;
    double rear;
    double front;
    double gap;
    double tolerance;
    double lateral_min;
    double lateral_max;
    double clearance;
    double require_curve;
};

struct FilteringInput;

class RoadOccupancyIndex {
public:
    void reset() noexcept;
    void reserve(const double* intervals, std::size_t count);
    void freeze_segment(std::size_t segment, const std::vector<std::size_t>& order);
    void add_step_start_reader(double owner);
    void ignore(double reader, double owner) { unseen_[reader].push_back(owner); }  // reader's leader queries skip owner (record_only contacts)
    bool reads_step_start(double owner) const;
    double visible_limit(std::size_t segment, double owner) const;
    std::size_t owner_label_count() const noexcept { return owner_labels_.size(); }
    void append_owner_labels(std::vector<std::u16string>& labels);
    void choose_motorcycle_filtering(std::size_t segment, double owner, double tracked,
        const FilteringInput& input, double* output) const noexcept;
    int nearest(std::size_t segment, const IntervalQuery& query) const noexcept;
    bool admission_blocked(std::size_t segment, const AdmissionQuery& query) const noexcept;
    // Section rows contain segment key, route offset, lateral min/max, clearance, curve flag and visible limit (ABI 3).
    RoadRouteNearest nearest_route(const double* sections, std::size_t count, const double* credited_owners,
        std::size_t credited_count, double owner, double front, double gap, double tolerance,
        const double* ignored_owners = nullptr, std::size_t ignored_count = 0) const noexcept;
    bool route_admission_blocked(const double* sections, std::size_t count,
        double rear, double front, double gap, double tolerance) const noexcept;
    // The caller provides sweep space for every part of every job and mutable receiving-slot counters.
    // New intervals, remaining slots and signal movement ownership are live for the next job.
    void advance_centered_batch(const double* parts, const double* jobs, std::size_t count,
        const double* leaders, double* receiving, const double* gates, const double* movement_owners,
        std::size_t owner_count, const double* conflicts, const double* reservations, const double* paths,
        double* path_states, const double* merges, double* merge_states, double step, double tolerance,
        double* output, double* sweeps);

private:
    std::unordered_map<std::size_t, std::vector<double>> segments_;
    std::vector<std::u16string> owner_labels_;
    std::unordered_map<std::size_t, std::size_t> step_start_sizes_;
    std::unordered_set<double> step_start_readers_;
    std::unordered_map<double, std::vector<double>> unseen_;
};

constexpr std::size_t route_occupancy_input_stride = 5;
constexpr std::size_t route_occupancy_output_stride = 7;

struct RouteOccupancyInput {
    double start;
    double end;
    double position;
    double current_offset;
    double next_offset;
    double unbounded_lateral;
};

// Geometry rows: start, end, longitudinal pad, lateral radius, envelope kind.
// Output rows: part index, local start/end, kind, lateral min/max, local center.
std::size_t project_route_occupancy(const double* geometry, std::size_t count, double* output,
    const RouteOccupancyInput& input) noexcept;

constexpr std::size_t route_batch_job_stride = 8;
constexpr std::size_t route_batch_output_stride = 8;

// Jobs store the geometry part offset/count and the six projection inputs.
// Result rows append the existing projection after the job index. When the
// caller's capacity is short, the return value reports the total required rows.
std::size_t project_route_occupancy_batch(const double* geometry, const double* jobs,
    std::size_t job_count, double* output, std::size_t capacity) noexcept;

}  // namespace junction
