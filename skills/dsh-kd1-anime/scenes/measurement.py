"""Mean speed from the start, not instantaneous speed. Units: metres and seconds."""

import manimgx as m


stop = 3.0


def distance(t):
    return t * t


def measure(t):
    elapsed = min(t, stop)
    travelled = distance(elapsed)
    if elapsed == 0:
        speed = {"reason": "经过时间为零，不能用路程除以零", "unit": "m/s"}
    else:
        speed = {"value": round(travelled / elapsed, 2), "unit": "m/s",
                 "error": "保留两位小数，舍入误差不超过 0.005 m/s"}
    return {
        "physicalTime": elapsed,
        "method": "从出发到当前的总路程除以经过时间",
        "conditions": f"前 {stop:g} 秒单向运动，路程（米）为时间（秒）的平方；随后定格",
        "values": {"distance": {"value": travelled, "unit": "m"}, "speed": speed},
    }


class Measurement(m.Scene):
    def construct(self):
        self.add(m.Text("从出发到现在，平均速率是多少？", font_size=38).to_edge(m.UP))
        clock = m.ValueTracker(0)
        seconds = m.DecimalNumber(0, font_size=42)
        metres = m.DecimalNumber(0, font_size=42, color=m.GOLD)
        seconds.add_updater(lambda obj: obj.set_value(clock.get_value()))
        metres.add_updater(lambda obj: obj.set_value(distance(clock.get_value())))
        row = m.VGroup(m.MathTex("t="), seconds, m.MathTex(r"\mathrm{s}"),
                       m.MathTex("s(t)=", color=m.GOLD), metres, m.MathTex(r"\mathrm{m}"))
        self.add(row.arrange(m.RIGHT, buff=0.33).shift(1.5 * m.UP))
        start = 4.5 * m.LEFT
        scale = 9 * m.RIGHT / distance(stop)
        point = m.Dot(start, color=m.GOLD, radius=0.15)
        point.add_updater(lambda obj: obj.move_to(start + scale * distance(clock.get_value())))
        self.add(m.Line(start, -start, color=m.GRAY), point)
        self.add(m.MathTex(r"\bar{v}=\frac{s(t)}{t}\quad (t>0)").shift(1.5 * m.DOWN))
        self.add(m.Text("出发瞬间经过时间为零，平均速率无定义。", font_size=28).to_edge(m.DOWN))
        self.play(clock.animate.set_value(stop), run_time=stop, rate_func=m.linear)
        self.wait(0.5)
