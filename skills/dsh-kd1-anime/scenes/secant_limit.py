"""Two moving points approach one fixed point. The original quotient needs h ≠ 0."""

from typing import NamedTuple

import manimgx as m

from dsh_kd1_anime.teaching import TeachingLayout


a = 0.8
start_h = 0.68
stop_h = 0.08
start = 0.5
duration = 2.0


def f(x):
    return x**2


def slope(h):
    return (f(a + h) - f(a)) / h


class State(NamedTuple):
    elapsed: float
    h: float
    slope: float | None
    limit: float


def state(t, sign):
    elapsed = min(max(t - start, 0), duration)
    progress = float(m.smooth(elapsed / duration))
    h = sign * ((1 - progress) * start_h + progress * stop_h)
    return State(elapsed, h, slope(h) if h else None, 2 * a)


def measure(t):
    values = {}
    for name, sign in (("left", -1), ("right", 1)):
        current = state(t, sign)
        values[f"{name}_h"] = {"value": current.h, "unit": "1"}
        if current.slope is None:
            values[f"{name}_slope"] = {"reason": "增量为零，原差商分母为零", "unit": "1"}
        else:
            values[f"{name}_slope"] = {"value": current.slope, "unit": "1"}
    values["limit"] = {"value": current.limit, "unit": "1"}
    return {
        "physicalTime": current.elapsed,
        "method": "用两点纵坐标之差除以 h。仅当 h≠0 时可约分为 2a+h，因此左右极限均为 2a",
        "conditions": f"f(x)=x²，a={a:g}，两点等距缓动靠近，计时只累计运动时间",
        "values": values,
    }


class SecantLimit(m.Scene):
    def construct(self):
        layout = TeachingLayout(self)
        layout.replace("title", m.Text("两条割线会靠向同一条直线吗？", font_size=38))
        axes = m.Axes(x_range=(-0.5, 2, 0.5), y_range=(-0.7, 2.8, 0.5),
                      x_length=4, y_length=5.6, tips=False, axis_config={"color": m.GRAY})
        axes.move_to(3.55 * m.LEFT + 0.4 * m.DOWN)
        graph = axes.plot(f, x_range=(-0.45, 1.65), color=m.BLUE)
        point = axes.c2p(a, f(a))
        clock = m.ValueTracker(start)
        self.add(axes, graph, m.MathTex("y=x^2", color=m.BLUE).move_to(3.65 * m.LEFT + 1.7 * m.UP))
        formula = m.MathTex(r"k(h)=\frac{f(a+h)-f(a)}{h}")
        domain = m.MathTex(rf"a={a:g},\quad h\ne 0")
        conclusion = m.MathTex(rf"k(h)=2a+h\ \to\ {state(0, 1).limit:g}")

        def branch(sign, color):
            initial = state(0, sign)
            left_x = 0.25 if sign > 0 else 0.05
            line = m.Line(color=color, stroke_width=5)
            dot = m.Dot(color=color, radius=0.075)
            increment = m.DecimalNumber(initial.h, include_sign=True, color=color, font_size=40)
            quotient = m.DecimalNumber(initial.slope, include_sign=True, color=color, font_size=40)
            row = layout.align([m.MathTex("h=", color=color, font_size=40), increment,
                                m.MathTex("k=", color=color, font_size=40), quotient], "right", buff=0.35)

            def update(group):
                current = state(clock.get_value(), sign)
                x = a + current.h
                dot.move_to(axes.c2p(x, f(x)))
                increment.set_value(current.h)
                if current.slope is None:
                    line.set_opacity(0)
                    row.remove(quotient)
                    row.add(m.Text("未定义", color=color, font_size=27).move_to(quotient))
                    group.remove_updater(update)
                    return
                quotient.set_value(current.slope)

                def endpoint(x):
                    return axes.c2p(x, f(a) + current.slope * (x - a))

                line.put_start_and_end_on(endpoint(left_x), endpoint(1.65))

            self.add(m.VGroup(line, dot, row).add_updater(update, call_updater=True))
            return row

        left = branch(-1, m.GOLD)
        right = branch(1, m.TEAL)
        layout.stack([formula, domain, right, left, conclusion], "right", buff=0.58)
        self.add(formula, domain, m.Dot(point, radius=0.055))
        self.wait(start)
        self.play(clock.animate.set_value(start + duration), run_time=duration, rate_func=m.linear)
        self.add(conclusion)
        self.wait(1.5)
