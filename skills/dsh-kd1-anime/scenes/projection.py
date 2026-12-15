"""One fixed unit square. The camera turns edge-on and returns."""

from typing import NamedTuple

import manimgx as m


unit = 2.8
side_length = 1.0
oblique = 45.0
edge = 90.0
start = 0.5
turn = 1.0
hold = 1.0
back = start + turn + hold


class State(NamedTuple):
    elapsed: float
    angle: float
    side: float

    @property
    def area(self):
        return self.side**2

    def corners(self):
        center = 3 * m.RIGHT
        return [center + self.side * unit / 2 * direction for direction in (m.DL, m.DR, m.UR, m.UL)]


def state(t):
    forward = min(max(t - start, 0), turn)
    returning = min(max(t - back, 0), turn)
    progress = m.smooth(forward / turn) - m.smooth(returning / turn)
    angle = oblique + (edge - oblique) * float(progress)
    return State(forward + returning, angle, side_length)


def measure(t):
    current = state(t)
    return {
        "physicalTime": current.elapsed,
        "method": "视角是视线与 z 轴的夹角，纸面面积等于两条垂直边的长度之积",
        "conditions": "仅镜头转动，纸面不变形。计时只累计转动时间，侧视时投影成线",
        "values": {
            "view_angle": {"value": current.angle, "unit": "°"},
            "physical_area": {"value": current.area, "unit": "平方单位"},
        },
    }


class SideProjection(m.ThreeDScene):
    def construct(self):
        initial = state(0)
        self.set_camera_orientation(phi=initial.angle * m.DEGREES, theta=-90 * m.DEGREES)
        self.add(m.Polygon(*initial.corners(), color=m.GOLD, stroke_width=6, fill_opacity=0.65))
        original = m.Square(side_length=initial.side * unit, color=m.BLUE, fill_opacity=0.45)
        self.add_fixed_in_frame_mobjects(
            m.Text("只转镜头：侧面看成线，纸面面积变了吗？", font_size=36).to_edge(m.UP),
            original.move_to(3.2 * m.LEFT),
            m.Text(f"原面积：{initial.area:g}", color=m.BLUE, font_size=32).move_to(3.2 * m.LEFT + 2.55 * m.DOWN),
            m.Text(f"纸面面积：{initial.area:g}", color=m.GOLD, font_size=32).move_to(3 * m.RIGHT + 2.55 * m.DOWN),
        )
        self.wait(start)
        self.move_camera(phi=state(start + turn).angle * m.DEGREES, run_time=turn, rate_func=m.smooth)
        self.wait(hold)
        self.move_camera(phi=state(back + turn).angle * m.DEGREES, run_time=turn, rate_func=m.smooth)
        self.wait(0.5)
