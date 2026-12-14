"""Render one trusted experiment. Keep GX diagnostics off the learner's image."""

from fractions import Fraction
from math import ceil

import manimgx as m
from manimgx.cli import diagnostics
from PIL import Image

from .models import Solution
from .views import BACKGROUND, graphs, pendulum

SIZE = (1280, 720)
FPS = 30


def render(model: str, current: Solution, base: Solution | None, probe: dict | None, output: str) -> dict:
    items = [current] if base is None else [base, current]
    video = output == "mp4"
    if video and model != "mechanics.pendulum":
        raise ValueError("只有单摆支持视频导出")
    # GX emits a closing frame. Place it on the final video sample, not one
    # frame after the requested interval. Sample k always depicts k / FPS s.
    duration = max(s.parameters["duration"] for s in items) if video else 0
    count = ceil(duration * FPS) if video else 1
    run_time = (count - 1) / FPS

    # Inspect the live scene after the geometry updaters, not in the frame sink:
    # GX may deliver identical frames in a batch after the scene has advanced.
    samples = {0, count // 2, count - 1}

    class Experiment(m.Scene):
        def inspect(self):
            if self.frame not in samples or self.time != self.frame / FPS:
                return
            samples.remove(self.frame)
            layout = diagnostics.Layout()
            layout.see((Fraction(self.frame, FPS), None), diagnostics.view(self))
            if layout.numbers:
                raise RuntimeError(diagnostics.report(layout, 1))

        def construct(self):
            if video:
                self.add_updater(lambda _: self.inspect())
            if model == "mechanics.pendulum":
                pendulum.draw(self, items, probe, run_time)
            else:
                graphs.draw(self, model, items, probe)
            self.inspect()

    def save(frame):
        Image.frombytes("RGBA", SIZE, frame.pixels()).save("result.png")

    config = m.config
    before = config.pixel_width, config.pixel_height, config.frame_rate, config.background_color
    try:
        config.pixel_width, config.pixel_height = SIZE
        config.frame_rate, config.background_color = FPS, BACKGROUND
        scene = Experiment()
        film = scene.render("result.mp4") if video else scene.render(frames=save)
        if samples:
            raise RuntimeError("布局检查未覆盖指定帧")
    finally:
        config.pixel_width, config.pixel_height, config.frame_rate, config.background_color = before
    result = {"width": SIZE[0], "height": SIZE[1], "layout": "passed"}
    if video:
        result.update(fps=FPS, duration=film.frame_count / FPS)
    return result
