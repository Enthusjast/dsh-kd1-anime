"""Cartesian experiments. Both panels use a single window chosen from both solutions."""

from math import hypot

import manimgx as m
import numpy as np

from ..models import Solution
from . import BLUE, GOLD, INK, LILAC, MUTED, TEAL, Plot, heading, label, line, number


def _pair(point):
    return f"({number(point[0])}, {number(point[1])})"


def _secant_window(items, aspect):
    points = [s.data[key] for s in items for key in ("p", "q")]
    xs, ys = zip(*points)
    # Keep the usual h = 1, ±0.1, 0 sequence in the same view, including the origin.
    low, high = min(-1, *xs), max(2, *xs)
    span = max(5, max(ys) * 1.25, (high - low) * 1.25 / aspect)
    mid = (low + high) / 2
    half = min(aspect * span / 2, 1.5 * (high - low))
    return mid - half, mid + half, -.1 * span, .9 * span


def _slope_line(scene, plot, point, slope, color, dashed=False):
    x, y = point
    a, b = plot.xmin, plot.xmax
    if slope:
        # Only divide if the line actually leaves the panel: even subnormal
        # nonzero slopes are valid, and their reciprocal can overflow.
        low, high = (plot.ymin, plot.ymax) if slope > 0 else (plot.ymax, plot.ymin)
        if not plot.ymin <= y + slope * (a - x) <= plot.ymax:
            a = x + (low - y) / slope
        if not plot.ymin <= y + slope * (b - x) <= plot.ymax:
            b = x + (high - y) / slope
    line(scene, plot.point(a, y + slope * (a - x)), plot.point(b, y + slope * (b - x)),
         color, 4, dashed=dashed)


def _secant(scene, plot, s, probe):
    p, q, f = (s.data[k] for k in ("p", "q", "f"))
    obs = {o["name"]: o.get("value") for o in s.observations}
    slope, derivative = obs["secantSlope"], obs["derivative"]
    # Sample the two monotone branches separately to keep |x|'s vertex exact.
    for end in (plot.xmin, plot.xmax):
        xs = np.linspace(0., end, 201)
        ys = f(xs)
        n = np.searchsorted(ys, plot.ymax)
        if n < len(xs):
            xs[n] = np.interp(plot.ymax, ys, xs)
            ys[n] = plot.ymax
        plot.curve(scene, xs[:n + 1], ys[:n + 1], TEAL, 5)
    if derivative is not None:
        _slope_line(scene, plot, p, derivative, LILAC, dashed=True)
    a, b, corner = plot.point(*p), plot.point(*q), plot.point(q[0], p[1])
    separation = hypot(a[0] - b[0], a[1] - b[1])
    radius = min(.07, max(.038, separation * .28))
    if slope is not None:
        _slope_line(scene, plot, p, slope, GOLD)
        if a != corner:
            line(scene, a, corner, BLUE, 5)
        if corner != b:
            line(scene, corner, b, BLUE, 5)
        scene.add(m.Dot(b, radius=radius * 1.2, color=GOLD))
    scene.add(m.Dot(a, radius=radius if slope is not None else .07, color=INK))
    if probe:
        plot.ring(scene, *q)

    if not s.parameters["h"]:
        secant = "割线斜率未定义（分母为零）"
        points = f"P = Q = {_pair(p)}"
    else:
        if slope is None:
            secant = "割线斜率过小，无法表示"
        else:
            rounded = float(f"{slope:.5g}") != slope or (s.parameters["function"] == "square" and slope == derivative)
            secant = f"割线斜率  {'≈' if rounded else '='} {number(slope)}"
        points = f"P {_pair(p)}    Q {_pair(q)}"
        if separation < .085:
            points = f"P {_pair(p)}    此尺度下难以区分 Q"
    if any(x != 0 and y == 0 for x, y in (p, q)):
        points = f"x₀ = {number(p[0])}    纵坐标过小，无法表示"
    if derivative is None:
        tangent = f"不可导：左斜率 {number(obs['leftDerivative'])}，右斜率 {number(obs['rightDerivative'])}"
    else:
        tangent = f"切线斜率   {number(derivative)}"
    func = "x²" if s.parameters["function"] == "square" else "|x|"
    delta_y = "Δy 过小，无法表示" if obs["deltaY"] is None else f"Δy = {number(obs['deltaY'])}"
    return [
        (f"f(x) = {func}      h = {number(s.parameters['h'])}", TEAL),
        (points, INK),
        (f"Δx = {number(obs['deltaX'])}      {delta_y}", BLUE),
        (secant, GOLD),
        (tangent, LILAC),
    ]


def _map_window(items, aspect):
    radius = max(2.5, *(1.22 * abs(x) for s in items for k in ("vector", "mapped") for x in s.data[k]))
    return -radius * aspect, radius * aspect, -radius, radius


def _mapping(scene, plot, s, probe):
    vector, mapped, matrix = (s.data[k] for k in ("vector", "mapped", "matrix"))
    obs = {o["name"]: o for o in s.observations}
    eigen = obs["eigenvalue"]
    origin = plot.point(0, 0)
    for point, color, width in ((vector, TEAL, 9), (mapped, GOLD, 5)):
        end = plot.point(*point)
        if hypot(end[0] - origin[0], end[1] - origin[1]) < .035:
            scene.add(m.Dot(end, color=color, radius=width / 90))
        else:
            scene.add(m.Arrow(origin, end, color=color, buff=0, stroke_width=width, tip_length=width / 35))
    if probe:
        plot.ring(scene, *vector)
    if not vector.any():
        status = "零向量不是特征向量"
    elif eigen["status"] == "out_of_domain":
        status = eigen["reason"]
    elif eigen["status"] == "undefined":
        status = "v 不是特征向量"
    else:
        value = eigen["value"]
        direction = "反向" if value < 0 else "映到原点" if value == 0 else "同向"
        status = f"特征值 λ = {number(value)}   ·   {direction}"

    def value_of(key):
        return number(obs[key]["value"]) if "value" in obs[key] else "过小，无法表示"

    def entry(x):
        mantissa, _, exponent = f"{x:.5g}".partition("e")
        return mantissa + (rf"\times 10^{{{int(exponent)}}}" if exponent else "")

    rows = r"\\".join("&".join(entry(x) for x in row) for row in matrix)
    return [
        (r"A=\begin{pmatrix}" + rows + r"\end{pmatrix}", INK),
        (f"原向量   v = {_pair(vector)}", TEAL),
        (f"像向量   Av = ({value_of('mappedX')}, {value_of('mappedY')})", GOLD),
        (f"det A：{value_of('determinant')}    判别式：{value_of('discriminant')}", MUTED),
        (status, LILAC),
    ]


def draw(scene: m.Scene, model: str, items: list[Solution], probe: dict | None):
    compare = len(items) == 2
    mode = "同尺度对照" if compare else "坐标观察"
    if probe:
        mode = f"探查  {probe['axis']} = {number(probe['at'])}"
    if model == "calculus.secant":
        heading(scene, "割线与导数", r"\frac{\Delta y}{\Delta x}=\frac{f(x_0+h)-f(x_0)}{h},\quad h\ne 0", mode)
        window, panel = _secant_window, _secant
    else:
        heading(scene, "二维线性变换", r"A\begin{pmatrix}x\\y\end{pmatrix}=\begin{pmatrix}ax+by\\cx+dy\end{pmatrix}", mode)
        window, panel = _map_window, _mapping
    w, h = (5.32, 3.18) if compare else (6.18, 5.18)
    limits = window(items, w / h)
    if compare:
        line(scene, (0, 2.73, 0), (0, -3.7, 0))
    for i, solution in enumerate(items):
        cx = -3.43 if i == 0 else 3.43
        plot = Plot(cx + .1, .37 if compare else -.25, w, h, *limits)
        plot.grid(scene)
        rows = panel(scene, plot, solution, probe)
        if compare:
            title, color = rows[0]
            label(scene, "基准" if i == 0 else "改后", cx - 2.16, 2.53, color=MUTED)
            label(scene, title, cx + .38, 2.53, width=4.23, height=.6 if panel is _mapping else .26,
                  color=color, math=panel is _mapping)
            for j, (text, color) in enumerate(rows[1:]):
                label(scene, text, cx, -1.95 - .5 * j, width=6.05, height=.235, color=color)
        else:
            line(scene, (.55, 2.5, 0), (.55, -3.4, 0))
            for j, (text, color) in enumerate(rows):
                matrix = panel is _mapping and j == 0
                height = .85 if matrix else .315 if j in (0, 3) else .27
                label(scene, text, 3.65, 1.9 - 1.19 * j, width=5.78, height=height, color=color, math=matrix)
