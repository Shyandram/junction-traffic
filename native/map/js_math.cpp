#include "js_math.h"

#include <algorithm>
#include <vector>

namespace junction::map::js {

// V8's math::pow (src/numbers/ieee754.cc): std::pow but for these cases. `volatile` keeps the compiler from working a constant exponent
// out itself, which could round another way than the library does.
double pow(double x, double y) {
    if (std::isnan(y)) return NOT_A_NUMBER;
    if (std::isinf(y) && (x == 1 || x == -1)) return NOT_A_NUMBER;
    if (y == 2) return x * x;
    if (y == 0.5) return std::isinf(x) ? INF : std::sqrt(x + 0);
    volatile double exponent = y;
    return std::pow(x, exponent);
}

// V8's Math.hypot (src/builtins/math.tq): FastMathHypot for two and three, a compensated sum for others.
double hypot(double a, double b) {
    a = std::fabs(a);
    b = std::fabs(b);
    if (a == INF || b == INF) return INF;
    const double most = max(a, b);
    if (std::isnan(most)) return NOT_A_NUMBER;
    if (most == 0) return 0;
    return std::sqrt((a / most) * (a / most) + (b / most) * (b / most)) * most;
}

double hypot(double a, double b, double c) {
    a = std::fabs(a);
    b = std::fabs(b);
    c = std::fabs(c);
    if (a == INF || b == INF || c == INF) return INF;
    const double most = max(max(a, b), c);
    if (std::isnan(most)) return NOT_A_NUMBER;
    if (most == 0) return 0;
    const double first = (a / most) * (a / most), second = (b / most) * (b / most);
    const double compensation = (first + second) - first - second;
    const double third = (c / most) * (c / most) - compensation;
    return std::sqrt(first + second + third) * most;
}

double hypot(const double* values, int count) {
    if (count == 0) return 0;
    if (count == 1) return std::fabs(values[0]);
    if (count == 2) return hypot(values[0], values[1]);
    if (count == 3) return hypot(values[0], values[1], values[2]);
    bool not_a_number = false;
    double most = 0;
    for (int i = 0; i < count; ++i) {
        if (std::isnan(values[i])) not_a_number = true;
        else most = std::max(most, std::fabs(values[i]));
    }
    if (most == INF) return INF;
    if (not_a_number) return NOT_A_NUMBER;
    if (most == 0) return 0;
    double sum = 0, compensation = 0;
    for (int i = 0; i < count; ++i) {
        const double n = std::fabs(values[i]) / most, summand = n * n - compensation, preliminary = sum + summand;
        compensation = (preliminary - sum) - summand;
        sum = preliminary;
    }
    return std::sqrt(sum) * most;
}

std::int32_t to_int32(double x) {
    if (!std::isfinite(x)) return 0;
    const double whole = std::fmod(std::trunc(x), 4294967296.0);
    return static_cast<std::int32_t>(static_cast<std::uint32_t>(static_cast<std::int64_t>(whole)));
}

} // namespace junction::map::js
