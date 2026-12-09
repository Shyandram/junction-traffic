#pragma once

namespace junction::world::behaviour {

// Port of library/behaviour/normal.js (v0.9 T10). The same published algorithms with the same printed coefficients and the same order of operations.
// Only + - * /, sqrt, log, exp, fabs and floor are used. sqrt and the arithmetic are exact IEEE operations, so the central ppnd16 branch and the
// erfc branch for |x| <= 0.46875 are bit-identical to the JS reference. log and exp come from the C library (the JS reference uses V8's), which may
// differ by an ulp: every other output agrees within 1e-12 relative (K-527, GPD 6.3 W99 precedent) and the tests report which values are bit-exact.

// AS241 PPND16 (Wichura 1988): the standard normal quantile for 0 < p < 1; throws std::runtime_error outside.
double ppnd16(double p);
// Cody (1969) CALERF, JINT = 1.
double erfc_cody(double x);
double normal_cdf(double x);

}  // namespace junction::world::behaviour
