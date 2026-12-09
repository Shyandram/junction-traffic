#include "world/behaviour/families.h"

#include "world/behaviour/normal.h"

#include <cmath>
#include <stdexcept>

namespace junction::world::behaviour {
namespace {

enum class Link { Identity, Log, Logit };

Link link_of(Family family) {
    switch (family) {
        case Family::LogNormal: return Link::Log;
        case Family::LogitNormal: return Link::Logit;
        default: return Link::Identity;
    }
}

double clip(double x, double a, double b) { return x < a ? a : (x > b ? b : x); }

// b <= 0, so both CDF values are lower-tail values and accurate.
double lower_side(double a, double b, double v) {
    const double pa = normal_cdf(a);
    const double pb = normal_cdf(b);
    const double mass = pb - pa;
    if (!(mass > 0)) return b;  // no representable mass: the bound nearest the mean
    const double p = pa + v * mass;
    if (p <= 0) return a;  // underflow at the near-a end only
    return clip(ppnd16(p), a, b);
}

}  // namespace

std::string_view family_name(Family family) {
    switch (family) {
        case Family::Probit: return "probit";
        case Family::LogNormal: return "lognormal";
        case Family::LogitNormal: return "logitnormal";
        case Family::TruncNormal: return "truncnormal";
    }
    return "";
}

bool parse_family(std::string_view name, Family& out) {
    for (const Family family : {Family::Probit, Family::LogNormal, Family::LogitNormal, Family::TruncNormal}) {
        if (name == family_name(family)) { out = family; return true; }
    }
    return false;
}

double to_link(Family family, double value) {
    if (!(value == value)) throw std::runtime_error("toLink needs a number, got NaN");
    switch (link_of(family)) {
        case Link::Log:
            if (!(value > 0)) throw std::runtime_error("toLink lognormal needs value > 0");
            return std::log(value);
        case Link::Logit:
            if (!(value > 0 && value < 1)) throw std::runtime_error("toLink logitnormal needs 0 < value < 1");
            return std::log(value / (1 - value));
        case Link::Identity: break;
    }
    return value;
}

double from_link(Family family, double eta) {
    if (!(eta == eta)) throw std::runtime_error("fromLink needs a number, got NaN");
    switch (link_of(family)) {
        case Link::Log: return std::exp(eta);
        case Link::Logit: return 1 / (1 + std::exp(-eta));
        case Link::Identity: break;
    }
    return eta;
}

double truncated_standard_normal(double alpha, double beta, double u) {
    if (!(alpha <= beta) || !(u > 0 && u < 1)) throw std::runtime_error("truncatedStandardNormal needs alpha <= beta and 0 < u < 1");
    if (alpha == beta) return alpha;
    if (alpha >= 0) return -lower_side(-beta, -alpha, 1 - u);
    if (beta <= 0) return lower_side(alpha, beta, u);
    const double pa = normal_cdf(alpha);
    const double qb = normal_cdf(-beta);
    const double mass = (0.5 - pa) + (0.5 - qb);
    const double lo = pa + u * mass;
    const double x = lo <= 0.5 ? ppnd16(lo) : -ppnd16(qb + (1 - u) * mass);
    return clip(x, alpha, beta);
}

}  // namespace junction::world::behaviour
