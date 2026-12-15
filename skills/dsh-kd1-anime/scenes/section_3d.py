"""A plane through a wireframe cube. The edge-on view hides one dimension."""

from itertools import product

import manimgx as m


tilt = 0.55
half_side = 1.85


def corners():
    span = half_side / max(1, abs(tilt))
    return [(x * span, y * half_side, tilt * x * span)
            for x, y in ((-1, -1), (1, -1), (1, 1), (-1, 1))]


class Section3D(m.ThreeDScene):
    def construct(self):
        self.set_camera_orientation(phi=55 * m.DEGREES, theta=-45 * m.DEGREES, zoom=0.9)
        for vertex in product((-half_side, half_side), repeat=3):
            for axis in range(3):
                if vertex[axis] < 0:
                    other = list(vertex)
                    other[axis] = half_side
                    self.add(m.Line(vertex, other, color=m.GRAY, stroke_width=3))
        section = m.Polygon(*corners(), color=m.GOLD, stroke_width=6, fill_opacity=0.65)
        self.add(section)
        title = m.Text("转到侧面，截面为什么只剩一条线？", font_size=36).to_edge(m.UP, buff=0.35)
        equation = m.MathTex(f"z={tilt:g}x", color=m.GOLD).to_edge(m.DOWN, buff=0.35)
        self.add_fixed_in_frame_mobjects(title, equation)
        self.wait(0.7)
        self.move_camera(phi=90 * m.DEGREES, theta=-90 * m.DEGREES, run_time=1)
        self.wait(0.8)
        self.move_camera(phi=55 * m.DEGREES, theta=-45 * m.DEGREES, run_time=1)
        self.wait(0.5)
