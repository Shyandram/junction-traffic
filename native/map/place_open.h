// A drive at a real place from its stored form (port/place-kit.mjs), without Node: what does depend on the seed, on where the car comes in and goes
// out and on what its program is told. The files are those of port/drive-package.mjs, byte for byte. The reasons for each step are told in the
// JavaScript it repeats, named at each function here.
#pragma once

#include <memory>
#include <stdexcept>
#include <string>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

#include "js_text.h"

namespace junction::map::place {

using js::Value;

// Something the place or its stored form cannot give; the message is for the person who asked.
struct Refused : std::runtime_error { using std::runtime_error::runtime_error; };

const Value& at(const Value& object, std::string_view key); // throws where the key is missing
bool truthy(const Value* value);
std::string text_of(double value);                          // as JSON.stringify writes a number
std::string indented(std::string text, int depth);          // the lines after the first moved in by `depth` levels

// ---- place_signals.cpp: research/site-signal-timing.mjs, site-signal-published.mjs and approximateSignalPlans of site-scenario.mjs

struct Signals {
    std::string cycles;       // signals.json
    Value yield_rules;        // undefined: the map has none
    Value signal_groups;
    Value import_metadata;
};
// flows: PCU an hour for each of the stored movements, in their order.
Signals make_signals(const Value& stored, const std::vector<double>& flows);

// ---- place_open.cpp

class Kit {
public:
    explicit Kit(std::string bytes); // of the stored file; throws Refused where it is damaged or another program's format
    // Throws Refused where a program or map file under `root` is not the one the stored place was made with.
    void require_current(const std::string& root) const;
    std::string native_sources() const { return at(head_, "native").string; } // the hash of the C++ it was made beside (place_sources.cmake)
    // Throws Refused where `spec` is not of this place, traffic, pedestrians and duration.
    void require_place(const Value& spec) const;
    // The directory's files in the order in which they are written, the scenario's hash first as {"", hash}.
    std::vector<std::pair<std::string, std::string>> open(const Value& spec) const;

private:
    std::string_view text(const Value& name) const;
    std::string bytes_;
    std::size_t texts_from_ = 0;
    Value head_;
};

// What makes the stored place of `spec`.
std::string make_command(const std::string& path, const Value& spec);

} // namespace junction::map::place
