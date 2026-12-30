// The parts of JavaScript the port's results depend on to the last bit: Math functions and number text. The C library rounds sin, cos,
// atan2 and hypot differently in the last place, so what port/*.mjs works out with V8 is worked out here with V8's own formulas, the one
// copy of which is in ../map (js_math, js_text).
// The core itself uses the C library in both ways of running it.
#pragma once

#include <initializer_list>
#include <string>

struct yyjson_mut_val;

namespace junction::drive::js {

double sin(double x);
double cos(double x);
double atan2(double y, double x);
double hypot(std::initializer_list<double> values);  // Math.hypot(...values)
double max(double a, double b);                      // NaN if either is

void append_number(std::string& out, double value);      // `${value}`; "null" where JSON.stringify writes it
std::string fixed(double value, int digits);             // value.toFixed(digits), for |value| < 1e21
void append_string(std::string& out, const char* text);  // JSON.stringify(text)

// JSON.stringify of a tree that JSON.parse would have made of its text. `sorted`: canonicalText (port/canonical-text.mjs), what
// the frame and action hashes are made of; keys are compared by bytes, which differs from JavaScript only outside the BMP.
void append_json(std::string& out, yyjson_mut_val* value, bool sorted = false);

}  // namespace junction::drive::js
