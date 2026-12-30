#!/usr/bin/env python3
"""Grows the street trees that have no free model: London plane (two shapes), camphor and royal
palm. Geometry and pictures are made here (Taiwan's two trees' twig cards in leaves.py), except that the plane and camphor wear the leaf cards of the Poly Haven CC0 tree
that build.py bakes (run that first). python3 -I trees.py <studio/assets/street>
Adds them to that folder's index.json in build.py's format. Heights and forms are typical of street specimens (assumed)."""
import array, json, math, os, random, sys
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))  # python3 -I leaves it out
import leaves

OUT = sys.argv[1]
TILE, VIEW = 256, 256


def add(a, b, s=1.0):
    return tuple(a[k] + b[k] * s for k in range(3))


def unit(a):
    d = math.sqrt(sum(c * c for c in a)) or 1.0
    return tuple(c / d for c in a)


def cross(a, b):
    return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])


def tube(rows, wood, path, sides):
    """A limb through [(point, radius)]: triangles into rows; its segments into wood for the far pictures."""
    length = 0.0
    rings = []
    for i, (p, r) in enumerate(path):
        d = unit(add(path[min(i + 1, len(path) - 1)][0], path[max(i - 1, 0)][0], -1))
        u = unit(cross(d, (0.3, 0.9, 0.1) if abs(d[2]) > 0.7 else (0.0, 0.0, 1.0)))
        v = cross(d, u)
        length += math.dist(p, path[i - 1][0]) if i else 0.0
        ring = []
        for k in range(sides + 1):
            a = k / sides * math.tau
            n = tuple(u[j] * math.cos(a) + v[j] * math.sin(a) for j in range(3))
            ring.append((*add(p, n, r), *n, k / sides * 2, length / 2.2))
        rings.append(ring)
    for a, b in zip(rings, rings[1:]):
        for k in range(sides):
            rows += [a[k], a[k + 1], b[k + 1], a[k], b[k + 1], b[k]]
    wood += list(zip(path, path[1:]))


def limb(rng, start, end, r0, r1, sag=0.0, steps=4):
    path = []
    for i in range(steps + 1):
        t = i / steps
        p = add(start, add(end, start, -1), t)
        wobble = math.sin(math.pi * t) * math.dist(start, end) * 0.06
        path.append(((p[0] + rng.uniform(-wobble, wobble), p[1] + rng.uniform(-wobble, wobble), p[2] + sag * math.sin(math.pi * t)), r0 + (r1 - r0) * t))
    return path


# --- pictures ---------------------------------------------------------------------------------

def frond(green):
    """A pinnate palm leaf along +x: a midrib with narrow leaflets, drooping at their ends."""
    W, H = 1024, 512
    image = Image.new("RGBA", (W, H), green + (0,))
    pen = ImageDraw.Draw(image)
    rng = random.Random(5)
    for i in range(70):
        x = 30 + i * 13.5
        reach = 235 * math.sin(math.pi * (i + 6) / 80) ** 0.6
        for side in (-1, 1):
            tip = (x + reach * 0.75, H / 2 + side * reach)
            shade = rng.uniform(0.75, 1.2)
            pen.polygon([(x - 7, H / 2), (x + 8, H / 2), tip], fill=tuple(min(255, int(v * shade)) for v in green) + (255,))
    pen.line((0, H / 2, W - 30, H / 2), fill=(150, 160, 80, 255), width=12)
    return image.resize((TILE * 2, TILE), Image.LANCZOS)


def bark(kind, name):
    rng = random.Random(11)
    base = {"plane": (150, 143, 118), "rough": (92, 78, 62), "palm": (166, 162, 152), "shaft": (102, 132, 62)}[kind]
    image = Image.new("RGB", (512, 512), base)
    pen = ImageDraw.Draw(image)
    if kind == "plane":  # plates of bark peel off in olive, cream and grey
        for _ in range(420):
            colour = rng.choice([(196, 188, 150), (122, 122, 92), (170, 160, 130), (108, 100, 80), (214, 205, 170)])
            x, y, r = rng.uniform(0, 512), rng.uniform(0, 512), rng.uniform(8, 38)
            pen.polygon([(x + math.cos(a) * r * rng.uniform(0.5, 1.2), y + math.sin(a) * r * rng.uniform(0.8, 1.8)) for a in [k / 9 * math.tau for k in range(9)]], fill=colour)
    elif kind == "rough":  # furrows along the trunk
        for _ in range(900):
            x, y, h = rng.uniform(0, 512), rng.uniform(-40, 512), rng.uniform(14, 90)
            shade = rng.uniform(0.55, 1.35)
            pen.line((x, y, x + rng.uniform(-6, 6), y + h), fill=tuple(min(255, int(v * shade)) for v in base), width=rng.randint(2, 7))
    else:  # palm: faint rings left by fallen leaves
        for y in range(0, 512, 26):
            pen.line((0, y, 512, y + rng.uniform(-3, 3)), fill=tuple(int(v * (0.82 if kind == "palm" else 0.92)) for v in base), width=4)
    image.resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, name), quality=88)
    return name


# --- cards ------------------------------------------------------------------------------------

def quad(p, uv, centre, lift=0.8):
    """Two triangles on four corners; normals point away from the crown's middle, so the crown shades as a volume."""
    out = []
    for i in (0, 1, 2, 0, 2, 3):
        n = unit((p[i][0] - centre[0], p[i][1] - centre[1], (p[i][2] - centre[2]) * 0.6 + lift))
        out.append((*p[i], *n, *uv[i]))
    return out


def box_uv(box, size):
    x, y, w, h = box
    W, H = size
    return [((x + 0.5) / W, (y + h - 0.5) / H), ((x + w - 0.5) / W, (y + h - 0.5) / H), ((x + w - 0.5) / W, (y + 0.5) / H), ((x + 0.5) / W, (y + 0.5) / H)]


def facing(middle, right, up, half_w, half_h):
    return [add(add(middle, right, sx * half_w), up, sy * half_h) for sx, sy in ((-1, -1), (1, -1), (1, 1), (-1, 1))]


def far_views(atlas, wood, stamps, height, radius, bark_colour, blades=()):
    """Draws the tree from two sides and from above into the atlas' lower row; -> the three cards showing them.
    stamps: (middle, half width, half height, picture); blades: (from, to, colour) of single leaflets."""
    cards, centre = [], (0.0, 0.0, height * 0.65)
    views = [((0, 1, 0), (0, 0, 1), (0.0, 0.0, height / 2), height / 2), ((1, 0, 0), (0, 0, 1), (0.0, 0.0, height / 2), height / 2),
             ((1, 0, 0), (0, 1, 0), (0.0, 0.0, height * 0.72), radius)]
    for j, (right, up, middle, half_h) in enumerate(views):
        image = Image.new("RGBA", (VIEW, VIEW), (80, 100, 50, 0))
        pen = ImageDraw.Draw(image)
        toward = cross(right, up)
        dot = lambda a, b: sum(x * y for x, y in zip(a, b))
        at = lambda p: ((dot(add(p, middle, -1), right) / radius + 1) * VIEW / 2, (1 - dot(add(p, middle, -1), up) / half_h) * VIEW / 2)
        if j < 2:
            for (p, r0), (q, r1) in wood:
                pen.line((*at(p), *at(q)), fill=bark_colour + (255,), width=max(1, int((r0 + r1) / radius * VIEW / 2)))
        for p, q, colour in blades:
            pen.line((*at(p), *at(q)), fill=colour + (255,), width=3)
        for p, hw, hh, picture in sorted(stamps, key=lambda s: dot(s[0], toward)):
            x, y = at(p)
            w, h = max(2, int(hw / radius * VIEW)), max(2, int((hh if j < 2 else hw) / half_h * VIEW))
            image.alpha_composite(picture.resize((w, h)), (max(0, int(x - w / 2)), max(0, int(y - h / 2))))
        atlas.paste(image, (j * VIEW, TILE))
        cards += quad(facing(middle, right, up, radius, half_h), box_uv((j * VIEW, TILE, VIEW, VIEW), atlas.size), centre)
    return cards


class Tree:
    def __init__(self, key, height, green):
        self.key, self.height, self.green = key, height, green
        self.wood, self.data, self.levels = [], array.array("f"), {}

    def part(self, level, texture, rows, cutout=False, extra={}):
        first = len(self.data) // 8
        for row in rows:
            self.data.extend(row)
        self.levels.setdefault(level, []).append({"first": first, "count": len(rows), "texture": texture, "cutout": cutout, **extra})

    def write(self, by_near=False):
        # Exactly the nominal height: the Studio sizes trees by it before the models have loaded.
        # by_near: only the near level counts, so that the far level's larger cards do not shrink the tree.
        counted = sum(p["count"] for p in self.levels["near"]) if by_near else len(self.data) // 8
        scale = self.height / max(self.data[2:counted * 8:8])
        self.data[2::8] = array.array("f", [z * scale for z in self.data[2::8]])
        with open(os.path.join(OUT, self.key + ".bin"), "wb") as f:
            f.write(self.data.tobytes())
        points = [self.data[i:i + 3] for i in range(0, len(self.data), 8)]
        # height_m is what the Studio scales by: the near level's, which is the nominal height.
        return {"file": self.key + ".bin", **self.levels, "height_m": round(max(p[2] for p in points[:counted]), 3),
                "radius_m": round(max(math.hypot(p[0], p[1]) for p in points), 3), "leaf_colour": list(self.green)}


def crowned(key, bark_kind, bole, fork, height, crowns, ends, seed):
    """A broadleaved tree: an own trunk and limbs under copies of the leaf cards of the Poly Haven tree (build.py's tree.bin),
    which look like leaves at any distance. crowns: (scale, height of the crown's foot, turn). Each limb ends at a card."""
    rng = random.Random(seed)
    index = json.load(open(os.path.join(OUT, "index.json")))["models"]["tree"]
    source = array.array("f")
    with open(os.path.join(OUT, index["file"]), "rb") as f:
        source.frombytes(f.read())
    part = next(p for p in index["near"] if p["texture"] == "tree_leaves.png")
    leaves = [tuple(source[i * 8:i * 8 + 8]) for i in range(part["first"], part["first"] + part["count"])]
    foot = min(v[2] for v in leaves)
    ox, oy = (sum(v[k] for v in leaves) / len(leaves) for k in (0, 1))  # the model's crown leans off its trunk
    near = []
    for scale, base, turn in crowns:
        c, s = math.cos(turn), math.sin(turn)
        for x, y, z, nx, ny, nz, u, v in leaves:
            x, y = x - ox, y - oy
            near.append(((x * c - y * s) * scale, (x * s + y * c) * scale, base + (z - foot) * scale, nx * c - ny * s, nx * s + ny * c, nz, u, v))
    cards = [near[i:i + 6] for i in range(0, len(near), 6)]
    middles = [tuple(sum(v[k] for v in card) / 6 for k in range(3)) for card in cards]
    tree, rows = Tree(key, height, (82, 99, 52)), []
    tube(rows, tree.wood, bole, 9)
    # Limbs: one to each sector round the trunk and each storey, ending inside the foliage so that no stub shows.
    for i in range(ends):
        a = i * 2.39996
        want = (math.cos(a) * 2.2, math.sin(a) * 2.2, fork + 2.0 + (height - fork - 4.0) * (i / ends))
        end = min(middles, key=lambda m: math.dist(m, want))
        start = min((p for p, _ in bole), key=lambda p: abs(p[2] - max(fork, end[2] - 2.5)))
        tube(rows, tree.wood, limb(rng, start, end, 0.11, 0.012, 0.15, 3), 5)
    tree.part("near", bark(bark_kind, key + "_bark.jpg"), rows)
    tree.part("near", "tree_leaves.png", near, True)
    with Image.open(os.path.join(OUT, "tree_leaves.png")) as image:
        leaf_atlas = image.convert("RGBA")
    W, H = leaf_atlas.size
    stamps = []
    for card, middle in zip(cards[::3], middles[::3]):
        u, v = [w[6] * W for w in card], [w[7] * H for w in card]
        half = math.dist(card[0][:3], card[2][:3]) / 2 / math.sqrt(2)
        stamps.append((middle, half, half, leaf_atlas.crop((int(min(u)), int(min(v)), int(max(u)) + 1, int(max(v)) + 1))))
    atlas = Image.new("RGBA", (4 * TILE, 2 * TILE), (82, 99, 52, 0))
    radius = max(math.hypot(v[0], v[1]) for v in near)
    far = far_views(atlas, tree.wood, stamps, height, radius, {"plane": (150, 143, 118), "rough": (92, 78, 62)}[bark_kind])
    atlas.save(os.path.join(OUT, key + "_leaves.png"), optimize=True)
    tree.part("far", key + "_leaves.png", far, True)
    return tree.write()


def plane(key, seed, lean, crowns):
    # Platanus x hispanica: a tall clear bole with peeling bark under a broad high crown.
    bole = [((0, 0, 0), 0.36), ((0.02, 0, 0.5), 0.27), ((lean * 0.4, 0, 3.0), 0.23), ((lean, 0, 5.2), 0.2), ((lean, 0, 7.5), 0.15), ((lean, 0, 10.5), 0.06)]
    return crowned(key, "plane", bole, 5.0, 14.0, [(scale, base, seed + i * 1.57) for i, (scale, base) in enumerate(crowns)], 9, seed)


def camphor():
    # Cinnamomum camphora: a short furrowed trunk forking low under a dense rounded crown.
    bole = [((0, 0, 0), 0.34), ((0, 0, 0.4), 0.25), ((0.05, 0, 2.2), 0.21), ((0.1, 0.05, 4.0), 0.15), ((0.1, 0.05, 6.5), 0.05)]
    return crowned("tree_camphor", "rough", bole, 2.2, 9.5, [(1.35, 2.8, 0.7), (1.0, 5.8, 3.0)], 8, 23)


def palm():
    # Roystonea regia: a smooth grey trunk, swelling in the middle, a green crownshaft and long arching pinnate leaves.
    rng = random.Random(41)
    tree, height, green = Tree("tree_palm", 12.0, (72, 112, 44)), 12.0, (72, 112, 44)
    trunk, shaft = [], []
    tube(trunk, tree.wood, [((0, 0, z), r) for z, r in ((0, 0.34), (0.5, 0.25), (2.5, 0.23), (4.5, 0.28), (6.5, 0.22), (8.3, 0.18))], 10)
    tube(shaft, tree.wood, [((0, 0, z), r) for z, r in ((8.3, 0.19), (8.6, 0.21), (10.0, 0.11))], 10)
    tree.part("near", bark("palm", "tree_palm_bark.jpg"), trunk)
    tree.part("near", bark("shaft", "tree_palm_shaft.jpg"), shaft)
    picture = frond(green)
    atlas = Image.new("RGBA", (4 * TILE, 2 * TILE), green + (0,))
    atlas.paste(picture, (0, 0))
    near, blades = [], []
    for i in range(16):
        a = i * 2.39996  # golden angle: leaves never line up
        rise = 1.15 - 1.35 * (i / 15) + rng.uniform(-0.1, 0.1)
        out, side = (math.cos(a), math.sin(a), 0.0), (-math.sin(a), math.cos(a), 0.0)
        p, d, step = (0.0, 0.0, 9.95), rise, 3.7 / 5
        spine = [p]
        for k in range(5):
            p = add(p, (out[0] * math.cos(d), out[1] * math.cos(d), math.sin(d)), step)
            spine.append(p)
            d -= 0.34
        for k in range(5):
            u0, u1 = (k * TILE * 2 / 5 + 0.5) / (4 * TILE), ((k + 1) * TILE * 2 / 5 - 0.5) / (4 * TILE)
            v0, v1 = 0.5 / (2 * TILE), (TILE - 0.5) / (2 * TILE)
            for sign, v in ((-1, v0), (1, v1)):  # two halves, folded down from the midrib
                edge = [add(add(spine[k + j], side, sign * 0.75), (0, 0, -1), 0.3) for j in (0, 1)]
                near += quad([spine[k], spine[k + 1], edge[1], edge[0]], [(u0, 0.25), (u1, 0.25), (u1, v), (u0, v)], (0, 0, 8.0), 1.0)
            for j in range(6):  # the far pictures draw the leaflets themselves
                root = add(spine[k], add(spine[k + 1], spine[k], -1), j / 6)
                for sign in (-1, 1):
                    tip = add(add(add(root, side, sign * 0.75), out, 0.25), (0, 0, -1), 0.3)
                    shade = rng.uniform(0.75, 1.2)
                    blades.append((root, tip, tuple(int(v * shade) for v in green)))
            blades.append((spine[k], spine[k + 1], (130, 145, 70)))
    top = max(row[2] for row in near)
    near = [(x, y, z if z <= 10 else 10 + (z - 10) * (height - 10) / (top - 10), *rest) for x, y, z, *rest in near]
    radius = max(math.hypot(row[0], row[1]) for row in near)
    far = far_views(atlas, tree.wood, [], height, radius, (160, 156, 146), blades)
    atlas.save(os.path.join(OUT, "tree_palm_leaves.png"), optimize=True)
    tree.part("near", "tree_palm_leaves.png", near, True)
    tree.part("far", "tree_palm_leaves.png", far, True)
    return tree.write()


# --- Taiwan's street trees --------------------------------------------------------------------------

def card(rng, centre, middle, half, lean, upright=None):
    """One twig card about `middle`, turned to face `lean` (a direction); one of the picture's four variants."""
    d = unit(lean)
    u = unit(cross(d, (0.3, 0.9, 0.1) if abs(d[2]) > 0.7 else (0.0, 0.0, 1.0)))
    v = cross(d, u)
    # `upright`: the picture's stem points up, rolled by at most this much (a conifer's sprays rise).
    roll = rng.uniform(0, math.tau) if upright is None else math.pi + rng.uniform(-upright, upright)
    right = tuple(u[k] * math.cos(roll) + v[k] * math.sin(roll) for k in range(3))
    up = tuple(v[k] * math.cos(roll) - u[k] * math.sin(roll) for k in range(3))
    k = rng.randrange(4)
    u0, v0 = k % 2 * 0.5 + 0.001, k // 2 * 0.5 + 0.001
    uv = [(u0, v0 + 0.498), (u0 + 0.498, v0 + 0.498), (u0 + 0.498, v0), (u0, v0)]
    corners = facing(middle, right, up, half, half)
    out = []
    for i in (0, 1, 2, 0, 2, 3):
        p = corners[i]
        # Leaves hold their faces to the sky: lit mostly from above, leaning a little away from the crown's middle.
        out_x, out_y, _ = unit((p[0] - centre[0], p[1] - centre[1], 0.5))
        side = 0.55 if upright is None else 1.4  # a column's flanks face sideways
        out.append((*p, *unit((side * out_x, side * out_y, 1.0)), *uv[i]))
    return out


def tinted_bark(name, tint, grey):
    """The CC0 tree_small_02 bark, greyed by `grey` (0 to 1) and tinted."""
    with Image.open(os.path.join(OUT, "tree_bark.jpg")) as image:
        picture = image.convert("RGB")
    picture = Image.blend(picture, picture.convert("L").convert("RGB"), grey)
    Image.merge("RGB", [c.point(lambda x, s=s: min(255, int(x * s))) for c, s in zip(picture.split(), tint)]).resize((256, 256), Image.LANCZOS).save(os.path.join(OUT, name), quality=88)
    return name


def finished(key, height, wood, rows, spots, centre, seed, upright=None):
    # A conifer's sprays are thin: their alpha needs the old gain with distance, and they face any way round, or those on the
    # outline, seen edge on, would all be dropped.
    if upright is not None:
        turn = random.Random(seed + 1)
        spots = [(middle, size, (math.cos(a), math.sin(a), turn.uniform(-0.2, 0.3))) for (middle, size, _), a in
                 ((spot, turn.uniform(0, math.tau)) for spot in spots)]
    """`spots`: (middle, size, direction faced). The far level is every few cards drawn larger on the main limbs, lit like
    the near ones, so that the tree does not change colour where the levels switch."""
    rng = random.Random(seed)
    spec = leaves.SPECIES[key]
    colour, normal, mean, _ = leaves.pictures(key, seed)
    colour.save(os.path.join(OUT, key + "_leaves.png"), optimize=True)
    normal.save(os.path.join(OUT, key + "_normal.png"), optimize=True)
    tree = Tree(key, height, mean)
    half = spec["card"] / 2
    near = [row for middle, size, lean in spots for row in card(rng, centre, middle, half * size, lean, upright)]
    step = max(1, len(spots) // 360)
    grown = math.sqrt(step) * 0.92
    far = [row for middle, size, lean in spots[::step] for row in card(rng, centre, middle, half * size * grown, lean, upright)]
    limbs = []
    for a, b in wood:
        if a[1] >= 0.07:  # the trunk and main limbs; thinner ones are under a pixel out there
            tube(limbs, [], [a, b], 3)
    leaf = {"normal": key + "_normal.png", "lit": True, **({"boost": 0.3} if upright is not None else {})}
    tree.part("near", key + "_bark.jpg", rows)
    tree.part("near", key + "_leaves.png", near, True, leaf)
    tree.part("far", key + "_bark.jpg", limbs, False, {"lit": True})
    tree.part("far", key + "_leaves.png", far, True, leaf)
    return {**tree.write(by_near=True), "leaves": {"shape": spec["shape"], "length_m": list(spec["length_m"])}}


def inside_ball(rng, centre, rx, rz, shell):
    """A point of an ellipsoid, towards its surface when `shell` is near 1."""
    while True:
        p = [rng.uniform(-1, 1) for _ in range(3)]
        d = math.hypot(*p)
        if 0.05 < d <= 1:
            r = 1 - (1 - d) * (1 - shell)
            return (centre[0] + p[0] / d * r * rx, centre[1] + p[1] / d * r * rx, centre[2] + p[2] / d * r * rz)


def banyan():
    # Ficus microcarpa: a short thick trunk of several stems grown together, a broad dense dome, roots hanging from the limbs.
    rng = random.Random(61)
    wood, rows = [], []
    tube(rows, wood, [((0, 0, z), r) for z, r in ((0, 0.5), (0.3, 0.34), (1.6, 0.3), (2.6, 0.26))], 10)
    for k in range(5):  # stems and buttresses round the trunk
        a = k * 1.257 + rng.uniform(-0.3, 0.3)
        out = (math.cos(a), math.sin(a))
        tube(rows, wood, limb(rng, (out[0] * 0.42, out[1] * 0.42, 0.0), (out[0] * 0.2, out[1] * 0.2, 2.8), 0.14, 0.09, 0.0, 4), 6)
    centre, spots = (0, 0, 6.1), []
    for i in range(10):
        a = i * 2.39996
        reach = rng.uniform(2.4, 4.2)
        end = (math.cos(a) * reach, math.sin(a) * reach, rng.uniform(4.6, 7.2))
        path = limb(rng, (0, 0, rng.uniform(2.0, 2.7)), end, 0.17, 0.03, 0.35, 5)
        tube(rows, wood, path, 6)
        for n in range(rng.randint(3, 6)):  # aerial roots: thin strands, a few down to the ground beside the trunk
            p = path[rng.randint(1, 3)][0]
            low = 0.0 if n == 0 and i % 3 == 0 else p[2] - rng.uniform(0.6, 2.2)
            tip = (p[0] + rng.uniform(-0.15, 0.15), p[1] + rng.uniform(-0.15, 0.15), max(0.0, low))
            tube(rows, wood, limb(rng, p, tip, 0.018 if low else 0.04, 0.006 if low else 0.035, 0.0, 3), 3)
    # a closed dome with its lower rim, so that the limbs show only from below: cards on the surface face outwards
    for count, shell, low in ((1900, 0.88, None), (800, 0.45, None), (600, None, 4.0)):
        for _ in range(count):
            if low:
                a, r = rng.uniform(0, math.tau), rng.uniform(1.6, 4.5)
                p = (math.cos(a) * r, math.sin(a) * r, rng.uniform(low, 5.3))
            else:
                p = inside_ball(rng, centre, 4.6, 2.6, shell)
            if p[2] > 3.9:
                out = unit((p[0] - centre[0], p[1] - centre[1], (p[2] - centre[2]) * 1.6))
                spots.append((p, rng.uniform(0.85, 1.2), tuple(out[k] + rng.uniform(-0.6, 0.6) for k in range(3))))
    tinted_bark("tree_banyan_bark.jpg", (1.15, 1.15, 1.12), 0.85)
    return finished("tree_banyan", 9.0, wood, rows, spots, centre, 62)


def mantaly():
    # Terminalia mantaly, a grown street tree: a straight trunk and nine whorls of nearly level limbs with upturned ends,
    # fine side twigs, and thin flat sheets of leaf rosettes with open air between the layers.
    rng = random.Random(71)
    wood, rows, spots = [], [], []
    tube(rows, wood, [((0, 0, z), r) for z, r in ((0, 0.3), (0.4, 0.2), (3.5, 0.17), (6.5, 0.11), (10.6, 0.02))], 9)

    def sheet(p, wide):
        for _ in range(wide):
            q = (p[0] + rng.uniform(-0.28, 0.28), p[1] + rng.uniform(-0.28, 0.28), p[2] + rng.uniform(0.0, 0.14))
            flat = 0.45 if rng.random() < 0.72 else 1.6
            spots.append((q, rng.uniform(0.85, 1.15), (rng.uniform(-flat, flat), rng.uniform(-flat, flat), 1.0)))

    for tier, (z, reach, count) in enumerate(((3.1, 3.4, 7), (3.9, 3.8, 7), (4.7, 3.9, 7), (5.5, 3.8, 6), (6.3, 3.5, 6),
                                              (7.1, 3.1, 6), (7.9, 2.6, 6), (8.7, 2.0, 5), (9.45, 1.35, 5))):
        for k in range(count):
            a = tier * 0.8 + k * math.tau / count + rng.uniform(-0.2, 0.2)
            length = reach * rng.uniform(0.8, 1.08)
            out, side = (math.cos(a), math.sin(a)), (-math.sin(a), math.cos(a))
            z0 = z + rng.uniform(-0.12, 0.12)
            end = (out[0] * length, out[1] * length, z0 + 0.25 + 0.2 * length)  # limbs rise as they reach out
            path = limb(rng, (0, 0, z0), end, 0.065 - 0.004 * tier, 0.008, -0.14, 5)
            tube(rows, wood, path, 4)
            joints = max(2, int(length / 0.55))
            for j in range(joints):
                t = 0.3 + 0.68 * (j + 0.5) / joints
                at = path[min(5, int(t * 5 + 0.5))][0]
                hand = 1 if j % 2 else -1
                reach_side = rng.uniform(0.4, 0.95) * (1.1 - 0.5 * t)
                tip = (at[0] + side[0] * hand * reach_side + out[0] * 0.3, at[1] + side[1] * hand * reach_side + out[1] * 0.3, at[2] + 0.12)
                tube(rows, wood, [(at, 0.012), (tip, 0.004)], 3)
                sheet(tip, 5)
                sheet(tuple((at[n] + tip[n]) / 2 for n in range(3)), 3)
            sheet(path[-1][0], 7)
    sheet((0, 0, 10.7), 26)
    tinted_bark("tree_mantaly_bark.jpg", (1.22, 1.13, 1.0), 0.6)
    return finished("tree_mantaly", 11.0, wood, rows, spots, (0, 0, 7.0), 72)


def cypress():
    # Leyland cypress as a street or garden tree: a dense, narrow, pointed column of rising sprays almost from the ground,
    # its outline ragged with the tips of single branches.
    rng = random.Random(91)
    wood, rows, spots = [], [], []
    tube(rows, wood, [((0, 0, z), r) for z, r in ((0, 0.22), (0.3, 0.16), (5.0, 0.09), (9.4, 0.02))], 8)
    profile = ((0.45, 0.9), (1.2, 1.55), (2.8, 1.75), (4.5, 1.55), (6.5, 1.15), (8.2, 0.68), (9.4, 0.22), (10.0, 0.02))

    def radius(z):
        for (z0, r0), (z1, r1) in zip(profile, profile[1:]):
            if z <= z1:
                return r0 + (r1 - r0) * max(0.0, z - z0) / (z1 - z0)
        return 0.02

    def spray(x, y, z, size):
        d = math.hypot(x, y) or 1.0
        spots.append(((x, y, z), size, (x / d + rng.uniform(-0.6, 0.6), y / d + rng.uniform(-0.6, 0.6), rng.uniform(-0.2, 0.3))))

    for k in range(60):  # rising branches, each ending a little proud of the column
        a, z = k * 2.39996, 0.6 + 8.4 * (k + 0.5) / 60
        r = radius(z + 0.5) * rng.uniform(0.85, 1.16)
        end = (math.cos(a) * r, math.sin(a) * r, z + rng.uniform(0.5, 0.9))
        tube(rows, wood, [((0, 0, z - 0.3), 0.035), (end, 0.006)], 3)
        for i in range(30):
            t = 0.45 + 0.6 * rng.random()
            spray(end[0] * t + rng.uniform(-0.25, 0.25), end[1] * t + rng.uniform(-0.25, 0.25), z - 0.3 + (end[2] - z + 0.3) * t + rng.uniform(-0.3, 0.25), rng.uniform(0.75, 1.1))
    for _ in range(1500):  # the body between them, dense enough to hide the trunk
        z = rng.uniform(0.5, 9.3)
        a, r = rng.uniform(0, math.tau), radius(z) * math.sqrt(rng.uniform(0.02, 0.8))
        spray(math.cos(a) * r, math.sin(a) * r, z, rng.uniform(0.9, 1.3))
    for k in range(24):  # the leading shoot
        spray(rng.uniform(-0.08, 0.08), rng.uniform(-0.08, 0.08), 8.9 + 1.0 * k / 24, 1.0 - 0.6 * k / 24)
    tinted_bark("tree_cypress_bark.jpg", (1.05, 0.9, 0.76), 0.6)
    return finished("tree_cypress", 10.0, wood, rows, spots, (0, 0, 4.0), 92, upright=0.45)


def kaizuka():
    # Juniperus chinensis 'Kaizuka' (龍柏): a short clear trunk and a broad column of separate flame-like masses that rise and
    # twist the same way round, with pointed tips standing out all over.
    rng = random.Random(101)
    wood, rows, spots = [], [], []
    tube(rows, wood, [((0, 0, z), r) for z, r in ((0, 0.14), (0.3, 0.1), (2.5, 0.06), (4.0, 0.015))], 8)
    def flame(root, tip, width, count):
        """A fat, twisting tongue of sprays from root to a sharp tip."""
        side = unit(cross((tip[0] - root[0], tip[1] - root[1], tip[2] - root[2]), (0.3, 0.9, 0.0)))
        tube(rows, wood, [(root, 0.03), (tuple((root[n] + tip[n]) / 2 for n in range(3)), 0.01)], 3)
        for i in range(count):
            u = rng.random()
            wide = width * min(1.0, 0.55 + 1.6 * u) * (1 - u) ** 0.55
            bend = 0.15 * math.sin(math.pi * u)  # all flames lean the same way round
            p = [root[n] + (tip[n] - root[n]) * u + side[n] * bend for n in range(3)]
            a, r = rng.uniform(0, math.tau), wide * math.sqrt(rng.random())
            p[0] += math.cos(a) * r
            p[1] += math.sin(a) * r
            spots.append((tuple(p), 1.1 - 0.7 * u ** 2, (0.0, 0.0, 1.0)))

    # several leaders of different heights from a wide base, not one column
    for x, y, top, width, count in ((0.05, 0.0, 4.6, 0.45, 360), (0.55, 0.2, 3.7, 0.4, 260), (-0.5, 0.3, 3.3, 0.4, 230),
                                    (-0.15, -0.6, 2.9, 0.38, 200), (0.45, -0.45, 2.4, 0.35, 150)):
        flame((x * 0.25, y * 0.25, 0.5), (x, y, top), width, count)
    for k in range(13):  # short flames round the base and flanks, rising outward
        a, z = k * 2.39996, 0.55 + 1.5 * k / 13
        reach = (1.1 - 0.35 * k / 13) * rng.uniform(0.85, 1.15)
        flame((math.cos(a) * 0.25, math.sin(a) * 0.25, z), (math.cos(a + 0.5) * reach, math.sin(a + 0.5) * reach, z + rng.uniform(0.7, 1.2)), 0.28, 70)
    tinted_bark("tree_kaizuka_bark.jpg", (1.05, 0.93, 0.8), 0.65)
    return finished("tree_kaizuka", 4.5, wood, rows, spots, (0, 0, 2.2), 102, upright=0.35)


models = {"tree_banyan": banyan(), "tree_mantaly": mantaly(), "tree_cypress": cypress(), "tree_kaizuka": kaizuka(),
          "tree_plane": plane("tree_plane", 3, 0.25, [(1.75, 4.6), (1.6, 8.2)]), "tree_plane_b": plane("tree_plane_b", 17, -0.35, [(1.55, 4.9), (1.8, 7.6)]), "tree_camphor": camphor(),
          "tree_palm": palm()}
index = json.load(open(os.path.join(OUT, "index.json")))
index["models"].update(models)
json.dump(index, open(os.path.join(OUT, "index.json"), "w"), indent=1)
for key, model in models.items():
    print(key, model["height_m"], model["radius_m"], {l: sum(p["count"] for p in model[l]) // 3 for l in ("near", "far")})
