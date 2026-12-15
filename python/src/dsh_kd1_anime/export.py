"""Render a bounded lesson with native GX layout and frame sampling."""

from fractions import Fraction
from math import ceil
from pathlib import Path

import manimgx as m
from manimgx.cli import diagnostics
from PIL import Image

from .diagnostics import classify
from .lesson import Lesson
from .views import BACKGROUND, draw

SIZE = (1280, 720)
FPS = 30


class LayoutError(RuntimeError):
    def __init__(self, issue, time: float):
        self.code = classify(issue)
        hint = {
            "layout_overlap": "文字重叠或被遮挡，请错开标签的位置或显示时段。",
            "out_of_frame": "内容超出画面，请调整坐标范围或缩短标签。",
            "small_text": "文字过小，请缩短标签或减少同屏内容。",
            "layout_issue": "请调整图元位置、文字长度或显示时段。",
        }[self.code]
        super().__init__(f"{self.code}：t={time:.6g} 秒，{hint}")


def _frames(lesson: Lesson, count: int) -> set[int]:
    # Uniform motion checks are bounded independently of duration. Always include
    # the original three moments and both sides of each visibility transition.
    frames = {0, count // 2, count - 1}
    frames.update(round(i * (count - 1) / 24) for i in range(1, 24))
    for t in (lesson.time, *lesson.scene.get("keyTimes", ())):
        frames.add(min(count - 1, round(t * FPS)))
    for element in lesson.scene["elements"]:
        for key in ("start", "end"):
            if key in element:
                k = round(element[key] * FPS)
                frames.update(i for i in (k - 1, k, k + 1) if 0 <= i < count)
    return frames


def render(current: Lesson, base: Lesson | None, probe: dict | None, output: str) -> dict:
    video = output == "mp4"
    # GX emits a closing frame. Sample k always depicts k / FPS seconds.
    count = ceil(Fraction(str(current.duration)) * FPS) if video else 1
    samples = _frames(current, count) if video else {0}
    checked = []

    class Diagram(m.Scene):
        def inspect(self):
            if self.frame not in samples or self.time != self.frame / FPS:
                return
            samples.remove(self.frame)
            time = self.frame / FPS if video else current.time
            layout = diagnostics.Layout()
            layout.see((Fraction(time), None), diagnostics.view(self))
            if layout.numbers:
                raise LayoutError(layout.found[next(iter(layout.numbers))], time)
            checked.append(time)

        def construct(self):
            draw(self, current, base, probe, video)
            # Inspect after mobject updaters, not in the sink: the world may
            # have advanced by the time GX delivers a batch of identical frames.
            self.inspect()
            if video:
                self.add_updater(lambda _: self.inspect())
                self.wait((count - 1) / FPS)
                self.inspect()

    def save(frame):
        if not video:
            Image.frombytes("RGBA", SIZE, frame.pixels()).save("result.png")
        elif frame.index == 0:
            Path(".encoding").touch()

    config = m.config
    before = config.pixel_width, config.pixel_height, config.frame_rate, config.background_color
    try:
        config.pixel_width, config.pixel_height = SIZE
        config.frame_rate, config.background_color = FPS, BACKGROUND
        film = Diagram().render("result.mp4" if video else None, frames=save)
        if samples:
            raise RuntimeError("布局检查未覆盖指定帧")
    finally:
        config.pixel_width, config.pixel_height, config.frame_rate, config.background_color = before
    result = {"width": SIZE[0], "height": SIZE[1], "checkedAt": checked,
              "layout": "passed" if len(checked) == count else "sampled"}
    if video:
        result.update(fps=FPS, duration=film.frame_count / FPS)
    return result
