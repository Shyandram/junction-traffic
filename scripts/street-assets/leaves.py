"""Draws each species' own twig cards: leaves of its shape, size and arrangement, with alpha, colour and a normal map.
A picture is four variants of one card, 256 px each; a card is `card` metres across, so a leaf is drawn at its real length.
Shapes and sizes are the species' usual ones; the colours are chosen against photographs (assumed, not measured)."""
import math, random
from PIL import Image, ImageDraw

SIZE, OVER = 256, 4
SPECIES = {
    "tree_banyan": {"card": 0.5, "shape": "elliptic", "length_m": (0.04, 0.078), "colour": (52, 74, 34), "young": (102, 130, 46)},
    "tree_mantaly": {"card": 0.45, "shape": "obovate-rosette", "length_m": (0.032, 0.065), "colour": (68, 82, 48), "young": (84, 98, 52)},
    # Conifers with scale leaves: the length is a branchlet's, the leaves themselves are 1-2 mm and clothe it.
    "tree_cypress": {"card": 0.5, "shape": "flat-scale-spray", "length_m": (0.03, 0.09), "colour": (56, 72, 42), "young": (84, 104, 54)},
    "tree_kaizuka": {"card": 0.4, "shape": "twisted-scale-spray", "length_m": (0.05, 0.13), "colour": (48, 60, 36), "young": (112, 122, 52)},
}
TWIG = (84, 72, 52, 255)


def width(shape, t):
    """Half width of a leaf, as a share of its length, at the share t of its length from the stalk."""
    if shape == "elliptic":
        return 0.27 * math.sin(math.pi * t) ** 0.75
    return 0.62 * t ** 1.1 * (1 - t) ** 0.5  # obovate: widest beyond the middle, narrowing to the stalk


class Card:
    def __init__(self, spec, rng):
        self.spec, self.rng = spec, rng
        self.side = SIZE * OVER
        self.colour = Image.new("RGBA", (self.side, self.side), (0, 0, 0, 0))
        self.normal = Image.new("RGB", (self.side, self.side), (128, 128, 255))
        self.pen, self.tilt = ImageDraw.Draw(self.colour), ImageDraw.Draw(self.normal)
        self.scale = self.side / spec["card"]  # px per metre

    def px(self, p):
        return (self.side / 2 + p[0] * self.scale, self.side / 2 - p[1] * self.scale)

    def twig(self, a, b, metres):
        self.pen.line((*self.px(a), *self.px(b)), fill=TWIG, width=max(2, int(metres * self.scale)))

    def leaf(self, base, angle, young=False, shade=1.0):
        rng = self.rng
        length = rng.uniform(*self.spec["length_m"])
        c, s = math.cos(angle), math.sin(angle)
        colour = self.spec["young" if young else "colour"]
        light = shade * rng.uniform(0.82, 1.18)
        steps = 14
        spine = [(base[0] + c * length * i / steps, base[1] + s * length * i / steps) for i in range(steps + 1)]
        # A leaf leans its own way, and its two halves fold about the midrib.
        lean = (rng.uniform(-0.45, 0.45), rng.uniform(-0.45, 0.45))
        for side in (1, -1):
            edge = [(p[0] - s * side * width(self.spec["shape"], i / steps) * length, p[1] + c * side * width(self.spec["shape"], i / steps) * length)
                    for i, p in enumerate(spine)]
            outline = [self.px(p) for p in spine + edge[::-1]]
            tone = light * (1.08 if side > 0 else 0.92)
            self.pen.polygon(outline, fill=tuple(min(255, int(v * tone)) for v in colour) + (255,))
            n = (lean[0] - s * side * 0.3, lean[1] + c * side * 0.3, 1.0)
            d = math.sqrt(sum(v * v for v in n))
            self.tilt.polygon(outline, fill=tuple(int(127.5 + 127.5 * v / d) for v in n))
        self.pen.line((*self.px(spine[0]), *self.px(spine[-2])), fill=tuple(min(255, int(v * light * 1.45)) for v in colour) + (255,), width=OVER)


def elliptic(card, rng):
    """Banyan: many short shoots off a few twigs, the leaves alternate and close together."""
    for n in range(7):
        a = n / 7 * math.tau + rng.uniform(-0.3, 0.3)
        end = (math.cos(a) * rng.uniform(0.11, 0.19), math.sin(a) * rng.uniform(0.11, 0.19))
        card.twig((0, 0), end, 0.004)
        young = rng.random() < 0.18
        for i in range(11):
            t = (i + 0.6) / 11
            at = (end[0] * t, end[1] * t)
            card.leaf(at, a + (1 if i % 2 else -1) * rng.uniform(0.6, 1.4), young and i > 7, 0.8 + 0.25 * t)
        card.leaf(end, a + rng.uniform(-0.2, 0.2), young)


def rosette(card, rng):
    """Terminalia mantaly: fine zigzag twigs, a rosette of small leaves at each joint and end."""
    for n in range(6):
        a = n / 6 * math.tau + rng.uniform(-0.35, 0.35)
        at = (0.0, 0.0)
        for step in range(3):
            turn = a + (0.45 if step % 2 else -0.45)
            to = (at[0] + math.cos(turn) * 0.056, at[1] + math.sin(turn) * 0.056)
            card.twig(at, to, 0.003)
            at = to
            count, spin = rng.randint(5, 8), rng.uniform(0, math.tau)
            young = rng.random() < 0.15
            for i in range(count):
                b = spin + i / count * math.tau + rng.uniform(-0.25, 0.25)
                card.leaf((at[0] + math.cos(b) * 0.004, at[1] + math.sin(b) * 0.004), b, young, 0.85 + 0.1 * step)


def cord(card, rng, start, angle, length, thick, curl, young=False):
    """A shoot clothed in scale leaves: short overlapping lozenges along a curving line; -> the points it passes."""
    base = card.spec["young" if young else "colour"]
    light = rng.uniform(0.75, 1.25)
    steps = max(3, int(length / 0.006))
    at, points = start, [start]
    for i in range(steps):
        angle += curl / steps + rng.uniform(-0.09, 0.09)
        c, s = math.cos(angle), math.sin(angle)
        step, half = length / steps, thick / 2 * (1 - 0.45 * i / steps)
        to = (at[0] + c * step, at[1] + s * step)
        flank = half if i % 2 else -half
        shape = [at, (at[0] + c * step * 0.5 - s * half, at[1] + s * step * 0.5 + c * half), (to[0] + c * step * 0.4, to[1] + s * step * 0.4),
                 (at[0] + c * step * 0.5 + s * half, at[1] + s * step * 0.5 - c * half)]
        tone = light * rng.uniform(0.85, 1.15) * (1 + 0.22 * i / steps)
        card.pen.polygon([card.px(p) for p in shape], fill=tuple(min(255, int(v * tone)) for v in base) + (255,))
        n = (-s * flank / half * 0.5 + rng.uniform(-0.2, 0.2), c * flank / half * 0.5 + rng.uniform(-0.2, 0.2), 1.0)
        d = math.sqrt(sum(v * v for v in n))
        card.tilt.polygon([card.px(p) for p in shape], fill=tuple(int(127.5 + 127.5 * v / d) for v in n))
        at = to
        points.append(at)
    return points


def flat_spray(card, rng):
    """Leyland cypress: flat, fern-like sprays, branchlets in one plane either side of a stem."""
    for n in range(9):
        a = math.pi / 2 + (n % 5 - 2) * 0.55 + rng.uniform(-0.25, 0.25)
        start = (rng.uniform(-0.06, 0.06), (-0.17 if n < 5 else -0.05) + rng.uniform(-0.02, 0.03))
        reach = rng.uniform(0.26, 0.36) * (1 - 0.12 * abs(n % 5 - 2)) * (1 if n < 5 else 0.75)
        stem = cord(card, rng, start, a, reach, 0.006, rng.uniform(-0.5, 0.5))
        for k in range(2, len(stem) - 2, 2):
            t = k / len(stem)
            side = 1 if (k // 2) % 2 else -1
            branch = cord(card, rng, stem[k], a + side * rng.uniform(0.6, 0.95), rng.uniform(0.04, 0.09) * (1.15 - t), 0.0048, -side * 0.3, t > 0.75)
            for m in range(2, len(branch) - 1, 3):
                cord(card, rng, branch[m], a + side * rng.uniform(0.1, 0.5) + (0.7 if m % 2 else -0.3) * side, rng.uniform(0.012, 0.028), 0.0038, 0.0, t > 0.6)


def twisted_spray(card, rng):
    """Juniperus chinensis Kaizuka: a flame of crowded cord-like shoots, all twisting the same way as they rise."""
    for n in range(64):
        t = rng.random()
        start = (rng.gauss(0, 0.035 * (1 - 0.6 * t)), -0.17 + 0.25 * t)
        a = math.pi / 2 + rng.uniform(-0.75, 0.75) * (1 - 0.5 * t)
        stem = cord(card, rng, start, a, rng.uniform(0.05, 0.12), 0.0075, rng.uniform(0.2, 1.0), rng.random() < 0.22)
        for k in range(3, len(stem) - 2, 4):
            cord(card, rng, stem[k], a + rng.uniform(-0.8, 0.8), rng.uniform(0.02, 0.045), 0.0055, 0.6)


def pictures(key, seed):
    """-> (colour atlas, normal atlas, mean colour, covered share): 2 x 2 variants of 256 px."""
    spec, rng = SPECIES[key], random.Random(seed)
    draw = {"elliptic": elliptic, "obovate-rosette": rosette, "flat-scale-spray": flat_spray, "twisted-scale-spray": twisted_spray}[spec["shape"]]
    colour, normal = Image.new("RGBA", (SIZE * 2, SIZE * 2)), Image.new("RGB", (SIZE * 2, SIZE * 2))
    for k in range(4):
        card = Card(spec, rng)
        draw(card, rng)
        at = (k % 2 * SIZE, k // 2 * SIZE)
        colour.paste(card.colour.resize((SIZE, SIZE), Image.LANCZOS), at)
        normal.paste(card.normal.resize((SIZE, SIZE), Image.LANCZOS), at)
    total, weight, data = [0, 0, 0], 0, list(colour.getdata())
    for p in data[::5]:
        if p[3] > 127:
            total = [a + b for a, b in zip(total, p[:3])]
            weight += 1
    mean = tuple(int(v / weight) for v in total)
    # Transparent pixels take the leaf colour: black ones would darken every leaf's edge in the smaller mip levels.
    behind = Image.new("RGBA", colour.size, mean + (0,))
    colour = Image.composite(colour, behind, colour.getchannel("A").point(lambda a: 255 if a else 0))
    return colour, normal, mean, weight / len(data[::5])
