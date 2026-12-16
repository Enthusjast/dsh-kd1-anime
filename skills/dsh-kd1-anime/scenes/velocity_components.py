"""A velocity and its perpendicular components share the same scale."""

from math import hypot

import manimgx as m


vx, vy = 4, 3  # m/s


class VelocityComponents(m.Scene):
    def construct(self):
        self.add(m.Text("两个垂直分速度，怎样合成？", font_size=40).to_edge(m.UP))
        origin = 5.6 * m.LEFT + 1.8 * m.DOWN
        corner = origin + vx * m.RIGHT
        tip = corner + vy * m.UP
        for start, end, color in ((origin, corner, m.BLUE), (corner, tip, m.TEAL), (origin, tip, m.GOLD)):
            self.add(m.Arrow(start, end, buff=0, color=color))
        self.add(m.MathTex(f"v_x={vx}", color=m.BLUE).next_to((origin + corner) / 2, m.DOWN))
        self.add(m.MathTex(f"v_y={vy}", color=m.TEAL).next_to((corner + tip) / 2, m.RIGHT))
        speed = hypot(vx, vy)
        self.add(m.MathTex(f"|v|={speed:g}", color=m.GOLD).next_to((origin + tip) / 2, m.UL))
        formula = m.VGroup(
            m.MathTex(r"|v|^2=v_x^2+v_y^2"),
            m.MathTex(rf"|v|=\sqrt{{{vx}^2+{vy}^2}}={speed:g}", color=m.GOLD),
            m.Text("速度单位为米每秒", font_size=30),
        ).arrange(m.DOWN, buff=0.55).move_to(3.7 * m.RIGHT)
        self.add(formula)
        self.add(m.Text("两分量垂直，合速度的大小等于直角三角形的斜边长。", font_size=31).to_edge(m.DOWN))
