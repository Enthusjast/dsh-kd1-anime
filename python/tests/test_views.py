"""Exercise native GX and codec paths without requiring pixel-identical GPUs."""

from pathlib import Path

import av
import numpy as np
import pytest
from PIL import Image

from dsh_kd1_anime.export import render
from dsh_kd1_anime.lesson import solve


@pytest.fixture(autouse=True)
def output_dir(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)


def still(topic, scene, params, base=None, probe=None):
    lesson = solve(topic, scene, params, probe)
    baseline = solve(topic, scene, base) if base is not None else None
    result = render(lesson, baseline, probe, "png")
    assert result["layout"] == "passed"
    assert not Path(".encoding").exists()
    with Image.open("result.png") as image:
        assert image.size == (1280, 720)
        return np.array(image.convert("RGB"))


def test_free_text_flow_diagram_and_substitution():
    scene = {"subtitle": "从左到右，先听再说", "elements": [
        dict(type="box", x=2, y=3, width=3.2, height=1.6, label="{source}"),
        dict(type="arrow", x=3.9, y=3, x2=7.8, y2=3, color="gold", label="模仿"),
        dict(type="circle", x=9.5, y=3, radius=1.45, color="purple", label="说出句子"),
        dict(type="text", x=6, y=.7, label="Listen → Repeat · #show()"),
    ]}
    rgb = still("口语练习", scene, {"source": "听录音"})
    r, g, b = rgb[225:550].transpose(2, 0, 1)
    # The outline and its label are distinct; no reading or axes are required.
    teal = (r < 150) & (g > 190) & (b > 180)
    assert teal[:, 220:370].sum() > 100
    gold = (r > 210) & (g > 140) & (b < 145)
    assert gold.sum(axis=1).max() > 250
    assert ((r > 150) & (g < 202) & (b > 220))[:, 835:].any()


def test_comparison_clips_lines_and_uses_same_scale():
    scene = {"axes": True, "xLabel": "距离 / m", "yLabel": "方向", "elements": [
        dict(type="line", x=-1e6, y=2, x2=1e6, y2=2, color="purple", dashed=True),
        dict(type="point", x="p", y=3, color="red"),
        dict(type="point", x="4+1/(p-9)", y=1, color="gold"),
    ], "readings": [dict(name="distance", expr="p", label="距离", unit="m")]}
    rgb = still("两个位置", scene, {"p": 9}, base={"p": 3})
    r, g, b = rgb[215:520].transpose(2, 0, 1)
    red = (r > 220) & (g < 160) & (b < 160)
    yy, xx = np.nonzero(red)
    assert np.mean(yy[xx < 640]) == pytest.approx(np.mean(yy[xx > 640]), abs=1)
    assert np.mean(xx[xx > 640]) - np.mean(xx[xx < 640]) == pytest.approx(838, abs=5)
    gold = (r > 210) & (g > 140) & (b < 145)
    assert gold[:, :640].any() and not gold[:, 640:].any()
    violet = (r > 150) & (g < 202) & (b > 220)
    assert violet[:, :500].any() and violet[:, 750:].any()
    assert not violet[:, 610:670].any()


def test_curves_split_at_unsampled_poles_and_jumps():
    scene = {"xMin": -2, "xMax": 2, "yMin": -3, "yMax": 3, "axes": True, "elements": [
        {"type": "curve", "x": "u", "y": "1 / (u - 0.123)", "from": -2, "to": 2},
        {"type": "curve", "x": "u", "y": "2 if u < .211 else -2", "from": -2, "to": 2,
         "dashed": True, "color": "gold"},
        {"type": "text", "x": "sqrt(-1)", "y": 0, "label": "不可见", "color": "red"},
    ]}
    rgb = still("不连续处保留空隙", scene, {})
    r, g, b = rgb[180:560].transpose(2, 0, 1)
    teal = (r < 150) & (g > 190) & (b > 180)
    gold = (r > 210) & (g > 140) & (b < 145)
    for ink in (teal, gold):
        assert ink[:150].any() and ink[260:].any()
        assert not ink[170:194, 590:760].any()
    assert not ((r > 220) & (g < 160) & (b < 160)).any()


def test_high_frequency_motion_is_not_drawn_as_constant_zero():
    scene = {"axes": True, "xMax": 1, "yMin": -1.2, "yMax": 1.2, "elements": [
        dict(type="curve", x="u", y="sin(512*pi*u)", color="red"),
    ]}
    lesson = solve("高频波形", scene, {})
    render(lesson, None, None, "png")
    assert any("采样预算" in warning for warning in lesson.warnings)
    with Image.open("result.png") as image:
        r, g, b = np.array(image.convert("RGB"))[:, 200:1100].transpose(2, 0, 1)
    red = (r > 220) & (g < 160) & (b < 160)
    # The regular 1/256 knots lie at zero. Both sides of the zero line need ink.
    assert red[185:290].sum() > 1000 and red[450:550].sum() > 1000


def test_snapshot_and_probe_times_control_visibility_and_readings():
    scene = {"time": 1, "elements": [
        dict(type="point", x="2+4*t", y=3, end=1, color="red"),
        dict(type="point", x="2+4*t", y=3, start=1.5, color="gold"),
    ], "readings": [dict(name="speed", expr="1/(t-2)", label="速率", unit="m/s")]}
    snapshot = still("分段观察", scene, {})
    probe = still("分段观察", scene, {}, probe={"axis": "t", "at": 2, "quantities": ["speed"]})
    r, g, b = snapshot[200:530].transpose(2, 0, 1)
    assert ((r > 220) & (g < 160) & (b < 160)).any()
    r, g, b = probe.transpose(2, 0, 1)
    assert not ((r > 220) & (g < 160) & (b < 160)).any()
    gold = (r > 210) & (g > 140) & (b < 145)
    assert gold[200:530, 900:].any() and gold[650:].any()


def test_animation_advances_on_frame_clock_and_marks_encoding():
    scene = {"duration": .2, "elements": [
        dict(type="point", x="1+54*t", y=3, color="red"),
        dict(type="circle", x=6, y=1, radius=.6, start=.1, color="gold"),
    ], "readings": [dict(name="x", expr="1+54*t", label="位置", unit="m")]}
    result = render(solve("移动与出现", scene, {}), None, None, "mp4")
    assert Path(".encoding").is_file()
    assert result["duration"] == pytest.approx(.2)
    assert result["checkedAt"] == pytest.approx([k / 30 for k in range(6)])
    with av.open("result.mp4") as container:
        stream, = container.streams.video
        codec = stream.codec_context
        assert (codec.width, codec.height, stream.average_rate) == (1280, 720, 30)
        clock, positions, visible = [], [], []
        for frame in container.decode(stream):
            clock.append(frame.time)
            r, g, b = frame.to_ndarray(format="rgb24")[165:600].transpose(2, 0, 1)
            red = (r > 220) & (g < 160) & (b < 160)
            positions.append(np.nonzero(red)[1].mean())
            # Sample the circle's row, separate from the point's chroma bleed.
            gold = (r > 210) & (g > 175) & (b < 145)
            visible.append(gold[270:, 570:710].sum() > 100)
    assert clock == pytest.approx([k / 30 for k in range(6)])
    # The first sample at x=1 is five data units left of the viewport center.
    pixels_per_unit = (640 - positions[0]) / 5
    assert pixels_per_unit > 50
    assert np.diff(positions) / pixels_per_unit == pytest.approx([54 / 30] * 5, abs=.025)
    assert visible == [False] * 3 + [True] * 3


def test_crossing_curves_do_not_stack_their_labels():
    scene = {"elements": [
        dict(type="curve", x="12*u", y="6*u", label="上升"),
        dict(type="curve", x="12*u", y="6-6*u", color="purple", label="下降"),
    ]}
    rgb = still("相反的方向", scene, {})
    r, g, b = rgb[:, 610:670].transpose(2, 0, 1)
    teal = (r < 150) & (g > 190) & (b > 180)
    purple = (r > 150) & (g < 202) & (b > 220)
    assert teal[346:375].sum() > 60 and purple[410:439].sum() > 60


def test_video_reports_only_inspected_frames_including_transitions_and_key_times():
    scene = {"duration": 2, "keyTimes": [.6, 2], "elements": [
        dict(type="point", x="2+t", y=3, start=.3, end=1.1),
    ]}
    result = render(solve("关键帧", scene, {}), None, None, "mp4")
    inspected = result["checkedAt"]
    assert result["layout"] == "sampled" and len(inspected) < 60
    assert inspected == sorted(set(inspected))
    assert {i / 30 for i in (0, 8, 9, 10, 18, 30, 32, 33, 34, 59)} <= set(inspected)
    assert max(b - a for a, b in zip(inspected, inspected[1:])) <= .101


def test_failed_native_layout_does_not_signal_encoding():
    scene = {"duration": .1, "elements": [
        dict(type="text", x=4, y=3, label="Original"),
        dict(type="text", x=4.1, y=3, label="Overlap"),
    ]}
    with pytest.raises(RuntimeError, match="overlap"):
        render(solve("排版", scene, {}), None, None, "mp4")
    assert not Path(".encoding").exists()
