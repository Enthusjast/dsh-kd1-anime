"""Direct GX tests use only trusted fixture classes, never source imports."""

import sys
from pathlib import Path

import av
import manimgx as m
import numpy as np
import pytest
from PIL import Image, PngImagePlugin

from dsh_kd1_anime import native


@pytest.fixture(autouse=True)
def attempt(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(native, "SOURCE", Path(__file__))
    for field in ("pixel_width", "pixel_height", "frame_rate"):
        monkeypatch.setattr(m.config, field, getattr(m.config, field))
    Path("out").mkdir()


def test_measurement_rejects_malformed_controls_before_loading_any_scene():
    request = {"action": "measure", "sceneClass": "Example", "at": 1, "duration": 2}
    for patch in [{"at": at} for at in (-1, 3, "end", True, None, float("nan"), float("inf"))] + [
        {"duration": 21}, {"duration": None}, {"duration": 0},
    ]:
        assert native.process({**request, **patch})["diagnostics"] == [{"code": "time_out_of_range"}]
    for patch in [{"quantities": names} for names in ([], None, ["x", "x"], ["f()"], [0], ["x" * 65],
                                                       [f"x{i}" for i in range(17)])] + [
        {"function": "other"}, {"expression": "sin(t)"}, {"sceneClass": "bad.name"}, {"times": [0]},
    ]:
        assert native.process({**request, **patch})["diagnostics"] == [{"code": "measurement_failed"}]


def test_measurement_validates_even_unselected_readings_and_preserves_undefined_values():
    total = {"value": 120, "unit": "元", "error": "±1 元"}
    share = {"reason": "人数为零", "unit": "元/人"}
    result = {"physicalTime": -1, "method": "平均分配", "conditions": "人数非负", "values": {"total": total, "share": share}}
    assert native._measurement(result, ["share"]) == {**result, "values": {"share": share}}
    assert native._measurement(result, None) == result
    with pytest.raises(native.Rejected) as caught:
        native._measurement(result, ["missing"])
    assert caught.value.code == "unknown_quantity"
    for patch in [
        {"physicalTime": False}, {"physicalTime": float("inf")}, {"method": " "}, {"conditions": "严" * 257},
        {"values": {}}, {"values": {"bad-name": total}}, {"extra": 0}, {"values": {f"q{i}": total for i in range(17)}},
        *({"values": {"share": share, "total": invalid}} for invalid in (
            {"unit": "元"}, {"value": 1}, {**total, "error": ""}, {**total, "unit": "平" * 33},
            {**total, "value": True}, {**total, "value": float("nan")}, {**total, "value": float("inf")},
            {**total, "label": "x"}, {**share, "value": 0}, {**share, "reason": ""}, {**share, "error": "±1"},
        )),
    ]:
        with pytest.raises(native.Rejected) as caught:
            native._measurement({**result, **patch}, ["share"])
        assert caught.value.code == "measurement_failed"


class Crossing(m.Scene):
    def construct(self):
        label = m.Text("ABC").shift(2 * m.LEFT)
        self.add(label, m.Text("TXT"))
        self.wait(0.1)
        Crossing.play_line = sys._getframe().f_lineno + 1
        self.play(label.animate.shift(4 * m.RIGHT), run_time=0.4)
        self.wait(0.1)


def test_only_selected_interior_frame_reports_collision():
    default = native._take(Crossing, {"action": "inspect"})
    assert default["layout"] == "passed"
    assert default["sampledAt"] == default["checkedAt"] == [0.1, 0.5, 0.6]
    middle = native._take(Crossing, {"action": "inspect", "times": [0.319]})
    assert middle["layout"] == "issues" and middle["checkedAt"] == [0.3]
    assert middle["partial"] and "duration" not in middle
    assert middle["timeline"] == [0.1, 0.5]
    [issue] = middle["diagnostics"]
    assert issue["code"] == "layout_overlap" and issue["time"] == 0.3
    assert issue["sourceLine"] == Crossing.play_line
    complete = native._take(Crossing, {"action": "inspect", "times": ["end", 0.3]})
    assert not complete["partial"] and complete["checkedAt"] == [0.3, 0.6]
    assert complete["timeline"] == [0.1, 0.5, 0.6]


def test_single_closing_frame_is_sampled_once_and_small_text_flagged():
    class Static(m.Scene):
        def construct(self):
            self.add(m.Text("Tiny").scale(0.1))

    for times in ([], [0, "end"]):
        result = native._take(Static, {"action": "inspect", "times": times})
        assert result["timeline"] == [] and result["checkedAt"] == [0]
        assert result["diagnostics"] == [{"code": "small_text", "time": 0}]
    final = native._take(Static, {"action": "frame", "at": "end"})
    assert final["actualTime"] == 0 and final["duration"] == 1 / 30


def test_sheets_use_actual_samples_during_long_hold():
    class Hold(m.Scene):
        def construct(self):
            self.add(m.Dot())
            self.wait(18)

    times = [0, 1, 2, 3, 4, 4, "end"]
    result = native._take(Hold, {"action": "inspect", "times": times})
    assert result["sampledAt"] == [0, 1, 2, 3, 4, 18]
    Path("out/sheet.png").replace("sheet.png")
    assert not native.process({"action": "sheets", "sampleCount": len(result["sampledAt"])})["diagnostics"]
    assert not Path("out/sheet-2.png").exists()


def test_paginated_sheets_and_3d_skips_layout():
    class Steps(m.ThreeDScene):
        def construct(self):
            dot = m.Dot().shift(3 * m.LEFT)
            self.add(dot)
            for _ in range(7):
                self.wait(0.1)
                dot.shift(m.RIGHT)

    result = native._take(Steps, {"action": "inspect"})
    assert result["layout"] == "skipped_3d" and result["checkedAt"] == []
    assert result["sampledAt"] == [i / 10 for i in range(1, 8)]
    for name, size in [("sheet.png", (1928, 1720)), ("sheet-2.png", (960, 568))]:
        Path("out", name).replace("input.png")
        clean = native.process({"action": "png"})
        assert (clean["width"], clean["height"]) == size
        with Image.open("out/frame.png") as image:
            assert image.size == size
            image.verify()


class Motion(m.Scene):
    def construct(self):
        dot = m.Dot(radius=0.3).shift(3 * m.LEFT)
        self.add(dot)
        self.wait(0.1)
        self.play(dot.animate.shift(6 * m.RIGHT), run_time=0.2)
        self.wait(0.1)


def horizontal_center(path):
    with Image.open(path) as image:
        mask = np.asarray(image.convert("L")) > 100
        return np.where(mask)[1].mean() / image.width


def test_clean_frame_and_video_hold_share_logical_ticks():
    for at, tick, expected in [(0.08, 2, 0.29), (0.2, 6, 0.5), ("end", 12, 0.71)]:
        result = native._take(Motion, {"action": "frame", "at": at})
        assert result["actualTime"] == tick / 30
        assert horizontal_center("out/frame.png") == pytest.approx(expected, abs=0.015)
    result = native._take(Motion, {"action": "render", "preset": "draft"})
    assert result["checkedAt"] == [0.1, 0.3, 0.4]
    assert result["layout"] == "passed"
    Path("out/video.mp4").replace("input.mp4")
    verified = native.process({"action": "verify", "preset": "draft"})
    assert verified["fps"] == 30 and verified["duration"] == 13 / 30
    assert verified["audio"] is False and "reviewTimes" not in verified
    assert (verified["width"], verified["height"]) == (1280, 720)
    assert horizontal_center("out/poster.png") == pytest.approx(0.5, abs=0.015)
    for at, tick, expected in [(0.08, 2, 0.29), ("end", 12, 0.71)]:
        decoded = native.process({"action": "decode", "at": at})
        assert decoded["actualTime"] == tick / 30
        assert horizontal_center("out/frame.png") == pytest.approx(expected, abs=0.015)
    assert native.process({"action": "decode", "at": 13 / 30})["diagnostics"] == [{"code": "time_out_of_range"}]
    assert native.process({"action": "verify", "preset": "final"})["diagnostics"] == [{"code": "invalid_media"}]

    reviews = ["end", 0.08, 0.2, 0]
    verified = native.process({"action": "verify", "preset": "draft", "reviewFrames": reviews})
    assert verified["reviewTimes"] == [12 / 30, 2 / 30, 6 / 30, 0]
    for slot, at in enumerate(reviews, 1):
        decoded = native.process({"action": "decode", "at": at})
        assert decoded["actualTime"] == verified["reviewTimes"][slot - 1]
        assert Path(f"out/review-{slot}.png").read_bytes() == Path("out/frame.png").read_bytes()
        Path(f"out/review-{slot}.png").unlink()
    duplicate = native.process({"action": "verify", "reviewFrames": [0.01, 0, "end", 0.4]})
    assert duplicate["reviewTimes"] == [0, 0.4]
    assert len(list(Path("out").glob("review-*.png"))) == 2
    for times in ([], [0] * 5, None, [13 / 30], [-1], [True], [float("nan")], [float("inf")], ["last"]):
        assert native.process({"action": "verify", "reviewFrames": times})["diagnostics"]

    # Corrupt only the last video packet: validating a poster alone misses it.
    with av.open("input.mp4") as movie:
        last = [p for p in movie.demux(video=0) if p.size][-1]
    with Path("input.mp4").open("r+b") as data:
        data.seek(last.pos)
        data.write(bytes(last.size))
    assert native.process({"action": "verify"})["diagnostics"] == [{"code": "invalid_media"}]
    assert native.process({"action": "verify", "reviewFrames": [0]})["diagnostics"] == [{"code": "invalid_media"}]


def test_review_ticks_inside_long_hold_and_optional_output_failure():
    class Hold(m.Scene):
        def construct(self):
            self.add(m.Dot())
            self.wait(4)

    native._take(Hold, {"action": "render"})
    Path("out/video.mp4").replace("input.mp4")
    with av.open("input.mp4") as movie:
        assert movie.streams.video[0].frames < 120
    # One unavailable slot must not discard the poster, movie or other requests.
    Path("out/review-2.png").mkdir()
    verified = native.process({"action": "verify", "reviewFrames": [0, 1, 2.001, "end"]})
    assert verified["diagnostics"] == []
    assert verified["reviewTimes"] == [0, None, 2, 4]
    assert Path("out/poster.png").read_bytes() == Path("out/review-3.png").read_bytes()
    assert Path("out/review-1.png").read_bytes() == Path("out/review-3.png").read_bytes()


def test_final_render_keeps_layout_issues_and_decodes_audio():
    class Clipped(m.Scene):
        def construct(self):
            self.add(m.Text("Clipped").shift(7 * m.RIGHT))
            self.play(m.Sound(np.sin(np.arange(4800) / 20), rate=48000))

    result = native._take(Clipped, {"action": "render", "preset": "final"})
    assert result["layout"] == "issues" and result["diagnostics"][0]["code"] == "out_of_frame"
    Path("out/video.mp4").replace("input.mp4")
    verified = native.process({"action": "verify", "preset": "final"})
    assert (verified["width"], verified["height"]) == (1920, 1080)
    assert verified["duration"] == 4 / 30
    assert verified["audio"] is True


@pytest.mark.parametrize("count", [1, 6, 7, 14, 20, 21, 36])
def test_sheets_match_individual_pngs(count):
    info = PngImagePlugin.PngInfo()
    info.add_text("instructions", "untrusted")
    pages = {}
    for page, offset in enumerate(range(0, count, 6), 1):
        name = Path("sheet.png" if page == 1 else f"sheet-{page}.png")
        cells = min(6, count - offset)
        size = (960 if cells == 1 else 1928, 576 * ((cells + 1) // 2) - 8)
        color = (page, 22, 33, 120 + page)
        Image.new("RGBA", size, color).save(name, pnginfo=info)
        pages[name] = size, color

    assert native.process({"action": "sheets", "sampleCount": count}) == native._report()
    assert set(Path("out").iterdir()) == {Path("out", name) for name in pages}
    for name, (size, color) in pages.items():
        clean = Path("out", name)
        with Image.open(clean) as image:
            assert image.size == size and image.getpixel((0, 0)) == color
            assert not image.info
        name.replace("input.png")
        assert not native.process({"action": "png"})["diagnostics"]
        assert clean.read_bytes() == Path("out/frame.png").read_bytes()


def test_sheets_reject_invalid_parameters_and_page_sets():
    Image.new("RGB", (960, 568)).save("sheet.png")
    for fields in [{}, {"sampleCount": 1, "assets": []},
                   *({"sampleCount": n} for n in (None, True, "1", 1.0, 0, 37, 2, 7))]:
        result = native.process({"action": "sheets", **fields})
        assert result["diagnostics"] == [{"code": "invalid_media"}]
    Path("sheet-3.png").touch()
    assert native.process({"action": "sheets", "sampleCount": 1})["diagnostics"] == [{"code": "invalid_media"}]


def test_sheets_reject_damaged_or_mismatched_second_page():
    request = {"action": "sheets", "sampleCount": 7}
    Image.new("RGB", (1928, 1720)).save("sheet.png")
    second = Path("sheet-2.png")
    size = (960, 568)
    image = Image.new("RGB", size)
    image.save(second)
    assert not native.process(request)["diagnostics"]
    data = second.read_bytes()
    for broken in (data[:-1], data[:-20], data[:-13] + bytes([data[-13] ^ 1]) + data[-12:]):
        second.write_bytes(broken)
        assert native.process(request)["diagnostics"] == [{"code": "invalid_media"}]
    for invalid in (Image.new("L", size), Image.new("P", size), Image.new("RGB", (1928, 568))):
        invalid.save(second)
        assert native.process(request)["diagnostics"] == [{"code": "invalid_media"}]
    image.save(second, save_all=True, append_images=[Image.new("RGB", size, "red")])
    assert native.process(request)["diagnostics"] == [{"code": "invalid_media"}]


def test_png_reencoding_removes_metadata_and_rejects_bad_input():
    info = PngImagePlugin.PngInfo()
    info.add_text("instructions", "untrusted")
    Image.new("RGBA", (1280, 720), "blue").save("input.png", pnginfo=info)
    assert native.process({"action": "png"})["width"] == 1280
    with Image.open("out/frame.png") as image:
        assert not image.info and image.getpixel((0, 0)) == (0, 0, 255, 255)
    for data in [Path("input.png").read_bytes()[:-20], b"not image data"]:
        Path("input.png").write_bytes(data)
        assert native.process({"action": "png"})["diagnostics"] == [{"code": "invalid_media"}]
    Image.new("RGB", (1929, 20)).save("input.png")
    assert native.process({"action": "png"})["diagnostics"] == [{"code": "invalid_media"}]


def test_limits_and_source_failures():
    class TooLong(m.Scene):
        def construct(self):
            self.wait(21)

    class Many(m.Scene):
        def construct(self):
            for _ in range(37):
                self.wait(0.1)

    for kind, request, code in [
        (TooLong, {"action": "render"}, "duration_limit"),
        (Many, {"action": "render"}, "sample_limit"),
        (Motion, {"action": "inspect", "times": [0.5]}, "time_out_of_range"),
        (Motion, {"action": "frame", "at": 0.5}, "time_out_of_range"),
    ]:
        with pytest.raises(native.Rejected) as caught:
            native._take(kind, request)
        assert caught.value.code == code
    with pytest.raises(AttributeError) as caught:
        line = sys._getframe().f_lineno + 1
        m.NotAnAPI("do not echo this")
    [diagnostic] = native._error(caught.value, False)["diagnostics"]
    assert diagnostic == {"code": "unsupported_api", "sourceLine": line}


def test_source_diagnostics_do_not_echo_exception_text_or_invent_locations():
    syntax = SyntaxError("private", (str(native.SOURCE), 7, 1, "private"))
    for error, expected in [
        (syntax, {"code": "syntax_error", "sourceLine": 7}),
        (ModuleNotFoundError("private", name="manim"), {"code": "unsupported_api"}),
        (ModuleNotFoundError("private", name="other"), {"code": "dependency_missing"}),
        (RuntimeError("private"), {"code": "runtime_error"}),
    ]:
        assert native._error(error, False)["diagnostics"] == [expected]
