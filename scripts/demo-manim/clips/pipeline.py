"""Explainer: real map (OpenStreetMap) -> lanes and junctions -> vehicles (following, signal, lane change) -> replay."""
import numpy as np
from manim import (DashedLine, Dot, FadeIn, FadeOut, Line, Polygon, Rectangle, RoundedRectangle, VGroup, ValueTracker, Create,
                   LaggedStart, Transform, Write, linear, smooth, Triangle, DOWN, UP, LEFT, RIGHT, ManimColor)
from common import ACCENT, BG, INK, MUTED, PANEL, WARM, Explainer, text

ROAD = ManimColor("#2a333c")
CY = 0.7          # junction centre y
LANE = 0.4


def lane_y(index):   # eastbound: 0 inner, 1 outer (right-hand traffic: eastbound is south of the centre line)
    return CY - LANE * (0.5 + index)


def keyframe(frames):
    ts = [f[0] for f in frames]
    return lambda t: np.array([np.interp(t, ts, [f[1] for f in frames]), np.interp(t, ts, [f[2] for f in frames]), 0])


class Pipeline(Explainer):
    def construct(self):
        # 1. raw map lines
        title = self.title("從地圖到重播")
        raw = VGroup(
            Line([-6.5, CY, 0], [6.5, CY, 0], color=MUTED, stroke_width=3), Line([0, 3.2, 0], [0, -2.3, 0], color=MUTED, stroke_width=3),
            Line([-6.5, 2.4, 0], [-1.5, 1.1, 0], color=MUTED, stroke_width=2), Line([2, -2.3, 0], [4.5, CY, 0], color=MUTED, stroke_width=2),
            Line([3.2, 3.0, 0], [3.2, CY, 0], color=MUTED, stroke_width=2),
        )
        nodes = VGroup(*[Dot(p, radius=0.06, color=WARM) for p in ([0, CY, 0], [4.5, CY, 0], [3.2, CY, 0], [-1.5, 1.1, 0])])
        self.play(LaggedStart(*[Create(m) for m in raw], lag_ratio=0.25), run_time=2.0)
        self.play(FadeIn(nodes), run_time=0.5)
        self.caption("① 從 OpenStreetMap 取得真實的道路和路口位置")

        # 2. lanes and junction
        east = Rectangle(width=13, height=LANE * 4, fill_color=ROAD, fill_opacity=1, stroke_width=0).move_to([0, CY, 0])
        north = Rectangle(width=LANE * 4, height=5.5, fill_color=ROAD, fill_opacity=1, stroke_width=0).move_to([0, CY + 0.45, 0])
        centre_h = DashedLine([-6.5, CY, 0], [6.5, CY, 0], color=WARM, stroke_width=2, dash_length=0.2)
        lane_h = VGroup(*[DashedLine([-6.5, CY + s * LANE, 0], [6.5, CY + s * LANE, 0], color=MUTED, stroke_width=1.5, dash_length=0.15) for s in (-1, 1)])
        lane_v = VGroup(*[DashedLine([s * LANE, 3.2, 0], [s * LANE, -2.3, 0], color=MUTED, stroke_width=1.5, dash_length=0.15) for s in (-1, 1)])
        centre_v = DashedLine([0, 3.2, 0], [0, -2.3, 0], color=WARM, stroke_width=2, dash_length=0.2)
        junction_box = Rectangle(width=LANE * 4, height=LANE * 4, fill_color=ROAD, fill_opacity=1, stroke_width=0).move_to([0, CY, 0])
        roads = VGroup(east, north, junction_box, lane_h, lane_v, centre_h, centre_v)
        self.play(FadeOut(raw), FadeOut(nodes), FadeIn(roads), run_time=1.4)
        lights = {}
        spots = {"w": ([-0.95, CY - 0.8, 0]), "e": ([0.95, CY + 0.8, 0]), "n": ([-0.8, CY + 0.95, 0]), "s": ([0.8, CY - 0.95, 0])}
        for key, pos in spots.items():
            lights[key] = Dot(pos, radius=0.1, color=MUTED, stroke_width=0)
        self.play(*[FadeIn(d) for d in lights.values()], run_time=0.6)
        self.caption("② 轉成車道和路口；沒有號誌資料的地方，時相用模型推定值", wait=2.0)

        # 3. vehicles
        t = ValueTracker(0)
        def ew_green(now): return 3.0 <= now < 6.5
        def paint(_=None):
            now = t.get_value()
            for key in ("w", "e"):
                lights[key].set_color(ACCENT if ew_green(now) else WARM)
            for key in ("n", "s"):
                lights[key].set_color(WARM if ew_green(now) else ACCENT)
        for d in lights.values():
            d.add_updater(paint)
        y0, y1 = lane_y(0), lane_y(1)
        paths = {
            "A": keyframe([(0, -6.5, y0), (2.3, -1.15, y0), (3.2, -1.15, y0), (5.8, 6.8, y0)]),
            "B": keyframe([(0, -8.6, y0), (2.7, -1.85, y0), (3.7, -1.85, y0), (6.3, 6.8, y0)]),
            "C": keyframe([(0, -6.0, y1), (2.5, -1.15, y1), (3.3, -1.15, y1), (5.6, 6.8, y1)]),
            "D": keyframe([(0, -9.6, y0), (1.5, -6.4, y0), (2.2, -4.7, y1), (3.0, -1.85, y1), (3.9, -1.85, y1), (6.1, 6.8, y1)]),
        }
        cars = {}
        for name, path in paths.items():
            car = RoundedRectangle(corner_radius=0.07, width=0.55, height=0.26, fill_color=ACCENT if name != "D" else WARM, fill_opacity=1, stroke_width=0)
            car.move_to(path(0))
            car.add_updater(lambda m, path=path: m.move_to(path(t.get_value())))
            cars[name] = car
        south = RoundedRectangle(corner_radius=0.07, width=0.26, height=0.55, fill_color=MUTED, fill_opacity=1, stroke_width=0)
        south_path = keyframe([(0, -0.2, 4.2), (1.6, -0.2, CY + 1.2), (6.5, -0.2, CY + 1.2), (9, -0.2, -2.2)])
        south.move_to(south_path(0)); south.add_updater(lambda m: m.move_to(south_path(t.get_value())))
        self.add(*cars.values(), south)
        self.caption("③ 車輛一步一步行駛：前車停下後車跟著停、遵守號誌、換到較短的車道", wait=0.2)
        self.play(t.animate.set_value(8.0), run_time=8.0, rate_func=linear)

        # 4. replay timeline
        bar = Rectangle(width=9.5, height=0.14, fill_color=PANEL, fill_opacity=1, stroke_color=MUTED, stroke_width=1).move_to([0, -2.45, 0])
        marker_t = [2.0, 3.0]
        marks = VGroup(*[Triangle(color=WARM, fill_color=WARM, fill_opacity=1, stroke_width=0).scale(0.1).rotate(np.pi).move_to([bar.get_left()[0] + bar.width * m / 9, -2.25, 0]) for m in marker_t])
        head = Dot(radius=0.11, color=ACCENT).move_to(bar.get_left() + RIGHT * bar.width * 8.0 / 9)
        label = text("重播時間軸", 22, MUTED).next_to(bar, LEFT, buff=0.2)
        self.play(FadeIn(bar), FadeIn(marks), FadeIn(head), FadeIn(label), run_time=0.6)
        self.caption("④ 整段過程錄成重播，拖時間軸就能回頭看任何一刻", wait=0.2)
        head.add_updater(lambda m: m.move_to(bar.get_left() + RIGHT * bar.width * t.get_value() / 9))
        self.play(t.animate.set_value(2.4), run_time=3.0, rate_func=smooth)
        self.wait(1.2)
        for d in list(lights.values()) + list(cars.values()) + [south, head]:
            d.clear_updaters()
        self.play(*[FadeOut(m) for m in self.mobjects], run_time=0.6)
