"""Same path and start time. Change delay to 4.0 and compare at one second."""

import manimgx as m


delay = 2.0  # seconds until delivery
reference = 4.0


def progress(t, travel_time):
    return min(t / travel_time, 1.0)


def measure(t):
    elapsed = min(t, reference)  # final half-second holds the last state
    return {
        "physicalTime": elapsed,
        "method": "匀速传播",
        "conditions": "delay > 0",
        "values": {"progress": {"value": 100 * progress(elapsed, delay), "unit": "%"}},
    }


class Delay(m.Scene):
    def construct(self):
        clock = m.ValueTracker(0)
        seconds = m.DecimalNumber(0, font_size=40)
        seconds.add_updater(lambda obj: obj.set_value(clock.get_value()))
        header = m.VGroup(m.Text("同一时刻，谁走得更远？", font_size=36),
                          m.MathTex("t="), seconds, m.MathTex(r"\mathrm{s}"))
        self.add(header.arrange(m.RIGHT, buff=0.28).to_edge(m.UP))

        def track(name, travel_time, height, color):
            start = 4 * m.LEFT + height * m.UP
            path = 8 * m.RIGHT
            self.add(m.Line(start, start + path, color=m.GRAY))
            dot = m.Dot(start, radius=0.15, color=color)
            dot.add_updater(lambda obj: obj.move_to(start + path * progress(clock.get_value(), travel_time)))
            label = m.Text(f"{name}：{travel_time:g} 秒送达", color=color, font_size=32)
            self.add(dot, label.move_to((height + 0.64) * m.UP))

        track("实验", delay, 0.95, m.GOLD)
        track("对照", reference, -1.55, m.TEAL)
        self.add(m.Text("同时出发，路程相同，送达后停在终点。", font_size=28).to_edge(m.DOWN))
        self.play(clock.animate.set_value(reference), run_time=reference, rate_func=m.linear)
        self.wait(0.5)
