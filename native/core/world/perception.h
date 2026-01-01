#pragma once

#include "world/route.h"
#include <cstdint>
#include <map>
#include <unordered_map>

namespace junction::world {

struct Observation;
struct Weather;
struct WorldEvent;
struct Agent;
using Basis = std::array<Vec3, 3>;

struct OpticalBox {
    std::string id;
    Vec3 min{};
    Vec3 max{};
};

struct RangeSensor {
    std::string id;
    std::string mount;
    std::string component;
    Vec3 origin{};
    Basis basis{};
    bool lidar = false;
    bool report_pose = false;
    int64_t period = 1;
    int64_t phase = 0;
    std::optional<int64_t> latency;
    double range = 0;
    double half_fov = 0;
    double half_vertical = 0;
    double intensity = 0;
    double fog_bin = 0;
    double fog_fraction = 0;
    double frequency = 0;
    double polarization = 0;
    int64_t clutter_trials = 0;
    int64_t clutter_seed = 0;
    double clutter_reference = 1;
    double clutter_chance = 0;
    double fall_speed = 0;
    int64_t error_seed = 0;
    double range_error = 0;
    double speed_error = 0;
    std::vector<Vec3> beams;
};

struct RangeReturn {
    double range;
    Vec3 local{};
    double intensity = 0;
    std::size_t beam = 0;
    double azimuth = 0;
    double elevation = 0;
    double speed = 0;
    std::optional<double> rain_loss;
    double margin = 0;
    std::string kind;
};

struct RangeMeasurement {
    std::string id;
    std::string mount;
    std::string component;
    std::string status;
    int64_t tick = 0;
    int64_t time_ns = 0;
    std::optional<int64_t> available_tick;
    bool lidar = false;
    bool report_pose = false;
    Vec3 origin{};
    Basis basis{};
    std::vector<RangeReturn> returns;
};

struct DriverObserver {
    std::string id;
    std::string agent;
    std::vector<std::string> targets;
    Vec3 eye{};
    double range = 0;
    double half_fov = 0;
    double half_vertical = 0;
    double transmission = 0;
    int64_t period = 1;
};

struct VisibilityTarget {
    std::string id;
    std::string status;
    int clear = 0;
    int visible = 0;
    std::vector<std::string> blockers;
};

struct VisibilitySample {
    std::string observer;
    std::string agent;
    bool available = false;
    Vec3 eye{};
    std::vector<VisibilityTarget> targets;
};

struct DriverResponseProfile {
    std::string observer;
    std::vector<std::string> targets;
    int64_t reaction = 0;
    int64_t hold = 0;
    double cap = 0;
    std::vector<std::pair<int64_t, int64_t>> gaps;
};

struct DriverResponseSample {
    std::string agent;
    std::string observer;
    std::string target;
    int64_t noticed = 0;
    int64_t started = -1;
    double cap = 0;
};

struct PerceptionConfig {
    bool sensors_configured = false;
    bool visibility_configured = false;
    std::vector<RangeSensor> sensors;
    std::vector<OpticalBox> sensor_boxes;
    std::vector<DriverObserver> observers;
    std::vector<OpticalBox> observer_boxes;
    std::unordered_map<std::string, DriverResponseProfile> responses;
};

Basis optical_basis(double yaw, double pitch, double roll);

class Perception {
public:
    void sample(const PerceptionConfig& config, const Weather& weather, Observation& observation);
    std::unordered_map<std::string, double> advance(const PerceptionConfig& config,
        const std::vector<Agent>& agents, int64_t tick, std::vector<WorldEvent>& events);

private:
    struct Response {
        int64_t notice = -1;
        int64_t started = -1;
        int64_t original_notice = -1;
        bool responded = false;
    };
    int64_t sampled_tick_ = -1;
    std::map<int64_t, std::vector<RangeMeasurement>> pending_;
    std::vector<RangeMeasurement> delivered_;
    std::vector<VisibilitySample> visibility_;
    std::map<std::pair<std::string, std::string>, Response> responses_;
    std::vector<DriverResponseSample> response_rows_;
};

}  // namespace junction::world
