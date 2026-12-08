// junction_meso_cli: runs a junction-meso-case-v1 through the C++ per-vehicle LTM meso network (plan v0.8 T2).
//   junction_meso_cli case <case.json> [--out <file>] [--occupancy-trace <file>] [--holes off]
//                          [--checkpoint-at <tick> --checkpoint-out <file>] [--roundtrip-at <tick>]
//   junction_meso_cli serve <network.json>     (JSONL stepping; arrives with the road-field task, only a stub here)
//   junction_meso_cli --help
// Exit codes: 0 ok, 1 invalid input or usage, 3 conservation violated (message names the tick).
#include "meso/json.h"
#include "meso/meso_case.h"

#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iostream>
#include <sstream>
#include <string>

namespace {

using junction::meso::MesoCase;
using junction::meso::RunOptions;

constexpr const char* kUsage =
    "usage:\n"
    "  junction_meso_cli case <case.json> [--out <file>] [--occupancy-trace <file>] [--holes off]\n"
    "                         [--checkpoint-at <tick> --checkpoint-out <file>] [--roundtrip-at <tick>]\n"
    "                         [--close <section>@<from>-<to>]\n"
    "  junction_meso_cli serve <network.json>   (not implemented in this build)\n"
    "  junction_meso_cli --help\n"
    "case: runs the case and writes junction-meso-run-v1 JSON (series, trips, ticks, conservation_violations, sha256).\n"
    "--holes off: negative-control arm without travelling holes (space returns in the same tick).\n"
    "--close: research input, the section takes no entry from tick <from> to <to> inclusive (repeatable).\n"
    "--occupancy-trace: per-tick, per-section occupancy, holes, exits and entries (columnar JSON).\n";

std::string read_file(const std::string& path) {
    std::ifstream in(path, std::ios::binary);
    if (!in) throw std::runtime_error("cannot read " + path);
    std::ostringstream buffer;
    buffer << in.rdbuf();
    return buffer.str();
}

void write_file(const std::string& path, const std::string& text) {
    std::ofstream out(path, std::ios::binary | std::ios::trunc);
    if (!out) throw std::runtime_error("cannot write " + path);
    out << text;
    if (!out) throw std::runtime_error("cannot write " + path);
}

std::int64_t tick_argument(const std::string& flag, const std::string& value) {
    char* end = nullptr;
    const long long parsed = std::strtoll(value.c_str(), &end, 10);
    if (value.empty() || *end != '\0' || parsed < 1) throw std::runtime_error(flag + " needs a positive integer tick");
    return parsed;
}

int run_case_command(int argc, char** argv) {
    if (argc < 3) throw std::runtime_error("case needs a case file");
    const std::string case_path = argv[2];
    std::string out_path, trace_path, checkpoint_path;
    RunOptions options;
    for (int i = 3; i < argc; ++i) {
        const std::string flag = argv[i];
        const auto value = [&]() -> std::string {
            if (i + 1 >= argc) throw std::runtime_error(flag + " needs a value");
            return argv[++i];
        };
        if (flag == "--out") out_path = value();
        else if (flag == "--occupancy-trace") { trace_path = value(); options.trace = true; }
        else if (flag == "--holes") {
            const std::string mode = value();
            if (mode != "off" && mode != "on") throw std::runtime_error("--holes takes on or off");
            options.holes_off = mode == "off";
        } else if (flag == "--checkpoint-at") options.checkpoint_at = tick_argument(flag, value());
        else if (flag == "--checkpoint-out") checkpoint_path = value();
        else if (flag == "--close") {
            // <section>@<from>-<to>
            const std::string spec = value();
            const std::size_t at = spec.rfind('@'), dash = spec.find('-', at == std::string::npos ? 0 : at);
            if (at == std::string::npos || dash == std::string::npos) throw std::runtime_error("--close takes <section>@<from>-<to>");
            options.closures.push_back({spec.substr(0, at), tick_argument(flag, spec.substr(at + 1, dash - at - 1)), tick_argument(flag, spec.substr(dash + 1))});
        } else if (flag == "--roundtrip-at") options.roundtrip_at = tick_argument(flag, value());
        else throw std::runtime_error("unknown option " + flag);
    }
    if ((options.checkpoint_at >= 0) != !checkpoint_path.empty()) throw std::runtime_error("--checkpoint-at and --checkpoint-out go together");

    const MesoCase meso = junction::meso::parse_case(junction::meso::parse_json(read_file(case_path)));
    const junction::meso::RunOutput result = junction::meso::run_case(meso, options);
    if (!out_path.empty()) write_file(out_path, result.json + "\n");
    else std::cout << result.json << "\n";
    if (options.trace) write_file(trace_path, result.trace + "\n");
    if (options.checkpoint_at >= 0) {
        if (result.checkpoint.empty()) throw std::runtime_error("--checkpoint-at is beyond the end of the case");
        write_file(checkpoint_path, result.checkpoint + "\n");
    }
    return 0;
}

} // namespace

int main(int argc, char** argv) {
    try {
        if (argc < 2 || std::string(argv[1]) == "--help" || std::string(argv[1]) == "-h") {
            std::cout << kUsage;
            return argc < 2 ? 1 : 0;
        }
        const std::string command = argv[1];
        if (command == "case") return run_case_command(argc, argv);
        if (command == "serve") {
            std::cerr << "junction_meso_cli: serve is not implemented in this build (road-field task)\n";
            return 1;
        }
        std::cerr << "junction_meso_cli: unknown command " << command << "\n" << kUsage;
        return 1;
    } catch (const std::exception& error) {
        const std::string message = error.what();
        std::cerr << "junction_meso_cli: " << message << "\n";
        return message.rfind("meso case conservation violated", 0) == 0 ? 3 : 1;
    }
}
