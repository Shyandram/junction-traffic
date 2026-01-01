#include <libsumo/Simulation.h>
#include <libsumo/TrafficLight.h>
#include <libsumo/Vehicle.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <limits>
#include <locale>
#include <stdexcept>
#include <string>
#include <vector>

#if defined(_WIN32)
#define NOMINMAX
#include <windows.h>
#include <psapi.h>
#elif defined(__linux__) || defined(__APPLE__)
#include <sys/resource.h>
#endif

namespace {
using Clock = std::chrono::steady_clock;

double elapsedMs(Clock::time_point start) {
    return std::chrono::duration<double, std::milli>(Clock::now() - start).count();
}

std::uint64_t peakRssBytes() {
#if defined(_WIN32)
    PROCESS_MEMORY_COUNTERS metrics{};
    if (GetProcessMemoryInfo(GetCurrentProcess(), &metrics, sizeof(metrics))) return metrics.PeakWorkingSetSize;
#elif defined(__linux__) || defined(__APPLE__)
    rusage metrics{};
    if (getrusage(RUSAGE_SELF, &metrics) == 0) {
#ifdef __APPLE__
        return metrics.ru_maxrss;
#else
        return static_cast<std::uint64_t>(metrics.ru_maxrss) * 1024;
#endif
    }
#endif
    return 0;
}

void requireNewProfile(const std::string& path) {
    if (std::filesystem::exists(std::filesystem::symlink_status(path))) {
        throw std::runtime_error("Expected a new profile file: " + path);
    }
}

class Profiler {
public:
    enum Phase { Step, EventsAndSignals, VehicleSample };

    Profiler(const std::string& path, int ticks, int stride, Clock::time_point launch) : file(path), start(launch) {
        if (!enabled()) return;
        requireNewProfile(file);
        samples[Step].reserve(ticks);
        samples[EventsAndSignals].reserve(ticks + 1);
        samples[VehicleSample].reserve(ticks / stride + 2);
    }

    bool enabled() const { return !file.empty(); }

    template<typename Action>
    void measure(Phase phase, Action action) {
        if (!enabled()) {
            action();
            return;
        }
        const auto begin = Clock::now();
        action();
        samples[phase].push_back(elapsedMs(begin));
    }

    void write(int ticks, int stride, const std::string& traceFile, double startup, double traceClose, double shutdown) {
        const double wall = elapsedMs(start);
        const auto peak = peakRssBytes();
        const auto bytes = std::filesystem::file_size(traceFile);
        requireNewProfile(file);
        std::ofstream output;
        output.exceptions(std::ios::failbit | std::ios::badbit);
        output.open(file, std::ios::binary | std::ios::out);
        output.imbue(std::locale::classic());
        output << std::setprecision(9)
            << "{\"ticks\":" << ticks << ",\"sample_stride_ticks\":" << stride
            << ",\"startup_ms\":" << startup << ",\"trace_close_ms\":" << traceClose << ",\"shutdown_ms\":" << shutdown
            << ",\"wall_ms\":" << wall << ",\"trace_bytes\":" << bytes << ",\"peak_rss_bytes\":";
        if (peak) output << peak;
        else output << "null";
        output << ",\"simulation_step_ms\":";
        writeDistribution(output, samples[Step]);
        output << ",\"events_and_signals_ms\":";
        writeDistribution(output, samples[EventsAndSignals]);
        output << ",\"vehicle_sample_ms\":";
        writeDistribution(output, samples[VehicleSample]);
        output << "}\n";
        output.close();
    }

private:
    static void writeDistribution(std::ostream& out, std::vector<double>& values) {
        double total = 0;
        for (const auto value : values) total += value;
        std::sort(values.begin(), values.end());
        const auto percentile = [&](double percent) {
            return values.at(static_cast<std::size_t>(std::ceil(values.size() * percent)) - 1);
        };
        out << "{\"samples\":" << values.size() << ",\"total\":" << total
            << ",\"p50\":" << percentile(0.50) << ",\"p95\":" << percentile(0.95)
            << ",\"p99\":" << percentile(0.99) << '}';
    }

    std::string file;
    Clock::time_point start;
    std::array<std::vector<double>, 3> samples;
};

void jsonString(std::ostream& out, const std::string& value) {
    const char* hex = "0123456789abcdef";
    out << '"';
    for (unsigned char c : value) {
        if (c == '"' || c == '\\') {
            out << '\\' << static_cast<char>(c);
        } else if (c < 32) {
            out << "\\u00" << hex[c >> 4] << hex[c & 15];
        } else {
            out << static_cast<char>(c);
        }
    }
    out << '"';
}

void ids(std::ostream& out, std::vector<std::string> values) {
    std::sort(values.begin(), values.end());
    out << '[';
    for (std::size_t i = 0; i < values.size(); ++i) {
        if (i != 0) out << ',';
        jsonString(out, values[i]);
    }
    out << ']';
}

void writeSignals(std::ostream& out, const std::vector<std::string>& signals) {
    out << '{';
    for (std::size_t i = 0; i < signals.size(); ++i) {
        if (i != 0) out << ',';
        jsonString(out, signals[i]);
        out << ':';
        jsonString(out, libsumo::TrafficLight::getRedYellowGreenState(signals[i]));
    }
    out << '}';
}

int positiveInt(const std::string& text) {
    std::size_t used;
    const int value = std::stoi(text, &used);
    if (used != text.size() || value <= 0 || value == std::numeric_limits<int>::max()) {
        throw std::invalid_argument("Expected a positive number of ticks");
    }
    return value;
}

void writeVehicles(std::ostream& out, bool includeSlope) {
    auto vehicles = libsumo::Vehicle::getIDList();
    std::sort(vehicles.begin(), vehicles.end());
    out << '[';
    for (std::size_t i = 0; i < vehicles.size(); ++i) {
        if (i != 0) out << ',';
        const auto& id = vehicles[i];
        const auto front = libsumo::Vehicle::getPosition3D(id);
        out << '[';
        jsonString(out, id);
        out << ',';
        jsonString(out, libsumo::Vehicle::getLaneID(id));
        out << ',' << libsumo::Vehicle::getLanePosition(id)
            << ',' << front.x << ',' << front.y << ',' << front.z
            << ',' << libsumo::Vehicle::getAngle(id) << ',' << libsumo::Vehicle::getSpeed(id);
        if (includeSlope) out << ',' << libsumo::Vehicle::getSlope(id);
        out << ']';
    }
    out << ']';
}
}

int main(int argc, char** argv) {
    bool started = false;
    try {
        const auto launch = Clock::now();
        int separator = 5;
        std::string profilePath;
        if (argc >= 8 && std::string(argv[5]) == "--profile") {
            profilePath = argv[6];
            if (profilePath.empty()) throw std::invalid_argument("Expected a profile file path");
            separator = 7;
        }
        if (argc <= separator + 1 || std::string(argv[separator]) != "--") {
            throw std::invalid_argument("Usage: junction-libsumo TICKS SAMPLE_STRIDE TRACE_FILE SIGNAL_ID [--profile PROFILE_FILE] -- SUMO_ARGS");
        }
        const int ticks = positiveInt(argv[1]);
        const int stride = positiveInt(argv[2]);
        Profiler profile(profilePath, ticks, stride, launch);
        std::ofstream trace;
        trace.exceptions(std::ios::failbit | std::ios::badbit);
        trace.open(argv[3], std::ios::binary | std::ios::trunc);
        trace.imbue(std::locale::classic());
        trace << std::setprecision(std::numeric_limits<double>::max_digits10);
        const std::string signal = argv[4];
        std::vector<std::string> options{"sumo"};
        options.insert(options.end(), argv + separator + 1, argv + argc);
        libsumo::Simulation::start(options);
        started = true;
        if (!libsumo::Simulation::isLibsumo()) throw std::runtime_error("Expected in-process libsumo");
        const bool wholeNetwork = signal == "*";
        auto signals = wholeNetwork ? libsumo::TrafficLight::getIDList() : std::vector<std::string>{};
        std::sort(signals.begin(), signals.end());
        const auto version = libsumo::Simulation::getVersion();
        trace << "{\"engine\":\"libsumo\",\"api\":" << version.first << ",\"version\":";
        jsonString(trace, version.second);
        trace << ",\"step_seconds\":" << libsumo::Simulation::getDeltaT() << "}\n";
        const double startupMs = profile.enabled() ? elapsedMs(launch) : 0;
        for (int tick = 0; tick <= ticks; ++tick) {
            if (tick > 0) profile.measure(Profiler::Step, [] { libsumo::Simulation::step(); });
            profile.measure(Profiler::EventsAndSignals, [&] {
                trace << "{\"tick\":" << tick << ",\"time_s\":" << libsumo::Simulation::getTime();
                if (wholeNetwork) {
                    trace << ",\"tls_by_id\":";
                    writeSignals(trace, signals);
                } else {
                    trace << ",\"tls\":";
                    jsonString(trace, libsumo::TrafficLight::getRedYellowGreenState(signal));
                }
                trace << ",\"departed\":";
                ids(trace, libsumo::Simulation::getDepartedIDList());
                trace << ",\"arrived\":";
                ids(trace, libsumo::Simulation::getArrivedIDList());
                trace << ",\"colliding\":";
                ids(trace, libsumo::Simulation::getCollidingVehiclesIDList());
            });
            if (tick % stride == 0 || tick == ticks) {
                profile.measure(Profiler::VehicleSample, [&] {
                    trace << ",\"vehicles\":";
                    writeVehicles(trace, wholeNetwork);
                });
            }
            trace << "}\n";
        }
        const auto closeStart = Clock::now();
        trace.close();
        const double traceCloseMs = profile.enabled() ? elapsedMs(closeStart) : 0;
        const auto shutdownStart = Clock::now();
        started = false;
        libsumo::Simulation::close();
        if (profile.enabled()) profile.write(ticks, stride, argv[3], startupMs, traceCloseMs, elapsedMs(shutdownStart));
        return 0;
    } catch (const std::exception& error) {
        std::cerr << error.what() << '\n';
        if (started) libsumo::Simulation::close();
        return 1;
    }
}
