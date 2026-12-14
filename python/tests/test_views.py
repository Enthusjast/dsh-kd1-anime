"""Exercise native GX + codec paths; do not require pixel-identical GPU output."""

import av
import numpy as np
import pytest
from PIL import Image

from kd1_learning.export import render
from kd1_learning.models import solve


SQUARE = {"function": "square", "x0": 1, "h": 1}
PENDULUM = {"mass": 1, "length": 1, "gravity": 9.81, "angleDeg": 5, "omega": 0,
            "duration": 6, "step": .002}


@pytest.fixture(autouse=True)
def output_dir(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)


def still(model, parameters, base=None, probe=None):
    result = render(model, solve(model, parameters, probe), solve(model, base) if base else None, probe, "png")
    assert result["layout"] == "passed"
    with Image.open("result.png") as image:
        assert image.size == (1280, 720)
        return np.array(image.convert("RGB"))


def test_coincident_points_remove_secant_without_hiding_tangent():
    rgb = still("calculus.secant", {**SQUARE, "h": 0}, SQUARE)
    # Ignore text. A gold secant must cross the baseline graph but not the
    # h=0 graph. Its violet limiting tangent remains visible.
    r, g, b = rgb[195:458].transpose(2, 0, 1)
    gold = (r > 210) & (g > 140) & (b < 145)
    violet = (r > 150) & (g < 202) & (b > 220)
    assert gold[:, :640].any() and not gold[:, 640:].any()
    assert violet[:, 640:].any()


def test_nondifferentiable_probe_omits_both_lines():
    probe = {"axis": "h", "at": 0, "quantities": ["secantSlope", "derivative"]}
    rgb = still("calculus.secant", {"function": "abs", "x0": 0, "h": -.1}, probe=probe)
    r, g, b = rgb[160:610, 108:600].transpose(2, 0, 1)
    assert not ((r > 210) & (g > 140) & (b < 145)).any()
    assert not ((r > 150) & (g < 202) & (b > 220)).any()
    assert ((r < 150) & (g > 190) & (b > 180)).any()


def test_reversed_eigenvector_is_drawn_across_origin():
    params = dict(a=-2, b=0, c=0, d=1, x=1, y=0)
    rgb = still("linear.map2d", params)
    r, g, b = rgb[155:610, 100:620].transpose(2, 0, 1)
    gold = (r > 210) & (g > 140) & (b < 145)
    teal = (r < 150) & (g > 190) & (b > 180)
    assert np.nonzero(gold)[1].mean() < np.nonzero(teal)[1].mean()


@pytest.mark.parametrize(("model", "params"), [
    ("calculus.secant", {**SQUARE, "h": 1e-200, "x0": 0}),
    ("linear.map2d", dict(a=1e-200, b=0, c=0, d=2e-200, x=1e-200, y=1e-200)),
])
def test_underflow_still_shows_the_experiment(model, params):
    rgb = still(model, params)
    # A tiny increment/image is not a failed plot or an empty data column.
    assert (rgb[150:650, 750:].min(axis=2) > 160).sum() > 200


def test_probe_marks_interior_time_on_pendulum_plot():
    probe = {"axis": "time", "at": 3, "quantities": ["angle", "angularVelocity", "energyChange"]}
    rgb = still("mechanics.pendulum", {**PENDULUM, "angleDeg": 60}, probe=probe)
    # The light cursor should be near the middle of the common time axis.
    light = (rgb[450:627, 600:720] > 190).all(axis=2)
    assert light.sum(axis=0).max() > 100


def test_shorter_pendulum_does_not_stretch_comparison_video():
    model = "mechanics.pendulum"
    first = solve(model, {**PENDULUM, "duration": .1})
    second = solve(model, {**PENDULUM, "duration": .2, "angleDeg": 60, "length": .1})
    result = render(model, second, first, None, "mp4")
    assert result["layout"] == "passed"
    assert result["duration"] == pytest.approx(.2)
    with av.open("result.mp4") as container:
        stream, = container.streams.video
        codec = stream.codec_context
        assert (codec.width, codec.height, stream.average_rate) == (1280, 720, 30)
        clock = []
        positions = []
        for frame in container.decode(stream):
            clock.append(frame.time)
            pixels = frame.to_ndarray(format="rgb24")[452:625]
            # The cursor is the rightmost bright vertical; the y-axis is also bright.
            positions.append(np.flatnonzero((pixels.min(axis=2) > 160).sum(axis=0) > 100)[-1])
    assert clock == pytest.approx([k / 30 for k in range(6)])
    assert np.diff(positions) == pytest.approx([180] * 5, abs=3)
