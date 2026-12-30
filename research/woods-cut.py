# The woods of a place whose land is drawn (studio/js/scenery/terrain.js), from a window of the Meta/WRI canopy height map and
# the crown tops found in it: the tops near the roads one by one, growth where the map shows some but no top was found, and for the
# rest how much of each 10 m cell is under trees.
# Run: python3 -I woods-cut.py WINDOW_DIR SCENE.json LAT LON OUT.json
# WINDOW_DIR: chm.u8, chm.json and trees.json as described in the place's trees.record.json; SCENE.json: a scene with map.lanes.
import base64, json, math, sys

folder, scene, lat0, lon0, out = sys.argv[1], json.load(open(sys.argv[2])), float(sys.argv[3]), float(sys.argv[4]), sys.argv[5]
R = 6378137.0
ALL_M, NONE_M = 90, 170        # every top is kept this near a road, none this far, thinned out evenly between (assumed)
STEP_M, HALF_M, CANOPY_M = 10, 480, 3
FILL_M, FILL_WITHIN_M = 2.4, 130   # one plant to a square of this side, up to this far from a road above ground (assumed)

e2 = 0.00669437999014
w = 1 - e2 * math.sin(math.radians(lat0)) ** 2
NORTH = math.radians(R * (1 - e2) / w ** 1.5)                                   # metres to a degree here
EAST = math.radians(R / math.sqrt(w) * math.cos(math.radians(lat0)))
points = [p for lane in scene["map"]["lanes"] for p in lane["centerline_m"]]
outside = [p for lane in scene["map"]["lanes"] if lane.get("road_class") != "tunnel" for p in lane["centerline_m"]]

found = json.load(open(f"{folder}/trees.json"))
kept = []
for i, tree in enumerate(found["trees"]):
    x, y = (tree[1] - lon0) * EAST, (tree[0] - lat0) * NORTH
    d = min(math.hypot(x - p[0], y - p[1]) for p in points)
    if i * 0.6180339887 % 1 < (NONE_M - d) / (NONE_M - ALL_M): kept.append(tree)

window = json.load(open(f"{folder}/chm.json"))
heights = open(f"{folder}/chm.u8", "rb").read()
n = 2 * HALF_M // STEP_M

def canopy(x, y):
    px = int((R * math.radians(lon0 + x / EAST) - window["x0"]) / window["pixel"])
    py = int((window["y0"] - R * math.log(math.tan(math.pi / 4 + math.radians(lat0 + y / NORTH) / 2))) / window["pixel"])
    assert 0 <= px < window["width"] and 0 <= py < window["height"], "the window is too small"
    return heights[py * window["width"] + px]

# Growth of 1 m or more that no top's crown reaches: as tall as the map has it there, 1.2 m wide for a bush, up to 2.4 m for a tree.
tops = {}
for tree in found["trees"]:
    x, y = (tree[1] - lon0) * EAST, (tree[0] - lat0) * NORTH
    tops.setdefault((x // 8, y // 8), []).append((x, y, tree[3]))
fill = []
for p in range(int(-HALF_M / FILL_M), int(HALF_M / FILL_M)):
    for q in range(int(-HALF_M / FILL_M), int(HALF_M / FILL_M)):
        x, y = (p + (p * 0.7549 + q * 0.5698) % 1) * FILL_M, (q + (p * 0.3247 + q * 0.8191) % 1) * FILL_M
        d = min(math.hypot(x - a[0], y - a[1]) for a in outside)
        if (p * 0.6180 + q * 0.4142) % 1 >= (FILL_WITHIN_M - d) / 50: continue
        near = [t for i in (-1, 0, 1) for j in (-1, 0, 1) for t in tops.get((x // 8 + i, y // 8 + j), [])]
        if canopy(x, y) < 1 or any(math.hypot(x - a, y - b) < r + 0.5 for a, b, r in near): continue
        fill.append([round(lat0 + y / NORTH, 6), round(lon0 + x / EAST, 6), max(canopy(x, y), 1.5), round(min(2.4, max(1.2, canopy(x, y) * 0.45)), 1)])
cells = bytearray()
for row in range(n):
    for column in range(n):
        hit = 0
        for j in range(8):
            for i in range(8):
                hit += canopy(-HALF_M + (column + (i + 0.5) / 8) * STEP_M, -HALF_M + (row + (j + 0.5) / 8) * STEP_M) >= CANOPY_M
        cells.append(round(hit / 64 * 255))

result = {key: found[key] for key in ("schema", "license", "credit", "derived", "imagery_date")}
result["trees"] = kept
result["fill"] = fill
result["cover"] = {"step_m": STEP_M, "x0_m": -HALF_M, "y0_m": -HALF_M, "columns": n, "rows": n, "order": "south to north, west to east",
                   "share_uint8_base64": base64.b64encode(bytes(cells)).decode()}
with open(out, "w") as f: f.write(json.dumps(result, ensure_ascii=False, separators=(",", ":")) + "\n")
print(len(found["trees"]), "tops,", len(kept), "kept,", len(fill), "filled in; mean cover", round(sum(cells) / len(cells) / 255, 3))
