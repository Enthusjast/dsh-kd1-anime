"""Shared ManimGX drawing coordinates, in scene units (8 high at 16:9)."""

from dataclasses import dataclass
from math import ceil, floor, log10

import manimgx as m
import numpy as np

BACKGROUND = "#101B2A"
INK = "#F2F6FA"
MUTED = "#B4C5D9"
RULE = "#465C73"
GRID = "#2B3E54"
TEAL = "#58E2CD"
GOLD = "#FFCA69"
LILAC = "#C7AEFF"
BLUE = "#78BAFF"


def number(value: float, precision: int = 5) -> str:
    if value == 0:
        return "0"
    return f"{value:.{precision}g}".replace("-", "−")


def label(scene, text, x, y, *, height=.235, width=None, color=INK, math=False):
    obj = m.MathTex(text, color=color) if math else m.Text(text, font="sans-serif", color=color)
    obj.scale_to_fit_height(height)
    if width is not None and obj.width > width:
        obj.scale_to_fit_width(width)
    obj.move_to((x, y, 0))
    scene.add(obj)
    return obj


def line(scene, a, b, color=RULE, stroke=2, *, dashed=False):
    shape = m.DashedLine if dashed else m.Line
    obj = shape(a, b, color=color, stroke_width=stroke)
    scene.add(obj)
    return obj


def heading(scene, title, formula, mode):
    label(scene, title, -5.05, 3.47, height=.36, width=3.6)
    label(scene, formula, .4, 3.47, height=.59, width=6.75, color=MUTED, math=True)
    label(scene, mode, 5.47, 3.47, width=2.45, color=GOLD)
    line(scene, (-6.7, 2.99, 0), (6.7, 2.99, 0))


def ticks(low, high, count):
    raw = (high - low) / count
    power = 10 ** floor(log10(raw))
    step = next(s * power for s in (1, 2, 5, 10) if s * power >= raw)
    return (i * step for i in range(ceil(low / step), floor(high / step) + 1))


@dataclass(frozen=True)
class Plot:
    """A linear map from an experiment's shared data window to a panel."""

    cx: float
    cy: float
    width: float
    height: float
    xmin: float
    xmax: float
    ymin: float
    ymax: float

    def x(self, value):
        return self.cx + self.width * ((value - self.xmin) / (self.xmax - self.xmin) - .5)

    def y(self, value):
        return self.cy + self.height * ((value - self.ymin) / (self.ymax - self.ymin) - .5)

    def point(self, x, y):
        return self.x(x), self.y(y), 0

    def grid(self, scene, *, time=False):
        left, bottom, _ = self.point(self.xmin, self.ymin)
        right, top, _ = self.point(self.xmax, self.ymax)
        for x in ticks(self.xmin, self.xmax, 10 if time else 7):
            line(scene, (self.x(x), bottom, 0), (self.x(x), top, 0), MUTED if x == 0 else GRID)
            label(scene, number(x), self.x(x), bottom - .23, height=.176, color=MUTED)
        for y in ticks(self.ymin, self.ymax, 4 if time else 6):
            line(scene, (left, self.y(y), 0), (right, self.y(y), 0), MUTED if y == 0 else GRID)
            label(scene, number(y), left - (.5 if time else .32), self.y(y),
                  width=.82 if time else .53, height=.176, color=MUTED)
        if time:
            label(scene, "物理时间 t / s", self.cx, bottom - .57, height=.19)
        else:
            label(scene, "x", right + .31, bottom + .1, height=.19)
            label(scene, "y", left - .32, top + .25, height=.18)

    def curve(self, scene, xs, ys, color, stroke=4, *, dashed=False):
        points = np.column_stack((self.x(xs), self.y(ys), np.zeros(len(xs))))
        path = m.VMobject(color=color, stroke_width=stroke).set_points_as_corners(points)
        if dashed:
            path = m.DashedVMobject(path, num_dashes=max(2, round(8 * path.width)))
        scene.add(path)

    def ring(self, scene, x, y):
        scene.add(m.Circle(radius=.157, color=INK, stroke_width=3).move_to(self.point(x, y)))
