"""One and five nonzero Fourier terms of the odd, 2π-periodic square wave."""

from math import pi, sin

import manimgx as m

from dsh_kd1_anime.teaching import Caption, MeasurementLabel, TeachingLayout


first_at = 5
five_at = 8
zoom_at = 10


def partial_sum(x, terms):
    return 4 / pi * sum(sin(n * x) / n for n in range(1, 2 * terms, 2))


def measure(t):
    terms = 5 if t >= five_at else 1 if t >= first_at else 0
    values = {"terms": {"value": terms, "unit": "项"}}
    if terms:
        x = pi / (2 * terms)
        values["peak_x"] = {"value": x, "unit": "rad"}
        values["peak_height"] = {"value": partial_sum(x, terms), "unit": "1"}
    else:
        values["peak_x"] = {"reason": "尚未画出部分和", "unit": "rad"}
        values["peak_height"] = {"reason": "尚未画出部分和", "unit": "1"}
    return {
        "physicalTime": min(max(t, 0), 12),
        "method": "前 N 个非零项的导数为 2sin(2Nx)/(πsin x)，在 π/(2N) 首次由正变负。代回部分和求峰高。",
        "conditions": "周期为 2π 的奇方波，正半周取 1。首峰指原点右侧第一个极大值，横向放大不改变读数。",
        "values": values,
    }


class PartialSumError(m.Scene):
    def construct(self):
        layout = TeachingLayout(self, preset="compare")
        caption = Caption(self)
        layout.replace("title", m.Text("换成奇方波，多加几项就没有误差了吗？", font_size=38))

        def panel(*lines):
            column = layout.stack(lines, "right", buff=0.47)
            layout.replace("right", column).shift(0.6 * m.UP)

        def square_wave(zoom):
            limit = pi / zoom
            axes = m.Axes(x_range=(-limit, limit, limit / 2), y_range=(-1.6, 1.6, 1),
                          x_length=5.8, y_length=4.5, tips=False, axis_config={"color": m.GRAY})
            axes.move_to(3.1 * m.LEFT)
            plot = m.VGroup(axes)
            bound = r"\pi" if zoom == 1 else r"\pi/5"
            for sign in (-1, 1):
                edge = sign * limit
                plot.add(m.Line(axes.c2p(0, sign), axes.c2p(edge, sign), stroke_width=4, color=m.WHITE))
                label = ("-" if sign < 0 else "") + bound
                direction = sign * m.RIGHT if zoom == 1 else m.DOWN
                plot.add(m.MathTex(label, font_size=44 if zoom == 1 else 32)
                         .next_to(axes.c2p(edge, 0), direction, buff=0.16))
                plot.add(m.MathTex(str(sign), font_size=32).next_to(axes.c2p(0, sign), sign * m.LEFT, buff=0.16))
                for x in ((0, edge) if zoom == 1 else (0,)):
                    plot.add(m.Circle(radius=0.055, color=m.WHITE, stroke_width=2,
                                      fill_color=m.BLACK, fill_opacity=1).move_to(axes.c2p(x, sign)))
                if zoom == 1:
                    plot.add(m.Dot(axes.c2p(edge, 0), radius=0.05))
            plot.add(m.Dot(axes.c2p(0, 0), radius=0.055))
            self.add(plot)
            return axes, plot

        axes, target = square_wave(1)
        panel(m.MathTex(r"f(x+2\pi)=f(x)"), m.MathTex(r"f(-x)=-f(x)"),
              m.MathTex(r"f(x)=1,\quad 0<x<\pi"))
        caption.replace("常数和余弦都是偶函数，乘上奇方波后积分为零。")
        self.wait(2)

        half = m.Rectangle(width=2.9, height=4.5, color=m.TEAL, stroke_width=0, fill_opacity=0.12)
        self.add(half.move_to(axes.c2p(pi / 2, 0)))
        integral = m.MathTex(r"b_n=\frac{2}{\pi}\int_0^\pi \sin(nx)\,dx", font_size=42, color=m.TEAL)
        result = m.MathTex(r"=\frac{2(1-\cos(n\pi))}{n\pi}", font_size=42)
        even = m.MathTex(r"n=2,4,\ldots\ \Rightarrow\ b_n=0", font_size=36)
        odd = m.MathTex(r"n=1,3,\ldots\ \Rightarrow\ b_n=\frac{4}{n\pi}", font_size=36, color=m.GOLD)
        coefficients = layout.stack([integral, result, even, odd], "right", buff=0.31)
        layout.replace("right", coefficients).shift(0.6 * m.UP)
        even.set_opacity(0)
        odd.set_opacity(0)
        caption.replace("方波乘正弦是偶函数，只算右半边再乘二。")
        self.wait(1)
        even.set_opacity(1)
        odd.set_opacity(1)
        self.wait(first_at - 3)

        def approximation(axes, at, zoom, color):
            readings = measure(at)["values"]
            terms = readings["terms"]["value"]
            x = readings["peak_x"]["value"]
            y = readings["peak_height"]["value"]
            curve = axes.plot(lambda u: partial_sum(u, terms), x_range=(-pi / zoom, pi / zoom, pi / 100),
                              color=color, stroke_width=4)
            peak = axes.c2p(x, y)
            gap = m.Line(axes.c2p(x, 1), peak, color=m.TEAL, stroke_width=6)
            marker = m.VGroup(gap, m.Dot(peak, radius=0.07, color=color))
            self.add(curve, marker)
            return curve, marker

        def peak_label(at, color):
            height = MeasurementLabel(measure(at)["values"]["peak_height"], decimals=3, color=color, font_size=40)
            return layout.align([m.Text("首峰高度", font_size=30), height], "right")

        self.remove(half)
        first, marker = approximation(axes, first_at, 1, m.BLUE)
        panel(m.Text("只取第一个非零项", font_size=32),
              m.MathTex(r"S_1(x)=\frac{4}{\pi}\sin x", color=m.BLUE), peak_label(first_at, m.BLUE))
        caption.replace("看青色线段：首项先低于方波，再越过高度 1。")
        probe = m.ValueTracker(0.12)

        def track_error(line):
            x = probe.get_value()
            line.put_start_and_end_on(axes.c2p(x, 1), axes.c2p(x, partial_sum(x, 1)))

        marker[0].add_updater(track_error, call_updater=True)
        self.play(probe.animate.set_value(pi / 2), run_time=1.5, rate_func=m.linear)
        self.wait(five_at - first_at - 1.5)

        self.remove(marker)
        first.set_stroke(opacity=0.4)
        fifth, marker = approximation(axes, five_at, 1, m.GOLD)
        panel(m.Text("前五个非零项", font_size=32),
              m.MathTex(r"S_5(x)=\frac{4}{\pi}\sum_{n=1,3,5,7,9}\frac{\sin(nx)}{n}", color=m.GOLD, font_size=39),
              peak_label(five_at, m.GOLD))
        caption.replace("再加三、五、七、九次谐波，首峰更靠近跳点。")
        window = m.Rectangle(width=5.8 / 5, height=4.5, color=m.TEAL, stroke_width=3).move_to(axes.c2p(0, 0))
        self.play(m.Create(window), run_time=0.5)
        self.wait(zoom_at - five_at - 0.5)

        self.remove(target, first, fifth, marker, window)
        detail, _ = square_wave(5)
        approximation(detail, five_at, 5, m.GOLD)
        panel(m.Text("框内横向放大 5 倍", color=m.TEAL, font_size=32), peak_label(five_at, m.GOLD),
              m.Text("跳点取左右极限的平均", font_size=30), m.MathTex(r"S_N(0)=\frac{-1+1}{2}=0", font_size=40))
        caption.replace("方波的过冲区会变窄，过冲高度却不趋于零。")
        self.wait(2 - 1 / m.config.frame_rate)
