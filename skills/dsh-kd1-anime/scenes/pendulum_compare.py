"""Small-angle approximation. One playback second represents one physical second."""

from math import cos, pi, radians, sin, sqrt
from typing import NamedTuple

import manimgx as m

from dsh_kd1_anime.teaching import parameter


length_m = parameter("length_m", default=4.0, minimum=0.25, maximum=9.0, step=0.25,
                     label="第二根摆长", unit="m")
gravity = parameter("gravity", default=9.81, minimum=0.01, maximum=30.0, step=0.01,
                    label="重力加速度", unit="m/s²")
lengths_m = (1, length_m)
angle_deg = 12
stop = 4.0


class State(NamedTuple):
    elapsed: float
    angle: float
    velocity: float
    period: float


def period(length):
    return 2 * pi * sqrt(length / gravity)


def state(length, t):
    elapsed = min(t, stop)
    cycle = period(length)
    omega = 2 * pi / cycle
    phase = omega * elapsed
    amplitude = radians(angle_deg)
    return State(elapsed, amplitude * cos(phase), -amplitude * omega * sin(phase), cycle)


def measure(t):
    values = {}
    for index, length in enumerate(lengths_m, 1):
        current = state(length, t)
        values[f"angle_{index}"] = {"value": current.angle, "unit": "rad"}
        values[f"angular_velocity_{index}"] = {"value": current.velocity, "unit": "rad/s"}
        values[f"period_{index}"] = {"value": current.period, "unit": "s",
                                     "error": "小角近似，画面周期保留两位小数，舍入误差不超过 0.005 s"}
    return {
        "physicalTime": current.elapsed,
        "method": "小角模型 θ(t)=θ₀ cos(ωt)，ω=√(g/L)，角速度为 θ 对时间的导数，周期为 2π/ω",
        "conditions": (f"摆长分别为 1 m 和 {length_m:g} m，g={gravity:g} m/s²，同从 {angle_deg}° 静止释放，"
                       f"忽略阻力，{stop:g} 秒后定格，大角度时不适用"),
        "values": values,
    }


class PendulumCompare(m.Scene):
    def construct(self):
        clock = m.ValueTracker(0)
        title = m.Text(f"小角近似   ·   同从 {angle_deg}° 静止释放", font_size=35)
        g = m.MathTex(rf"g={gravity:g}\,\mathrm{{m/s^2}}", font_size=38)
        counter = m.DecimalNumber(0, font_size=42)
        counter.add_updater(lambda obj: obj.set_value(clock.get_value()))
        heading = m.VGroup(title, g, m.MathTex("t ="), counter, m.MathTex(r"\mathrm{s}"))
        self.add(heading.arrange(m.RIGHT, buff=0.24).to_edge(m.UP))
        scale = 4 / max(lengths_m)

        def pendulum(length, center, color):
            pivot = center + 1.7 * m.UP
            radius = length * scale

            def position():
                theta = state(length, clock.get_value()).angle
                return pivot + radius * (sin(theta) * m.RIGHT + cos(theta) * m.DOWN)

            guide = m.DashedLine(pivot, pivot + (radius + 0.25) * m.DOWN, color=m.GRAY)
            rod = m.Line(pivot, position(), color=color, stroke_width=5)
            rod.add_updater(lambda obj: obj.put_start_and_end_on(pivot, position()))
            bob = m.Dot(rod.get_end(), color=color, radius=0.16)
            bob.add_updater(lambda obj: obj.move_to(rod.get_end()))
            label = m.MathTex(rf"L={length:g}\,\mathrm{{m}}", color=color).next_to(pivot, m.UP, buff=0.35)
            cycle = m.MathTex(rf"T\approx {period(length):.2f}\,\mathrm{{s}}", color=color)
            self.add(label, guide, rod, m.Dot(pivot), bob, cycle.move_to(center + 3.15 * m.DOWN))

        pendulum(lengths_m[0], 3.1 * m.LEFT, m.TEAL)
        pendulum(lengths_m[1], 3.1 * m.RIGHT, m.GOLD)
        self.play(clock.animate.set_value(stop), run_time=stop, rate_func=m.linear)
        self.wait(0.5)
