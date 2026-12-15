"""Project scene coordinates into a panel. Never send unbounded data to GX."""

from dataclasses import dataclass
from itertools import pairwise
from math import cos, dist, sin, tau

import manimgx as m
import numpy as np

from ..lesson import Lesson


@dataclass(frozen=True, slots=True)
class Plot:
    left: float
    right: float
    bottom: float
    top: float
    xmin: float
    xmax: float
    ymin: float
    ymax: float

    @property
    def sx(self):
        return (self.right - self.left) / (self.xmax - self.xmin)

    @property
    def sy(self):
        return (self.top - self.bottom) / (self.ymax - self.ymin)

    def point(self, x, y):
        return self.left + (x - self.xmin) * self.sx, self.bottom + (y - self.ymin) * self.sy, 0

    def contains(self, point):
        x, y, _ = point
        return self.left <= x <= self.right and self.bottom <= y <= self.top

    def clip(self, a, b):
        """Clip endpoints against each side before creating strokes or dashes."""
        x, y, _ = a
        u, v, _ = b
        if min(x, u) > self.right or max(x, u) < self.left:
            return None
        if x < self.left or x > self.right:
            edge = self.left if x < self.left else self.right
            y, x = v + (edge - u) / (x - u) * (y - v), edge
        if u < self.left or u > self.right:
            edge = self.left if u < self.left else self.right
            v, u = y + (edge - x) / (u - x) * (v - y), edge
        if min(y, v) > self.top or max(y, v) < self.bottom:
            return None
        if y < self.bottom or y > self.top:
            edge = self.bottom if y < self.bottom else self.top
            x, y = u + (edge - v) / (y - v) * (x - u), edge
        if v < self.bottom or v > self.top:
            edge = self.bottom if v < self.bottom else self.top
            u, v = x + (edge - y) / (v - y) * (u - x), edge
        if max(abs(x - u), abs(y - v)) >= 1e-5:
            return (x, y, 0), (u, v, 0)
        return None


def _stroke(segments, color, dashed):
    # A single GX path can contain disjoint subpaths: four cubic control
    # points per segment. In particular, no line joins two valid branches.
    points = np.asarray(segments)
    path = m.VMobject(color=color, stroke_width=4)
    path.points = np.linspace(points[:, 0], points[:, 1], 4, axis=1).reshape(-1, 3)
    if dashed:
        length = sum(dist(a, b) for a, b in segments)
        path = m.DashedVMobject(path, num_dashes=min(512, max(2, round(5 * length))), equal_lengths=False)
    return path


def _curve(plot, lesson, element, t):
    def sample(u):
        x = lesson.value(element["x"], t, u)
        y = lesson.value(element["y"], t, u)
        return None if x is None or y is None else plot.point(x, y)

    # In the 8-unit GX frame use projected, not data, coordinates for error.
    # A non-dyadic witness catches periodic signals vanishing at every midpoint.
    tolerance = .75 * 8 / m.config.pixel_height
    witness = .3819660112501051

    def refine(lo, hi, a, b, depth):
        if a is None or b is None:
            return  # Do not bridge a known domain hole.
        center = (lo + hi) / 2
        mid = sample(center)
        extra = sample(lo + witness * (hi - lo))
        if mid is None or extra is None:
            return
        dx, dy = b[0] - a[0], b[1] - a[1]
        error = max(abs(mid[0] - a[0] - dx / 2), abs(mid[1] - a[1] - dy / 2),
                    abs(extra[0] - a[0] - witness * dx), abs(extra[1] - a[1] - witness * dy))
        if error > tolerance:
            if depth:
                yield from refine(lo, center, a, mid, depth - 1)
                yield from refine(center, hi, mid, b, depth - 1)
                return
            lesson.warnings.add("曲线达到采样预算，局部细节可能缺失或混叠；请缩小区间，勿据图判断恒值。")
            # A remaining jump, pole or unresolved oscillation is not a chord.
            if max(dist(a, mid), dist(mid, b), dist(a, extra), dist(extra, b)) > .8 * dist(a, b):
                return
        if segment := plot.clip(a, b):
            yield segment

    low, high = element.get("from", 0), element.get("to", 1)
    # At most 64 * 2**5 strokes, even for pathological expressions.
    lo, a = low, sample(low)
    for i in range(1, 65):
        hi = low + (high - low) * (i / 64)
        b = sample(hi)
        yield from refine(lo, hi, a, b, 5)
        lo, a = hi, b


def geometry(plot: Plot, lesson: Lesson, element: dict, t: float, color: str):
    """Return a visible shape and its label anchor, or nothing outside the domain."""
    kind = element["type"]
    if kind == "curve":
        segments = list(_curve(plot, lesson, element, t))
        if segments:
            path = _stroke(segments, color, element.get("dashed"))
            return path, segments[len(segments) // 2][0]
        return None

    def value(key):
        return lesson.value(element[key], t)

    x, y = value("x"), value("y")
    if x is None or y is None:
        return None
    center = plot.point(x, y)
    if kind in ("text", "point"):
        if plot.contains(center):
            dot = m.Dot(center, radius=.085, color=color) if kind == "point" else None
            return dot, center
        return None
    if kind in ("line", "arrow"):
        x2, y2 = value("x2"), value("y2")
        if x2 is None or y2 is None:
            return None
        end = plot.point(x2, y2)
        segment = plot.clip(center, end)
        if not segment:
            return None
        a, b = segment
        if kind == "arrow" and plot.contains(end) and dist(a, b) > .04:
            shape = m.Arrow(a, b, buff=0, tip_length=.19, color=color, stroke_width=5)
        else:
            shape = _stroke([segment], color, element.get("dashed"))
        return shape, ((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, 0)

    if kind == "circle":
        radius = value("radius")
        if radius is None:
            return None
        rx = ry = radius * plot.sx
    else:
        w, h = value("width"), value("height")
        if w is None or h is None:
            return None
        rx, ry = w * plot.sx / 2, h * plot.sy / 2
    if min(rx, ry) <= 0:
        return None
    cx, cy, _ = center
    left, right = cx - rx, cx + rx
    bottom, top = cy - ry, cy + ry
    if plot.contains((left, bottom, 0)) and plot.contains((right, top, 0)):
        style = dict(color=color, stroke_width=3, fill_opacity=.1)
        shape = (m.Circle(radius=rx, **style) if kind == "circle"
                 else m.Rectangle(width=2 * rx, height=2 * ry, **style))
        return shape.move_to(center), center

    # A shape crossing a panel edge keeps its outline, not an invented
    # closing edge along the viewport or an opaque fill over the other panel.
    if kind == "circle":
        vertices = ((cx + rx * cos(i * tau / 128), cy + ry * sin(i * tau / 128), 0) for i in range(129))
    else:
        vertices = [(left, top, 0), (right, top, 0), (right, bottom, 0), (left, bottom, 0), (left, top, 0)]
    segments = [s for a, b in pairwise(vertices) if (s := plot.clip(a, b))]
    if segments:
        shape = _stroke(segments, color, False)
        return shape, shape.get_center()
    return None
