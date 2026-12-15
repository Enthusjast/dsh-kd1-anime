"""Two moving points approach one fixed point. Never evaluate the quotient at zero."""

import manimgx as m


a = 0.8
start_h = 0.68
stop_h = 0.08


def f(x):
    return x**2


def slope(h):
    return (f(a + h) - f(a)) / h


class SecantLimit(m.Scene):
    def construct(self):
        self.add(m.Text("两条割线会靠向同一条直线吗？", font_size=38).to_edge(m.UP))
        axes = m.Axes(x_range=(-0.5, 2, 0.5), y_range=(-0.7, 2.8, 0.5),
                      x_length=4, y_length=5.6, tips=False, axis_config={"color": m.GRAY})
        axes.move_to(3.55 * m.LEFT + 0.4 * m.DOWN)
        graph = axes.plot(f, x_range=(-0.45, 1.65), color=m.BLUE)
        point = axes.c2p(a, f(a))
        distance = m.ValueTracker(start_h)
        self.add(axes, graph, m.MathTex("y=x^2", color=m.BLUE).move_to(3.65 * m.LEFT + 1.7 * m.UP))
        self.add(m.MathTex(r"k(h)=\frac{f(a+h)-f(a)}{h}").move_to(3 * m.RIGHT + 1.9 * m.UP))
        self.add(m.MathTex(rf"a={a:g},\quad h\ne 0").move_to(3 * m.RIGHT + 0.8 * m.UP))

        def branch(sign, color):
            def h():
                return sign * distance.get_value()

            def endpoint(x):
                return axes.c2p(x, f(a) + slope(h()) * (x - a))

            left_x = 0.25 if sign > 0 else 0.05
            line = m.Line(endpoint(left_x), endpoint(1.65), color=color, stroke_width=5)
            line.add_updater(lambda obj: obj.put_start_and_end_on(endpoint(left_x), endpoint(1.65)))
            dot = m.Dot(color=color, radius=0.075)
            dot.add_updater(lambda obj: obj.move_to(axes.c2p(a + h(), f(a + h()))), call_updater=True)
            row = -0.7 + sign * 0.45
            for left, name, value in ((0.6, "h", h), (3.5, "k", lambda: slope(h()))):
                label = m.MathTex(f"{name}=", color=color, font_size=40).move_to(left * m.RIGHT + row * m.UP)
                number = m.DecimalNumber(value(), include_sign=True, color=color, font_size=40).next_to(label)
                number.add_updater(lambda obj, get=value: obj.set_value(get()))
                self.add(label, number)
            self.add(line, dot)

        branch(-1, m.GOLD)
        branch(1, m.TEAL)
        self.add(m.Dot(point, radius=0.055))
        self.wait(0.5)
        self.play(distance.animate.set_value(stop_h), run_time=2)
        conclusion = m.MathTex(rf"k(h)=2a+h\ \to\ {2*a:g}").move_to(3 * m.RIGHT + 2.4 * m.DOWN)
        self.add(conclusion)
        self.wait(1.5)
