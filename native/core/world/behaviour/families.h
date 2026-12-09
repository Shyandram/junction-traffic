#pragma once

#include <cstdint>
#include <string_view>

namespace junction::world::behaviour {

// Port of library/behaviour/families.js (v0.9 T10): the four D16a families and the inverse-CDF truncated standard normal.
enum class Family : std::uint8_t { Probit, LogNormal, LogitNormal, TruncNormal };

std::string_view family_name(Family family);
// false when `name` is not one of probit, lognormal, logitnormal, truncnormal.
bool parse_family(std::string_view name, Family& out);

double to_link(Family family, double value);    // throws std::runtime_error outside the family's domain
double from_link(Family family, double eta);

// Inverse-CDF draw from a standard normal truncated to [alpha, beta]; no rejection (families.js truncatedStandardNormal).
double truncated_standard_normal(double alpha, double beta, double u);

}  // namespace junction::world::behaviour
