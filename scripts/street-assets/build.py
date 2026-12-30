#!/usr/bin/env python3
"""Bakes Poly Haven (CC0) models into studio/assets/street for render/street-furniture.js. Run with python3 -I:
build.py <downloads: <asset>/<asset>.gltf> <out> <simplify binary (simplify.cpp + meshoptimizer)>
A model is one .bin of float32 vertices (position, normal, uv) in metres, x forward, y left, z up, and ranges of them by texture.
The tree's leaves are 1.9 million triangles. Near: they are grouped into cells and each cell's own leaves are drawn onto three
crossed cards. Far: the whole tree drawn from two sides and from above, on three cards. Both come from the model's leaves."""
import array, hashlib, json, math, os, random, struct, subprocess, sys
from PIL import Image, ImageDraw

SOURCE, OUT, SIMPLIFY = sys.argv[1:4]
CELL_M, TILE, COLS, VIEW = 0.34, 64, 32, 256
SIZES = {"SCALAR": 1, "VEC2": 2, "VEC3": 3}
TYPES = {5126: "f", 5125: "I", 5123: "H"}


def load(name):
    folder = os.path.join(SOURCE, name)
    doc = json.load(open(os.path.join(folder, name + ".gltf")))
    blob = open(os.path.join(folder, os.path.basename(doc["buffers"][0]["uri"])), "rb").read()

    def read(i):
        a = doc["accessors"][i]
        view = doc["bufferViews"][a["bufferView"]]
        out = array.array(TYPES[a["componentType"]])
        width = SIZES[a["type"]] * out.itemsize
        assert view.get("byteStride", width) == width
        start = view.get("byteOffset", 0) + a.get("byteOffset", 0)
        out.frombytes(blob[start:start + a["count"] * width])
        return out

    def image(material):
        base = doc["materials"][material]["pbrMetallicRoughness"]["baseColorTexture"]
        path = os.path.normpath(os.path.join(folder, doc["images"][doc["textures"][base["index"]]["source"]]["uri"]))
        assert path.startswith(os.path.normpath(folder) + os.sep)
        return Image.open(path).convert("RGB"), base

    return doc, read, image


def turned(q, v):
    x, y, z, w = q
    tx, ty, tz = 2 * (y * v[2] - z * v[1]), 2 * (z * v[0] - x * v[2]), 2 * (x * v[1] - y * v[0])
    return (v[0] + w * tx + y * tz - z * ty, v[1] + w * ty + z * tx - x * tz, v[2] + w * tz + x * ty - y * tx)


def primitive(doc, read, prim, node=None, shift=(0, 0, 0), uv_set=0, transform=None):
    """Positions, normals, uvs and indices of one primitive in the drawing frame (glTF x,y,z -> y,z,x: front +z becomes +x)."""
    node = node or {}
    q, move = node.get("rotation", (0, 0, 0, 1)), node.get("translation", (0, 0, 0))
    raw, rawn = read(prim["attributes"]["POSITION"]), read(prim["attributes"]["NORMAL"])
    uvs = read(prim["attributes"][f"TEXCOORD_{uv_set}"])
    pos, nrm = [], []
    for i in range(len(raw) // 3):
        p = turned(q, raw[3 * i:3 * i + 3])
        p = [p[k] + move[k] + shift[k] for k in range(3)]
        n = turned(q, rawn[3 * i:3 * i + 3])
        pos.append((p[2], p[0], p[1]))
        nrm.append((n[2], n[0], n[1]))
    uv = [(uvs[2 * i], uvs[2 * i + 1]) for i in range(len(pos))]
    if transform:
        (ox, oy), (sx, sy) = transform.get("offset", (0, 0)), transform.get("scale", (1, 1))
        uv = [(u * sx + ox, v * sy + oy) for u, v in uv]
    return pos, nrm, uv, list(read(prim["indices"]))


def simplified(mesh, triangles):
    pos, nrm, uv, idx = mesh
    if len(idx) <= triangles * 3:
        return mesh
    data = struct.pack("<III", len(pos), len(idx), triangles * 3) + array.array("f", [c for p in pos for c in p]).tobytes() + array.array("I", idx).tobytes()
    out = subprocess.run([SIMPLIFY], input=data, capture_output=True, check=True).stdout
    kept = array.array("I")
    kept.frombytes(out[4:4 + 4 * struct.unpack_from("<I", out)[0]])
    return pos, nrm, uv, list(kept)


def vertices(mesh):
    pos, nrm, uv, idx = mesh
    return [(*pos[i], *nrm[i], *uv[i]) for i in idx]


class Model:
    def __init__(self):
        self.data, self.levels = array.array("f"), {}

    def add(self, level, texture, rows, cutout=False):
        first = len(self.data) // 8
        for row in rows:
            self.data.extend(row)
        self.levels.setdefault(level, []).append({"first": first, "count": len(rows), "texture": texture, "cutout": cutout})

    def write(self, key, **extra):
        with open(os.path.join(OUT, key + ".bin"), "wb") as f:
            f.write(self.data.tobytes())
        pos = [self.data[i:i + 3] for i in range(0, len(self.data), 8)]
        return {"file": key + ".bin", **self.levels, "height_m": round(max(p[2] for p in pos), 3),
                "radius_m": round(max(math.hypot(p[0], p[1]) for p in pos), 3), **extra}


def save(image, name, size=512):
    image.resize((size, size), Image.LANCZOS).save(os.path.join(OUT, name), quality=88)
    return name


def mean_colour(image, uvs):
    px, (w, h) = image.load(), image.size
    total = [0, 0, 0]
    for u, v in uvs:
        c = px[int(u % 1 * (w - 1)), int(v % 1 * (h - 1))]
        total = [a + b for a, b in zip(total, c)]
    return tuple(int(a / max(1, len(uvs))) for a in total)


def draw_view(triangles, centre, right, up, half_w, half_h, size, background):
    """Flat-coloured triangles seen along right x up, far ones first. triangles: (corners, colour)."""
    w, h = size
    image = Image.new("RGBA", (w * 2, h * 2), background + (0,))
    pen = ImageDraw.Draw(image)
    toward = (right[1] * up[2] - right[2] * up[1], right[2] * up[0] - right[0] * up[2], right[0] * up[1] - right[1] * up[0])
    dot = lambda a, b: a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
    for corners, colour in sorted(triangles, key=lambda t: dot(t[0][0], toward)):
        points = []
        for c in corners:
            d = (c[0] - centre[0], c[1] - centre[1], c[2] - centre[2])
            points.append(((dot(d, right) / half_w + 1) * w, (1 - dot(d, up) / half_h) * h))
        pen.polygon(points, fill=colour + (255,))
    return image.resize((w, h), Image.BILINEAR)


def card(centre, right, up, half_w, half_h, box, atlas_size, normal_from, flat_normal=None):
    """Two triangles showing the atlas box (x, y, w, h); normals point away from the crown's middle, so it shades as a volume."""
    x, y, w, h = box
    W, H = atlas_size
    out = []
    for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, -1), (1, 1), (-1, 1)):
        p = tuple(centre[k] + right[k] * sx * half_w + up[k] * sy * half_h for k in range(3))
        n = flat_normal or (p[0] - normal_from[0], p[1] - normal_from[1], (p[2] - normal_from[2]) * 0.6 + 0.8)
        length = math.hypot(*n) or 1
        out.append((*p, *(c / length for c in n), (x + (sx + 1) / 2 * w) / W, (y + (1 - sy) / 2 * h) / H))
    return out


def tree():
    doc, read, image = load("tree_small_02")
    prims = doc["meshes"][0]["primitives"]
    names = [doc["materials"][p["material"]]["name"] for p in prims]
    part = {name.rsplit("_", 1)[-1]: p for name, p in zip(names, prims)}
    leaf_image, _ = image(part["leaves"]["material"])
    bark_image, _ = image(part["trunk"]["material"])
    branch_image, branch_base = image(part["branches"]["material"])
    model = Model()
    trunk = primitive(doc, read, part["trunk"])
    branch = primitive(doc, read, part["branches"], uv_set=1, transform=branch_base["extensions"]["KHR_texture_transform"])
    model.add("near", save(bark_image, "tree_bark.jpg"), vertices(simplified(trunk, 3500)))
    model.add("near", save(branch_image, "tree_branch.jpg", 256), vertices(simplified(branch, 3500)))

    pos, _, uv, idx = primitive(doc, read, part["leaves"])
    px, (lw, lh) = leaf_image.load(), leaf_image.size
    lowest = min(p[2] for p in pos)
    centre = tuple((min(p[k] for p in pos) + max(p[k] for p in pos)) / 2 for k in range(3))
    reach = max(math.dist(p, centre) for p in pos[::97])
    cells, leaves = {}, []
    for t in range(0, len(idx), 3):
        a, b, c = idx[t], idx[t + 1], idx[t + 2]
        mid = tuple((pos[a][k] + pos[b][k] + pos[c][k]) / 3 for k in range(3))
        u, v = (uv[a][0] + uv[b][0] + uv[c][0]) / 3, (uv[a][1] + uv[b][1] + uv[c][1]) / 3
        # Leaves deep in the crown get less sky: darkened by distance from its middle (display choice).
        shade = 0.62 + 0.38 * min(1, math.dist(mid, centre) / (reach * 0.75))
        colour = tuple(int(x * shade) for x in px[int(u % 1 * (lw - 1)), int(v % 1 * (lh - 1))])
        leaf = ((pos[a], pos[b], pos[c]), colour)
        leaves.append(leaf)
        cells.setdefault(tuple(int(math.floor(mid[k] / CELL_M)) for k in range(3)), []).append(leaf)
    average = tuple(int(sum(l[1][k] for l in leaves[::50]) / len(leaves[::50])) for k in range(3))
    kept = [cells[key] for key in sorted(cells) if len(cells[key]) >= 60]
    print("leaf triangles", len(leaves), "cells", len(cells), "kept", len(kept), flush=True)

    tile_rows = math.ceil(len(kept) * 3 / COLS)
    atlas = Image.new("RGBA", (COLS * TILE, tile_rows * TILE + VIEW), average + (0,))
    near, rng = [], random.Random(7)
    for i, members in enumerate(kept):
        mids = [tuple(sum(c[k] for c in t[0]) / 3 for k in range(3)) for t in members]
        middle = tuple(sum(m[k] for m in mids) / len(mids) for k in range(3))
        # Axes turned at random, so the cards do not line up into a grid.
        a, b = rng.random() * math.tau, rng.uniform(-0.6, 0.6)
        e1 = (math.cos(a) * math.cos(b), math.sin(a) * math.cos(b), math.sin(b))
        e2 = (-math.sin(a), math.cos(a), 0.0)
        e3 = (e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0])
        half = sorted(math.dist(m, middle) for m in mids)[int(len(mids) * 0.97)] + 0.02
        for j, (right, up) in enumerate(((e1, e2), (e2, e3), (e3, e1))):
            slot = i * 3 + j
            box = ((slot % COLS) * TILE, (slot // COLS) * TILE, TILE, TILE)
            atlas.paste(draw_view(members, middle, right, up, half, half, (TILE, TILE), average), box[:2])
            near += card(middle, right, up, half, half, (box[0] + 0.5, box[1] + 0.5, TILE - 1, TILE - 1), atlas.size, centre)

    # Far: the whole tree from two sides and from above.
    wood = []
    for mesh, texture in ((trunk, bark_image), (branch, branch_image)):
        p, _, t, i = mesh
        for k in range(0, len(i), 3):
            corner = i[k:k + 3]
            wood.append((tuple(p[c] for c in corner), mean_colour(texture, [t[c] for c in corner])))
    every = leaves + wood
    top = max(c[2] for t in every for c in t[0])
    radius = max(math.hypot(c[0] - centre[0], c[1] - centre[1]) for t in every for c in t[0])
    far = []
    mid = (centre[0], centre[1], top / 2)
    for j, right in enumerate(((0, 1, 0), (1, 0, 0))):
        box = (j * VIEW, tile_rows * TILE, VIEW, VIEW)
        atlas.paste(draw_view(every, mid, right, (0, 0, 1), radius, top / 2, (VIEW, VIEW), average), box[:2])
        far += card(mid, right, (0, 0, 1), radius, top / 2, (box[0] + 0.5, box[1] + 0.5, VIEW - 1, VIEW - 1), atlas.size, centre)
    crown = (centre[0], centre[1], (lowest + top) / 2)
    box = (2 * VIEW, tile_rows * TILE, VIEW, VIEW)
    atlas.paste(draw_view(every, crown, (1, 0, 0), (0, 1, 0), radius, radius, (VIEW, VIEW), average), box[:2])
    far += card(crown, (1, 0, 0), (0, 1, 0), radius, radius, (box[0] + 0.5, box[1] + 0.5, VIEW - 1, VIEW - 1), atlas.size, centre, (0, 0, 1))
    atlas.save(os.path.join(OUT, "tree_leaves.png"), optimize=True)
    model.add("near", "tree_leaves.png", near, True)
    model.add("far", "tree_leaves.png", far, True)
    return model.write("tree", leaf_colour=average)


def bench():
    """The first module of the seating kit. Its file lays the parts out apart from each other: the legs stand 0.15 m beyond the ends
    of the seat (x -2.08 .. -0.24), the back supports 0.05 m beyond the back, and the arm rests 0.1 m above the legs' tops (0.45), so they are moved in and down to meet."""
    doc, read, image = load("modular_street_seating")
    wanted = ["crossbar", "legs_double", "legs_single", "arm_rest_01", "arm_rest_02", "seat", "back_support_r", "back_support_l", "seat_back"]
    nodes = {n["name"]: n for n in doc["nodes"]}
    saved, out = {}, {}
    for key, names in (("bench", wanted), ("bench_backless", wanted[:-3])):
        model = Model()
        for name in names:
            prim = doc["meshes"][nodes[name]["mesh"]]["primitives"][0]
            material = prim["material"]
            if material not in saved:
                saved[material] = save(image(material)[0], f"bench_{material}.jpg", 512)
            node = nodes[name]
            x, y, z = node.get("translation", (0, 0, 0))
            x = {"legs_single": -2.08, "legs_double": -0.24, "arm_rest_01": -2.08, "arm_rest_02": -0.24,
                 "back_support_r": -2.05, "back_support_l": -0.27}.get(name, x)
            y = 0.45 if name.startswith("arm_rest") else y
            mesh = primitive(doc, read, prim, {**node, "translation": (x, y, z)}, shift=(1.16, 0, 0))
            model.add("near", saved[material], vertices(simplified(mesh, 500)))
        out[key] = model.write(key)
    return out


def hydrant():
    doc, read, image = load("fire_hydrant")
    model, meshes = Model(), {}
    for node in doc["nodes"]:
        if node["name"].endswith("aged"):
            continue
        for prim in doc["meshes"][node["mesh"]]["primitives"]:
            mesh = primitive(doc, read, prim, node, shift=(-node["translation"][0], 0, 0))
            meshes.setdefault(prim["material"], []).extend(vertices(simplified(mesh, 120 if "chain" in node["name"] else 500)))
    for material, rows in meshes.items():
        model.add("near", save(image(material)[0], "hydrant.jpg", 512), rows)
    return model.write("hydrant")


os.makedirs(OUT, exist_ok=True)
models = {"tree": tree(), **bench(), "hydrant": hydrant()}
index = os.path.join(OUT, "index.json")
if os.path.exists(index):  # trees.py adds its own grown trees to the same index
    models.update({k: v for k, v in json.load(open(index))["models"].items() if k.startswith("tree_")})
json.dump({"models": models}, open(index, "w"), indent=1)
credits = ["# Street models and their licence", "",
           "All CC0 1.0 from Poly Haven, baked by scripts/street-assets/build.py (leaves onto cards, meshes simplified, textures",
           "resized). Private project only, like the surface textures: this folder is on the deny list of the public export.", "",
           "The tree_* models (London plane, camphor, royal palm) are the project's own, grown and",
           "painted by scripts/street-assets/trees.py. The plane's and camphor's near foliage is tree_small_02's leaf cards (below).", "",
           "The banyan (Ficus microcarpa) and Terminalia mantaly have their own trunks,",
           "limbs and hanging roots, and their own twig cards, drawn by scripts/street-assets/leaves.py with each",
           "species' leaf shape, size and arrangement (colour, alpha and normal map); no third-party picture or",
           "mesh is in them, apart from the bark of tree_small_02 (CC0), retinted. Leaf sizes and colours are",
           "assumed after photographs.", "",
           "The two conifers (Leyland cypress; Juniperus chinensis 'Kaizuka') are made the same way, with scale-leaf",
           "sprays drawn by leaves.py and the same retinted bark; form and colour are assumed after photographs.", ""]
for asset in ("tree_small_02", "modular_street_seating", "fire_hydrant"):
    credits += [f"## {asset}", "", f"- https://polyhaven.com/a/{asset}", "- Licence: CC0 1.0", "- SHA-256 of the originals:"]
    for root, _, files in sorted(os.walk(os.path.join(SOURCE, asset))):
        for name in sorted(files):
            digest = hashlib.sha256(open(os.path.join(root, name), "rb").read()).hexdigest()
            credits.append(f"  - `{os.path.relpath(os.path.join(root, name), os.path.join(SOURCE, asset))}` `{digest}`")
    credits.append("")
open(os.path.join(OUT, "CREDITS.md"), "w").write("\n".join(credits))
for name in sorted(os.listdir(OUT)):
    print(name, os.path.getsize(os.path.join(OUT, name)))
print({k: {l: sum(p["count"] for p in v[l]) // 3 for l in ("near", "far") if l in v} for k, v in models.items()})
