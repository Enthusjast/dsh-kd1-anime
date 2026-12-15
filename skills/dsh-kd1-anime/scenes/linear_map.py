"""Follow the columns of a shear and vertical scaling, including rank loss."""

import manimgx as m


shear = 0.65
vertical = 0  # Final height with sign. Try 0.5 or -1.


def columns(t):
    return m.RIGHT, shear * t * m.RIGHT + (1 + (vertical - 1) * t) * m.UP


class LinearMap(m.Scene):
    def construct(self):
        progress = m.ValueTracker(0)
        origin = 5.4 * m.LEFT + 0.25 * m.DOWN
        unit = 2.25
        title = m.Text("两列向量共线时，面积还剩多少？", font_size=38).to_edge(m.UP)
        self.add(title, m.Line(origin + 0.6 * m.LEFT, origin + 4.45 * m.RIGHT, color=m.GRAY),
                 m.Line(origin + 2.5 * m.DOWN, origin + 2.7 * m.UP, color=m.GRAY))
        outline = m.Square(side_length=unit, stroke_width=2, color=m.GRAY)
        self.add(outline.move_to(origin + unit / 2 * m.UR))

        def image():
            first, second = columns(progress.get_value())
            u, v = unit * first, unit * second
            region = m.Polygon(origin, origin + u, origin + u + v, origin + v,
                               color=m.BLUE, fill_opacity=0.35)
            return m.VGroup(region, m.Arrow(origin, origin + u, buff=0, color=m.TEAL),
                            m.Arrow(origin, origin + v, buff=0, color=m.GOLD))

        self.add(m.always_redraw(image))
        labels = m.VGroup(m.MathTex(r"A e_1=(1,0)", color=m.TEAL),
                          m.MathTex(r"A e_2=(s,d)", color=m.GOLD),
                          m.MathTex(r"|\det A|=|d|", color=m.BLUE))
        self.add(labels.arrange(m.DOWN, buff=0.48).move_to(3.2 * m.RIGHT + m.UP))
        for index, (x, name, color) in enumerate(((1.5, "s", m.GOLD), (4.2, "d", m.BLUE))):
            label = m.MathTex(f"{name}=", color=color).move_to(x * m.RIGHT + 1.6 * m.DOWN)
            number = m.DecimalNumber(color=color).next_to(label)
            number.add_updater(lambda obj, i=index: obj.set_value(columns(progress.get_value())[1][i]),
                               call_updater=True)
            self.add(label, number)
        self.add(m.Text("灰框：原单位正方形", font_size=26).move_to(3.2 * m.RIGHT + 2.9 * m.DOWN))
        self.wait(0.5)
        self.play(progress.animate.set_value(1), run_time=2, rate_func=m.linear)
        self.wait(1.5)
