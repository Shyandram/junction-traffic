"""Cuts the buildings of a place out of one PLATEAU CityGML tile (3D都市モデル, 国土交通省; bldg, spec 5).

python3 -I plateau-cut.py TILE.gml OUT_DIR --box minlat,minlon,maxlat,maxlon --shapes minlat,minlon,maxlat,maxlon

buildings.json: of every building with its middle in --box: the roof outline (LOD0), the height of the LOD1 block over its base,
the measured (highest) height, the storeys and the use. shapes.json: of those with their middle in --shapes, the LOD2 roof and wall
surfaces (of what stands on the roofs, those of SMALL_M2 and over), as vertices in 1e-7 degrees and centimetres over the base. Heights are over each building's own base: the simulated ground
is flat. No textures are read.
"""
import argparse, collections, hashlib, json, os
import xml.etree.ElementTree as ET

B, G = "{http://www.opengis.net/citygml/building/2.0}", "{http://www.opengis.net/gml}"
SMALL_M2 = 0.5


def ring(element):
    v = [float(x) for x in element.find(f"{G}LinearRing/{G}posList").text.split()]
    points = [tuple(v[i:i + 3]) for i in range(0, len(v), 3)]
    return points[:-1] if points[0] == points[-1] else points


def polygons(element):
    for p in element.iter(f"{G}Polygon"):
        yield [ring(p.find(f"{G}exterior"))] + [ring(hole) for hole in p.findall(f"{G}interior")]


def area(points):
    k = 0.8125  # cos of 35.67 degrees: enough to rank outlines by size
    return abs(sum(a[1] * b[0] - b[1] * a[0] for a, b in zip(points, points[1:] + points[:1]))) * k / 2


def square_metres(points):
    p, n = [(v[1] * 111320 * 0.8125, v[0] * 110950, v[2]) for v in points], [0, 0, 0]
    for a, b in zip(p, p[1:] + p[:1]):
        for i, (j, k) in enumerate(((1, 2), (2, 0), (0, 1))):
            n[i] += (a[j] - p[0][j]) * (b[k] - p[0][k]) - (b[j] - p[0][j]) * (a[k] - p[0][k])
    return sum(v * v for v in n) ** 0.5 / 2


def main():
    p = argparse.ArgumentParser()
    p.add_argument("tile"); p.add_argument("out"); p.add_argument("--box"); p.add_argument("--shapes")
    a = p.parse_args()
    box, near = [[float(v) for v in text.split(",")] for text in (a.box, a.shapes)]
    inside = lambda c, b: b[0] <= c[0] <= b[2] and b[1] <= c[1] <= b[3]
    rows, shapes, stats = [], {}, collections.Counter()
    for _, building in ET.iterparse(a.tile):
        if building.tag == "{http://www.opengis.net/citygml/appearance/2.0}appearanceMember" or building.tag.endswith("}Appearance"):
            building.clear()
        if building.tag != f"{B}Building":
            continue
        outlines = sorted(polygons(building.find(f"{B}lod0RoofEdge")), key=lambda q: -area(q[0]))
        outline = outlines[0][0]
        middle = [sum(v[i] for v in outline) / len(outline) for i in (0, 1)]
        if not inside(middle, box):
            building.clear(); continue
        text = lambda tag: (building.findtext(f"{B}{tag}") or "").strip()
        z = [v[2] for q in polygons(building.find(f"{B}lod1Solid")) for v in q[0]]
        base, name = min(z), building.get(f"{G}id")
        stats["more_than_one_outline"] += len(outlines) > 1
        stats["courtyards_left_out"] += sum(len(q) - 1 for q in outlines[:1])
        storeys, measured = text("storeysAboveGround"), float(text("measuredHeight") or -9999)
        rows.append({"id": name, "use": text("usage"), "height_m": round(max(z) - base, 1), **({"top_m": measured} if measured > 0 else {}),
                     **({"floors": int(storeys)} if storeys.isdigit() and 0 < int(storeys) < 200 else {}), "base_m": round(base, 1),
                     "ring": [[round(v[1], 7), round(v[0], 7)] for v in outline]})
        if inside(middle, near):
            index, vertices, faces = {}, [], {"roof": [], "wall": []}
            origin = [round(middle[1] * 1e7), round(middle[0] * 1e7)]

            def at(v):
                key = (round(v[1] * 1e7) - origin[0], round(v[0] * 1e7) - origin[1], round((v[2] - base) * 100))
                if key not in index:
                    index[key] = len(index); vertices.extend(key)
                return index[key]
            kinds = [(kind, q) for part in building.findall(f"{B}boundedBy") for tag, kind in (("RoofSurface", "roof"), ("WallSurface", "wall"))
                     for surface in part.findall(f"{B}{tag}") for q in polygons(surface)]
            kinds += [("roof", q) for part in building.findall(f"{B}outerBuildingInstallation") for q in polygons(part)
                      if square_metres(q[0]) >= SMALL_M2]
            for kind, q in kinds:
                stats["holes_left_out"] += len(q) - 1
                f = [at(v) for v in q[0]]
                f = [v for i, v in enumerate(f) if v != f[i - 1]]
                if len(f) >= 3:
                    faces[kind].append(f); stats[kind] += 1; stats["triangles"] += len(f) - 2
            shapes[name] = {"o": origin, "v": vertices, **faces}
        building.clear()
    source = hashlib.sha256(open(a.tile, "rb").read()).hexdigest()
    for name, body in (("buildings", {"buildings": rows}), ("shapes", {"shapes": shapes})):
        text = json.dumps({"tile_sha256": source, **body}, ensure_ascii=False, separators=(",", ":"))
        with open(os.path.join(a.out, f"{name}.json"), "w") as f:
            f.write(text)
        print(name, len(rows) if name == "buildings" else len(shapes), len(text.encode()), hashlib.sha256(text.encode()).hexdigest())
    print(dict(stats))


main()
