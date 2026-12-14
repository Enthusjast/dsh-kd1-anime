"""Render a bounded lesson with native GX layout and frame sampling."""

from fractions import Fraction
from math import ceil
from pathlib import Path

import manimgx as m
from manimgx.cli import diagnostics
from PIL import Image

from .lesson import Lesson
from .views import BACKGROUND, draw

SIZE = (1280, 720)
FPS = 30


def render(current: Lesson, base: Lesson | None, probe: dict | None, output: str) -> dict:
    video = output == "mp4"
    # GX emits a closing frame. Sample k always depicts k / FPS seconds.
    count = ceil(Fraction(str(current.duration)) * FPS) if video else 1
    samples = {0, count // 2, count - 1}

    class Diagram(m.Scene):
        def inspect(self):
            if self.frame not in samples or self.time != self.frame / FPS:
                return
            samples.remove(self.frame)
            layout = diagnostics.Layout()
            layout.see((Fraction(self.frame, FPS), None), diagnostics.view(self))
            if layout.numbers:
                raise RuntimeError(diagnostics.report(layout, 1))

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
    result = {"width": SIZE[0], "height": SIZE[1], "layout": "passed"}
    if video:
        result.update(fps=FPS, duration=film.frame_count / FPS)
    return result
