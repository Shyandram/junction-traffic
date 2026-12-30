"""Fit the front crush law to the FOIL rigid-pole tests, following docs/front-crush-fit-protocol.md.

    python3 research/g8-foil-fit.py
"""
from pathlib import Path

import numpy as np
from scipy.optimize import least_squares

DATA = Path(__file__).parent / "data" / "foil-geo-metro"
MASS = {"98F010": 830, "98F011": 832, "98F012": 837, "98F014": 827, "98F015": 834}
RESIDUAL_M = {"98F010": 0.464, "98F011": 0.567, "98F012": 0.515, "98F014": 0.516, "98F015": 0.524}
FIT, HELD = ["98F011", "98F012", "98F014"], ["98F010", "98F015"]


def load(test):
    """Loading branch from the first sample above 5 kN, in metres and newtons."""
    x, force = np.loadtxt(DATA / f"{test}.csv", delimiter=",", skiprows=1).T
    start = int(np.argmax(force > 5))
    x, force = x[start:] - x[start], force[start:] * 1000
    grid = np.arange(0, x[-1], 0.002)
    return grid, np.interp(grid, x, force)


CURVES = {test: load(test) for test in MASS}


def unloading_stiffness():
    values = []
    for test in FIT:
        x, force = np.loadtxt(DATA / f"{test}.csv", delimiter=",", skiprows=1).T
        values.append(force.max() * 1000 / (x[-1] - RESIDUAL_M[test]))
    return float(np.median(values))


def law(x, parameters, k):
    """Elastic to the yield force, then one hardening slope, or two split at a knee."""
    yield_force, first, *rest = parameters
    start = yield_force / k
    force = np.where(x < start, k * x, yield_force + first * (x - start))
    if rest:
        knee, second = rest
        force = np.where(x < knee, force, yield_force + first * (knee - start) + second * (x - knee))
    return force


def fit(tests, two_slopes, k):
    def residual(parameters):
        return np.concatenate([law(CURVES[t][0], parameters, k) - CURVES[t][1] for t in tests]) / 1000

    if not two_slopes:
        return least_squares(residual, [20000, 200000], bounds=([100, 0], [200000, 3e6])).x
    fits = [least_squares(residual, [20000, 100000, knee, 700000], bounds=([100, 0, 0.05, 0], [200000, 3e6, 0.55, 5e6]))
            for knee in (0.2, 0.3, 0.4)]
    return min(fits, key=lambda result: result.cost).x


def check(test, parameters, k):
    """Run the mass into a rigid pole at the recovered speed and compare with the measured curve."""
    x, force = CURVES[test]
    energy = np.concatenate([[0], np.cumsum((force[1:] + force[:-1]) / 2 * np.diff(x))])
    long = np.arange(0, 1.5, 0.0005)
    model = law(long, parameters, k)
    absorbed = np.concatenate([[0], np.cumsum((model[1:] + model[:-1]) / 2 * np.diff(long))])
    stop = float(np.interp(energy[-1], absorbed, long))
    travel = stop / x[-1] - 1
    peak = float(np.interp(stop, long, model)) / force.max() - 1
    shape = float(np.sqrt(np.mean((np.interp(x, long, absorbed) - energy) ** 2)) / energy[-1])
    passed = abs(travel) <= 0.10 and abs(peak) <= 0.20 and shape <= 0.10
    speed = np.sqrt(2 * energy[-1] / MASS[test]) * 3.6
    return (f"  {test} v={speed:.1f} km/h  max travel {stop:.3f}/{x[-1]:.3f} m ({travel:+.0%})  "
            f"peak {peak:+.0%}  energy RMSE {shape:.0%}  {'pass' if passed else 'FAIL'}")


def describe(parameters):
    names = ["yield_N", "slope1_N/m", "knee_m", "slope2_N/m"]
    return ", ".join(f"{name}={value:.3g}" for name, value in zip(names, parameters))


def main():
    k = unloading_stiffness()
    print(f"unloading stiffness {k / 1e6:.2f} MN/m")
    for label, two_slopes in (("A bilinear", False), ("B two slopes", True)):
        parameters = fit(FIT, two_slopes, k)
        print(f"{label}: {describe(parameters)}")
        for name, tests in (("fit", FIT), ("held out", HELD)):
            print(f" {name}")
            for test in tests:
                print(check(test, parameters, k))
        print(" leave one out")
        for test in FIT:
            others = [other for other in FIT if other != test]
            print(check(test, fit(others, two_slopes, k), k))


if __name__ == "__main__":
    main()
