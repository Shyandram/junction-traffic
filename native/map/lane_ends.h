// Where a vehicle waits and how lane ends are moved: moveLaneEnds() of research/site-stop-clearance.mjs, pass for pass and in its order.
// The reasons are told there; here only what differs.
#pragma once

#include <array>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "junction_paths.h"

namespace junction::map {

struct Body { double length, width; };
inline constexpr Body CAR{4.63, 1.78};

struct LaneIn {
    std::array<std::vector<Point>, 3> lines; // centerline_m, left_boundary_m, right_boundary_m; the last two may be empty: absent
    double width = 0;                        // width_m ?? 0
    int segment = 0, direction = 0, start_node = 0; // equal numbers for equal values
    bool car = true;                         // allowed_types?.includes("car") ?? true
    bool motorcycle = false;                 // allowed_types?.includes("motorcycle")
    bool ring = false;                       // source_junction
    bool ruled = false;
    std::optional<double> limit;             // limits.get(id)
};
struct PairIn { int node, from, to; };       // node as in start_node; from, to: which lane
struct RoadIn { std::vector<Flat> points; double half; };
struct JunctionIn { int node; std::vector<Flat> at; std::vector<RoadIn> roads; };

struct LaneEndsIn {
    std::vector<LaneIn> lanes;
    std::vector<PairIn> pairs;
    std::vector<JunctionIn> junctions;       // in the order of the Map
    Body standing = CAR;
};

// A diagnostic: lanes or pairs by their number, reasons where it has them.
struct Finding { std::string code; std::vector<int> rows; std::vector<std::string> reasons; };
// The connector kept for the ends of two lanes as they are now (geometry.junction): what the importer would be given for them.
struct KeptPath { int from, to; JunctionPath path; };

struct LaneEndsOut {
    struct Line { bool changed = false; std::vector<Point> points; };
    std::vector<std::array<Line, 3>> lanes;
    std::vector<Finding> findings;
    std::vector<KeptPath> kept;
};

LaneEndsOut move_lane_ends(const LaneEndsIn& in);
// geometry.junction(a, b) for the lanes as they are in `in`, no end being moved: from and to by number. `in` must outlive it.
std::function<JunctionPath(int, int)> connector(const LaneEndsIn& in);

} // namespace junction::map
