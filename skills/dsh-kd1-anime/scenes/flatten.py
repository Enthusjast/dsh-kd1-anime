"""Author A: shear stays fixed, only the second column's height changes."""

import manimgx as m


s = 0.65
d = 0.0  # final signed height; try 0.5
unit = 2.8


def columns(progress):
    height = 1 + (d - 1) * progress
    return m.RIGHT, s * m.RIGHT + height * m.UP


class FlattenMap(m.Scene):
    def construct(self):
        self.add(m.Text("改变矩阵：单位正方形的像还有面积吗？", font_size=36).to_edge(m.UP))
        original = m.Square(side_length=unit, color=m.BLUE, fill_opacity=0.45)
        self.add(original.move_to(3.2 * m.LEFT))
        self.add(m.Text("原面积：1", color=m.BLUE, font_size=32).move_to(3.2 * m.LEFT + 2.55 * m.DOWN))
        progress = m.ValueTracker(0)
        origin = 0.7 * m.RIGHT + unit / 2 * m.DOWN

        def image():
            first, second = columns(progress.get_value())
            u, v = unit * first, unit * second
            return m.Polygon(origin, origin + u, origin + u + v, origin + v,
                             color=m.GOLD, stroke_width=6, fill_opacity=0.65)

        self.add(m.always_redraw(image))
        formula = m.MathTex(rf"A e_1=(1,0),\quad A e_2=({s:g},d)", color=m.GOLD)
        self.add(formula.move_to(3 * m.RIGHT + 2.2 * m.UP))
        height = m.DecimalNumber(1, color=m.GOLD)
        area = m.DecimalNumber(1, color=m.GOLD)
        height.add_updater(lambda obj: obj.set_value(columns(progress.get_value())[1][1]))
        area.add_updater(lambda obj: obj.set_value(abs(height.get_value())))
        row = m.VGroup(m.MathTex("d="), height, m.MathTex(r"|\det A|="), area)
        self.add(row.arrange(m.RIGHT, buff=0.28).move_to(3 * m.RIGHT + 2.55 * m.DOWN))
        self.wait(0.5)
        self.play(progress.animate.set_value(1), run_time=2, rate_func=m.linear)
        self.wait(1.5)
