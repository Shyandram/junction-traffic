"""Cycle and splits of signal junctions by hour of a weekday, from a JARTIC 交差点制御情報 file (a month of 5-minute rows).

  python3 -I research/jartic-signal-hours.py FILE.zip JUNCTION[,JUNCTION...] HOLIDAYS(YYYY-MM-DD,...) DATE_OF_USE > signals.json

Per hour: the median over the rows of the month's weekdays (holidays out) and, as the spread, the lowest and highest value. Splits are % of
the cycle; what a split lets go is in `definition` (links in and out, from the definition file). The file names no yellow and no all-red.
"""
import datetime, hashlib, io, json, statistics, sys, zipfile


def rows(archive, word):
    name = next(n for n in archive.namelist() if word in n)
    with archive.open(name) as raw:
        text = io.TextIOWrapper(raw, encoding="cp932", errors="replace")
        next(text)
        for line in text:
            yield name, line.rstrip("\r\n").split(",")


def hours(table):
    """table: {hour: [[cycle, split 1..6], ...]} -> [{hour, rows, median, low, high}]"""
    out = []
    for hour, values in sorted(table.items()):
        columns = [[v for v in column if v is not None] for column in zip(*values)]
        columns = [c for c in columns if c]
        out.append({"hour": hour, "rows": len(values), "median": [statistics.median(c) for c in columns], "low": [min(c) for c in columns], "high": [max(c) for c in columns]})
    return out


if __name__ == "__main__":
    path, wanted, holidays, used = sys.argv[1], sys.argv[2].split(","), set(sys.argv[3].split(",")), sys.argv[4]
    tables, definitions, names = {j: {} for j in wanted}, {j: [] for j in wanted}, set()
    with zipfile.ZipFile(path) as archive:
        for name, p in rows(archive, "制御"):
            if p[2] in tables:
                names.add(name)
                at = datetime.datetime.strptime(p[0], "%Y/%m/%d %H:%M")
                if at.weekday() < 5 and at.strftime("%Y-%m-%d") not in holidays:
                    tables[p[2]].setdefault(at.hour, []).append([float(v) if v else None for v in p[3:10]])
        for name, p in rows(archive, "定義"):
            if p[2] in definitions:
                names.add(name)
                link = lambda k: "-".join(p[k:k + 3]) if p[k + 2] else None
                into, out = [link(5 + 3 * k) for k in range(8)], [link(29 + 3 * k) for k in range(8)]
                splits = [{"in": [into[k] for k in range(8) if p[53 + 16 * s + k] == "1"], "out": [out[k] for k in range(8) if p[61 + 16 * s + k] == "1"]} for s in range(6)]
                if splits not in definitions[p[2]]:
                    definitions[p[2]].append(splits)
    with open(path, "rb") as f:
        sha = hashlib.file_digest(f, "sha256").hexdigest()
    head = {"source": "公益財団法人日本道路交通情報センター（JARTIC） 交差点制御情報", "url": "https://www.jartic.or.jp/service/opendata/", "files": sorted(names),
            "archive_sha256": sha, "used": used, "terms": "https://www.jartic.or.jp/d/opendata/riyou_kiyaku.pdf (compatible with CC BY 4.0)",
            "edited": "median, lowest and highest value by hour over weekdays, by research/jartic-signal-hours.py", "holidays_left_out": sorted(holidays)}
    print(json.dumps(head, ensure_ascii=False, indent=1)[:-2] + ',\n "junctions": {\n' + ",\n".join(
        f'  "{j}": {{"definition": {json.dumps(definitions[j])},\n   "hours": [\n    ' + ",\n    ".join(json.dumps(h) for h in hours(tables[j])) + "]}" for j in wanted) + "\n }\n}")
