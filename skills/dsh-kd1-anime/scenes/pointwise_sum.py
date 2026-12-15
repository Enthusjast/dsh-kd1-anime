"""Add signed heights at one x, then sweep the same operation across a period."""

from math import pi, sin

import manimgx as m

from dsh_kd1_anime.teaching import Caption, MeasurementLabel, TeachingLayout


def heights(x):
    return sin(x), sin(2 * x) / 2


def position(t):
    return pi / 4 if t < 5 else pi * (min(t, 7) - 6)


def measure(t):
    x = position(t)
    a, b = heights(x)
    return {
        "physicalTime": max(0, min(t - 5, 2)),
        "method": "在同一横坐标求两个有向高度，再相加。时间只计算扫描过程。",
        "conditions": "前五秒在 π/4 示范，随后从 −π 到 π 匀速扫描两秒，终点定格。",
        "values": {"x": {"value": x, "unit": "rad"}, "left_height": {"value": a, "unit": "1"},
                   "right_height": {"value": b, "unit": "1"}, "sum_height": {"value": a + b, "unit": "1"}},
    }


class PointwiseSum(m.Scene):
    def construct(self):
        layout = TeachingLayout(self)
        layout.replace("title", m.Text("两条波相加，究竟加的是什么？", font_size=38))
        caption = Caption(self)
        axes = m.Axes(x_range=(-pi, pi, pi / 2), y_range=(-1.6, 1.6, 0.5), x_length=6.4,
                      y_length=4.4, tips=False, axis_config={"color": m.GRAY}).shift(3.1 * m.LEFT)
        domain = (-pi, pi)
        self.add(axes, axes.plot(lambda x: heights(x)[0], x_range=domain, color=m.BLUE))
        for x, label in [(-pi, r"-\pi"), (pi, r"\pi")]:
            self.add(m.MathTex(label, font_size=48).move_to(axes.c2p(x, -1.78)))
        x0 = position(0)
        a, b = heights(x0)
        base = axes.c2p(x0, 0)
        first, second = axes.c2p(x0, a), axes.c2p(x0, a + b)
        guide = m.DashedLine(axes.c2p(x0, -1.5), axes.c2p(x0, 1.5), color=m.GRAY)
        blue = m.Line(base, first, color=m.BLUE, stroke_width=8)
        teal = m.Line(base, axes.c2p(x0, b), color=m.TEAL, stroke_width=8)
        point = m.Dot(second, color=m.GOLD, radius=0.09)
        labels = []
        for label, value, color in [(r"a=\sin x", a, m.BLUE), (r"b=\frac{\sin 2x}{2}", b, m.TEAL),
                                    (r"a+b", a + b, m.GOLD)]:
            reading = MeasurementLabel({"value": value, "unit": "1"}, color=color, font_size=39, decimals=3)
            labels.append(m.VGroup(m.MathTex(label, r"\approx", color=color, font_size=40), reading).arrange(m.RIGHT))
        anchor = m.MathTex(r"x=\frac{\pi}{4}", font_size=43)
        layout.stack([anchor, *labels], "right", buff=0.6)
        self.add(guide, blue, anchor, labels[0])
        caption.replace("固定横坐标，先从零线量出蓝色的高度。")
        self.wait(2)
        self.add(axes.plot(lambda x: heights(x)[1], x_range=domain, color=m.TEAL), labels[1], teal)
        caption.replace("把青色高度搬到蓝色顶端，横坐标不变。")
        self.play(teal.animate.shift(first - base), run_time=1.4)
        self.wait(0.6)
        self.add(point, labels[2])
        caption.replace("金点的高度就是两项之和。负的高度向下加。")
        self.wait(1)
        self.remove(blue, teal, anchor, *labels)
        formula = m.MathTex(r"f(x)=", r"\sin x", r"+", r"\frac{\sin 2x}{2}", font_size=42)
        for i, color in [(0, m.GOLD), (1, m.BLUE), (3, m.TEAL)]:
            formula[i].set_color(color)
        layout.replace("right", formula)
        clock = m.ValueTracker(5)

        def track(obj):
            x = position(clock.get_value())
            obj.move_to(axes.c2p(x, sum(heights(x))))
            guide.move_to(axes.c2p(x, 0))

        point.add_updater(track, call_updater=True)
        curve = axes.plot(lambda x: sum(heights(x)), x_range=domain, color=m.GOLD)
        self.play(clock.animate.set_value(7), m.Create(curve), rate_func=m.linear, run_time=2)
        point.clear_updaters()
        self.wait(1 - 1 / m.config.frame_rate)
