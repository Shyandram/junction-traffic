"""Trace the loading branch of the FOIL rigid-pole force/displacement plots (FHWA-RD-01-047, appendix C).

Render the five pages first, then point this script at them:
    pdftoppm -r 150 -f <page> -l <page> -gray -png 01047.pdf F     # pages 165, 209, 253, 297, 339
    python3 research/g8-foil-digitise.py <directory with F-<page>.png> research/data/foil-geo-metro
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

# page, frame top and bottom (kN), test mass (kg), largest pole force in table 7 (kN)
TESTS = {
    "98F010": (165, 10, -180, 830, 170),
    "98F011": (209, 20, -280, 832, 268),
    "98F012": (253, 20, -260, 837, 245),
    "98F014": (297, 20, -220, 827, 194),
    "98F015": (339, 10, -160, 834, 152),
}


def lines(dark, axis, share):
    """Centres of the straight frame or grid lines that cross at least `share` of the plot."""
    # Widen each stroke first so a slightly skewed scan still lines up.
    widened = ndimage.maximum_filter1d(dark.view(np.uint8), 7, axis=1 - axis)
    hits = np.flatnonzero(widened.sum(axis=axis) > share * dark.shape[axis])
    groups = np.split(hits, np.flatnonzero(np.diff(hits) > 3) + 1)
    return [float(group.mean()) for group in groups if group.size]


def trace(path, top_kn, bottom_kn):
    dark = np.array(Image.open(path).convert("L")) < 160
    height, width = dark.shape
    window = dark[int(0.18 * height):int(0.76 * height), int(0.22 * width):int(0.82 * width)]
    origin_y, origin_x = int(0.18 * height), int(0.22 * width)
    columns = [origin_x + x for x in lines(window, 0, 0.6)]
    rows = [origin_y + y for y in lines(window, 1, 0.6)]
    top, zero, bottom = rows[0], rows[1], rows[-1]
    left, *grid, right = columns
    pixels_per_tenth = float(np.mean(np.diff(grid)))
    kn_per_pixel = (top_kn - bottom_kn) / (bottom - top)
    assert abs(top_kn - (zero - top) * kn_per_pixel) < 0.02 * (top_kn - bottom_kn), "zero line does not match the axis"

    curve = dark.copy()
    curve[:int(top) + 4] = curve[int(bottom) - 3:] = False
    curve[:, :int(left) + 12] = curve[:, int(right) - 9:] = False  # also drops the tick marks
    # The page is slightly skewed, so follow the zero line column by column before erasing it.
    zero_at = np.full(width, zero)
    for x in range(width):
        near = np.flatnonzero(dark[int(zero) - 4:int(zero) + 5, x])
        if near.size and near.size <= 4:
            zero_at[x] = int(zero) - 4 + near.mean()
    for x in range(width):
        curve[int(zero_at[x]) - 2:int(zero_at[x]) + 3, x] = False
    for line in grid:
        curve[:, int(line) - 2:int(line) + 3] = False
    labels, count = ndimage.label(curve, structure=np.ones((3, 3)))
    sizes = ndimage.sum(curve, labels, range(1, count + 1))
    curve = np.isin(labels, 1 + np.flatnonzero(sizes >= 12))

    last = int(np.flatnonzero(curve.any(axis=0)).max())
    xs, forces = [], []
    for x in range(int(grid[0]), last + 1):
        if any(abs(x - line) <= 3 for line in grid[1:]):
            continue
        hits = np.flatnonzero(curve[:, x])
        lowest = hits[np.flatnonzero(np.diff(hits) > 2)[-1] + 1:] if hits.size and np.any(np.diff(hits) > 2) else hits
        force = max(0.0, (lowest.mean() - zero_at[x]) * kn_per_pixel) if lowest.size else 0.0
        xs.append((x - grid[0]) / pixels_per_tenth * 0.1)
        forces.append(force)
    loaded = int(np.flatnonzero(np.array(forces) > 0).max()) + 1  # drop trailing frame specks
    return np.array(xs[:loaded]), np.array(forces[:loaded])


def main(pages, output):
    output.mkdir(parents=True, exist_ok=True)
    print("test   speed_kmh peak_kn table7_kn  max_disp_m onset_m  ok")
    for test, (page, top, bottom, mass, peak) in TESTS.items():
        x, force = trace(pages / f"F-{page}.png", top, bottom)
        energy = np.trapezoid(force * 1000, x)
        speed = np.sqrt(2 * energy / mass) * 3.6
        onset = x[np.argmax(force > 5)]
        ok = abs(speed - 35) <= 0.05 * 35 and abs(force.max() - peak) <= 0.05 * peak
        print(f"{test} {speed:8.2f} {force.max():8.1f} {peak:8d} {x[-1]:11.3f} {onset:7.3f}  {ok}")
        np.savetxt(output / f"{test}.csv", np.column_stack([x, force]), fmt="%.4f,%.2f",
                   header="displacement_m,force_kn", comments="")


if __name__ == "__main__":
    main(Path(sys.argv[1]), Path(sys.argv[2]))
