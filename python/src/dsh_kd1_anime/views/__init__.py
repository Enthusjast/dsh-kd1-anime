"""Plain-text annotations and data-driven panels in GX's 8-unit frame."""

from math import ceil, floor, log10
import re

import manimgx as m

from ..lesson import Lesson
from .geometry import Plot, geometry

BACKGROUND = "#101B2A"
INK = "#F2F6FA"
MUTED = "#B4C5D9"
RULE = "#465C73"
GRID = "#2B3E54"
TEAL = "#58E2CD"
GOLD = "#FFCA69"
COLORS = {"teal": TEAL, "gold": GOLD, "blue": "#78BAFF", "purple": "#C7AEFF",
          "white": INK, "muted": MUTED, "red": "#FF8986"}
_UNAVAILABLE = {"undefined": "未定义", "overflow": "数值溢出", "budget_exceeded": "超出计算预算"}


def _number(value: float) -> str:
    return "0" if value == 0 else f"{value:.5g}".replace("-", "−")


def _text(content, width, height=.23, color=INK, *, wrap=False):
    obj = m.Text(content, font="sans-serif", color=color)
    if not obj.height:
        raise ValueError("文字必须包含可见字符。")
    obj.scale_to_fit_height(height)
    if wrap and obj.width * .16 > width * height:
        # Balance long captions across lines rather than shrinking the glyphs
        # below the native legibility threshold.
        rows = ceil(.17 * obj.width / (height * width))
        if rows > 4:
            raise ValueError("标签过长，请缩短参数值或拆成多个文字元素。")
        n = ceil(len(content) / rows)
        lines = "\n".join(content[i:i + n] for i in range(0, len(content), n))
        obj = m.Text(lines, font="sans-serif", color=color).scale_to_fit_height(.245 * rows)
    if obj.width > width:
        obj.scale_to_fit_height(max(.16, obj.height * width / obj.width))
        if obj.width > width:
            obj.stretch_to_fit_width(width)
    return obj


def _line(scene, x1, y1, x2, y2, color=RULE, stroke=2):
    scene.add(m.Line((x1, y1, 0), (x2, y2, 0), color=color, stroke_width=stroke))


def _layer(scene, video, time, build):
    """Update only time-dependent layers, retaining the original draw order."""
    if not video:
        scene.add(*build(time))
        return

    def refresh(layer):
        layer.remove(*layer.submobjects)
        layer.add(*build(scene.time))

    scene.add(m.Group().add_updater(refresh, call_updater=True))


def _header(scene, lesson, probe, video):
    title = _text(lesson.topic, 10, .36, wrap=True)
    y = 3.68 - title.height / 2
    _line(scene, -6.68, y - .19, -6.68, y + .19, TEAL, 6)
    scene.add(title.move_to((-6.46 + title.width / 2, y, 0)))
    if probe or video or lesson.time:
        def clock(t):
            if probe:
                caption = f"探查   {probe['axis']} = {_number(probe['at'])}"
            else:
                caption = f"t = {t:.2f} s" if video else f"t = {_number(t)} s"
            return [_text(caption, 2.82, .225, GOLD).move_to((5.32, y, 0))]

        _layer(scene, video, lesson.time, clock)
    bottom = y - title.height / 2
    if subtitle := lesson.scene.get("subtitle"):
        sub = _text(subtitle, 13.15, .205, MUTED, wrap=True)
        bottom -= .16 + sub.height
        scene.add(sub.move_to((-6.46 + sub.width / 2, bottom + sub.height / 2, 0)))
    _line(scene, -6.71, bottom - .24, 6.71, bottom - .24)
    return bottom - .46


def _ticks(low, high, count):
    raw = (high - low) / max(2, count)
    power = 10 ** floor(log10(raw))
    step = next(s * power for s in (1, 2, 5, 10) if s * power >= raw)
    return (i * step for i in range(ceil(low / step), floor(high / step) + 1))


def _grid(scene, spec, plot):
    left, right, bottom, top = plot.left, plot.right, plot.bottom, plot.top
    for x in _ticks(plot.xmin, plot.xmax, int((right - left) / 1.14)):
        xx = plot.point(x, 0)[0]
        _line(scene, xx, bottom, xx, top, MUTED if x == 0 else GRID)
        scene.add(_text(f"{x:.13g}", .98, .17, MUTED).move_to((xx, bottom - .23, 0)))
    for y in _ticks(plot.ymin, plot.ymax, min(6, int((top - bottom) / .45))):
        yy = plot.point(0, y)[1]
        _line(scene, left, yy, right, yy, MUTED if y == 0 else GRID)
        scene.add(_text(f"{y:.13g}", .67, .17, MUTED).move_to((left - .49, yy, 0)))
    xlabel = _text(spec.get("xLabel", "x"), 3.7, .205)
    ylabel = _text(spec.get("yLabel", "y"), 3.7, .205)
    scene.add(xlabel.move_to(((left + right) / 2, bottom - .59, 0)),
              ylabel.move_to((left + ylabel.width / 2, top + .27, 0)))


def _plot(scene, spec, cx, width, bottom, top):
    xmin, xmax = spec.get("xMin", 0), spec.get("xMax", 12)
    ymin, ymax = spec.get("yMin", 0), spec.get("yMax", 6)
    axes = spec.get("axes", False)
    if axes:
        width -= 1.37
        cx += .18
        bottom += .74
        top -= .38
    cy = (bottom + top) / 2
    height = top - bottom
    # Preserve geometry for drawings. A graph without circles can also show
    # independent quantities with very different units on its two axes.
    if not axes or any(e["type"] == "circle" for e in spec["elements"]):
        scale = min(width / (xmax - xmin), height / (ymax - ymin))
        width, height = (xmax - xmin) * scale, (ymax - ymin) * scale
    plot = Plot(cx - width / 2, cx + width / 2, cy - height / 2, cy + height / 2,
                xmin, xmax, ymin, ymax)
    if axes:
        _grid(scene, spec, plot)
    return plot


def _place_label(plot, kind, shape, x, y, label, occupied):
    """Try alternative sides of an anchor before covering another caption."""
    w, h = label.width / 2, label.height / 2
    candidates = []
    dx, dy = w + .13, h + .13
    if kind == "text":
        candidates.append((x, y))
    elif kind in ("circle", "box"):
        if shape.width > 2 * w and shape.height > 2 * h:
            candidates.append((x, y))
        dx += shape.width / 2
        dy += shape.height / 2
    if kind != "text":
        vertical = [(x, y + dy), (x, y - dy)]
        horizontal = [(x + dx, y), (x - dx, y)]
        if kind in ("line", "arrow") and shape.height > shape.width:
            candidates.extend(horizontal + vertical)
        else:
            candidates.extend(vertical + horizontal)
    for a, b in candidates:
        if not (plot.left + w <= a <= plot.right - w and plot.bottom + h <= b <= plot.top - h):
            continue
        if all(abs(a - i) > w + u + .03 or abs(b - j) > h + v + .03 for i, j, u, v in occupied.values()):
            break
    else:
        a, b = candidates[0]
        a = min(max(a, plot.left + w), plot.right - w)
        b = min(max(b, plot.bottom + h), plot.top - h)
    occupied[label] = (a, b, w, h)
    return label.move_to((a, b, 0))


def _element(scene, lesson, plot, element, video, occupied):
    kind = element["type"]
    color = COLORS[element.get("color", "white" if kind == "text" else "teal")]
    label = None
    if "label" in element:
        label = _text(lesson.label(element["label"]), max(.5, plot.right - plot.left - .1),
                      .30 if kind == "text" else .226, color, wrap=True)
        backdrop = BACKGROUND
        if kind in ("box", "circle"):
            backdrop = m.interpolate_color(m.ManimColor(BACKGROUND), m.ManimColor(color), .1)
        label.add_background_rectangle(backdrop, opacity=1, buff=.055)
        label.set_z_index(1)
    start, end = element.get("start", 0), element.get("end", lesson.duration)
    moving = any(isinstance(v, str) and re.search(r"\bt\b", v)
                 for k, v in element.items() if k != "label")

    def build(t):
        if label is not None:
            occupied.pop(label, None)
        if not start <= t <= end:
            return
        visible = geometry(plot, lesson, element, t, color)
        if visible is None:
            return
        shape, (x, y, _) = visible
        if shape is not None:
            yield shape
        if label is not None:
            yield _place_label(plot, kind, shape, x, y, label, occupied)

    dynamic = moving or start > 0 or end < lesson.duration
    _layer(scene, video and dynamic, 0 if video else lesson.time, build)


def _readings(scene, lesson, probe, video, cx, width, compare):
    readings = lesson.scene.get("readings", [])
    if not readings:
        return -3.56
    top = -3.76 + (.42 * len(readings) + .16 if compare else .94)
    _line(scene, cx - width / 2, top, cx + width / 2, top)
    column = width / len(readings)
    positions = []
    for i, reading in enumerate(readings):
        label = lesson.label(reading.get("label", reading["name"]))
        selected = probe and ("quantities" not in probe or reading["name"] in probe["quantities"])
        if compare:
            x, y = cx - width / 4, top - .32 - .42 * i
            space = width / 2 - .16
            positions.append((cx + width / 4, y, space, .218))
        else:
            x, y = cx - width / 2 + column * (i + .5), top - .3
            space = column - .16
            positions.append((x, top - .714, space, .27))
        scene.add(_text(label, space, .20, GOLD if selected else MUTED).move_to((x, y, 0)))

    def values(t):
        for obs, (x, y, space, height) in zip(lesson.readings(t), positions):
            if "value" in obs:
                unit = "" if obs["unit"] == "1" else " " + obs["unit"]
                text, color = _number(obs["value"]) + unit, TEAL
            else:
                text, color = _UNAVAILABLE[obs["status"]], GOLD
            yield _text(text, space, height, color).move_to((x, y, 0))

    dynamic = any(re.search(r"\bt\b", str(r["expr"])) for r in readings)
    _layer(scene, video and dynamic, 0 if video else lesson.time, values)
    return top + .23


def draw(scene: m.Scene, current: Lesson, base: Lesson | None, probe: dict | None, video: bool):
    top = _header(scene, current, probe, video)
    compare = base is not None
    if compare:
        _line(scene, 0, top, 0, -3.7)
        changed = [name for name in current.parameters.keys() | base.parameters.keys()
                   if current.parameters.get(name) != base.parameters.get(name)]
    for index, lesson in enumerate([base, current] if compare else [current]):
        cx, width = 0, 13.28
        if compare:
            first = index == 0
            cx, width = (-3.44 if first else 3.44), 6.24
            title = "基准" if first else "调整后"
            if changed:
                key = min(changed)
                title += f"     {key} = {lesson.parameters.get(key, '—')}" + ("  …" if len(changed) > 1 else "")
            scene.add(_text(title, width, .236, GOLD if first else TEAL).move_to((cx, top - .145, 0)))
        bottom = _readings(scene, lesson, probe, video, cx, width, compare)
        plot = _plot(scene, lesson.scene, cx, width, bottom, top - (.59 if compare else 0))
        occupied = {}
        # Explicit text has a fixed anchor. Place automatic labels around it.
        for element in sorted(lesson.scene["elements"], key=lambda e: e["type"] != "text"):
            _element(scene, lesson, plot, element, video, occupied)
