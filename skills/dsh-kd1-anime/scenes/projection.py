"""Author B: one fixed unit square, camera turns edge-on and returns."""

import manimgx as m


unit = 2.8
oblique = 45 * m.DEGREES


def corners():
    center = 3 * m.RIGHT
    return [center + unit / 2 * direction for direction in (m.DL, m.DR, m.UR, m.UL)]


class SideProjection(m.ThreeDScene):
    def construct(self):
        self.set_camera_orientation(phi=oblique, theta=-90 * m.DEGREES)
        self.add(m.Polygon(*corners(), color=m.GOLD, stroke_width=6, fill_opacity=0.65))
        original = m.Square(side_length=unit, color=m.BLUE, fill_opacity=0.45)
        self.add_fixed_in_frame_mobjects(
            m.Text("只转镜头：侧面看成线，纸面面积变了吗？", font_size=36).to_edge(m.UP),
            original.move_to(3.2 * m.LEFT),
            m.Text("原面积：1", color=m.BLUE, font_size=32).move_to(3.2 * m.LEFT + 2.55 * m.DOWN),
            m.Text("纸面面积：1", color=m.GOLD, font_size=32).move_to(3 * m.RIGHT + 2.55 * m.DOWN),
        )
        self.wait(0.5)
        self.move_camera(phi=90 * m.DEGREES, run_time=1)
        self.wait(1)
        self.move_camera(phi=oblique, run_time=1)
        self.wait(0.5)
