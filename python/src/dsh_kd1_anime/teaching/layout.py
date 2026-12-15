"""Position GX objects in scene units. Layout never rescales the author's geometry."""

from dataclasses import dataclass
from math import isclose, isfinite

import manimgx as m
import numpy as np


@dataclass(frozen=True)
class _Zone:
    x: float
    y: float
    width: float
    height: float

    def check(self, name, width, height):
        if width > self.width + 1e-8 or height > self.height + 1e-8:
            raise ValueError(
                f"{name} 需要 {width:.2f} × {height:.2f}，可用 {self.width:.2f} × {self.height:.2f}。"
                "请拆行、换区或分页。"
            )


def _is_label(obj):
    return isinstance(obj, (m.Typst, m.DecimalNumber)) or (
        isinstance(obj, (m.Group, m.VGroup)) and bool(obj.submobjects)
        and all(_is_label(child) for child in obj.submobjects)
    )


def _check_gap(buff):
    if not isfinite(buff) or buff < 0:
        raise ValueError("间距须为非负有限值")


class MeasurementLabel(m.VGroup):
    """A numeric measure(t)['values'] entry, or a zero-argument function returning one.

    Only the glyphs are rounded. The native DecimalNumber keeps the raw value;
    units are literal text, with '1' denoting a dimensionless number.
    """

    def __init__(self, reading, *, decimals=2, font_size=48, color=m.WHITE):
        if type(decimals) is not int or decimals < 0:
            raise ValueError("小数位数须为非负整数")
        value, unit = self._parts(reading() if callable(reading) else reading)
        self.number = m.DecimalNumber(value, num_decimal_places=decimals, font_size=font_size,
                                      color=color, edge_to_fix=m.ORIGIN)
        super().__init__(self.number)
        self.unit = "1"
        self._arrange(unit)
        if callable(reading):
            self.add_updater(lambda obj: obj._refresh(reading()))

    @staticmethod
    def _parts(reading):
        value, unit = reading.get("value"), reading.get("unit")
        if type(value) not in (int, float) or not isfinite(value) or not isinstance(unit, str) or not unit.strip():
            raise ValueError("读数须包含有限 value 和非空 unit，未定义的量请另作说明")
        return value, unit

    def _arrange(self, unit):
        if unit != self.unit:
            if self.unit != "1":
                self.remove(self[1])
            if unit != "1":
                self.add(m.Text(unit, font_size=self.number.font_size * 0.8, color=self.number.get_color()))
            self.unit = unit
        if unit != "1":
            self.arrange(m.RIGHT, buff=0.14)

    def _refresh(self, reading):
        value, unit = self._parts(reading)
        if value == self.number.get_value() and unit == self.unit:
            return
        if unit == self.unit == "1":
            self.number.set_value(value)
            return
        center = self.get_center()
        self.number.set_value(value)
        self._arrange(unit)
        self.move_to(center)


class TeachingLayout:
    """Use split (diagram/formulas), compare (equal columns), or vertical (two rows).

    All presets reserve a title. Only replace() adds objects to the scene. In 3D,
    layout pins text to the screen and never positions objects in world space.
    """

    def __init__(self, scene, preset="split", *, margin=0.45, gap=0.4, min_font_size=24):
        self.scene = scene
        self._owned = {}
        self.min_font_size = min_font_size
        _check_gap(margin)
        _check_gap(gap)
        if not isfinite(min_font_size) or min_font_size <= 0:
            raise ValueError("最小字号须为正有限值")
        width = m.config.frame_width - 2 * margin
        height = m.config.frame_height - 2 * margin
        self._screen = _Zone(0, 0, width, height)
        self._check_camera()
        title = 0.8
        body = height - title - gap
        y = -(title + gap) / 2
        if width <= gap or body <= gap:
            raise ValueError("边距或间距过大，画面内没有足够的排版空间")
        self.zones = {"title": _Zone(0, (height - title) / 2, width, title)}
        if preset == "vertical":
            row = (body - gap) / 2
            self.zones["top"] = _Zone(0, y + (row + gap) / 2, width, row)
            self.zones["bottom"] = _Zone(0, y - (row + gap) / 2, width, row)
        elif preset in ("split", "compare"):
            left = (width - gap) * (0.45 if preset == "split" else 0.5)
            right = width - gap - left
            self.zones["left"] = _Zone((left - width) / 2, y, left, body)
            self.zones["right"] = _Zone((width - right) / 2, y, right, body)
        else:
            raise ValueError(f"未知布局 {preset!r}，可选 split、compare、vertical")

    def _check_camera(self):
        camera = self.scene.camera
        if camera.three_d != self.scene.three_d:
            raise ValueError("相机与场景维度不一致")
        if not self.scene.three_d and not (
            np.allclose(camera.frame_center, m.ORIGIN)
            and isclose(camera.frame_width, m.config.frame_width)
            and isclose(camera.frame_height, m.config.frame_height)
            and isclose(camera.zoom_tracker.get_value(), 1)
        ):
            raise ValueError("教学布局仅支持默认二维取景，平移或缩放后请直接定位对象")

    def _check(self, obj, name):
        if self.scene.three_d and not _is_label(obj):
            raise ValueError("三维场景仅支持屏幕固定文字")
        for part in obj.get_family():
            if isinstance(part, (m.Typst, m.DecimalNumber)) and part.font_size + 1e-8 < self.min_font_size:
                raise ValueError(f"{name} 字号 {part.font_size:g} 低于最小字号 {self.min_font_size:g}，请拆行或分页")

    def _move(self, obj, x, y):
        obj.move_to((x, y, 0))
        if self.scene.three_d:
            self.scene.camera.add_fixed_in_frame_mobjects(obj)
        return obj

    def place(self, obj, zone):
        """Center one object in a named zone and return it for scene.add or animation."""
        self._check_camera()
        box = self.zones[zone]
        self._check(obj, zone)
        box.check(zone, obj.width, obj.height)
        return self._move(obj, box.x, box.y)

    def _arrange(self, objects, zone, buff, edge, vertical):
        self._check_camera()
        _check_gap(buff)
        box = self.zones[zone]
        if edge[1 if vertical else 0] or edge[2]:
            raise ValueError("列只能按左右边缘对齐，行只能按上下边缘对齐")
        group = m.VGroup(*objects)
        if not len(group):
            raise ValueError(f"{zone} 组为空")
        self._check(group, zone)
        # Check the complete row/column before GX mutates any of the author's objects.
        widths = [obj.width for obj in group]
        heights = [obj.height for obj in group]
        spaces = buff * (len(group) - 1)
        if vertical:
            box.check(f"{zone} 列", max(widths), sum(heights) + spaces)
        else:
            box.check(f"{zone} 行", sum(widths) + spaces, max(heights))
        group.arrange(m.DOWN if vertical else m.RIGHT, buff=buff, aligned_edge=edge)
        return self._move(group, box.x, box.y)

    def stack(self, objects, zone, *, buff=0.3, aligned_edge=m.ORIGIN):
        """Arrange a column from top to bottom using the typeset extents."""
        return self._arrange(objects, zone, buff, aligned_edge, True)

    def align(self, objects, zone, *, buff=0.2, aligned_edge=m.ORIGIN):
        """Arrange a row from left to right using the typeset extents."""
        return self._arrange(objects, zone, buff, aligned_edge, False)

    def avoid(self, label, obstacles, *, buff=0.12):
        """Find a nearby free label center among the screen and obstacle boundaries."""
        self._check_camera()
        _check_gap(buff)
        if not _is_label(label):
            raise ValueError("只能移动文字标签，不能移动点或曲线")
        self._check(label, "标签")
        self._screen.check("标签", label.width, label.height)
        dx = (self._screen.width - label.width) / 2
        dy = (self._screen.height - label.height) / 2
        x, y, _ = label.get_center()
        x, y = np.clip(x, -dx, dx), np.clip(y, -dy, dy)
        xs, ys = {x}, {y}
        blocked = []
        fixed = self.scene.camera.fixed_in_frame_mobjects if self.scene.three_d else None
        for i, obj in enumerate(obstacles):
            if fixed is not None and obj not in fixed:
                raise ValueError("三维场景只能避让屏幕固定对象")
            cx, cy, _ = obj.get_center()
            w = (obj.width + label.width) / 2 + buff
            h = (obj.height + label.height) / 2 + buff
            blocked.append((cx - w, cx + w, cy - h, cy + h, f"#{i} {type(obj).__name__}"))
            xs.update(u for u in (cx - w, cx + w) if -dx <= u <= dx)
            ys.update(v for v in (cy - h, cy + h) if -dy <= v <= dy)
        # A closest feasible point lies on the original coordinate or a box edge.
        best = float("inf")
        candidates = sorted(ys, key=lambda v: (abs(v - y), v))
        for u in sorted(xs, key=lambda u: (abs(u - x), u)):
            distance_x = (u - x)**2
            if distance_x >= best:
                break
            intervals = [(bottom, top) for left, right, bottom, top, _ in blocked if left < u < right]
            for v in candidates:
                distance = distance_x + (v - y)**2
                if distance >= best:
                    break
                if not any(bottom < v < top for bottom, top in intervals):
                    best, target = distance, (u, v)
                    break
        if not isfinite(best):
            raise ValueError("标签无可用位置，冲突对象 " + ", ".join(item[-1] for item in blocked))
        return self._move(label, *target)

    def replace(self, key, obj):
        """Add a fresh object in a zone, removing only the previous object installed here."""
        current = set(obj.get_family())
        if any(not current.isdisjoint(root.get_family()) for root in self.scene.mobjects):
            raise ValueError("替换内容不能复用场景中已有的参照物")
        self.place(obj, key)
        if key in self._owned:
            self.scene.remove(self._owned[key])
        self.scene.add(obj)
        self._owned[key] = obj
        return obj


class Caption:
    """Own one top or bottom caption. Replace it with text or a fresh GX label group."""

    def __init__(self, scene, *, edge=m.DOWN, margin=0.45, font_size=32):
        if not (np.array_equal(edge, m.UP) or np.array_equal(edge, m.DOWN)):
            raise ValueError("字幕仅支持 m.UP 或 m.DOWN")
        self._layout = TeachingLayout(scene, margin=margin)
        self._side = edge[1]
        self.font_size = font_size

    def replace(self, text):
        """Place the new caption inside the safe margins before removing the old one."""
        if isinstance(text, str) and text.strip():
            text = m.Text(text, font_size=self.font_size)
        if not _is_label(text):
            raise ValueError("字幕须为非空文字或 GX 文字组")
        screen = self._layout._screen
        y = self._side * (screen.height - text.height) / 2
        self._layout.zones["caption"] = _Zone(0, y, screen.width, screen.height)
        return self._layout.replace("caption", text)
