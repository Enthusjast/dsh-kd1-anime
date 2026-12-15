"""Small-angle approximation. One playback second represents one physical second."""

from math import cos, pi, radians, sin, sqrt

import manimgx as m


lengths_m = (1, 4)
angle_deg = 12
gravity = 9.81  # m/s²


def period(length):
    return 2 * pi * sqrt(length / gravity)


def angle(length, seconds):
    return radians(angle_deg) * cos(2 * pi * seconds / period(length))


class PendulumCompare(m.Scene):
    def construct(self):
        clock = m.ValueTracker(0)
        title = m.Text(f"小角近似   ·   同从 {angle_deg}° 静止释放", font_size=35)
        counter = m.DecimalNumber(0, font_size=42)
        counter.add_updater(lambda obj: obj.set_value(clock.get_value()))
        heading = m.VGroup(title, m.MathTex("t ="), counter, m.MathTex(r"\mathrm{s}"))
        self.add(heading.arrange(m.RIGHT, buff=0.24).to_edge(m.UP))
        scale = 4 / max(lengths_m)

        def pendulum(length, center, color):
            pivot = center + 1.7 * m.UP
            radius = length * scale

            def position():
                theta = angle(length, clock.get_value())
                return pivot + radius * (sin(theta) * m.RIGHT + cos(theta) * m.DOWN)

            guide = m.DashedLine(pivot, pivot + (radius + 0.25) * m.DOWN, color=m.GRAY)
            rod = m.Line(pivot, position(), color=color, stroke_width=5)
            rod.add_updater(lambda obj: obj.put_start_and_end_on(pivot, position()))
            bob = m.Dot(position(), color=color, radius=0.16)
            bob.add_updater(lambda obj: obj.move_to(position()))
            label = m.MathTex(rf"L={length:g}\,\mathrm{{m}}", color=color).next_to(pivot, m.UP, buff=0.35)
            cycle = m.MathTex(rf"T\approx {period(length):.2f}\,\mathrm{{s}}", color=color)
            self.add(label, guide, rod, m.Dot(pivot), bob, cycle.move_to(center + 3.15 * m.DOWN))

        pendulum(lengths_m[0], 3.1 * m.LEFT, m.TEAL)
        pendulum(lengths_m[1], 3.1 * m.RIGHT, m.GOLD)
        self.play(clock.animate.set_value(4), run_time=4, rate_func=m.linear)
        self.wait(0.5)
