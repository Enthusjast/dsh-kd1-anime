"""Nonlinear and small-angle trajectories on one physical clock."""

from math import cos, sin

import manimgx as m
import numpy as np

from ..models import Solution
from . import BLUE, GOLD, INK, LILAC, MUTED, RULE, TEAL, Plot, heading, label, line, number


def _readings(scene, s, x, title, color, compare, probe):
    p = s.parameters
    obs = {o["name"]: o for o in s.observations}
    period = obs["period"]
    if period["status"] == "approximate":
        measured = f"数值周期 ≈ {number(period['value'])} s"
        crossings = f"同向过零  {number(obs['crossing1']['value'])} → {number(obs['crossing2']['value'])} s"
    else:
        measured = "数值周期：采样不足" if period["status"] == "insufficient_samples" else "静止，未测得周期"
        crossings = "未记录到两次同向过零"
    rows = [
        (f"{title}  {number(p['mass'])} kg    L = {number(p['length'])} m", color),
        (f"g = {number(p['gravity'])} m/s²    初角 {number(p['angleDeg'])}°", INK),
        (f"初角速度 {number(p['omega'])} rad/s", INK),
        (crossings, MUTED),
        (measured, color),
        (f"小角周期 ≈ {number(obs['smallAnglePeriod']['value'])} s", LILAC),
    ]
    for i, (text, tint) in enumerate(rows):
        label(scene, text, x, 2.58 - i * .49, color=tint, height=.237 if i == 0 else .215,
              width=3.88 if compare else 5.2)
    if probe:
        for i, (key, name) in enumerate((("angle", "摆角"), ("smallAngle", "小角近似"),
                                          ("angularVelocity", "角速度"), ("energy", "机械能"),
                                          ("energyChange", "能量变化"))):
            item = obs[key]
            label(scene, f"{name}   {number(item['value'])} {item['unit']}", 4.66, 2.58 - i * .49,
                  color=GOLD if key in probe["quantities"] else MUTED, height=.215, width=3.76)
        drift = obs["relativeDrift"].get("value")
        label(scene, "最大相对漂移  " + ("未定义" if drift is None else number(drift)), 4.66, .13,
              color=GOLD if "relativeDrift" in probe["quantities"] else MUTED, height=.215, width=3.76)


def _pendulum(scene, plot, s, x, scale, color, probe, start):
    length = scale * s.parameters["length"]
    angles = s.data["angle"]
    peak = max(abs(angles.min()), abs(angles.max()))
    top = 1.43 + .5 * length * (1 + min(0., cos(peak)))
    pivot = (x, top, 0)
    radius = min(.116, .06 + length * .04)
    line(scene, (x - .24, top, 0), (x + .24, top, 0), MUTED, 4)
    line(scene, pivot, (x, top - length, 0), RULE, 2, dashed=True)
    if peak > 0:
        arc = np.linspace(-peak, peak, 101)
        path = np.column_stack((x + length * np.sin(arc), top - length * np.cos(arc), np.zeros(len(arc))))
        scene.add(m.VMobject(color=RULE, stroke_width=3).set_points_as_corners(path))
    rod = line(scene, pivot, (x, top - length, 0), color, 4)
    bob = m.Dot(radius=radius, color=color)
    marker = m.Dot(radius=.08, color=color)
    scene.add(bob, m.Dot(pivot, radius=.049, color=INK), marker)
    if probe:
        plot.ring(scene, start, s.data["sample"](start)[0])

    ended = False

    def update(t):
        nonlocal ended
        if ended:
            return
        if t > s.parameters["duration"]:
            ended = True
            for obj in (rod, bob, marker):
                obj.set_opacity(0)
            label(scene, "观测结束", x, -.02, height=.19, color=MUTED)
            return
        theta, _, _ = s.data["sample"](t)
        position = (x + length * sin(theta), top - length * cos(theta), 0)
        rod.put_start_and_end_on(pivot, position)
        bob.move_to(position)
        marker.move_to(plot.point(t, theta))

    update(start)
    return update


def _trace(scene, plot, s, color, approx, thick):
    data = s.data
    # The integrator may supply 10,001 samples. Draw at most one per horizontal
    # pixel, retaining the two endpoints, without rescaling either trajectory.
    time = data["time"]
    pick = slice(None) if len(time) <= 1100 else np.linspace(0, len(time) - 1, 1100, dtype=int)
    plot.curve(scene, time[pick], data["angle"][pick], color, 7 if thick else 4)
    plot.curve(scene, time[pick], data["smallAngle"][pick], approx, 3, dashed=True)
    for item in s.observations:
        if item["name"] in ("crossing1", "crossing2") and "value" in item:
            scene.add(m.Circle(radius=.063, color=color, stroke_width=3).move_to(plot.point(item["value"], 0)))


def draw(scene: m.Scene, items: list[Solution], probe: dict | None, run_time: float):
    compare = len(items) == 2
    duration = max(s.parameters["duration"] for s in items)
    start = 0. if run_time else min(s.data["at"] for s in items)
    heading(scene, "理想单摆", r"mL^2\ddot{\theta}=-mgL\sin\theta", "同步播放" if run_time else
            f"{'探查' if probe else '时刻'}  {number(start)} s")
    peak = max(np.max(np.abs(s.data[k])) for s in items for k in ("angle", "smallAngle"))
    bound = max(.01, 1.1 * peak)
    plot = Plot(.27, -2.02, 11.97, 2.31, 0, duration, -bound, bound)
    plot.grid(scene, time=True)
    same = compare and all(np.array_equal(items[0].data[k], items[1].data[k]) for k in ("time", "angle"))
    label(scene, "摆角 θ / rad", -5.78, -.41, height=.22)
    label(scene, "实线：非线性数值解" + ("（两组重合）" if same else ""), -2.3, -.41,
          height=.216, width=4.68, color=TEAL)
    label(scene, "虚线：小角近似，仅适用于小摆角", 1.99, -.41, height=.215, color=LILAC)
    label(scene, r"T\approx 2\pi\sqrt{L/g}", 5.42, -.41, height=.349, width=2.26, color=LILAC, math=True)
    # A wider swing needs room on both sides and above the pivot. Fit the
    # swept arcs together, keeping the same length scale for both bobs.
    half_width = 1.05 if compare else 1.88
    scale = float("inf")
    for s in items:
        amplitude = np.max(np.abs(s.data["angle"]))
        extent = max((1 - min(0., cos(amplitude))) / 2.08, sin(min(amplitude, np.pi / 2)) / half_width)
        scale = min(scale, 1 / (extent * s.parameters["length"]))
    colors = [(GOLD, BLUE), (TEAL, LILAC)] if compare else [(TEAL, LILAC)]
    for i, s in enumerate(items):
        _trace(scene, plot, s, *colors[i], thick=compare and i == 0)
    cursor = line(scene, plot.point(start, plot.ymin), plot.point(start, plot.ymax), INK, 2)
    updates = []
    for i, s in enumerate(items):
        center = -3.42 if i == 0 else 3.42
        pivot = center - 2.02 if compare else -4.35
        info = center + 1.17 if compare else -.03 if probe else 1.75
        title = ("基准" if i == 0 else "改后") if compare else "摆球质量"
        _readings(scene, s, info, title, colors[i][0], compare, probe)
        updates.append(_pendulum(scene, plot, s, pivot, scale, colors[i][0], probe, start))
    if run_time:
        timer = m.DecimalNumber(0, num_decimal_places=2, color=INK).scale_to_fit_height(.205)
        timer.move_to((3.83, 3.47, 0))
        scene.add(timer)
        label(scene, "s", 4.32, 3.47, height=.17)

        def follow(obj):
            t = scene.time
            timer.set_value(t)
            obj.move_to(plot.point(t, 0))
            for update in updates:
                update(t)

        cursor.add_updater(follow)
        scene.wait(run_time)
