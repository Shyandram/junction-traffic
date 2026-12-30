# left-wait-measure.py CASEDIR CLI : the case of left-wait-a05.mjs run with the boxes, without them, and with boxes nobody is
# sent into (same code path as with them), one line each. Counted after the first 100 s cycle.
import json, math, os, shutil, subprocess, sys
case, cli = sys.argv[1], sys.argv[2]
info = json.load(open(case + "/case.json"))
def body_in_box(a):
    x, y = a["position_m"][:2]; yaw = a.get("yaw_rad", a.get("yaw"))
    if yaw is None:
        yaw = math.atan2(a["velocity_mps"][1], a["velocity_mps"][0])
    h = a["length_m"] / 2
    pts = [(x + math.cos(yaw) * k * h, y + math.sin(yaw) * k * h) for k in (-0.9, -0.5, 0, 0.5, 0.9)]
    for b in info["boxes"]:
        path = info["paths"][b["movement_id"]]; s = 0; samples = []
        for p, q in zip(path, path[1:]):
            d = math.hypot(q[0] - p[0], q[1] - p[1])
            for i in range(int(d / 0.25) + 1):
                at = s + i * 0.25
                if b["from_s_m"] + 1.2 <= at <= b["line_s_m"] and i * 0.25 <= d:
                    samples.append((p[0] + (q[0] - p[0]) * i * 0.25 / d, p[1] + (q[1] - p[1]) * i * 0.25 / d))
            s += d
        if any(math.hypot(px - sx, py - sy) < 0.8 for px, py in pts for sx, sy in samples):
            return True
    return False
for arm in ("with", "without", "closed"):
    d = f"{case}-{arm}"
    shutil.rmtree(d, ignore_errors=True); shutil.copytree(case, d)
    if arm == "without":
        m = json.load(open(d + "/manifest.json")); del m["closed_loop"]["behaviour"]; json.dump(m, open(d + "/manifest.json", "w"))
    if arm == "closed":  # same code path as "with", a box nobody is ever sent into
        m = json.load(open(d + "/manifest.json"))
        for b in m["closed_loop"]["behaviour"]["left_wait"]["boxes"]: b["through_signal_group_id"] = "cross"
        json.dump(m, open(d + "/manifest.json", "w"))
    p = subprocess.Popen([cli, d], stdout=subprocess.PIPE, text=True)
    left_out = {info["out"][i] for i in info["lefts"]}; thr_out = {info["out"][i] for i in info["throughs"]}
    moved = {}; served = {"left": set(), "through": set()}; contacts = set(); stuck = []; boxed = 0; ev = {}; maxin = 0
    for line in p.stdout:
        r = json.loads(line)
        if r.get("type") != "frame": continue
        o = r["observation"]; t = o["tick"]
        for e in r["events"]:
            ev[e["type"]] = ev.get(e["type"], 0) + 1
            if e["type"] == "movement_enter": moved[e["agent_id"]] = e["movement_id"]
            if e["type"] == "contact": contacts.add(tuple(sorted([e.get("agent_id", ""), e.get("other_id", e.get("reason", ""))])))
            if e["type"] == "lane_enter" and t > 1000 and moved.get(e["agent_id"]):
                mv = moved.get(e["agent_id"])
                if mv in info["lefts"] and e["lane_id"] == info["out"][mv]: served["left"].add(e["agent_id"])
                if mv in info["throughs"] and e["lane_id"] == info["out"][mv]: served["through"].add(e["agent_id"])
        if t % 1000 == 570 and t > 1000:
            inbox = [a["id"] for a in o["agents"] if body_in_box(a) and moved.get(a["id"]) not in info["cross"]]
            stuck += inbox
        if t % 1000 == 345:
            maxin = max(maxin, sum(body_in_box(a) and math.hypot(*a["velocity_mps"][:2]) < 0.2 for a in o["agents"]))
    p.wait()
    secs = max(1, (t - 1000) / 10)
    print(os.path.basename(case), arm, json.dumps({"left_h": round(len(served["left"]) * 3600 / secs), "through_h": round(len(served["through"]) * 3600 / secs),
        "in_box_at_cross_green": len(stuck), "waiting_in_boxes_at_end_of_through": maxin, "contacts": len(contacts), "secs": secs, "violations": ev.get("vehicle_signal_violation", 0), "rc": p.returncode}))
