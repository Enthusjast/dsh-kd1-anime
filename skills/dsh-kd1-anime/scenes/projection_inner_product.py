"""Recover two sine amplitudes on [-π, π] by pairing signed areas."""

from math import pi, sin

import manimgx as m

from dsh_kd1_anime.teaching import Caption, TeachingLayout


amplitudes = (1, 1 / 2)
first, second = 5, 8


def component(n, x):
    return amplitudes[n - 1] * sin(n * x)


def measure(t):
    values = {}
    for n, start in enumerate((first, second), 1):
        if t < start:
            reading = {"reason": "尚未展示这一项的投影结果"}
        else:
            # The other frequency contributes zero over a full period.
            integral = pi * amplitudes[n - 1]
            reading = {"value": integral / pi}
        values[f"coefficient_{n}"] = {**reading, "unit": "1"}
    return {
        "physicalTime": t,
        "method": "合成波乘以目标正弦后积分。异频乘积积分为零，同频平方积分为 π，再除以 π。",
        "conditions": "区间为 [−π, π]，目标为 sin x 或 sin 2x；时间为演示秒数。",
        "values": values,
    }


class ProjectionInnerProduct(m.Scene):
    def construct(self):
        layout = TeachingLayout(self, preset="compare")
        caption = Caption(self, font_size=30)
        layout.replace("title", m.Text("怎样从合成波中找回两个系数？", font_size=38))
        axes = m.Axes(x_range=(-pi, pi, pi / 2), y_range=(-1.5, 1.5, 0.5),
                      x_length=6, y_length=3.9, tips=False, axis_config={"color": m.GRAY})
        axes.move_to(3.1 * m.LEFT)
        self.add(axes, m.MathTex(r"-\pi", font_size=34).next_to(axes.c2p(-pi, 0), m.LEFT, buff=0.1),
                 m.MathTex(r"\pi", font_size=34).next_to(axes.c2p(pi, 0), m.RIGHT, buff=0.1))

        def formulas(*rows):
            layout.replace("right", layout.stack(rows, "right", buff=0.6)).shift(0.55 * m.UP)

        integral = r"\int_{-\pi}^{\pi}"
        waves = m.VGroup(axes.plot(lambda x: component(1, x), color=m.BLUE),
                         axes.plot(lambda x: component(2, x), color=m.TEAL),
                         axes.plot(lambda x: component(1, x) + component(2, x), color=m.GOLD))
        expression = m.MathTex(r"f(x)", "=", r"\sin x", "+", r"\frac{\sin 2x}{2}", font_size=42)
        for i, color in ((0, m.GOLD), (2, m.BLUE), (4, m.TEAL)):
            expression[i].set_color(color)
        self.add(waves)
        formulas(expression, m.MathTex(integral + r"f(x)\sin x\,dx = ?", font_size=42))
        caption.replace("先把金色合成波乘以蓝色正弦，再对一个周期积分。")
        self.wait(2)

        # Reflect x about ±π/2: sin x is unchanged but sin 2x changes sign.
        self.remove(waves)
        product = r"\sin x\sin 2x"
        expanded = m.MathTex(r"\sin^2 x +", r"\frac{1}{2}" + product, font_size=42)
        expanded[1].set_color(m.PURPLE)
        formulas(m.MathTex(r"f(x)\sin x =", font_size=42), expanded,
                 m.MathTex(integral + product + r"\,dx=0", font_size=40, color=m.PURPLE))
        caption.replace("沿虚线配对：第一因子不变，第二因子反号，正负面积抵消。")
        curve = axes.plot(lambda x: sin(x) * sin(2 * x), color=m.PURPLE)
        pairs = m.VGroup(curve, m.MathTex(product, color=m.PURPLE, font_size=40).next_to(axes, m.UP, buff=0.2))
        offset = m.ValueTracker(0.15)
        for center in (-pi / 2, pi / 2):
            pairs.add(m.DashedLine(axes.c2p(center, -1), axes.c2p(center, 1), color=m.GRAY))
            for side in (-1, 1):
                end = center + side * pi / 2
                pairs.add(axes.get_area(curve, x_range=sorted((center, end)), color=m.PURPLE, stroke_width=0))
                x = (center + end) / 2
                sign = 1 if sin(x) * sin(2 * x) > 0 else -1
                pairs.add(m.MathTex("+A" if sign > 0 else "-A", font_size=38).move_to(axes.c2p(x, sign * 1.1)))

                def height(line, midpoint=center, direction=side):
                    x = midpoint + direction * offset.get_value()
                    line.put_start_and_end_on(axes.c2p(x, 0), axes.c2p(x, sin(x) * sin(2 * x)))

                pairs.add(m.Line(stroke_width=5).add_updater(height, call_updater=True))
        self.add(pairs)
        self.play(offset.animate.set_value(pi / 2 - 0.15), run_time=first - 2, rate_func=m.linear)
        self.remove(pairs)

        def project(n, color, expansion, quotient, explanation, duration):
            argument = "x" if n == 1 else "2x"
            square = axes.plot(lambda x: sin(n * x)**2, color=color)
            area = axes.get_area(square, color=color, stroke_width=0)
            mean = m.DashedLine(axes.c2p(-pi, 0.5), axes.c2p(pi, 0.5))
            label = m.MathTex(r"\frac{1}{2}", font_size=32).next_to(mean, m.LEFT, buff=0.1)
            identity = m.MathTex(rf"\sin^2 {argument} = \frac{{1-\cos {2*n}x}}{{2}}",
                                 font_size=38, color=color).next_to(axes, m.DOWN, buff=0.17)
            graph = m.VGroup(area, square, mean, label, identity)
            self.add(graph)
            formulas(m.MathTex(integral + rf"f(x)\sin {argument}\,dx", font_size=42),
                     m.MathTex(expansion, color=color, font_size=42),
                     m.MathTex(rf"b_{n}={quotient}", color=color, font_size=46))
            caption.replace(explanation)
            self.wait(duration)
            self.remove(graph)

        project(1, m.BLUE, r"=\pi+\frac{1}{2}\cdot 0=\pi", r"\frac{\pi}{\pi}=1",
                "余弦的平均值为零，平方项的积分就是 2π × 1/2 = π。", second - first)
        project(2, m.TEAL, r"=0+\frac{1}{2}\cdot\pi=\frac{\pi}{2}", r"\frac{\pi/2}{\pi}=\frac{1}{2}",
                "改乘 sin 2x，异频项抵消，留下 π 的一半。", 10 - second)

        self.add(waves)
        result = m.MathTex("b_1=1", r"\qquad", r"b_2=\frac{1}{2}", font_size=46)
        result[0].set_color(m.BLUE)
        result[2].set_color(m.TEAL)
        formulas(m.MathTex(r"b_n=\frac{1}{\pi}" + integral + r"f(x)\sin(nx)\,dx", font_size=38), result)
        caption.replace("异频相消，同频留下系数的 π 倍，所以要除以 π。")
        self.wait(2 - 1 / m.config.frame_rate)  # GX emits one final frame after the last wait.
