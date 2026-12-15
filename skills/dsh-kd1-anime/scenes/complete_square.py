"""The two strips each have width coefficient / 2. Pause at 1.5 s and 3 s."""

import manimgx as m

from dsh_kd1_anime.teaching import TeachingLayout


coefficient = 6
x_drawn = 6  # A positive example for the area diagram, not a solution for x.


class CompleteSquare(m.Scene):
    def construct(self):
        half = coefficient / 2
        extra = half**2
        scale = 4.4 / (x_drawn + half)
        x, h = scale * x_drawn, scale * half
        origin = 5.65 * m.LEFT + 2.55 * m.DOWN
        layout = TeachingLayout(self)
        title = layout.place(m.Text("配方时，缺角的面积从哪里来？", font_size=38), "title")

        def tile(width, height, center, label, color):
            shape = m.Rectangle(width=width, height=height, color=color, fill_opacity=0.24)
            text = m.MathTex(label, color=color, font_size=46)
            return m.VGroup(shape, text).move_to(center)

        square = tile(x, x, origin + x / 2 * m.UR, "x^2", m.BLUE)
        corner = tile(h, h, origin + (x + h / 2) * m.UR, f"{extra:g}", m.GOLD)
        above = tile(x, h, origin + x / 2 * m.RIGHT + (x + h / 2) * m.UP, f"{half:g}x", m.TEAL)
        beside = tile(h, x, origin + x / 2 * m.UP + (x + h / 2) * m.RIGHT, f"{half:g}x", m.TEAL)
        edges = m.VGroup(*(m.MathTex(f"{half:g}", color=m.GOLD).next_to(corner, side)
                           for side in (m.UP, m.RIGHT)))
        lhs = m.MathTex("x^2", f"+ {coefficient:g}x")
        lhs[0].set_color(m.BLUE)
        lhs[1].set_color(m.TEAL)
        rhs = m.MathTex("= b")
        additions = [m.MathTex(f"+ {extra:g}", color=m.GOLD) for _ in range(2)]
        equation = layout.align([lhs, additions[0], rhs, additions[1]], "right", buff=0.16, aligned_edge=m.DOWN)
        result = m.MathTex(f"(x+{half:g})^2 = b + {extra:g}")
        note = m.Text("面积图取 x > 0", font_size=27)
        layout.stack([equation, result, note], "right", buff=1.22)
        gap = additions[0].width + 0.16
        self.add(title, square, above.shift(0.4 * m.UP), beside.shift(0.4 * m.RIGHT), note,
                 lhs.shift(gap / 2 * m.RIGHT), rhs.shift(gap / 2 * m.LEFT))
        self.wait(0.4)
        self.play(above.animate.shift(0.4 * m.DOWN), beside.animate.shift(0.4 * m.LEFT), run_time=0.8)
        self.add(edges)
        self.wait(0.6)
        self.play(lhs.animate.shift(gap / 2 * m.LEFT), rhs.animate.shift(gap / 2 * m.RIGHT), run_time=0.4)
        self.play(m.FadeIn(corner), *(m.FadeIn(term) for term in additions), run_time=0.6)
        self.add(result)
        self.wait(1.2)
