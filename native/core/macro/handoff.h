#pragma once
// v0.8 T7: hand-off between CTM links (real-valued densities) and the per-vehicle meso LTM network (integer vehicles).
// Design: docs/superpowers/research/2026-12-11-v08-handoff-design.md; register rows K-470 to K-473.
// A chain is a source, alternating CTM and meso segments, and a sink. Two kinds of port sit between segments:
//   real -> integer (CTM or source feeding a meso entry): a fractional residual r; a vehicle is created when the cumulative flow
//                                                       crosses an integer;
//   integer -> real (meso exit feeding a CTM first cell): a buffer m of released-but-not-yet-absorbed vehicle mass.
// The class uses only the standard library, macro/ctm.h and the meso headers; it touches nothing of junction_core_lib (plan D1, D20).
#include <cstddef>
#include <cstdint>
#include <memory>
#include <optional>
#include <stdexcept>
#include <string>
#include <vector>

#include "macro/ctm.h"
#include "meso/json.h"
#include "meso/meso_ltm.h"

namespace junction::macro {

// Thrown when a ledger or a port correspondence breaks. The message names the tick. Reported, never repaired.
class LedgerViolation : public std::runtime_error {
public:
    explicit LedgerViolation(const std::string& message) : std::runtime_error(message) {}
};

struct HybridSegmentSpec {
    std::string kind;  // "ctm" or "meso"
    std::string id;
    double length_m = 0.0;
};

struct HybridSpec {
    double dt_s = 0.0;
    LinkFd fd;                            // nominal per-lane FD (K-400); the meso side derives its tick values from it
    bool ctm_effective_capacity = true;   // CTM top = capacity left after the meso rounds the headway up to whole ticks
    double meso_capacity_scale = 1.0;     // meso sections use scale * nominal capacity (negative control)
    std::vector<HybridSegmentSpec> segments;
    double station_m = 0.0;               // meso section length and CTM station length
    double source_veh_per_s = 0.0;
    std::optional<double> sink_veh_per_s; // absent: unlimited (CTM end: the cell's own sending; meso end: release at will)
    double epsilon_veh = 1e-9;            // fp slack for integer crossings and ledgers
    double real_ledger_abs_veh = 1e-9;    // real ledger bound (tolerances.json conservation.real_abs_veh)
    double density_report_veh_per_m = 0.0; // CTM cell density above which the first tick is recorded
    std::int64_t steps = 0;               // ticks the CLI runs
    std::int64_t record_stride_ticks = 1; // the CLI samples the stations every this many ticks
};

// Reads a junction-macro-hybrid-v1 document. Unknown keys and non-finite numbers throw std::runtime_error.
HybridSpec parse_hybrid_spec(const meso::Json& root);

// Neumaier compensated sum: the ledger counters run to ~2000 vehicles over 36000 ticks, where a plain running sum drifts by about
// 1e-9 veh (an ulp of the total per add), which is the size of the registered bound. The compensation removes that bookkeeping drift;
// the model is not touched.
struct CompensatedSum {
    double sum = 0.0;
    double comp = 0.0;
    void add(double x);
    double value() const { return sum + comp; }
};

// One port. The state is kept as cumulative counts so the checkpoint and the ledgers are exact.
class TransmissionPort {
public:
    enum class Kind { RealToInteger, IntegerToReal };
    TransmissionPort(Kind kind, std::string label, double epsilon_veh);

    Kind kind() const { return kind_; }
    const std::string& label() const { return label_; }

    // RealToInteger: adds `veh` of real flow; returns how many whole vehicles crossed (0 or more). Vehicle ids are
    // label-<arrived index>, the index counting from 0.
    std::int64_t cross(double veh);
    double residual() const { return residual_; }
    double real_crossed() const { return crossed_.value(); }
    const CompensatedSum& crossed_sum() const { return crossed_; }
    std::int64_t arrived() const { return arrived_; }
    std::string vehicle_id(std::int64_t index) const;

    // IntegerToReal: the meso side may release one vehicle only while the buffer holds less than one.
    bool release_allowed() const { return buffer() < 1.0 - epsilon_; }
    void released(std::int64_t count) { released_ += count; }
    void absorbed(double veh) { absorbed_.add(veh); }
    double buffer() const { return static_cast<double>(released_) - absorbed_.value(); }
    std::int64_t release_count() const { return released_; }
    double absorbed_total() const { return absorbed_.value(); }
    const CompensatedSum& absorbed_sum() const { return absorbed_; }

    void restore_real_to_integer(double residual, const CompensatedSum& crossed, std::int64_t arrived);
    void restore_integer_to_real(std::int64_t released, const CompensatedSum& absorbed);

private:
    Kind kind_;
    std::string label_;
    double epsilon_;
    double residual_ = 0.0;
    CompensatedSum crossed_;
    std::int64_t arrived_ = 0;
    std::int64_t released_ = 0;
    CompensatedSum absorbed_;
};

struct StationInfo {
    std::string segment;
    std::string kind;
    double from_m = 0.0;
    double to_m = 0.0;  // chain coordinates, 0 at the source
};

struct SegmentReport {
    std::string id;
    std::string kind;
    double max_cell_density = 0.0;                 // ctm: largest cell density over all ticks, veh/m
    std::int64_t first_tick_above_report = -1;     // ctm: first tick a cell exceeded density_report_veh_per_m
    std::vector<std::int64_t> max_section_occupancy; // meso: per section, largest vehicle count over all ticks
    std::vector<std::int64_t> departure_ticks;     // meso: tick of every departure, in order
    std::int64_t arrived = 0;                      // meso: vehicles that reached the entry through the port
    double entry_crossed_veh = 0.0;                // meso: real flow that crossed the entry port (arrived + residual)
    double entry_residual_veh = 0.0;               // meso: fractional vehicle waiting at the entry port
};

struct HybridReport {
    double nominal_capacity_veh_per_s = 0.0;
    std::int64_t headway_ticks = 0;
    double effective_capacity_veh_per_s = 0.0;
    double effective_over_nominal = 0.0;
    double ctm_capacity_veh_per_s = 0.0;
    double meso_capacity_veh_per_s = 0.0;           // 1 / (headway ticks of the meso sections * dt), after the scale
    double max_residual_veh = 0.0, min_residual_veh = 0.0;
    double max_buffer_veh = 0.0, min_buffer_veh = 0.0;
    double max_real_ledger_error_veh = 0.0;
    double source_total_veh = 0.0, sink_total_veh = 0.0;
    std::vector<SegmentReport> segments;
};

class HybridChain {
public:
    explicit HybridChain(const HybridSpec& spec);
    HybridChain(HybridChain&&) = default;
    HybridChain& operator=(HybridChain&&) = default;

    // One tick. Throws LedgerViolation (message starts with "tick N") when a ledger or correspondence breaks.
    void step();
    std::int64_t tick() const { return tick_; }

    const std::vector<StationInfo>& stations() const { return stations_; }
    // Vehicles in each station: CTM sum of cell density * dx; meso the vehicles of the section (holes not counted).
    std::vector<double> station_occupancy() const;
    double source_total() const;
    double sink_total() const;
    HybridReport report() const;

    // Canonical JSON (numbers in the shortest form that parses back), and the matching restore on a chain built from the same spec.
    std::string checkpoint() const;
    void restore(const meso::Json& snapshot);

private:
    struct Segment {
        bool is_ctm = false;
        std::string id;
        std::unique_ptr<CtmLink> ctm;
        std::unique_ptr<meso::MesoLtmNetwork> meso;
        std::vector<std::string> route;
        std::size_t cells_per_station = 0;
        SegmentReport stats;
        std::int64_t departed = 0;
    };

    double meso_receiving(const Segment& seg, const TransmissionPort& port) const;
    std::vector<meso::Arrival> make_arrivals(const Segment& seg, TransmissionPort& port, std::int64_t count) const;
    void check_ledgers();
    [[noreturn]] void violation(const std::string& what) const;

    HybridSpec spec_;
    std::vector<Segment> segs_;
    // ports_[b] sits at boundary b (0: source side of segment 0; n: sink side of the last segment); empty where none is needed.
    std::vector<std::optional<TransmissionPort>> ports_;
    std::vector<StationInfo> stations_;
    std::vector<std::vector<meso::Arrival>> pending_arrivals_;  // per segment, filled by the CTM above it within one tick
    std::int64_t tick_ = 0;
    std::int64_t sink_departed_ = 0;  // meso end: integer departures to the sink
    double ctm_capacity_ = 0.0;
    double meso_capacity_ = 0.0;
    std::int64_t headway_ticks_ = 0;
    double nominal_capacity_ = 0.0;
    CompensatedSum source_sum_, sink_sum_;  // CTM ends: flow * dt summed with compensation (a meso end uses the port or the departures)
    double max_residual_ = 0.0, min_residual_ = 0.0, max_buffer_ = 0.0, min_buffer_ = 0.0, max_real_error_ = 0.0;
};

}  // namespace junction::macro
