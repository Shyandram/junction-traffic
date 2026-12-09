#include "world/behaviour/normal.h"

#include <cmath>
#include <stdexcept>

namespace junction::world::behaviour {
namespace {

// AS241 PPND16: Wichura (1988), Applied Statistics 37(3), 477-484. Every number is a coefficient of the published algorithm, copied as printed.
constexpr double SPLIT1 = 0.425;
constexpr double SPLIT2 = 5;
constexpr double CONST1 = 0.180625;
constexpr double CONST2 = 1.6;
constexpr double A0 = 3.3871328727963666080e0, A1 = 1.3314166789178437745e+2, A2 = 1.9715909503065514427e+3, A3 = 1.3731693765509461125e+4;
constexpr double A4 = 4.5921953931549871457e+4, A5 = 6.7265770927008700853e+4, A6 = 3.3430575583588128105e+4, A7 = 2.5090809287301226727e+3;
constexpr double B1 = 4.2313330701600911252e+1, B2 = 6.8718700749205790830e+2, B3 = 5.3941960214247511077e+3, B4 = 2.1213794301586595867e+4;
constexpr double B5 = 3.9307895800092710610e+4, B6 = 2.8729085735721942674e+4, B7 = 5.2264952788528545610e+3;
constexpr double C0 = 1.42343711074968357734e0, C1 = 4.63033784615654529590e0, C2 = 5.76949722146069140550e0, C3 = 3.64784832476320460504e0;
constexpr double C4 = 1.27045825245236838258e0, C5 = 2.41780725177450611770e-1, C6 = 2.27238449892691845833e-2, C7 = 7.74545014278341407640e-4;
constexpr double D1 = 2.05319162663775882187e0, D2 = 1.67638483018380384940e0, D3 = 6.89767334985100004550e-1, D4 = 1.48103976427480074590e-1;
constexpr double D5 = 1.51986665636164571966e-2, D6 = 5.47593808499534494600e-4, D7 = 1.05075007164441684324e-9;
constexpr double E0 = 6.65790464350110377720e0, E1 = 5.46378491116411436990e0, E2 = 1.78482653991729133580e0, E3 = 2.96560571828504891230e-1;
constexpr double E4 = 2.65321895265761230930e-2, E5 = 1.24266094738807843860e-3, E6 = 2.71155556874348757815e-5, E7 = 2.01033439929228813265e-7;
constexpr double F1 = 5.99832206555887937690e-1, F2 = 1.36929880922735805310e-1, F3 = 1.48753612908506148525e-2, F4 = 7.86869131145613259100e-4;
constexpr double F5 = 1.84631831751005468180e-5, F6 = 1.42151175831644588870e-7, F7 = 2.04426310338993978564e-15;

// Cody (1969), Math. Comp. 23, 631-638; netlib specfun/erf, CALERF with JINT = 1 and the IEEE double constants.
constexpr double THRESH = 0.46875;
constexpr double XSMALL = 1.11e-16;
constexpr double XBIG = 26.543;
constexpr double SQRPI = 5.6418958354775628695e-1;
constexpr double CA[5] = {3.16112374387056560e00, 1.13864154151050156e02, 3.77485237685302021e02, 3.20937758913846947e03, 1.85777706184603153e-1};
constexpr double CB[4] = {2.36012909523441209e01, 2.44024637934444173e02, 1.28261652607737228e03, 2.84423683343917062e03};
constexpr double CC[9] = {5.64188496988670089e-1, 8.88314979438837594e0, 6.61191906371416295e01, 2.98635138197400131e02, 8.81952221241769090e02,
    1.71204761263407058e03, 2.05107837782607147e03, 1.23033935479799725e03, 2.15311535474403846e-8};
constexpr double CD[8] = {1.57449261107098347e01, 1.17693950891312499e02, 5.37181101862009858e02, 1.62138957456669019e03, 3.29079923573345963e03,
    4.36261909014324716e03, 3.43936767414372164e03, 1.23033935480374942e03};
constexpr double CP[6] = {3.05326634961232344e-1, 3.60344899949804439e-1, 1.25781726111229246e-1, 1.60837851487422766e-2, 6.58749161529837803e-4,
    1.63153871373020978e-2};
constexpr double CQ[5] = {2.56852019228982242e00, 1.87295284992346047e00, 5.27905102951428412e-1, 6.05183413124413191e-2, 2.33520497626869185e-3};
// Math.SQRT1_2: 1/sqrt(2) rounded to the nearest double.
constexpr double SQRT1_2 = 0.70710678118654752440084436210485;

}  // namespace

double ppnd16(double p) {
    if (!(p > 0 && p < 1)) throw std::runtime_error("ppnd16 needs 0 < p < 1");
    const double q = p - 0.5;
    if (std::fabs(q) <= SPLIT1) {
        const double r = CONST1 - q * q;
        return q * (((((((A7 * r + A6) * r + A5) * r + A4) * r + A3) * r + A2) * r + A1) * r + A0) /
            (((((((B7 * r + B6) * r + B5) * r + B4) * r + B3) * r + B2) * r + B1) * r + 1);
    }
    double r = q < 0 ? p : 1 - p;
    r = std::sqrt(-std::log(r));
    double z;
    if (r <= SPLIT2) {
        r = r - CONST2;
        z = (((((((C7 * r + C6) * r + C5) * r + C4) * r + C3) * r + C2) * r + C1) * r + C0) /
            (((((((D7 * r + D6) * r + D5) * r + D4) * r + D3) * r + D2) * r + D1) * r + 1);
    } else {
        r = r - SPLIT2;
        z = (((((((E7 * r + E6) * r + E5) * r + E4) * r + E3) * r + E2) * r + E1) * r + E0) /
            (((((((F7 * r + F6) * r + F5) * r + F4) * r + F3) * r + F2) * r + F1) * r + 1);
    }
    return q < 0 ? -z : z;
}

double erfc_cody(double x) {
    if (x != x) throw std::runtime_error("erfc needs a number, got NaN");
    const double y = std::fabs(x);
    if (y <= THRESH) {
        const double ysq = y > XSMALL ? y * y : 0;
        double xnum = CA[4] * ysq;
        double xden = ysq;
        for (int i = 0; i < 3; i++) {
            xnum = (xnum + CA[i]) * ysq;
            xden = (xden + CB[i]) * ysq;
        }
        return 1 - x * (xnum + CA[3]) / (xden + CB[3]);
    }
    double result;
    if (y <= 4) {
        double xnum = CC[8] * y;
        double xden = y;
        for (int i = 0; i < 7; i++) {
            xnum = (xnum + CC[i]) * y;
            xden = (xden + CD[i]) * y;
        }
        result = (xnum + CC[7]) / (xden + CD[7]);
        const double s = std::floor(y * 16) / 16;
        const double del = (y - s) * (y + s);
        result = std::exp(-s * s) * std::exp(-del) * result;
    } else if (y >= XBIG) {
        result = 0;
    } else {
        const double t = 1 / (y * y);
        double xnum = CP[5] * t;
        double xden = t;
        for (int i = 0; i < 4; i++) {
            xnum = (xnum + CP[i]) * t;
            xden = (xden + CQ[i]) * t;
        }
        result = t * (xnum + CP[4]) / (xden + CQ[4]);
        result = (SQRPI - result) / y;
        const double s = std::floor(y * 16) / 16;
        const double del = (y - s) * (y + s);
        result = std::exp(-s * s) * std::exp(-del) * result;
    }
    return x < 0 ? 2 - result : result;
}

double normal_cdf(double x) {
    return 0.5 * erfc_cody(-x * SQRT1_2);
}

}  // namespace junction::world::behaviour
