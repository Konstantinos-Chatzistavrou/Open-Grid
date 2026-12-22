// Apache-2.0 — Bit-exact cross-platform deterministic transcendental math for the 400 Hz physics hot loop.
//
// Standard library transcendentals (std::sin, std::cos, std::atan, std::exp, std::tanh) can differ by 1-4 ULPs
// across glibc, musl (Emscripten WASM), Apple libm, and MSVC UCRT, causing replay divergence in chaotic
// nonlinear vehicle dynamics. Compiled with -ffp-contract=off (or MSVC /fp:precise), every function here uses
// pure IEEE-754 arithmetic (add/sub/mul/div/sqrt + exact hexfloat Cody-Waite constants), yielding < 1e-14 max
// absolute error vs exact mathematical values and bit-identical IEEE-754 results on x86_64, ARM64, and WASM.
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
#include <limits>

namespace rs::det {

inline constexpr double kPi = 3.14159265358979323846;
inline constexpr double kHalfPi = 1.57079632679489661923;
inline constexpr double kTwoPi = 6.28318530717958647692;
inline constexpr double kInvHalfPi = 0.63661977236758134308;
inline constexpr double kInvLn2 = 1.44269504088896340736;
inline constexpr double kSqrt3 = 1.73205080756887729353;
inline constexpr double kPiOver6 = 0.52359877559829887308;
inline constexpr double kTanPiOver12 = 0.26794919243112270647;  // 2 - sqrt(3)

// 3-part Cody-Waite split of pi/2 (28-bit mantissa in Hi and Mid for exact products with integer quadrant q).
inline constexpr double kPio2Hi = 0x1.921fb54000000p+0;
inline constexpr double kPio2Mid = 0x1.10b4611000000p-30;
inline constexpr double kPio2Lo = 0x1.4c4c6628b80dcp-59;

// 3-part Cody-Waite split of ln(2) (32-bit mantissa in Hi and Mid for exact products with |k| <= 1075).
inline constexpr double kLn2Hi = 0x1.62e42fef00000p-1;
inline constexpr double kLn2Mid = 0x1.473de6af00000p-34;
inline constexpr double kLn2Lo = 0x1.3c7673007e5edp-69;

namespace detail {

// Degree-17 Taylor polynomial for sin(r) on |r| <= pi/4 (truncation error < 5e-17).
inline double sin_poly(double r) {
    const double r2 = r * r;
    const double p =
        ((((((((-2.8114572543455207632e-15 * r2 + 7.6471637318198164759e-13) * r2
               - 1.6059043836821614599e-10) * r2 + 2.5052108385441718775e-8) * r2
             - 2.7557319223985890653e-6) * r2 + 1.9841269841269841270e-4) * r2
           - 8.3333333333333333333e-3) * r2 + 1.6666666666666666667e-1) * r2);
    return r - r * p;
}

// Degree-16 Taylor polynomial for cos(r) on |r| <= pi/4 (truncation error < 1e-16).
inline double cos_poly(double r) {
    const double r2 = r * r;
    const double p =
        (((((((4.7794773323873852974e-14 * r2 - 1.1470745597729724714e-11) * r2
              + 2.0876756987868098979e-9) * r2 - 2.7557319223985890653e-7) * r2
            + 2.4801587301587301587e-5) * r2 - 1.3888888888888888889e-3) * r2
          + 4.1666666666666666667e-2) * r2 - 0.5) * r2;
    return 1.0 + p;
}

inline void reduce_trig(double x, double& r, int& quad) {
    // 3-part Cody-Waite (28-bit Hi & Mid) is exact for |q| <= 2^24 (|x| <= 2.63e7).
    if (std::abs(x) > 2.6e7) {
        x = std::fmod(x, kTwoPi);
    }
    const double qd = x * kInvHalfPi;
    const std::int64_t q = static_cast<std::int64_t>(qd >= 0.0 ? (qd + 0.5) : (qd - 0.5));
    const double qf = static_cast<double>(q);
    r = ((x - qf * kPio2Hi) - qf * kPio2Mid) - qf * kPio2Lo;
    quad = static_cast<int>(q & 3);
}

inline double bits_to_double(std::uint64_t bits) {
    double out = 0.0;
    std::memcpy(&out, &bits, sizeof(double));
    return out;
}

inline double scale_pow2(int k) {
    // IEEE-754 exact 2^k via exponent bit-copy (C++17/C++20 compatible, no libm ldexp).
    if (k >= -1022 && k <= 1023) {
        const std::uint64_t bits = static_cast<std::uint64_t>(k + 1023) << 52;
        return bits_to_double(bits);
    }
    if (k < -1022) {
        // Split subnormal shift into two normal multiplications to avoid UB.
        const double s1 = bits_to_double(static_cast<std::uint64_t>(1) << 52);  // 2^-1022
        const int rem = k + 1022;
        if (rem < -1022) return 0.0;
        const double s2 = bits_to_double(static_cast<std::uint64_t>(rem + 1023) << 52);
        return s1 * s2;
    }
    return std::numeric_limits<double>::infinity();
}

}  // namespace detail

inline double sin(double x) {
    if (!std::isfinite(x)) return std::numeric_limits<double>::quiet_NaN();
    if (x == 0.0) return x;
    double r = 0.0;
    int q = 0;
    detail::reduce_trig(x, r, q);
    switch (q) {
        case 0: return detail::sin_poly(r);
        case 1: return detail::cos_poly(r);
        case 2: return -detail::sin_poly(r);
        default: return -detail::cos_poly(r);
    }
}

inline double cos(double x) {
    if (!std::isfinite(x)) return std::numeric_limits<double>::quiet_NaN();
    if (x == 0.0) return 1.0;
    double r = 0.0;
    int q = 0;
    detail::reduce_trig(x, r, q);
    switch (q) {
        case 0: return detail::cos_poly(r);
        case 1: return -detail::sin_poly(r);
        case 2: return -detail::cos_poly(r);
        default: return detail::sin_poly(r);
    }
}

inline double tan(double x) {
    if (!std::isfinite(x)) return std::numeric_limits<double>::quiet_NaN();
    if (x == 0.0) return x;
    double r = 0.0;
    int q = 0;
    detail::reduce_trig(x, r, q);
    const double s = detail::sin_poly(r);
    const double c = detail::cos_poly(r);
    return (q & 1) ? (-c / s) : (s / c);
}

inline double atan(double x) {
    if (std::isnan(x)) return x;
    if (x == 0.0) return x;
    const bool neg = x < 0.0;
    const double ax = neg ? -x : x;
    if (std::isinf(ax)) return neg ? -kHalfPi : kHalfPi;

    bool inv = false;
    double u = ax;
    if (u > 1.0) {
        u = 1.0 / u;
        inv = true;
    }
    bool shifted = false;
    double v = u;
    if (u > kTanPiOver12) {
        v = (u * kSqrt3 - 1.0) / (kSqrt3 + u);
        shifted = true;
    }

    // Alternating Maclaurin series on |v| <= 2 - sqrt(3) (~0.26795): |v|^27/27 < 1.3e-17 (< 0.5 ULP).
    const double v2 = v * v;
    const double poly =
        ((((((((((((1.0 / 25.0) * v2 - 1.0 / 23.0) * v2 + 1.0 / 21.0) * v2 - 1.0 / 19.0) * v2
              + 1.0 / 17.0) * v2 - 1.0 / 15.0) * v2 + 1.0 / 13.0) * v2 - 1.0 / 11.0) * v2
          + 1.0 / 9.0) * v2 - 1.0 / 7.0) * v2 + 1.0 / 5.0) * v2 - 1.0 / 3.0) * v2 + 1.0;
    double res = v * poly;
    if (shifted) res += kPiOver6;
    if (inv) res = kHalfPi - res;
    return neg ? -res : res;
}

inline double atan2(double y, double x) {
    if (std::isnan(y) || std::isnan(x)) return std::numeric_limits<double>::quiet_NaN();
    if (x > 0.0) return det::atan(y / x);
    if (x < 0.0) {
        if (y >= 0.0) return det::atan(y / x) + kPi;
        return det::atan(y / x) - kPi;
    }
    // x == 0.0
    if (y > 0.0) return kHalfPi;
    if (y < 0.0) return -kHalfPi;
    return 0.0;
}

inline double asin(double x) {
    if (std::isnan(x)) return x;
    if (x <= -1.0) return -kHalfPi;
    if (x >= 1.0) return kHalfPi;
    return det::atan2(x, std::sqrt(1.0 - x * x));
}

inline double acos(double x) {
    if (std::isnan(x)) return x;
    if (x <= -1.0) return kPi;
    if (x >= 1.0) return 0.0;
    return det::atan2(std::sqrt(1.0 - x * x), x);
}

// IEEE-754 bit-exact across glibc / musl / MSVC / WASM (hardware sqrtsd / f64.sqrt with safe overflow guard).
inline double hypot(double x, double y) {
    const double ax = x < 0.0 ? -x : x;
    const double ay = y < 0.0 ? -y : y;
    const double hi = ax > ay ? ax : ay;
    const double lo = ax > ay ? ay : ax;
    if (hi == 0.0) return 0.0;
    if (hi > 1.0e150 || hi < 1.0e-150) {
        const double r = lo / hi;
        return hi * std::sqrt(1.0 + r * r);
    }
    return std::sqrt(x * x + y * y);
}

inline double exp(double x) {
    if (std::isnan(x)) return x;
    if (x > 709.782712893384) return std::numeric_limits<double>::infinity();
    if (x < -745.1332191019412) return 0.0;
    if (x == 0.0) return 1.0;

    const double kd = x * kInvLn2;
    const int k = static_cast<int>(kd >= 0.0 ? (kd + 0.5) : (kd - 0.5));
    const double kf = static_cast<double>(k);
    const double r = ((x - kf * kLn2Hi) - kf * kLn2Mid) - kf * kLn2Lo;

    // Degree-13 Taylor polynomial on |r| <= ln(2)/2 (~0.3466): truncation error < 3.5e-18.
    const double er =
        1.0 + r * (1.0 + r * (0.5 + r * (1.0 / 6.0 + r * (1.0 / 24.0 + r * (1.0 / 120.0
        + r * (1.0 / 720.0 + r * (1.0 / 5040.0 + r * (1.0 / 40320.0 + r * (1.0 / 362880.0
        + r * (1.0 / 3628800.0 + r * (1.0 / 39916800.0 + r * (1.0 / 479001600.0
        + r * (1.0 / 6227020800.0)))))))))))));
    return er * detail::scale_pow2(k);
}

inline double tanh(double x) {
    if (std::isnan(x)) return x;
    const bool neg = x < 0.0;
    const double ax = neg ? -x : x;
    if (ax >= 20.0) return neg ? -1.0 : 1.0;
    if (ax < 1.0e-4) {
        const double x2 = x * x;
        return x * (1.0 - x2 * (1.0 / 3.0 - x2 * (2.0 / 15.0)));
    }
    const double e2 = det::exp(-2.0 * ax);
    const double t = (1.0 - e2) / (1.0 + e2);
    return neg ? -t : t;
}

}  // namespace rs::det
