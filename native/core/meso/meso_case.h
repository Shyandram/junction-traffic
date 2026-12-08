// junction-meso-case-v1 reader and runner (C++ port of research/meso-case.mjs, the ltm branch of
// research/meso-case-run.mjs and the tick conversion of research/section-fd.mjs). The output is a
// junction-meso-run-v1 document: { schema, series, trips, ticks, conservation_violations, sha256 }.
#pragma once

#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "meso/json.h"
#include "meso/meso_ltm.h"

namespace junction::meso {

struct FdSpec {
    double v_f_mps = 0, w_mps = 0, k_j_veh_per_m_lane = 0, capacity_veh_per_s_lane = 0;
    std::string source;
    std::string shape; // triangular | trapezoid | over-apex
};

struct CaseSection {
    std::string id;
    double length_m = 0;
    std::optional<double> storage_length_m;
    int lanes = 1;
    bool external = false;
    std::vector<std::string> successors;
    std::vector<std::string> turn_successors;
    std::optional<double> turn_capacity_veh_per_s_lane;
    bool overtaking = false; // T3 (K-443a): queue ordered by ready tick; needs lanes >= 2
    FdSpec fd;
};
struct CaseRoute {
    std::string id;
    std::vector<std::string> sections;
};
struct CaseSignal {
    std::string section_id;
    double cycle_s = 0, green_s = 0, start_in_cycle_s = 0;
};
struct CaseTrip {
    std::string id, route_id;
    double request_s = 0;
    bool has_desired = false; // T3 (K-431): desired speed in m/s
    double desired_mps = 0;
};
struct MesoCase {
    std::string id;
    double dt_s = 0, duration_s = 0, vehicle_length_m = 0;
    double bin_s = 60, aggregate_s = 0;
    std::vector<CaseSection> sections;
    std::vector<CaseRoute> routes;
    std::vector<CaseSignal> signals;
    std::vector<CaseTrip> trips;
    bool lift_generated = false;
    bool speed_classes = false; // some trip has desired_mps
};

// validateMesoCase: throws std::runtime_error("Invalid meso case: ...") with the JS message text.
MesoCase parse_case(const Json& root);
// Seconds to ticks, rounded up after the 6-decimal snap (JS toTicks).
std::int64_t to_ticks(double seconds, double dt_s);
// ltmDescriptors(case); holes_off sets hole_ticks null on every internal section (the E-M3 negative-control arm).
std::vector<SectionDescriptor> ltm_descriptors(const MesoCase& meso, bool holes_off);

// Research input: section `section_id` takes no entry from tick `from_tick` to `to_tick` inclusive (the closed_sections
// input of MesoLtmNetwork.step; a case file has none).
struct Closure {
    std::string section_id;
    std::int64_t from_tick = 0, to_tick = 0;
};

struct RunOptions {
    bool holes_off = false;
    std::int64_t checkpoint_at = -1;  // write the checkpoint after this tick
    std::int64_t roundtrip_at = -1;   // checkpoint, parse, restore and continue from the restored network
    bool trace = false;               // per-tick occupancy trace for the K-413 measurements
    std::vector<Closure> closures;
};
struct RunOutput {
    std::string json;        // the junction-meso-run-v1 document
    std::string checkpoint;  // set when checkpoint_at was reached
    std::string trace;       // set when trace was requested
};

// Throws std::runtime_error: "meso case run: ..." for bad trips, "meso case conservation violated at tick N" on a
// ledger break (report, never repair).
RunOutput run_case(const MesoCase& meso, const RunOptions& options);

} // namespace junction::meso
