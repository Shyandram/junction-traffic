"""Cuts the police traffic rules of a box out of a JARTIC 交通規制情報 file (拡張版標準フォーマット k_2.1), any prefecture of Japan.

  python3 -I research/jartic-rules-cut.py FILE.zip SOUTH,WEST,NORTH,EAST DATE_OF_USE > rules.json

A rule is kept when its place lies in the box, its line crosses it or its area reaches into it. Of a long line only the points in the box
and the one before and after stay. Parking rules are left out. The words are the file's own; only the names of the fields are ours.
"""
import csv, hashlib, io, json, re, sys, zipfile

# 共通規制種別コード left out: parking and standing (65-75, 100-102, 115, 116) and rules for pavements (81-84, 86-91, 117).
LEFT_OUT = {str(c) for c in (*range(65, 76), *range(81, 85), *range(86, 92), 100, 101, 102, 115, 116, 117)}
POINT = re.compile(r"(-?\d+\.\d+)\s+(-?\d+\.\d+)")
PLAIN = {"name": "県別規制種別名称", "decided": "意思決定改正日", "junction": "交差点名称(踏切名含む)", "speed_kph": "速度", "zone_30": "ゾーン30・ゾーン30プラス指定コード",
         "lanes": "車両通行帯数", "lane_words": "通行帯内容", "direction_words": "進行方向別通行区分", "length_m": "距離・延長", "side": "片側・両側コード",
         "one_way_code": "指定・禁止方向の別コード", "condition": "規制条件", "content": "規制内容", "note": "備考"}
PLACES = {"enters": "進入方向(座標)", "may_go": "指定する方向(座標)", "may_not_go": "禁止する方向(座標)"}


def points(text):
    """[[lat, lon], ...]; the file writes longitude first."""
    return [[float(b), float(a)] for a, b in POINT.findall(text)]


def crosses(p, q, box):
    """Whether the piece from p to q touches the box (Liang-Barsky)."""
    t0, t1 = 0.0, 1.0
    for a, d, low, high in ((p[0], q[0] - p[0], box[0], box[2]), (p[1], q[1] - p[1], box[1], box[3])):
        if d == 0:
            if not low <= a <= high:
                return False
            continue
        near, far = sorted(((low - a) / d, (high - a) / d))
        t0, t1 = max(t0, near), min(t1, far)
    return t0 <= t1


def holds(ring, p):
    inside = False
    for (y1, x1), (y2, x2) in zip(ring, ring[1:] + ring[:1]):
        if (y1 > p[0]) != (y2 > p[0]) and p[1] < x1 + (p[0] - y1) * (x2 - x1) / (y2 - y1):
            inside = not inside
    return inside


def cut(rows, box):
    kept = []
    for row in rows:
        if row["共通規制種別コード"] in LEFT_OUT:
            continue
        parts = []
        for section in row["規制場所の経度緯度"].split("/"):
            line = points(section)
            if row["点・線・面コード"] == "3" and holds(line, box[:2]):
                parts.append({"holds_the_box": True})
                continue
            if len(line) == 1 and crosses(line[0], line[0], box):
                parts.append(line)
                continue
            hit = [i for i in range(len(line) - 1) if crosses(line[i], line[i + 1], box)]
            runs = []
            for i in hit:
                if runs and runs[-1][1] == i:
                    runs[-1][1] = i + 1
                else:
                    runs.append([i, i + 1])
            parts += [line[a:b + 1] for a, b in runs]
        if not parts:
            continue
        out = {"code": int(row["共通規制種別コード"]), "kind": {"1": "point", "2": "line", "3": "area"}[row["点・線・面コード"]], "place": parts}
        out |= {key: row[name] for key, name in PLAIN.items() if row.get(name)}
        out |= {key: points(row[name]) for key, name in PLACES.items() if row.get(name)}
        for key, word in (("applies", "対象"), ("except", "除外")):
            sets = []
            for i in range(1, 6):
                hours = "規制時間" if word == "対象" else "除外時間"
                days = "規制曜日コード" if word == "対象" else "除外曜日コード"
                names = {"from_day": f"{word}期間{i}_開始", "to_day": f"{word}期間{i}_終了", "from": f"{hours}{i}_開始", "to": f"{hours}{i}_終了", "days": f"{days}{i}",
                         **{f"vehicles_{c}": f"{word}車両コード{i}_{c}" for c in "ABCD"}}
                one = {k: row[name] for k, name in names.items() if row.get(name)}
                if one:
                    sets.append(one)
            if sets:
                out[key] = sets
        kept.append(out)
    return sorted(kept, key=lambda r: (r["code"], json.dumps(r["place"])))


if __name__ == "__main__":
    path, box, used = sys.argv[1], [float(v) for v in sys.argv[2].split(",")], sys.argv[3]
    csv.field_size_limit(1 << 30)
    with zipfile.ZipFile(path) as archive:
        name = next(n for n in archive.namelist() if n.endswith(".csv"))
        with archive.open(name) as raw:
            rules = cut(csv.DictReader(io.TextIOWrapper(raw, encoding="cp932", errors="replace", newline="")), box)
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    head = {"source": "公益財団法人日本道路交通情報センター（JARTIC） 交通規制情報", "url": "https://www.jartic.or.jp/service/opendata/", "file": name,
            "archive_sha256": sha, "used": used, "terms": "https://www.jartic.or.jp/d/opendata/riyou_kiyaku.pdf (compatible with CC BY 4.0)",
            "edited": "cut to the box, parking and pavement rules left out, coded fields renamed, by research/jartic-rules-cut.py",
            "codes": "拡張版標準フォーマット説明書 k_2.1, 別記２ 共通コード表 (https://www.jartic.or.jp/d/opendata/typeD_kisei_73_k_2.1.pdf)",
            "warning": "The file may lag behind the road or hold errors; the signs on the road prevail (its own terms).", "box": box}
    print(json.dumps(head, ensure_ascii=False, indent=1)[:-2] + ',\n "rules": [\n  ' + ",\n  ".join(json.dumps(r, ensure_ascii=False) for r in rules) + "\n ]\n}")
