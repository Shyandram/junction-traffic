// The numbers of JavaScript as Node 24.22.3 (V8 13.6.233.17, x86-64) gives them, to the last bit: what the map step uses of Math, `**`
// and `%`. V8's own sine and the like are not the C library's (third_party/v8); its hypot is a formula of its own. pow is different: there V8
// calls std::pow, that is the C library Node runs on, and so does this. Another version of Node is another reference: compare again.
// Nothing here may be compiled with -ffast-math or with fused multiply-add (CMakeLists.txt).
#pragma once

#include <cmath>
#include <cstdint>
#include <limits>

#include "third_party/v8/ieee754.h"

namespace junction::map::js {

inline constexpr double PI = 3.1415926535897932;
inline constexpr double INF = std::numeric_limits<double>::infinity();
inline constexpr double NOT_A_NUMBER = std::numeric_limits<double>::quiet_NaN();

inline double sin(double x) { return v8::base::ieee754::sin(x); }
inline double cos(double x) { return v8::base::ieee754::cos(x); }
inline double tan(double x) { return v8::base::ieee754::tan(x); }
inline double asin(double x) { return v8::base::ieee754::asin(x); }
inline double acos(double x) { return v8::base::ieee754::acos(x); }
inline double atan(double x) { return v8::base::ieee754::atan(x); }
inline double atan2(double y, double x) { return v8::base::ieee754::atan2(y, x); }
inline double exp(double x) { return v8::base::ieee754::exp(x); }
inline double expm1(double x) { return v8::base::ieee754::expm1(x); }
inline double log(double x) { return v8::base::ieee754::log(x); }
inline double log1p(double x) { return v8::base::ieee754::log1p(x); }

double pow(double x, double y);            // Math.pow and `**`, but for `** 2`, which is square()
inline double square(double x) { return x * x; }
inline double cube(double x) { return pow(x, 3); } // not x * x * x
double hypot(double a, double b);
double hypot(double a, double b, double c);
double hypot(const double* values, int count); // of any other number of arguments

inline double abs(double x) { return std::fabs(x); }
// Math.max and Math.min of two: NaN wins, and 0 is more than -0.
inline double max(double a, double b) {
    if (std::isnan(a) || std::isnan(b)) return NOT_A_NUMBER;
    if (a == b) return std::signbit(a) ? b : a;
    return a > b ? a : b;
}
inline double min(double a, double b) {
    if (std::isnan(a) || std::isnan(b)) return NOT_A_NUMBER;
    if (a == b) return std::signbit(a) ? a : b;
    return a < b ? a : b;
}
template <typename... Rest>
double max(double a, double b, Rest... rest) { return max(max(a, b), rest...); }
template <typename... Rest>
double min(double a, double b, Rest... rest) { return min(min(a, b), rest...); }

inline double sign(double x) { return x > 0 ? 1 : x < 0 ? -1 : x; }
inline double round(double x) { const double up = std::ceil(x); return up - 0.5 > x ? up - 1 : up; } // halves go up; -0 stays
inline double mod(double x, double y) { return std::fmod(x, y); } // `%`
std::int32_t to_int32(double x);                                  // `x | 0`
inline std::int32_t imul(double a, double b) {
    return static_cast<std::int32_t>(static_cast<std::uint32_t>(to_int32(a)) * static_cast<std::uint32_t>(to_int32(b)));
}

} // namespace junction::map::js
