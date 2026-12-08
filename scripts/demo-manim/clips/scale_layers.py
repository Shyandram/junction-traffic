"""Explainer: the three scale layers (micro window, meso LTM, macro CTM) and what is and is not connected in v0.8.

Facts used (docs/superpowers/research/2026-12-11-v08-handoff.md, -final-gate.md, native/core/meso/README.md, native/core/macro/README.md):
- CTM links: a road is cut into equal cells; flow between cells from sending/receiving (Lebacque); node models for merge/diverge.
- LTM meso: per-vehicle link transmission; release after free-flow travel time, one vehicle per headway, freed space returns upstream
  as holes after length / backward-wave speed (that is the queue spill-back).
- CTM | meso | CTM hand-off was checked on synthetic cases (conservation of vehicles, queue wave speed within 10 percent of the prediction).
- No CTM-to-micro direct hand-off; the micro-meso long-range coupling was dropped (confirmation target not met); not calibrated on field data.
"""
import numpy as np
from manim import (Arrow, DashedLine, Dot, FadeIn, FadeOut, Line, Rectangle, RoundedRectangle, VGroup, ValueTracker, Create, LaggedStart,
                   linear, smooth, DOWN, UP, LEFT, RIGHT, ManimColor, Transform)
from common import ACCENT, BG, INK, MUTED, PANEL, WARM, Explainer, text

ROAD_Y = 0.2
ROAD = ManimColor("#2a333c")


class ScaleLayers(Explainer):
    def construct(self):
        self.title("三種尺度")
        # three zones along one road: macro (x -6.4..-2.4), meso (-2.4..1.6), micro window (1.6..6.4)
        zones = {"macro": (-6.4, -2.4), "meso": (-2.4, 1.6), "micro": (1.6, 6.4)}
        road = Rectangle(width=12.8, height=0.9, fill_color=ROAD, fill_opacity=1, stroke_width=0).move_to([0, ROAD_Y, 0])
        self.play(FadeIn(road), run_time=0.6)
        names = {"macro": "巨觀（CTM）", "meso": "中觀（LTM）", "micro": "微觀（視窗）"}
        subs = {"macro": "路切成格，每格一個密度", "meso": "逐車，路段有容量和回堵", "micro": "每輛車各自反應"}
        heads = {}
        for key, (a, b) in zones.items():
            head = text(names[key], 28, ACCENT).move_to([(a + b) / 2, 2.15, 0])
            sub = text(subs[key], 20, MUTED).next_to(head, DOWN, buff=0.12)
            frame = Rectangle(width=b - a - 0.1, height=2.6, stroke_color=MUTED, stroke_width=1.2, fill_opacity=0).move_to([(a + b) / 2, ROAD_Y + 0.15, 0])
            heads[key] = VGroup(head, sub, frame)
        for key in ("macro", "meso", "micro"):
            self.play(FadeIn(heads[key]), run_time=0.5)
        self.caption("同一條路可以用三種粗細來看", wait=1.2)

        # macro: cells with density
        a, b = zones["macro"]
        n = 8
        w = (b - a - 0.2) / n
        cells = VGroup(*[Rectangle(width=w - 0.04, height=0.6, stroke_width=0, fill_color=ACCENT, fill_opacity=0.15).move_to([a + 0.1 + w * (i + 0.5), ROAD_Y, 0]) for i in range(n)])
        self.play(FadeIn(cells), run_time=0.5)
        self.caption("巨觀：每一格只記「這格裡車多密」，顏色越深越擠", wait=0.3)
        profile = [0.15, 0.15, 0.2, 0.2, 0.3, 0.45, 0.7, 0.9]       # a queue growing from the downstream end
        self.play(*[c.animate.set_fill(opacity=o) for c, o in zip(cells, profile)], run_time=2.5, rate_func=smooth)
        self.wait(0.5)

        # meso: per-vehicle dots in three links, queue + hole wave
        a, b = zones["meso"]
        meso_a, meso_b = a, b   # the updaters below run later, after a and b are reused for the micro window
        links = VGroup(*[Rectangle(width=(b - a - 0.2) / 3 - 0.06, height=0.6, stroke_color=MUTED, stroke_width=1.5, fill_opacity=0).move_to([a + 0.1 + (b - a - 0.2) / 3 * (i + 0.5), ROAD_Y, 0]) for i in range(3)])
        self.play(FadeIn(links), run_time=0.5)
        self.caption("中觀：一輛一輛算，每段路有容量；前面塞住，空位會往回傳（回堵）", wait=0.3)
        dots = VGroup()
        t = ValueTracker(0)
        def car_x(k, now, a=None, b=None):
            a, b = meso_a, meso_b
            # vehicle k enters every 0.9 s, runs to the end of the last link, stops in the queue behind the vehicle ahead
            start = k * 0.9
            x = a + 0.1 + 0.9 * max(now - start, 0)
            stop = b - 0.15 - 0.22 * (4 - k) if k < 4 else b - 0.15
            return min(x, stop)
        for k in range(5):
            d = Dot(radius=0.09, color=INK)
            d.move_to([a + 0.1, ROAD_Y, 0])
            d.add_updater(lambda m, k=k: m.move_to([car_x(k, t.get_value()), ROAD_Y, 0]) if t.get_value() >= k * 0.9 else m.move_to([a - 0.5, ROAD_Y, 0]))
            dots.add(d)
        self.add(dots)
        self.play(t.animate.set_value(5.0), run_time=5.0, rate_func=linear)
        hole = Arrow([b - 0.3, ROAD_Y - 0.55, 0], [a + 0.3, ROAD_Y - 0.55, 0], color=WARM, buff=0, stroke_width=4, max_tip_length_to_length_ratio=0.12)
        hole_label = text("空位往回傳", 20, WARM).next_to(hole, DOWN, buff=0.08)
        self.play(FadeIn(hole), FadeIn(hole_label), run_time=0.8)
        self.wait(0.8)

        # micro: detailed cars
        a, b = zones["micro"]
        lane = DashedLine([a + 0.1, ROAD_Y, 0], [b - 0.1, ROAD_Y, 0], color=MUTED, stroke_width=1.5, dash_length=0.15)
        self.play(FadeIn(lane), run_time=0.4)
        self.caption("微觀：視窗裡每輛車都有自己的跟車、換道和煞車", wait=0.3)
        car_specs = [(a + 0.5, ROAD_Y - 0.2, 1.1), (a + 1.6, ROAD_Y - 0.2, 0.9), (a + 0.9, ROAD_Y + 0.2, 1.4)]
        cars = VGroup(*[RoundedRectangle(corner_radius=0.06, width=0.5, height=0.22, fill_color=ACCENT, fill_opacity=1, stroke_width=0).move_to([x, y, 0]) for x, y, _ in car_specs])
        self.play(FadeIn(cars), run_time=0.4)
        brake = cars[0]
        self.play(cars[0].animate.shift(RIGHT * 2.2), cars[1].animate.shift(RIGHT * 1.0), cars[2].animate.shift(RIGHT * 3.0), run_time=2.4, rate_func=smooth)
        self.play(brake.animate.set_fill(WARM), cars[1].animate.shift(RIGHT * 0.3), cars[2].animate.shift(RIGHT * 1.1), run_time=1.4)
        self.wait(0.4)

        # hand-offs
        x1 = zones["macro"][1]; x2 = zones["meso"][1]
        ok = Arrow([x1 - 0.2, ROAD_Y - 1.15, 0], [x1 + 0.2, ROAD_Y - 1.15, 0], color=ACCENT, buff=0, stroke_width=6)
        ok_label = text("交接：合成案例驗證過", 20, ACCENT).move_to([x1 - 0.2, ROAD_Y - 1.55, 0])
        self.play(FadeIn(ok), FadeIn(ok_label), run_time=0.6)
        self.caption("巨觀和中觀之間的交接，在合成案例裡驗證過：車輛數守恆、回堵波速度吻合", wait=1.8)
        no = DashedLine([x2 - 0.2, ROAD_Y - 1.15, 0], [x2 + 0.2, ROAD_Y - 1.15, 0], color=WARM, stroke_width=4, dash_length=0.08)
        no_label = text("尚未連接", 20, WARM).move_to([x2 + 0.1, ROAD_Y - 1.55, 0])
        self.play(FadeIn(no), FadeIn(no_label), run_time=0.6)
        self.caption("中觀和微觀視窗的連接，這一版沒有做成；也還沒用實測資料校正", wait=2.2)
        for m in dots:
            m.clear_updaters()
        self.play(*[FadeOut(m) for m in self.mobjects], run_time=0.6)
