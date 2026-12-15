"""Fixed shear. The signed height may cross zero, but the area cannot be negative."""

from typing import NamedTuple

import manimgx as m

from dsh_kd1_anime.teaching import Caption, MeasurementLabel, parameter


s = 0.65
d = parameter("d", default=0.0, minimum=-1.0, maximum=1.0, step=0.05, label="终点有向高度", unit="1")
unit = 2.8
start = 0.5
duration = 2.0


class State(NamedTuple):
    elapsed: float
    height: float
    area: float


def state(t):
    elapsed = min(max(t - start, 0), duration)
    progress = elapsed / duration
    height = (1 - progress) + progress * d
    return State(elapsed, height, abs(height))


def columns(t):
    return m.RIGHT, s * m.RIGHT + state(t).height * m.UP


def ratio(value):
    return {"value": value, "unit": "1"}


def measure(t):
    current = state(t)
    return {
        "physicalTime": current.elapsed,
        "method": "第一列为 (1,0)，行列式等于第二列的有向高度，面积比取其绝对值",
        "conditions": f"固定剪切 s={s:g}，从第 {start:g} 秒起用 {duration:g} 秒将高度从 1 匀速变至 {d:g}，随后定格",
        "values": {
            "signed_height": ratio(current.height),
            "determinant": ratio(current.height),
            "area_ratio": ratio(current.area),
        },
    }


class FlattenMap(m.Scene):
    def construct(self):
        title = Caption(self, edge=m.UP, font_size=36)
        title.replace("改变矩阵：单位正方形的像还有面积吗？")
        original = m.Square(side_length=unit, color=m.BLUE, fill_opacity=0.45)
        self.add(original.move_to(3.2 * m.LEFT))
        self.add(m.Text("原面积：1", color=m.BLUE, font_size=32).move_to(3.2 * m.LEFT + 2.55 * m.DOWN))
        clock = m.ValueTracker(start)
        # Leave the full height of a square on both sides of the fixed baseline.
        origin = 0.7 * m.RIGHT + 0.1 * m.DOWN

        def image():
            first, second = columns(clock.get_value())
            u, v = unit * first, unit * second
            return m.Polygon(origin, origin + u, origin + u + v, origin + v,
                             color=m.GOLD, stroke_width=6, fill_opacity=0.65)

        self.add(m.always_redraw(image))
        formula = m.MathTex(rf"A e_1=(1,0),\quad A e_2=({s:g},d)", font_size=42, color=m.GOLD)
        self.add(formula.move_to(3.2 * m.LEFT + 2.2 * m.UP))
        height = MeasurementLabel(lambda: ratio(state(clock.get_value()).height), color=m.GOLD)
        area = MeasurementLabel(lambda: ratio(state(clock.get_value()).area), color=m.GOLD)
        row = m.VGroup(m.MathTex("d="), height, m.MathTex(r"|\det A|="), area)
        self.add(row.arrange(m.RIGHT, buff=0.42).move_to(3 * m.RIGHT + 3.4 * m.DOWN))
        self.wait(start)
        self.play(clock.animate.set_value(start + duration), run_time=duration, rate_func=m.linear)
        if d == 0:
            title.replace("两列共线，面积变为零")
        elif d < 0:
            title.replace("有向高度变负，面积仍取绝对值")
        else:
            title.replace("有向高度为正，面积比等于高度")
        self.wait(1.5)
