"""Cuts the ground heights around a place out of the 20 m terrain model of Taiwan's Department of Land Administration.

usage: python3 -I elevation-cut.py COUNTY.zip LAT LON OUT.json

The zip holds 1:5000 sheets of "E N H" lines (TWD97 / TM2 zone 121, heights TWVD2001). Heights are read between the grid points
(bilinear) onto two grids in the place's own east-north frame, the one the Studio draws in: 20 m close by, 100 m out to 8 km.
The model has no points in the sea: there the cut holds SEA_FLOOR_M, a made-up depth that only lets the land dip under the sea.
"""
import base64, json, math, struct, sys, zipfile

A, F = 6378137.0, 1 / 298.257222101
E2 = F * (2 - F)
SEA_FLOOR_M = -8.0
GRIDS = [(20, 1200), (100, 8000)]  # step, half size


def tm2(lat, lon):
    k0, ep = 0.9999, E2 / (1 - E2)
    p, l = math.radians(lat), math.radians(lon - 121)
    n, t, c, a = A / math.sqrt(1 - E2 * math.sin(p) ** 2), math.tan(p) ** 2, ep * math.cos(p) ** 2, l * math.cos(p)
    m = A * ((1 - E2 / 4 - 3 * E2 ** 2 / 64 - 5 * E2 ** 3 / 256) * p - (3 * E2 / 8 + 3 * E2 ** 2 / 32 + 45 * E2 ** 3 / 1024) * math.sin(2 * p)
             + (15 * E2 ** 2 / 256 + 45 * E2 ** 3 / 1024) * math.sin(4 * p) - 35 * E2 ** 3 / 3072 * math.sin(6 * p))
    east = 250000 + k0 * n * (a + (1 - t + c) * a ** 3 / 6 + (5 - 18 * t + t * t + 72 * c - 58 * ep) * a ** 5 / 120)
    north = k0 * (m + n * math.tan(p) * (a * a / 2 + (5 - t + 9 * c + 4 * c * c) * a ** 4 / 24
                                         + (61 - 58 * t + t * t + 600 * c - 330 * ep) * a ** 6 / 720))
    return east, north


def geographic(origin, x, y):
    """Latitude and longitude of a point x east and y north of the origin, on the ellipsoid (inverse of the Studio's projector)."""
    lat, lon = origin
    for _ in range(4):
        px, py = enu(origin, lat, lon)
        s = math.sin(math.radians(lat))
        lat += math.degrees((y - py) * (1 - E2 * s * s) ** 1.5 / (A * (1 - E2)))
        lon += math.degrees((x - px) * math.sqrt(1 - E2 * s * s) / (A * math.cos(math.radians(lat))))
    return lat, lon


def enu(origin, lat, lon):
    def ecef(la, lo):
        la, lo = math.radians(la), math.radians(lo)
        n = A / math.sqrt(1 - E2 * math.sin(la) ** 2)
        return n * math.cos(la) * math.cos(lo), n * math.cos(la) * math.sin(lo), n * (1 - E2) * math.sin(la)
    (ox, oy, oz), (qx, qy, qz) = ecef(*origin), ecef(lat, lon)
    la, lo, x, y, z = math.radians(origin[0]), math.radians(origin[1]), qx - ox, qy - oy, qz - oz
    return -math.sin(lo) * x + math.cos(lo) * y, -math.sin(la) * math.cos(lo) * x - math.sin(la) * math.sin(lo) * y + math.cos(la) * z


def main(archive, lat, lon, out):
    origin = float(lat), float(lon)
    east0, north0 = tm2(*origin)
    reach, heights, sheets = GRIDS[-1][1] + 200, {}, []
    with zipfile.ZipFile(archive) as sheets_zip:
        for name in sorted(sheets_zip.namelist()):
            if not name.endswith(".hdr"):
                continue
            header = sheets_zip.read(name).decode("big5", "replace").splitlines()
            columns, rows, e, n = (int(header[k]) for k in (8, 9, 10, 11))
            if e > east0 + reach or n > north0 + reach or e + columns * 20 < east0 - reach or n + rows * 20 < north0 - reach:
                continue
            sheets.append({"sheet": header[1], "surveyed": header[19] if len(header) > 19 else None})
            for line in sheets_zip.read(name[:-3] + "grd").decode("ascii").splitlines():
                if line.strip():
                    a, b, h = line.split()
                    heights[int(a) // 20, int(b) // 20] = float(h)

    def height(x, y):
        east, north = tm2(*geographic(origin, x, y))
        i, j = math.floor(east / 20), math.floor(north / 20)
        u, v = east / 20 - i, north / 20 - j
        at = lambda a, b: heights.get((i + a, j + b), SEA_FLOOR_M)
        return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v

    grids = []
    for step, half in GRIDS:
        count = 2 * half // step + 1
        unit = 0.1
        values = [round(height(-half + i * step, -half + j * step) / unit) for j in range(count) for i in range(count)]
        assert max(values) < 32768
        grids.append({"step_m": step, "x0_m": -half, "y0_m": -half, "columns": count, "rows": count, "unit_m": unit,
                      "heights_int16_base64": base64.b64encode(struct.pack(f"<{len(values)}h", *values)).decode()})
    with open(out, "w") as f:
        json.dump({"schema_version": "place-elevation-v1", "origin": {"lat": origin[0], "lon": origin[1]}, "vertical_datum": "TWVD2001",
                   "sea_floor_m": SEA_FLOOR_M, "order": "rows from south to north, each from west to east", "grids": grids}, f, indent=1)
        f.write("\n")
    dates = sorted({s["surveyed"] for s in sheets if s["surveyed"]})
    print(len(sheets), "sheets, surveyed", dates[0], "to", dates[-1], "; centre", round(height(0, 0), 2))


if __name__ == "__main__":
    main(*sys.argv[1:])
