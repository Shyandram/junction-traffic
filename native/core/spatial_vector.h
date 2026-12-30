#pragma once

#include <array>
#include <cmath>

namespace junction::spatial {

using Vector = std::array<double, 3>;

inline Vector add(Vector a, Vector b) noexcept { return {a[0] + b[0], a[1] + b[1], a[2] + b[2]}; }
inline Vector sub(Vector a, Vector b) noexcept { return {a[0] - b[0], a[1] - b[1], a[2] - b[2]}; }
inline Vector scale(Vector a, double s) noexcept { return {s * a[0], s * a[1], s * a[2]}; }
inline double dot(Vector a, Vector b) noexcept { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
inline Vector cross(Vector a, Vector b) noexcept {
    return {a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]};
}
inline double norm(Vector a) noexcept { return std::sqrt(dot(a, a)); }

}  // namespace junction::spatial
