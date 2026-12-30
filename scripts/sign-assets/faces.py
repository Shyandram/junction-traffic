#!/usr/bin/env python3
"""Builds studio/js/render/sign-faces.js: sign faces as vector paths taken from the official drawings, and the lettering.
python3 -I faces.py <documents> <chrome-headless-shell> <repo> <work>. Needs PIL, pdftoppm, pdftocairo and ghostscript.
<documents> holds what was downloaded (URLs in studio/assets/SIGNS.md): tw/artNN.bin (PDF figures of 道路交通標誌標線號誌設置規則),
uk/{regulatory,speed,buscyc}.zip (DfT EPS drawings), us/Regulatory.pdf (FHWA Standard Highway Signs 2004), fonts/*.ttf.
Every face is stored 1000 units wide. Taiwan's figures are raster at about 600 dpi, so they are traced; the others are paths."""
import json, os, re, subprocess, sys, zipfile
import xml.etree.ElementTree as ET
from PIL import Image, ImageFilter

DOCS, CHROME, REPO, WORK = [os.path.abspath(p) for p in sys.argv[1:5]]
os.makedirs(WORK, exist_ok=True)
SVG, XL = "{http://www.w3.org/2000/svg}", "{http://www.w3.org/1999/xlink}href"


def run(*args, **kw):
    return subprocess.run(["nice", "-n", "19", *args], check=True, capture_output=True, **kw)


# --- SVG (pdftocairo output) -------------------------------------------------------------------

def matrix(s):
    m = re.match(r"matrix\(([^)]*)\)", s or "")
    return [float(v) for v in m.group(1).split(",")] if m else [1, 0, 0, 1, 0, 0]


def mul(a, b):
    return [a[0] * b[0] + a[2] * b[1], a[1] * b[0] + a[3] * b[1], a[0] * b[2] + a[2] * b[3], a[1] * b[2] + a[3] * b[3],
            a[0] * b[4] + a[2] * b[5] + a[4], a[1] * b[4] + a[3] * b[5] + a[5]]


def commands(d, m):
    out = []
    for token in re.findall(r"[MLCZ]|-?[\d.]+(?:e-?\d+)?", d):
        if token.isalpha():
            out.append((token, []))
        else:
            out[-1][1].append(float(token))
    return [(c, [(m[0] * v[i] + m[2] * v[i + 1] + m[4], m[1] * v[i] + m[3] * v[i + 1] + m[5]) for i in range(0, len(v), 2)]) for c, v in out]


def hexa(c):
    m = re.match(r"rgb\(([^)]*)\)", c or "")
    return "#000000" if not m else "#" + "".join("%02x" % round(float(v.strip().rstrip("%")) * 2.55) for v in m.group(1).split(","))


def fills(path):
    """Filled shapes in drawing order: (colour, commands, rule). Strokes (the drawings' dimension lines) are left out."""
    root = ET.parse(path).getroot()
    ids = {e.get("id"): e for e in root.iter() if e.get("id")}
    out = []

    def walk(e, m, fill):
        tag = e.tag.replace(SVG, "")
        if tag in ("defs", "clipPath", "mask", "symbol"):
            return
        m, fill = mul(m, matrix(e.get("transform"))), e.get("fill", fill)
        if tag == "use":
            ref = ids[e.get(XL)[1:]]
            at = mul(m, [1, 0, 0, 1, float(e.get("x", 0)), float(e.get("y", 0))])
            for c in ([ref] if ref.tag == SVG + "path" else list(ref)):
                walk(c, at, fill)
        elif tag == "path" and fill != "none" and e.get("d"):
            cmds = commands(e.get("d"), m)
            if any(q for _, q in cmds):
                out.append((hexa(fill), cmds, e.get("fill-rule") or "nonzero"))
        for c in list(e):
            walk(c, m, fill)

    for c in list(root):
        walk(c, [1, 0, 0, 1, 0, 0], None)
    return out


def bounds(cmds):
    xs = [p[0] for _, q in cmds for p in q]
    ys = [p[1] for _, q in cmds for p in q]
    return min(xs), min(ys), max(xs), max(ys)


def face(shapes, box, least=4):
    """The shapes wholly inside box, 1000 units wide: [height, [[colour, path], ...]]. Shapes smaller than `least` units are dropped."""
    x0, y0, x1, y1 = box
    k = 1000 / (x1 - x0)
    out = []
    for colour, cmds, _ in shapes:
        a, b, c, d = bounds(cmds)
        # hairlines of the dimensions are thinner than any part of a sign; their arrowheads and letters are smaller
        if a < x0 - 1 or b < y0 - 1 or c > x1 + 1 or d > y1 + 1 or min(c - a, d - b) * k < 4 or max(c - a, d - b) * k < least:
            continue
        pts = [p for _, q in cmds for p in q]
        area = abs(sum(px * qy - qx * py for (px, py), (qx, qy) in zip(pts, pts[1:] + pts[:1]))) / 2
        round_about = sum(((px - qx) ** 2 + (py - qy) ** 2) ** 0.5 for (px, py), (qx, qy) in zip(pts, pts[1:] + pts[:1]))
        if area * 2 / (round_about or 1) * k < 2.5:  # a leader line at a slant: long, with next to no width
            continue
        out.append([colour, "".join(op + " ".join("%d %d" % (round((x - x0) * k), round((y - y0) * k)) for x, y in q) for op, q in cmds)])
    return [round((y1 - y0) * k), out]


def largest(shapes):
    return max((bounds(s[1]) for s in shapes), key=lambda b: (b[2] - b[0]) * (b[3] - b[1]))


# --- tracing the Taiwanese figures -------------------------------------------------------------

PALETTE = {"#000000": (0, 0, 0), "#fe0000": (254, 0, 0), "#004a96": (0, 74, 150), "#ffffff": (255, 255, 255)}


def classify(pixel):
    r, g, b = pixel[:3]
    if max(r, g, b) - min(r, g, b) < 30:  # grey: the dimension lines; dark and light greys are edges of black and white
        return "#000000" if r < 90 else "#ffffff"
    return min(PALETTE, key=lambda c: sum((p - q) ** 2 for p, q in zip(PALETTE[c], (r, g, b))))


def loops(mask, w, h):
    """Boundaries of the set pixels as closed loops of pixel corners."""
    edges = {}
    at = lambda x, y: 0 <= x < w and 0 <= y < h and mask[y * w + x]
    for y in range(h):
        for x in range(w):
            if not mask[y * w + x]:
                continue
            for dx, dy, a, b in ((0, -1, (x, y), (x + 1, y)), (1, 0, (x + 1, y), (x + 1, y + 1)),
                                 (0, 1, (x + 1, y + 1), (x, y + 1)), (-1, 0, (x, y + 1), (x, y))):
                if not at(x + dx, y + dy):
                    edges.setdefault(a, []).append(b)
    out = []
    while edges:
        start = next(iter(edges))
        loop, here = [start], start
        while True:
            here2 = edges[here].pop()
            if not edges[here]:
                del edges[here]
            here = here2
            if here == start:
                break
            loop.append(here)
        out.append(loop)
    return out


def simplify(points, tolerance):
    """Ramer-Douglas-Peucker on a closed loop, after a running mean that takes the pixel staircase out."""
    n = len(points)
    if n < 12:
        return points
    smooth = [(sum(points[(i + k) % n][0] for k in range(-2, 3)) / 5, sum(points[(i + k) % n][1] for k in range(-2, 3)) / 5) for i in range(n)]
    keep = {0, n // 2}
    stack = [(0, n // 2), (n // 2, n)]
    while stack:
        i, j = stack.pop()
        (ax, ay), (bx, by) = smooth[i], smooth[j % n]
        length = ((bx - ax) ** 2 + (by - ay) ** 2) ** 0.5 or 1
        far, worst = None, tolerance
        for k in range(i + 1, j):
            d = abs((bx - ax) * (smooth[k][1] - ay) - (by - ay) * (smooth[k][0] - ax)) / length
            if d > worst:
                far, worst = k, d
        if far is not None:
            keep.add(far)
            stack += [(i, far), (far, j)]
    return [smooth[k] for k in sorted(keep)]


def opened(bits, w, h, size):
    """Without anything thinner than `size` pixels (the dimension lines that touch or cross a sign)."""
    image = Image.frombytes("L", (w, h), bytes(255 * b for b in bits)).filter(ImageFilter.MinFilter(size)).filter(ImageFilter.MaxFilter(size))
    return bytearray(1 if v else 0 for v in image.tobytes())


def closed(bits, w, h, size):
    """With the gaps that dimension lines cut across a colour filled again."""
    image = Image.frombytes("L", (w, h), bytes(255 * b for b in bits)).filter(ImageFilter.MaxFilter(size)).filter(ImageFilter.MinFilter(size))
    return bytearray(1 if v else 0 for v in image.tobytes())


def trace(name, pdf, page, rect):
    """rect: the figure's box on the page, in points."""
    out = os.path.join(WORK, name)
    px = lambda v: str(int(v * 600 / 72))
    run("pdftoppm", "-r", "600", "-png", "-singlefile", "-f", str(page), "-l", str(page), "-x", px(rect[0]), "-y", px(rect[1]),
        "-W", px(rect[2] - rect[0]), "-H", px(rect[3] - rect[1]), pdf, out)
    image = Image.open(out + ".png").convert("RGB")
    w, h = image.size
    colours = [classify(p) for p in image.getdata()]
    # The sign is the largest connected coloured (or black) area; what it encloses belongs to it.
    coloured = opened([c != "#ffffff" for c in colours], w, h, 11)
    seen, best = bytearray(w * h), []
    for seed in range(w * h):
        if seen[seed] or not coloured[seed]:
            continue
        seen[seed] = 1
        part, stack = [], [seed]
        while stack:
            i = stack.pop()
            part.append(i)
            for j in (i - 1, i + 1, i - w, i + w):
                if 0 <= j < w * h and not seen[j] and coloured[j]:
                    seen[j] = 1
                    stack.append(j)
        if len(part) > len(best):
            best = part
    body = bytearray(w * h)
    for i in best:
        body[i] = 1
    outline = max(loops(body, w, h), key=len)
    xs, ys = [p[0] for p in outline], [p[1] for p in outline]
    x0, y0, x1, y1 = min(xs), min(ys), max(xs), max(ys)
    k = 1000 / (x1 - x0)
    d = lambda rings: "".join("M" + "L".join("%d %d" % (round((x - x0) * k), round((y - y0) * k)) for x, y in r) + "Z" for r in rings)
    # Inside the outline: white underneath, each colour over it with its holes.
    inside = bytearray(w * h)
    ring = simplify(outline, 1.2)
    for y in range(y0, y1):
        cross = sorted(ax + (y + 0.5 - ay) * (bx - ax) / (by - ay) for (ax, ay), (bx, by) in zip(outline, outline[1:] + outline[:1]) if (ay > y + 0.5) != (by > y + 0.5))
        for a, b in zip(cross[::2], cross[1::2]):
            for x in range(int(a), int(b)):
                inside[y * w + x] = 1
    layers = [["#ffffff", d([ring])]]
    for colour in ("#fe0000", "#004a96", "#000000"):
        mask = opened([inside[i] and colours[i] == colour for i in range(w * h)], w, h, 7)
        if colour != "#000000":
            mask = closed(mask, w, h, 9)
        span = lambda r, i: max(p[i] for p in r) - min(p[i] for p in r)
        rings = [simplify(r, 1.2) for r in loops(mask, w, h) if max(span(r, 0), span(r, 1)) >= 20]  # specks are the figures' lettering
        if rings:
            layers.append([colour, d(rings)])
    return [round((y1 - y0) * k), layers]


# --- lettering ---------------------------------------------------------------------------------

def glyphs(font, chars, key):
    """Chrome prints each character; pdftocairo gives its outline. {char: [advance, path]} in 1000 units to the em."""
    size, cell, per_row = 100, 160, 10
    pt = 0.75  # CSS px to PDF points
    css = f'@font-face{{font-family:g;src:url("file://{font}")}}body{{margin:0;font:700 {size}px g;font-weight:700}}span{{position:absolute;line-height:1;white-space:pre}}'
    pages = []
    widths = {}
    for start in range(0, len(chars), 100):
        part = chars[start:start + 100]
        spans = "".join(f'<span style="left:{(i % per_row) * cell + 20}px;top:{(i // per_row) * cell + 20}px">&#{ord(c)};</span>' for i, c in enumerate(part))
        html = os.path.join(WORK, f"{key}{start}.html")
        open(html, "w").write(f'<!doctype html><meta charset="utf-8"><style>@page{{size:{cell * per_row + 40}px {cell * 10 + 40}px;margin:0}}{css}</style><body>{spans}<pre id="w" style="display:none"></pre>'
                              '<script>document.fonts.ready.then(()=>{const c=document.createElement("canvas").getContext("2d");c.font="700 100px g";'
                              f'document.getElementById("w").textContent=JSON.stringify({json.dumps([c for c in part])}.map(t=>c.measureText(t).width))}})</script>')
        dom = run(CHROME, "--no-sandbox", "--allow-file-access-from-files", "--virtual-time-budget=5000", "--dump-dom", "file://" + html).stdout.decode()
        widths.update(zip(part, json.loads(re.search(r'<pre id="w"[^>]*>([^<]*)</pre>', dom).group(1))))
        pdf = html[:-4] + "pdf"
        run(CHROME, "--no-sandbox", "--allow-file-access-from-files", "--virtual-time-budget=5000", "--no-pdf-header-footer", "--print-to-pdf=" + pdf, "file://" + html)
        svg = html[:-4] + "svg"
        run("pdftocairo", "-svg", "-f", "1", "-l", "1", pdf, svg)
        pages.append((part, svg))
    out = {}
    for part, svg in pages:
        shapes = [s for s in fills(svg) if s[0] != "#ffffff"]
        for i, c in enumerate(part):
            left, top = ((i % per_row) * cell + 20) * pt, ((i // per_row) * cell + 20) * pt
            mine = [s for s in shapes if (lambda b: left - cell * pt * 0.2 <= (b[0] + b[2]) / 2 < left + cell * pt * 0.8 and top - 10 <= (b[1] + b[3]) / 2 < top + cell * pt - 10)(bounds(s[1]))]
            k = 1000 / (size * pt)
            path = "".join(op + " ".join("%d %d" % (round((x - left) * k), round((y - top) * k)) for x, y in q) for _, cmds, _ in mine for op, q in cmds)
            out[c] = [round(widths[c] * 10), path]
    return out


# --- the faces ---------------------------------------------------------------------------------

faces = {}
tw = lambda n: os.path.join(DOCS, "tw", f"art{n}.bin")
for name, article, page, rect in [("tw_stop", 58, 1, (250, 143, 371, 266)), ("tw_give_way", 59, 1, (237, 333, 372, 436)),
                                  ("tw_oneway_side", 63, 1, (210, 164, 385, 265)), ("tw_oneway", 63, 1, (235, 308, 360, 428)),
                                  ("tw_no_entry", 73, 1, (221, 253, 360, 387)), ("tw_no_moto", 73, 2, (214, 404, 353, 542)),
                                  ("tw_no_right", 74, 1, (244, 195, 351, 301)), ("tw_no_left", 74, 1, (256, 330, 350, 424)),
                                  ("tw_no_u_turn", 75, 1, (196, 541, 306, 651)),
                                  ("tw_speed", 85, 1, (205, 512, 389, 695))]:
    faces[name] = trace(name, tw(article), page, rect)
# The speed figure's "60" is an example: keep the ring and the disc, the number is set at run time.
faces["tw_speed"][1] = [[c, "".join(r for r in re.findall(r"M[^M]*", d) if c != "#000000")] for c, d in faces["tw_speed"][1] if c != "#000000"]

uk = {"601.1": "uk_stop", "602": "uk_give_way", "606": "uk_ahead_from_left", "611.1": "uk_mini_roundabout", "612": "uk_no_right",
      "613": "uk_no_left", "616": "uk_no_entry", "652": "uk_oneway", "625.1": "uk_625_1", "951": "uk_no_cycling",
      "670V20": "uk_speed_20", "670V30": "uk_speed_30", "670": "uk_speed_ring"}
for archive in ("regulatory", "speed", "buscyc"):
    z = zipfile.ZipFile(os.path.join(DOCS, "uk", archive + ".zip"))
    for member in z.namelist():
        stem, ext = os.path.splitext(os.path.basename(member))
        if stem in uk and ext.lower() == ".eps" and uk[stem] not in faces:
            base = os.path.join(WORK, uk[stem])
            open(base + ".eps", "wb").write(z.read(member))
            run("gs", "-q", "-dSAFER", "-dBATCH", "-dNOPAUSE", "-dEPSCrop", "-sDEVICE=pdfwrite", "-o", base + ".pdf", base + ".eps")
            run("pdftocairo", "-svg", base + ".pdf", base + ".svg")
            shapes = fills(base + ".svg")
            faces[uk[stem]] = face(shapes, largest(shapes))
# 670's "40" is an example as well.
faces["uk_speed_ring"][1] = [s for s in faces["uk_speed_ring"][1] if s[0] != "#000000"]

for name, page, box in [("us_stop", 1, (117, 70, 495, 448)), ("us_yield", 2, (108, 92, 504, 433)), ("us_speed", 12, (153, 75, 459, 458)),
                        ("us_no_right", 23, (153, 124, 459, 430)), ("us_no_left", 25, (153, 126, 459, 432)),
                        ("us_no_entry", 75, (107, 123, 503, 519)), ("us_oneway_right", 88, (119, 109, 493, 219))]:
    svg = os.path.join(WORK, name + ".svg")
    run("pdftocairo", "-svg", "-f", str(page), "-l", str(page), os.path.join(DOCS, "us", "Regulatory.pdf"), svg)
    faces[name] = face(fills(svg), box, 45)
# R2-1's "50" is an example: the digits sit below y = 590.
faces["us_speed"][1] = [s for s in faces["us_speed"][1] if s[0] != "#1f1917" or min(int(v) for v in re.findall(r"-?\d+", s[1])[1::2]) < 590]

names = set("停讓除外禁止直行左右轉時段巷弄路街")
for folder in [os.path.join(REPO, "research/fixtures", f) for f in os.listdir(os.path.join(REPO, "research/fixtures")) if f.startswith("place-")] + [os.path.join(REPO, "studio/fixtures")]:
    for f in os.listdir(folder):
        if not f.endswith(".json"):
            continue
        data = json.load(open(os.path.join(folder, f)))
        for e in data.get("elements", []) if isinstance(data, dict) else []:
            tags = e.get("tags") or {}
            if "highway" in tags:
                names.update(c for c in tags.get("name", "") if ord(c) >= 0x2E80)
latin = glyphs(os.path.join(DOCS, "fonts", "Overpass.ttf"), [chr(c) for c in range(32, 127)] + list("’é–"), "latin")
cjk = glyphs(os.path.join(DOCS, "fonts", "NotoSansTC.ttf"), sorted(names), "cjk")

out = os.path.join(REPO, "studio/js/render/sign-faces.js")
with open(out, "w") as f:
    f.write("// Built by scripts/sign-assets/faces.py; do not edit. Faces: paths from the official drawings, 1000 units wide, [height, [colour, path][]].\n"
            "// Lettering: {char: [advance, path]}, 1000 units to the em; LATIN is Overpass Bold, CJK Noto Sans TC Bold (both SIL OFL 1.1,\n"
            "// studio/assets/SIGNS.md), CJK only for the characters of the places shipped here.\n")
    for key, value in (("FACES", faces), ("LATIN", latin), ("CJK", cjk)):
        f.write(f"export const {key} = {json.dumps(value, ensure_ascii=False, separators=(',', ':'))};\n")
print(os.path.getsize(out), "bytes;", len(faces), "faces,", len(latin), "latin,", len(cjk), "cjk")
print({n: (v[0], len(v[1])) for n, v in faces.items()})
