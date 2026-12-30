"""Shared look for the Junction Studio how-to and explainer clips (Manim Community 0.22).

Every clip uses the same palette (Studio's dark theme, one accent colour), the same CJK font and the same caption position.
How-to clips lay real Studio screenshots (captured by capture.mjs) under animated overlays: step badges, a moving pointer,
highlight boxes and one-line captions. Explainer clips draw diagrams only.

Screenshots are looked up in the directory named by the JUNCTION_SHOTS environment variable (default: ./shots next to this file).
"""
import json
import os
from pathlib import Path

from manim import (
    BLACK, DOWN, LEFT, RIGHT, UP, Circle, FadeIn, FadeOut, Group, ImageMobject, Polygon, Rectangle, RoundedRectangle,
    Scene, Text, VGroup, config, smooth, there_and_back, rate_functions, ManimColor,
)
import numpy as np
from PIL import Image as PILImage
from manim import Create, Transform, ReplacementTransform, AnimationGroup, LaggedStart, Indicate, Flash, Line, Dot, ValueTracker, always_redraw, linear

# Manim 0.19 makes the empty canvas for a picture with Image.fromarray(<float zeros>, mode="RGBA"), which Pillow 13 refuses.
_fromarray = PILImage.fromarray


def _fromarray_empty_canvas(obj, mode=None):
    if mode == "RGBA" and getattr(obj, "ndim", 0) == 2 and obj.dtype.kind == "f" and not obj.any():
        return PILImage.new("RGBA", (obj.shape[1], obj.shape[0]))
    return _fromarray(obj, mode)


PILImage.fromarray = _fromarray_empty_canvas

# ---- look -------------------------------------------------------------------------------------------------------------
BG = ManimColor("#0e1216")
PANEL = ManimColor("#171d23")
INK = ManimColor("#eff4f7")
MUTED = ManimColor("#b6c2cc")
ACCENT = ManimColor("#86e3cd")   # Studio's green: the one accent colour
WARM = ManimColor("#ffbc81")     # used sparingly for a second signal (pointer ring, warnings)
FONT = "Noto Sans CJK TC"
SHOT_W, SHOT_H = 1280, 720

config.background_color = BG
config.pixel_width, config.pixel_height = 1280, 720
config.frame_rate = 15
FRAME_W, FRAME_H = config.frame_width, config.frame_height

SHOTS_DIR = Path(os.environ.get("JUNCTION_SHOTS", Path(__file__).parent / "shots"))


def load_shots():
    return json.loads((SHOTS_DIR / "shots.json").read_text(encoding="utf-8"))


def px(x, y):
    """Screenshot pixel (1280x720) to a Manim point."""
    return np.array([(x / SHOT_W - 0.5) * FRAME_W, (0.5 - y / SHOT_H) * FRAME_H, 0.0])


def text(s, size=28, color=INK, **kw):
    return Text(s, font=FONT, font_size=size, color=color, **kw)


class HowTo(Scene):
    """A how-to clip: subclasses set STEPS = [(shot, badge text, caption, [actions])].

    An action is one of:
      ("box", rect_key)                      highlight the control the shot's rects name
      ("point", rect_key)                    move the pointer there and click
      ("pointer", (x, y))                    move the pointer to a pixel
      ("zoom", rect_key, factor)             zoom into the rect for the rest of the step
      ("hold", seconds)                      wait
    """

    STEPS = []
    # The step badge sits in the top-left corner; a clip whose controls are there names a screenshot row (pixels) for its top instead.
    BADGE_TOP = None

    def construct(self):
        shots = load_shots()
        self.pointer = None
        self.badge_group = None
        self.caption_group = None
        image = None
        for index, (shot, title, caption, actions) in enumerate(self.STEPS, start=1):
            info = shots[shot]
            new = ImageMobject(str(SHOTS_DIR / info["file"])).set(height=FRAME_H)
            new.move_to([0, 0, 0])
            if image is None:
                self.add(new)
                self.play(FadeIn(new, run_time=0.5))
            else:
                self.play(FadeIn(new, run_time=0.6), FadeOut(image, run_time=0.6))
                self.remove(image)
            image = new
            self.info = info
            self.set_badge(index, title)
            self.set_caption(caption)
            for action in actions:
                self.act(action, info["rects"], image)
            self.wait(0.5)
        self.play(*[FadeOut(m) for m in self.mobjects], run_time=0.6)

    # -- overlays ---------------------------------------------------------------------------------------------------
    def set_badge(self, number, title):
        circle = Circle(radius=0.3, color=ACCENT, fill_color=ACCENT, fill_opacity=1, stroke_width=0)
        digit = text(str(number), 26, BG).move_to(circle)
        label = text(title, 26, INK)
        plate = RoundedRectangle(corner_radius=0.18, width=label.width + 1.25, height=0.78, fill_color=BG, fill_opacity=0.82,
                                 stroke_color=ACCENT, stroke_width=2)
        group = VGroup(plate, VGroup(circle, digit), label)
        circle_group = group[1]
        circle_group.move_to(plate.get_left() + RIGHT * 0.45)
        label.next_to(circle_group, RIGHT, buff=0.2)
        group.to_corner(UP + LEFT, buff=0.25)
        if self.BADGE_TOP is not None:
            group.shift([0, px(0, self.BADGE_TOP)[1] - group.get_top()[1], 0])
        group.set_z_index(2)  # above the screenshots that later steps add
        if self.badge_group is None:
            self.play(FadeIn(group, shift=DOWN * 0.2), run_time=0.4)
        else:
            self.play(ReplacementTransform(self.badge_group, group), run_time=0.4)
        self.badge_group = group

    def set_caption(self, caption):
        label = text(caption, 30, INK)
        if label.width > FRAME_W - 1.2:
            label.scale((FRAME_W - 1.2) / label.width)
        plate = RoundedRectangle(corner_radius=0.2, width=label.width + 0.8, height=label.height + 0.55, fill_color=BG,
                                 fill_opacity=0.9, stroke_color=MUTED, stroke_width=1.2)
        group = VGroup(plate, label)
        label.move_to(plate)
        group.to_edge(DOWN, buff=0.3)
        group.set_z_index(2)
        if self.caption_group is None:
            self.play(FadeIn(group, shift=UP * 0.2), run_time=0.4)
        else:
            self.play(FadeOut(self.caption_group, run_time=0.2), FadeIn(group, shift=UP * 0.2, run_time=0.4))
        self.caption_group = group

    def rect_box(self, rect, pad=6):
        x, y, w, h = rect["x"] - pad, rect["y"] - pad, rect["width"] + 2 * pad, rect["height"] + 2 * pad
        box = Rectangle(width=w / SHOT_W * FRAME_W, height=h / SHOT_H * FRAME_H, color=WARM, stroke_width=5)
        box.move_to(px(x + w / 2, y + h / 2))
        return box.set_z_index(1)

    def act(self, action, rects, image):
        kind = action[0]
        if kind == "hold":
            self.wait(action[1])
        elif kind == "box":
            if not self.visible(rects.get(action[1])):
                return
            box = self.rect_box(rects[action[1]])
            self.play(Create(box), run_time=0.5)
            self.play(Indicate(box, scale_factor=1.06, color=WARM), run_time=0.6)
            self.wait(0.8)
            self.play(FadeOut(box), run_time=0.3)
        elif kind in ("point", "pointer"):
            if kind == "point":
                if not self.visible(rects.get(action[1])):
                    return
                r = rects[action[1]]
                target = px(r["x"] + r["width"] / 2, r["y"] + r["height"] / 2)
            else:
                target = px(*(self.info["pick"] if action[1] == "pick" else action[1]))
            self.move_pointer(target, click=kind == "point")
        elif kind == "zoom":
            if not self.visible(rects.get(action[1])):
                return
            r = rects[action[1]]
            center = px(r["x"] + r["width"] / 2, r["y"] + r["height"] / 2)
            self.play(image.animate.scale(action[2], about_point=center), run_time=0.9, rate_func=smooth)
            self.wait(1.2)
            self.play(image.animate.scale(1 / action[2], about_point=center), run_time=0.7, rate_func=smooth)

    @staticmethod
    def visible(rect):
        """A rect captured while its control was scrolled out of the window cannot be highlighted."""
        return bool(rect) and rect["y"] >= 0 and rect["y"] + rect["height"] <= SHOT_H and rect["x"] >= 0 and rect["x"] + rect["width"] <= SHOT_W

    def move_pointer(self, target, click=True):
        if self.pointer is None:
            self.pointer = Polygon([0, 0, 0], [0, -0.55, 0], [0.16, -0.42, 0], [0.3, -0.7, 0], [0.42, -0.64, 0], [0.28, -0.36, 0], [0.48, -0.34, 0],
                                   color=BG, fill_color=INK, fill_opacity=1, stroke_width=2)
            self.pointer.move_to(px(1000, 650), aligned_edge=UP + LEFT)
            self.pointer.set_z_index(3)
            self.add(self.pointer)
        self.play(self.pointer.animate.move_to(target, aligned_edge=UP + LEFT), run_time=0.9, rate_func=smooth)
        if click:
            ring = Circle(radius=0.12, color=WARM, stroke_width=4).move_to(target).set_z_index(3)
            self.play(ring.animate.scale(4).set_opacity(0), run_time=0.5)
            self.remove(ring)
        self.wait(0.2)


class Explainer(Scene):
    """Diagram-only clip with the same caption style as the how-to clips."""

    caption_group = None

    def caption(self, s, wait=1.6):
        label = text(s, 30, INK)
        if label.width > FRAME_W - 1.2:
            label.scale((FRAME_W - 1.2) / label.width)
        plate = RoundedRectangle(corner_radius=0.2, width=label.width + 0.8, height=label.height + 0.55, fill_color=PANEL,
                                 fill_opacity=0.95, stroke_color=MUTED, stroke_width=1.2)
        group = VGroup(plate, label)
        label.move_to(plate)
        group.to_edge(DOWN, buff=0.3)
        if self.caption_group is None:
            self.play(FadeIn(group, shift=UP * 0.2), run_time=0.4)
        else:
            self.play(FadeOut(self.caption_group, run_time=0.2), FadeIn(group, shift=UP * 0.2, run_time=0.4))
        self.caption_group = group
        self.wait(wait)

    def title(self, s):
        label = text(s, 34, ACCENT).to_corner(UP + LEFT, buff=0.35)
        self.play(FadeIn(label, shift=DOWN * 0.15), run_time=0.4)
        return label
