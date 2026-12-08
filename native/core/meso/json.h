// Small JSON helpers for the meso library: a read-only DOM that keeps object member order and the raw text of every
// number (so numbers are parsed with strtod, correctly rounded, exactly as JSON.parse does), the ECMAScript number
// to string rule, JSON.stringify's string escaping, and the two rounding rules of research/section-fd.mjs and
// research/meso-case-run.mjs (Math.round, Number(x.toFixed(6))). No behaviour of the traffic model lives here.
#pragma once

#include <cstdint>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

namespace junction::meso {

struct Json {
    enum class Kind { Null, Bool, Number, String, Array, Object };
    Kind kind = Kind::Null;
    bool boolean = false;
    double number = 0.0;
    std::string text;                                  // string value
    std::vector<Json> items;                           // array items
    std::vector<std::pair<std::string, Json>> members; // object members in document order

    bool is_null() const { return kind == Kind::Null; }
    bool is_object() const { return kind == Kind::Object; }
    bool is_array() const { return kind == Kind::Array; }
    bool is_string() const { return kind == Kind::String; }
    bool is_number() const { return kind == Kind::Number; }
    bool is_bool() const { return kind == Kind::Bool; }
    // Object member lookup (last duplicate wins, as JSON.parse); nullptr when absent.
    const Json* find(const std::string& key) const;
};

// Throws std::runtime_error("Invalid JSON: ...") on a syntax error.
Json parse_json(const std::string& text);

// ECMAScript Number::toString (finite doubles; -0 prints as 0). Non-finite values print as null, like JSON.stringify.
std::string js_number(double value);
// JSON.stringify(string) including the quotes.
std::string js_string(const std::string& value);
// Math.round(x): floor(x + 0.5) with the exact tie rule (round half toward +infinity).
double js_round(double x);
// Number(x.toFixed(6)) (round half up on the exact binary value, then parse back).
double js_snap6(double x);
// True when value is a finite integer (Number.isInteger).
bool is_integer(double value);

} // namespace junction::meso
