// Drives the car at every place directory given, first one after another, a second time, then on as many threads at once, then on threads through
// jd_step_many: every reply, frame and scene must be the same text. Then opens, resets and closes a drive again and again and says how the memory went.
//   junction_drive_test STEPS ROUNDS DIRECTORY...
#include "junction_drive.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <string>
#include <thread>
#include <unistd.h>
#include <vector>

namespace {

struct Arrays {
    static constexpr int rows = 16;
    std::vector<float> numbers = std::vector<float>(15 + rows * 15 + 42 + 2 + 7 + 6 + 3 + 16 + 2 + 5);
    std::vector<int8_t> marks = std::vector<int8_t>(2 * rows + 21);
    jd_arrays view() {
        float* at = numbers.data();
        const auto next = [&](int size) { float* here = at; at += size; return here; };
        jd_arrays out{};
        out.ego = next(15), out.objects = next(rows * 15), out.route = next(42), out.stop_line = next(2), out.light = next(7);
        out.speed_limit = next(6), out.leader = next(3), out.junction = next(16), out.lane_change = next(2), out.own = next(5);
        out.objects_mask = marks.data(), out.objects_visible = out.objects_mask + rows, out.route_mask = out.objects_visible + rows;
        out.objects_rows = rows, out.omit_unseen = 1;
        return out;
    }
};

// The steering wheel at every other place, so that both ways to move a car run.
jd_options options_of(int place) { return {100, 64, place % 2, 1, 1, 1}; }
jd_action action_of(int place, int step) {
    jd_action action{};
    if (place % 2) {
        action.given = JD_THROTTLE | JD_STEER;
        action.throttle = 0.3;
        action.steer_rad = step % 40 < 20 ? 0.02 : -0.02;
    } else {
        action.given = JD_ACCELERATION;
        action.acceleration_mps2 = step % 60 < 40 ? 1.5 : -2;
        action.lane_change_side = step / 50 % 3;
    }
    return action;
}

[[noreturn]] void fail(const std::string& what) {
    std::fprintf(stderr, "%s: %s (%s)\n", what.c_str(), jd_error(), jd_error_code());
    std::exit(1);
}

// Everything a drive tells of the moment it stands at.
std::string told(jd_drive* car, const Arrays& arrays) {
    std::string text = jd_reply(car, 1);
    const char* frame = jd_frame(car);
    if (!frame) fail("jd_frame");
    text += frame;
    return text.append(reinterpret_cast<const char*>(arrays.numbers.data()), arrays.numbers.size() * sizeof(float));
}

std::string scene(jd_drive* car) {
    const char* text = jd_scene(car);
    if (!text) fail("jd_scene");
    return text;
}

std::string drive(const std::string& directory, int place, int steps) {
    const jd_options options = options_of(place);
    jd_drive* car = jd_open(directory.c_str(), &options);
    if (!car) fail(directory);
    Arrays arrays;
    const jd_arrays view = arrays.view();
    jd_result result;
    if (jd_reset(car, &view, &result)) fail(directory);
    std::string said = scene(car) + told(car, arrays);
    for (int step = 0; step < steps && result.end == JD_RUNNING; ++step) {
        const jd_action action = action_of(place, step);
        if (jd_step(car, &action, &result)) fail(directory);
        said += told(car, arrays);
    }
    said += scene(car);
    jd_close(car);
    return said;
}

// Every place's text must be the one it had alone; if not, says where the first other one parts from it.
void compare(const std::vector<std::string>& alone, const std::vector<std::string>& other, const char* how) {
    for (std::size_t at = 0; at < alone.size(); ++at) {
        if (alone[at] == other[at]) continue;
        const std::string &a = alone[at], &b = other[at];
        std::size_t from = 0;
        while (from < a.size() && from < b.size() && a[from] == b[from]) ++from;
        std::fprintf(stderr, "place %zu %s came out differently at byte %zu of %zu and %zu:\n%.300s\n%.300s\n", at + 1, how, from, a.size(), b.size(),
            a.c_str() + (from > 150 ? from - 150 : 0), b.c_str() + (from > 150 ? from - 150 : 0));
        std::exit(1);
    }
}

long resident_kb() {
    long pages = 0, resident = 0;
    std::ifstream("/proc/self/statm") >> pages >> resident;
    return resident * (sysconf(_SC_PAGESIZE) / 1024);
}

}  // namespace

int main(int argc, char** argv) {
    if (argc < 4) {
        std::fprintf(stderr, "Usage: junction_drive_test STEPS ROUNDS DIRECTORY...\n");
        return 2;
    }
    const int steps = std::atoi(argv[1]), rounds = std::atoi(argv[2]);
    const std::vector<std::string> places(argv + 3, argv + argc);
    const int count = static_cast<int>(places.size());

    std::vector<std::string> alone, beside(places.size());
    std::size_t bytes = 0;
    for (int at = 0; at < count; ++at) bytes += alone.emplace_back(drive(places[at], at, steps)).size();
    for (int at = 0; at < count; ++at) beside[at] = drive(places[at], at, steps);
    compare(alone, beside, "a second time");
    std::vector<std::thread> threads;
    for (int at = 0; at < count; ++at) threads.emplace_back([&, at] { beside[at] = drive(places[at], at, steps); });
    for (auto& thread : threads) thread.join();
    compare(alone, beside, "beside others");

    std::vector<jd_drive*> cars;
    std::vector<jd_result> results(places.size());
    std::vector<std::string> together;
    std::vector<Arrays> arrays(places.size());
    for (int at = 0; at < count; ++at) {
        const jd_options options = options_of(at);
        const jd_arrays view = arrays[at].view();
        cars.push_back(jd_open(places[at].c_str(), &options));
        if (!cars[at] || jd_reset(cars[at], &view, &results[at])) fail(places[at]);
        together.push_back(scene(cars[at]) + told(cars[at], arrays[at]));
    }
    for (int step = 0; step < steps; ++step) {
        std::vector<jd_drive*> running;
        std::vector<int> which;
        std::vector<jd_action> actions;
        for (int at = 0; at < count; ++at) {
            if (results[at].end != JD_RUNNING) continue;
            running.push_back(cars[at]);
            which.push_back(at);
            actions.push_back(action_of(at, step));
        }
        std::vector<jd_result> said(running.size());
        std::vector<int32_t> status(running.size());
        if (jd_step_many(running.data(), actions.data(), said.data(), status.data(), static_cast<int32_t>(running.size()), count)) fail("jd_step_many");
        for (std::size_t i = 0; i < which.size(); ++i) {
            const int at = which[i];
            results[at] = said[i];
            together[at] += told(cars[at], arrays[at]);
        }
    }
    for (int at = 0; at < count; ++at) {
        together[at] += scene(cars[at]);
        jd_close(cars[at]);
    }
    compare(alone, together, "stepped together");

    // An opened place without its run, so that the rounds are quick; every fiftieth is driven to the car's entry.
    const long before = resident_kb();
    long at_tenth = 0;
    for (int round = 0; round < rounds; ++round) {
        const jd_options options = options_of(round);
        jd_drive* car = jd_open(places[round % count].c_str(), &options);
        if (!car || (round % 50 == 0 && jd_reset(car, nullptr, nullptr))) fail("opening again");
        if (round % 50 == 0) scene(car);
        jd_close(car);
        if (round == rounds / 10) at_tenth = resident_kb();
    }
    std::printf("{\"places\":%d,\"bytes\":%zu,\"rounds\":%d,\"kb_before\":%ld,\"kb_at_tenth\":%ld,\"kb_after\":%ld}\n", count, bytes, rounds, before,
        at_tenth, resident_kb());
    return 0;
}
