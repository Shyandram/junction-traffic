"""Vehicles an hour at road detectors by hour of a weekday, from a JARTIC 断面交通量情報 file (a month of 5-minute rows, one direction each).

  python3 -I research/jartic-volume-hours.py FILE.zip POINT[,POINT...] HOLIDAYS(YYYY-MM-DD,...) DATE_OF_USE > volumes.json

Each day's hour is the mean of its rows times 12 (rows may be missing; an hour with fewer than 6 is left out); given are the median, the
lowest and the highest day.
"""
import datetime, hashlib, io, json, statistics, sys, zipfile

path, wanted, holidays, used = sys.argv[1], sys.argv[2].split(","), set(sys.argv[3].split(",")), sys.argv[4]
points, table = {}, {}
with zipfile.ZipFile(path) as archive:
    name = next(n for n in archive.namelist() if n.endswith(".csv"))
    with archive.open(name) as raw:
        text = io.TextIOWrapper(raw, encoding="cp932", errors="replace")
        next(text)
        for line in text:
            if line.split(",", 3)[2] not in wanted:
                continue
            p = line.rstrip("\r\n").split(",")
            at = datetime.datetime.strptime(p[0], "%Y/%m/%d %H:%M")
            if p[7] and at.weekday() < 5 and at.strftime("%Y-%m-%d") not in holidays:
                points[p[2]] = {"name": p[3], "link": "-".join(p[4:7]), "metres_before_link_end": int(p[8]) * 10}
                table.setdefault(p[2], {}).setdefault(at.hour, {}).setdefault(at.date(), []).append(int(p[7]))
with open(path, "rb") as f:
    sha = hashlib.file_digest(f, "sha256").hexdigest()
head = {"source": "公益財団法人日本道路交通情報センター（JARTIC） 断面交通量情報", "url": "https://www.jartic.or.jp/service/opendata/", "file": name,
        "archive_sha256": sha, "used": used, "terms": "https://www.jartic.or.jp/d/opendata/riyou_kiyaku.pdf (compatible with CC BY 4.0)",
        "edited": "vehicles an hour over weekdays, by research/jartic-volume-hours.py", "holidays_left_out": sorted(holidays),
        "warning": "Collected by machine; detectors under repair or at fault may give wrong values (its own manual)."}
rows = []
for key in wanted:
    hours = []
    for hour, days in sorted(table[key].items()):
        values = [12 * statistics.mean(v) for v in days.values() if len(v) >= 6]
        if values:
            hours.append([hour, len(values), *(round(f(values)) for f in (statistics.median, min, max))])
    rows.append(f'  "{key}": ' + json.dumps({**points[key], "columns": ["hour", "days", "median", "low", "high"], "hours": hours}, ensure_ascii=False))
print(json.dumps(head, ensure_ascii=False, indent=1)[:-2] + ',\n "points": {\n' + ",\n".join(rows) + "\n }\n}")
