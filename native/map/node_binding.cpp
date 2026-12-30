// The map step's C++ as a Node addon (research/map-core.mjs loads it): numbers go in and out as one Float64Array, whose layout pack() and
// unpack() there and read_in()/write_out() here share. The numerical code itself (junction_map_lib) knows nothing of Node.
#include <algorithm>
#include <cstddef>
#include <cstdint>
#include <cstring>
#include <exception>
#include <functional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

#include "js_math.h"
#include "js_text.h"
#include "lane_ends.h"
#include "place_open.h"
#include "site_model.h"
#include "../core/meso/sha256.h"

#if defined(_WIN32)
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#define JUNCTION_EXPORT __declspec(dllexport)
#define JUNCTION_CALL __cdecl
#else
#include <dlfcn.h>
#define JUNCTION_EXPORT __attribute__((visibility("default")))
#define JUNCTION_CALL
#endif

namespace {

// The part of Node's stable C interface that is used, found in the running program as native/core/node_binding.cpp does.
struct napi_env__;
struct napi_value__;
struct napi_callback_info__;
using Env = napi_env__*;
using Value = napi_value__*;
using Info = napi_callback_info__*;
using Callback = Value (JUNCTION_CALL *)(Env, Info);
constexpr int ok = 0, uint8_array = 1, float64_array = 8;

template <typename Function>
Function symbol(const char* name) noexcept {
#if defined(_WIN32)
    return reinterpret_cast<Function>(reinterpret_cast<void (*)()>(GetProcAddress(GetModuleHandleW(nullptr), name)));
#else
    return reinterpret_cast<Function>(dlsym(RTLD_DEFAULT, name));
#endif
}
#define NODE_FUNCTION(name, ...) \
    int (JUNCTION_CALL *name)(__VA_ARGS__) = symbol<int (JUNCTION_CALL *)(__VA_ARGS__)>("napi_" #name)
struct Node {
    NODE_FUNCTION(get_cb_info, Env, Info, std::size_t*, Value*, Value*, void**);
    NODE_FUNCTION(get_typedarray_info, Env, Value, int*, std::size_t*, void**, Value*, std::size_t*);
    NODE_FUNCTION(create_arraybuffer, Env, std::size_t, void**, Value*);
    NODE_FUNCTION(create_typedarray, Env, int, std::size_t, Value, std::size_t, Value*);
    NODE_FUNCTION(get_value_string_utf16, Env, Value, char16_t*, std::size_t, std::size_t*);
    NODE_FUNCTION(create_string_utf16, Env, const char16_t*, std::size_t, Value*);
    NODE_FUNCTION(set_named_property, Env, Value, const char*, Value);
    NODE_FUNCTION(create_object, Env, Value*);
    NODE_FUNCTION(create_function, Env, const char*, std::size_t, Callback, void*, Value*);
    NODE_FUNCTION(throw_error, Env, const char*, const char*);
};
#undef NODE_FUNCTION
const Node& node() {
    static const Node found;
    return found;
}
void need(int status) { if (status != ok) throw std::runtime_error("the map step's addon got something else than it expects"); }

using namespace junction::map;

std::vector<double> numbers_of(Env env, Value value) {
    int type;
    std::size_t length;
    void* data;
    need(node().get_typedarray_info(env, value, &type, &length, &data, nullptr, nullptr));
    if (type != float64_array) throw std::runtime_error("expected a Float64Array");
    const auto* from = static_cast<const double*>(data);
    return {from, from + length};
}
Value numbers_to(Env env, const std::vector<double>& numbers) {
    void* data;
    Value buffer, array;
    need(node().create_arraybuffer(env, numbers.size() * sizeof(double), &data, &buffer));
    if (!numbers.empty()) std::memcpy(data, numbers.data(), numbers.size() * sizeof(double));
    need(node().create_typedarray(env, float64_array, numbers.size(), buffer, 0, &array));
    return array;
}
std::string string_of(Env env, Value value) { // UTF-16 to the UTF-8 of js_text.h
    std::size_t length;
    need(node().get_value_string_utf16(env, value, nullptr, 0, &length));
    std::u16string units(length + 1, u'\0');
    need(node().get_value_string_utf16(env, value, units.data(), units.size(), &length));
    std::string text;
    for (std::size_t i = 0; i < length; ++i) {
        std::uint32_t code = units[i];
        if (code >= 0xD800 && code < 0xDC00 && i + 1 < length && units[i + 1] >= 0xDC00 && units[i + 1] < 0xE000) code = 0x10000 + ((code - 0xD800) << 10) + (units[++i] - 0xDC00u);
        if (code < 0x80) text += static_cast<char>(code);
        else if (code < 0x800) { text += static_cast<char>(0xC0 | code >> 6); text += static_cast<char>(0x80 | (code & 0x3F)); }
        else if (code < 0x10000) { text += static_cast<char>(0xE0 | code >> 12); text += static_cast<char>(0x80 | (code >> 6 & 0x3F)); text += static_cast<char>(0x80 | (code & 0x3F)); }
        else { text += static_cast<char>(0xF0 | code >> 18); text += static_cast<char>(0x80 | (code >> 12 & 0x3F)); text += static_cast<char>(0x80 | (code >> 6 & 0x3F)); text += static_cast<char>(0x80 | (code & 0x3F)); }
    }
    return text;
}
Value string_to(Env env, const std::string& text) {
    std::u16string units;
    for (std::size_t i = 0; i < text.size();) {
        const auto byte = [&](std::size_t at) { return static_cast<std::uint32_t>(static_cast<unsigned char>(text[at])); };
        const std::uint32_t first = byte(i);
        const std::size_t more = first < 0x80 ? 0 : first < 0xE0 ? 1 : first < 0xF0 ? 2 : 3;
        std::uint32_t code = more == 0 ? first : first & (0x3Fu >> more);
        for (std::size_t k = 1; k <= more; ++k) code = code << 6 | (byte(i + k) & 0x3F);
        i += more + 1;
        if (code < 0x10000) units += static_cast<char16_t>(code);
        else { units += static_cast<char16_t>(0xD800 + ((code - 0x10000) >> 10)); units += static_cast<char16_t>(0xDC00 + ((code - 0x10000) & 0x3FF)); }
    }
    Value value;
    need(node().create_string_utf16(env, units.data(), units.size(), &value));
    return value;
}

class Reader {
public:
    explicit Reader(const std::vector<double>& numbers) : numbers_(numbers) {}
    double number() {
        if (at_ >= numbers_.size()) throw std::runtime_error("the map step's addon got too few numbers");
        return numbers_[at_++];
    }
    int count() { return static_cast<int>(number()); }

private:
    const std::vector<double>& numbers_;
    std::size_t at_ = 0;
};

LaneEndsIn read_in(const std::vector<double>& numbers) {
    Reader from(numbers);
    LaneEndsIn in;
    const int lanes = from.count(), pairs = from.count(), junctions = from.count();
    in.standing.length = from.number();
    in.standing.width = from.number();
    const auto flat = [&] { const double x = from.number(); return Flat{x, from.number()}; };
    for (int i = 0; i < lanes; ++i) {
        LaneIn lane;
        lane.width = from.number();
        lane.segment = from.count();
        lane.direction = from.count();
        lane.start_node = from.count();
        const int flags = from.count();
        lane.car = flags & 1;
        lane.motorcycle = flags & 2;
        lane.ring = flags & 4;
        lane.ruled = flags & 8;
        const double limit = from.number();
        if (flags & 16) lane.limit = limit;
        for (auto& line : lane.lines) {
            const int points = from.count();
            for (int k = 0; k < points; ++k) {
                Point point;
                point.x = from.number();
                point.y = from.number();
                point.z = from.number();
                point.source = k;
                line.push_back(point);
            }
        }
        in.lanes.push_back(std::move(lane));
    }
    for (int i = 0; i < pairs; ++i) {
        const int node = from.count(), start = from.count();
        in.pairs.push_back({node, start, from.count()});
    }
    for (int i = 0; i < junctions; ++i) {
        JunctionIn junction{from.count(), {}, {}};
        const int at = from.count(), roads = from.count();
        for (int k = 0; k < at; ++k) junction.at.push_back(flat());
        for (int k = 0; k < roads; ++k) {
            RoadIn road{{}, from.number()};
            const int points = from.count();
            for (int m = 0; m < points; ++m) road.points.push_back(flat());
            junction.roads.push_back(std::move(road));
        }
        in.junctions.push_back(std::move(junction));
    }
    return in;
}

const std::vector<std::string> WORDS{"junction_path_folded", "junction_turn_below_design_vehicle", "stop_position_not_clear", "stop_position_not_clear_of_riders",
    "u_turn", "roundabout", "stop_line", "short_lanes", "no_room"};
double word(const std::string& text) {
    for (std::size_t i = 0; i < WORDS.size(); ++i) if (WORDS[i] == text) return static_cast<double>(i);
    throw std::runtime_error("unknown word " + text);
}
std::vector<double> write_out(const LaneEndsOut& out) {
    std::vector<double> to;
    const auto put = [&](std::size_t count) { to.push_back(static_cast<double>(count)); };
    const auto points = [&](const std::vector<Point>& row) {
        put(row.size());
        for (const Point& p : row) to.insert(to.end(), {static_cast<double>(p.source), p.x, p.y, p.z});
    };
    for (const auto& lines : out.lanes) for (const auto& line : lines) {
        put(line.changed);
        if (line.changed) points(line.points);
    }
    put(out.findings.size());
    for (const Finding& found : out.findings) {
        to.push_back(word(found.code));
        put(found.rows.size());
        for (const int row : found.rows) to.push_back(row);
        put(found.reasons.size());
        for (const auto& reason : found.reasons) to.push_back(word(reason));
    }
    put(out.kept.size());
    for (const KeptPath& kept : out.kept) {
        to.insert(to.end(), {static_cast<double>(kept.from), static_cast<double>(kept.to), kept.path.min_radius_m.value_or(js::NOT_A_NUMBER),
            kept.path.kink_rad.value_or(js::NOT_A_NUMBER)});
        points(kept.path.path);
    }
    return to;
}

template <typename Work>
Value guarded(Env env, Info info, std::size_t wanted, const Work& work) noexcept {
    try {
        std::vector<Value> args(wanted);
        std::size_t count = wanted;
        need(node().get_cb_info(env, info, &count, args.data(), nullptr, nullptr));
        if (count < wanted) throw std::runtime_error("the map step's addon got too few arguments");
        return work(args);
    } catch (const std::exception& error) {
        node().throw_error(env, nullptr, error.what());
    } catch (...) {
        node().throw_error(env, nullptr, "the map step's addon failed");
    }
    return nullptr;
}

std::string_view bytes_of(Env env, Value value) { // UTF-8 in a Uint8Array, which must outlive this
    int type;
    std::size_t length;
    void* data;
    need(node().get_typedarray_info(env, value, &type, &length, &data, nullptr, nullptr));
    if (type != uint8_array) throw std::runtime_error("expected a Uint8Array");
    return {static_cast<const char*>(data), length};
}
// importSite(snapshot, the walking snapshot or an empty array, settings) -> { numbers, texts }, or { left: why } where the input holds
// something this C++ leaves to JavaScript.
Value JUNCTION_CALL import_site_binding(Env env, Info info) noexcept {
    return guarded(env, info, 3, [&](const auto& args) {
        Value result;
        need(node().create_object(env, &result));
        const auto add = [&](const char* name, Value value) { need(node().set_named_property(env, result, name, value)); };
        try {
            const auto wire = site::import_site(bytes_of(env, args[0]), bytes_of(env, args[1]), bytes_of(env, args[2]));
            add("numbers", numbers_to(env, wire.numbers));
            add("texts", string_to(env, wire.texts));
        } catch (const site::Unsupported& why) {
            add("left", string_to(env, why.what()));
        }
        return result;
    });
}

Value JUNCTION_CALL move_lane_ends_binding(Env env, Info info) noexcept {
    return guarded(env, info, 1, [&](const auto& args) { return numbers_to(env, write_out(move_lane_ends(read_in(numbers_of(env, args[0]))))); });
}

// openPlace(the bytes of a stored place, the place as JSON) -> [[file name, text], ...] as JSON, the scenario's hash first; for port/place-kit.mjs.
Value JUNCTION_CALL open_place_binding(Env env, Info info) noexcept {
    return guarded(env, info, 2, [&](const auto& args) {
        const place::Kit kit{std::string(bytes_of(env, args[0]))};
        std::string out;
        for (const auto& [name, text] : kit.open(js::parse(string_of(env, args[1])))) out += (out.empty() ? "[[" : ",[") + js::quoted(name) + "," + js::quoted(text) + "]";
        return string_to(env, out + "]");
    });
}
// placeSignals(the signals of a stored place, the flows of its movements, both as JSON) -> { cycles, yield_rules, signal_groups, import_metadata } as JSON
Value JUNCTION_CALL place_signals_binding(Env env, Info info) noexcept {
    return guarded(env, info, 2, [&](const auto& args) {
        const js::Value stored = js::parse(string_of(env, args[0]));
        std::vector<double> flows;
        for (const js::Value& flow : js::parse(string_of(env, args[1])).array) flows.push_back(flow.number);
        const place::Signals made = place::make_signals(stored, flows);
        js::Value out = js::Value::new_object();
        out.object.set("cycles", made.cycles);
        out.object.set("yield_rules", made.yield_rules);
        out.object.set("signal_groups", made.signal_groups);
        out.object.set("import_metadata", made.import_metadata);
        return string_to(env, js::stringify(out));
    });
}

// For research/map-core.test.mjs: math(name, numbers) -> numbers, one result for each argument, or each pair or three of them.
Value JUNCTION_CALL math_binding(Env env, Info info) noexcept {
    return guarded(env, info, 2, [&](const auto& args) {
        const std::string name = string_of(env, args[0]);
        const auto in = numbers_of(env, args[1]);
        std::vector<double> out;
        struct One { const char* name; double (*function)(double); };
        for (const One& row : {One{"sin", js::sin}, {"cos", js::cos}, {"tan", js::tan}, {"asin", js::asin}, {"acos", js::acos}, {"atan", js::atan}, {"exp", js::exp},
                 {"expm1", js::expm1}, {"log", js::log}, {"log1p", js::log1p}, {"round", js::round}, {"sign", js::sign}, {"square", js::square}, {"cube", js::cube}}) {
            if (name == row.name) { for (const double x : in) out.push_back(row.function(x)); return numbers_to(env, out); }
        }
        const auto pairs = [&](const auto& function) { for (std::size_t i = 0; i + 1 < in.size(); i += 2) out.push_back(function(in[i], in[i + 1])); };
        if (name == "atan2") pairs([](double y, double x) { return js::atan2(y, x); });
        else if (name == "pow") pairs([](double x, double y) { return js::pow(x, y); });
        else if (name == "hypot") pairs([](double a, double b) { return js::hypot(a, b); });
        else if (name == "max") pairs([](double a, double b) { return js::max(a, b); });
        else if (name == "min") pairs([](double a, double b) { return js::min(a, b); });
        else if (name == "mod") pairs([](double a, double b) { return js::mod(a, b); });
        else if (name == "imul") pairs([](double a, double b) { return static_cast<double>(js::imul(a, b)); });
        else if (name == "hypot3") for (std::size_t i = 0; i + 2 < in.size(); i += 3) out.push_back(js::hypot(in[i], in[i + 1], in[i + 2]));
        else if (name == "hypotAll") out.push_back(js::hypot(in.data(), static_cast<int>(in.size())));
        else throw std::runtime_error("unknown function " + name);
        return numbers_to(env, out);
    });
}

// text(what, string) -> string; numbers are written one to a line, words read one to a line.
Value JUNCTION_CALL text_binding(Env env, Info info) noexcept {
    return guarded(env, info, 2, [&](const auto& args) {
        const std::string what = string_of(env, args[0]);
        if (what == "numbers") {
            std::string out;
            for (const double x : numbers_of(env, args[1])) out += js::number_text(x) + "\n";
            return string_to(env, out);
        }
        const std::string text = string_of(env, args[1]);
        if (what == "json") return string_to(env, js::stringify(js::parse(text)));
        if (what == "json2") return string_to(env, js::stringify(js::parse(text), 2));
        if (what == "quoted") return string_to(env, js::quoted(text));
        if (what == "sha256") return string_to(env, junction::meso::sha256_hex(text));
        if (what == "sorted") { // a JSON array of strings, as .sort() orders them
            js::Value value = js::parse(text);
            std::stable_sort(value.array.begin(), value.array.end(), [](const js::Value& a, const js::Value& b) { return js::before(a.string, b.string); });
            return string_to(env, js::stringify(value));
        }
        throw std::runtime_error("unknown text function " + what);
    });
}
Value JUNCTION_CALL read_numbers_binding(Env env, Info info) noexcept { // toNumbers(lines) -> numbers
    return guarded(env, info, 1, [&](const auto& args) {
        const std::string text = string_of(env, args[0]);
        std::vector<double> out;
        for (std::size_t from = 0, end; from <= text.size(); from = end + 1) {
            end = std::min(text.find('|', from), text.size());
            out.push_back(js::to_number(std::string_view(text).substr(from, end - from)));
        }
        return numbers_to(env, out);
    });
}

} // namespace

extern "C" JUNCTION_EXPORT Value JUNCTION_CALL napi_register_module_v1(Env env, Value exports) {
    const auto add = [&](const char* name, Callback function) {
        Value value;
        return node().create_function(env, name, static_cast<std::size_t>(-1), function, nullptr, &value) == ok &&
            node().set_named_property(env, exports, name, value) == ok;
    };
    return add("importSite", import_site_binding) && add("moveLaneEnds", move_lane_ends_binding) && add("math", math_binding) && add("text", text_binding) &&
        add("toNumbers", read_numbers_binding) && add("openPlace", open_place_binding) && add("placeSignals", place_signals_binding) ? exports : nullptr;
}
extern "C" JUNCTION_EXPORT std::int32_t JUNCTION_CALL node_api_module_get_api_version_v1() { return 8; }
