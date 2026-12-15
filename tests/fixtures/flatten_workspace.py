"""Minimal workspace rewrite: hold the proposed endpoint for inspection at 3 s."""

import manimgx as m


d = 0.0
height = d
area = abs(d)


class WorkspaceMap(m.Scene):
    def construct(self):
        origin = (0.7, -0.1, 0)
        x = 0.7 + 2.8 * 0.65
        y = -0.1 + 2.8 * height
        self.add(m.Polygon(origin, (3.5, -0.1, 0), (x + 2.8, y, 0), (x, y, 0),
                           color=m.GOLD, stroke_width=6, fill_opacity=0.65))
        for label, value, center in (("d=", d, 1.71), (r"|\det A|=", area, 5.46)):
            number = m.DecimalNumber(value, color=m.GOLD).move_to((center, -3.4, 0))
            self.add(m.MathTex(label).next_to(number, m.LEFT), number)
        self.wait(3.5)
