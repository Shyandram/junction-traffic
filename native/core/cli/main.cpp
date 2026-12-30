#include "world/scenario.h"
#include "world/stream.h"

#include <charconv>
#include <cstdio>
#include <exception>
#include <iostream>
#include <string>

namespace {

const char* kUsage =
    "Usage: junction_core_cli <package-dir | manifest.json> [--actions INPUT.jsonl | --stdin-actions]\n"
    "       [--record-stride TICKS] [--restore-flow FILE] [--checkpoint-flow NEW_FILE] [--vehicle-lights]\n"
    "       [--driven VEHICLE_ID]\n"
    "       junction_core_cli --help\n";

}  // namespace

int main(int argc, char** argv) {
    try {
        std::string scenario_path;
        std::string actions_path, restore_flow_path, checkpoint_flow_path;
        bool stdin_actions = false;
        int64_t record_stride = 1;
        bool has_stride = false;
        bool vehicle_lights = false;
        std::string driven_id;

        for (int i = 1; i < argc; ++i) {
            const std::string arg = argv[i];
            if (arg == "--help" || arg == "-h") {
                std::cout << kUsage;
                return 0;
            }
            if (arg == "--stdin-actions") {
                if (stdin_actions) {
                    std::cerr << "Duplicate --stdin-actions flag\n" << kUsage;
                    return 1;
                }
                stdin_actions = true;
                continue;
            }
            if (arg == "--vehicle-lights") {
                vehicle_lights = true;
                continue;
            }
            if (arg == "--driven") {
                if (!driven_id.empty() || i + 1 >= argc) {
                    std::cerr << "Expected one vehicle id after --driven\n" << kUsage;
                    return 1;
                }
                driven_id = argv[++i];
                continue;
            }
            if (arg == "--restore-flow" || arg == "--checkpoint-flow") {
                auto& path = arg == "--restore-flow" ? restore_flow_path : checkpoint_flow_path;
                if (!path.empty() || i + 1 >= argc) {
                    std::cerr << "Expected one file after " << arg << '\n';
                    return 1;
                }
                path = argv[++i];
                continue;
            }
            if (arg == "--actions") {
                if (!actions_path.empty()) {
                    std::cerr << "Duplicate --actions flag\n" << kUsage;
                    return 1;
                }
                if (i + 1 >= argc) {
                    std::cerr << "--actions requires a file path\n" << kUsage;
                    return 1;
                }
                actions_path = argv[++i];
                continue;
            }
            if (arg == "--record-stride") {
                if (has_stride || i + 1 >= argc) throw std::runtime_error("Use --record-stride TICKS once");
                const std::string value = argv[++i];
                const auto end = value.data() + value.size();
                const auto parsed = std::from_chars(value.data(), end, record_stride);
                if (parsed.ec != std::errc{} || parsed.ptr != end || record_stride <= 0 || record_stride > 9007199254740991LL) {
                    throw std::runtime_error("Expected a positive --record-stride in ticks");
                }
                has_stride = true;
                continue;
            }
            if (!arg.empty() && arg[0] == '-') {
                std::cerr << "Unsupported option: " << arg << "\n" << kUsage;
                return 1;
            }
            if (!scenario_path.empty()) {
                std::cerr << "Unexpected positional argument: " << arg << "\n" << kUsage;
                return 1;
            }
            scenario_path = arg;
        }

        if (scenario_path.empty()) {
            std::cerr << kUsage;
            return 1;
        }
        if (!actions_path.empty() && stdin_actions) {
            std::cerr << "Choose either --actions or --stdin-actions, not both\n" << kUsage;
            return 1;
        }

        const bool corridor_only = !driven_id.empty() || stdin_actions || !actions_path.empty() ||
            !restore_flow_path.empty() || !checkpoint_flow_path.empty();
        if (corridor_only ||
            (!junction::world::stream_recording_jsonl(scenario_path, stdout, record_stride) &&
             !junction::world::stream_planar_impact_jsonl(scenario_path, stdout, record_stride) &&
             !junction::world::stream_capacity_jsonl(scenario_path, stdout, record_stride))) {
            auto scenario = junction::world::load_scenario(scenario_path);  // non-const: live controls edit it in place
            scenario.vehicle_lights |= vehicle_lights;
            scenario.driven_id = driven_id;
            junction::world::stream_world_jsonl(scenario, stdout, actions_path, stdin_actions,
                restore_flow_path, checkpoint_flow_path, record_stride);
        }
        if (std::fflush(stdout) != 0) {
            std::cerr << "Failed to flush stdout\n";
            return 1;
        }
        return 0;
    } catch (const std::exception& ex) {
        std::cerr << ex.what() << '\n';
        return 1;
    }
}
