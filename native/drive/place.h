// A real place as the driven car is told of it: the map of the package and drive.json beside it (port/drive-package.mjs), read once.
// The rules are those of port/place-observation.mjs, which stays the reference; what does not change from step to step is worked
// out here.
#pragma once

#include "yyjson.h"

#include <array>
#include <cstdint>
#include <map>
#include <memory>
#include <optional>
#include <string>
#include <unordered_map>
#include <vector>

namespace junction::drive {

using Point = std::array<double, 2>;
using Line = std::vector<Point>;

struct Json {
    std::shared_ptr<yyjson_doc> doc;
    yyjson_val* root = nullptr;
};
Json read_json(const std::string& path);

struct Limit {
    std::optional<double> speed;
    const char* basis = nullptr;  // "map" or "assumed"; null without a speed
};

struct Lane {
    std::string id;
    Line line;
    std::optional<double> width;
    double length = 0;
    Limit limit;
    // As text that differs where the values do (a number or a string in the map); empty: not given.
    std::string way, direction, start_node, end_node;
    int stop_line = -1;     // the first on this lane
    double stop_line_at = 0;  // where along it
};

struct Movement {
    std::string id;
    const Lane* from = nullptr;
    const Lane* to = nullptr;
    Line path;
    std::optional<double> speed;
    std::string node;  // as text, see Lane::way
    yyjson_val* node_json = nullptr;
    const char* control = "none";
    std::string group;  // the signal group, for control "signal"
    std::string rule;   // for control "unsignalized"
    int unmarked = -1;  // the unsignalized junction it is in
    bool junction = false;  // a driver would call it one
    const char* turn = nullptr;
    std::optional<double> must_stop;  // least standing time before its line, s
};

struct Zone {
    std::string id, source_lane, target_lane;
    double from = 0, until = 0;
    std::vector<std::string> target_then;
    std::unordered_map<std::string, double> later;  // where each later piece of a zone over several starts, in its stations
};

struct StopLine {
    std::string id;
};

struct YieldRule {
    std::string movement;
    std::vector<std::string> priority;
    bool sign = false;
};

struct Unmarked {
    std::string rule;
    struct Approach {
        std::vector<std::string> lanes;
        std::optional<double> road_rank;
        std::optional<bool> major;
    };
    std::vector<Approach> approaches;
    yyjson_val* approaches_json = nullptr;
    std::vector<std::string> movements;
};

struct Crosswalk {
    std::string id;
    Line path;
    std::optional<std::string> group;
};

struct TurnOnRed {
    std::string movement;
    std::vector<std::array<double, 2>> prohibited;
};

struct Building {
    Line ring;
    double low = 0, high = 0;
    std::array<double, 4> box{};
};

struct Place {
    Json map, drive;
    std::string directory;

    std::vector<std::unique_ptr<Lane>> lanes;
    std::unordered_map<std::string, const Lane*> lane_by_id;
    std::vector<std::unique_ptr<Movement>> movements;
    std::unordered_map<std::string, const Movement*> movement_by_id;
    std::vector<Zone> zones;
    std::vector<StopLine> stop_lines;
    std::vector<YieldRule> yields;
    std::vector<Unmarked> unmarked;
    std::optional<std::vector<Crosswalk>> crosswalks;  // none: not loaded
    std::vector<TurnOnRed> on_red;

    std::string ego;
    std::string scenario_sha256;
    std::optional<double> cruise;
    double step_s = 0;
    double blocked_s = 0;
    int64_t entry_tick = 0, entry_cap_ticks = 0, duration_ticks = 0, blocked_ticks = 0;
    double car_length = 0;
    bool signal_timing = false, visibility = false, ground_truth = false;
    std::optional<std::vector<Building>> buildings;
    std::map<std::string, std::string> wait_words, light_words;

    const Lane* lane(const std::string& id) const;
    const Movement* movement(const std::string& id) const;
};

Place read_place(const std::string& directory);

double line_length(const Line& line);
Point point_at(const Line& line, double at);
// Arc length of the point of a line nearest to p, and the signed offset (positive left).
struct Projection {
    double at = 0, left = 0;
};
Projection project(const Line& line, const Point& p);

}  // namespace junction::drive
