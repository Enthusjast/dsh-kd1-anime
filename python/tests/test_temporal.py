"""Geometry is observed on GX ticks independently of storyboard and encoded media."""

import json
from pathlib import Path

import manimgx as m
import numpy as np
import pytest
from PIL import Image

from dsh_kd1_anime import native
from dsh_kd1_anime.temporal import allow_overlap


@pytest.fixture(autouse=True)
def attempt(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(native, "SOURCE", Path(__file__))
    for field in ("pixel_width", "pixel_height", "frame_rate"):
        monkeypatch.setattr(m.config, field, getattr(m.config, field))
    Path("out").mkdir()


class Crossing(m.Scene):
    def construct(self):
        moving = m.Text("B")
        moving.add_updater(lambda mob: mob.move_to((0.08 if 1.2 <= self.time < 1.6 else 3) * m.RIGHT))
        self.add(m.Text("A"), moving)
        self.wait(4)


def test_four_second_crossing_only_between_requested_frames():
    request = {"action": "inspect", "times": [0, 2, "end"]}
    fast = native._take(Crossing, request)
    assert fast["layout"] == "passed"
    assert fast["temporalCoverage"] == {
        "strategy": "fast", "checkedFrames": 3, "maxGap": 59 / 30, "budgetExhausted": False,
        "reasons": ["sampled"], "intervals": [],
    }
    report = native._take(Crossing, {**request, "strategy": "thorough"})
    assert report["sampledAt"] == report["checkedAt"] == fast["checkedAt"] == [0, 2, 4]
    assert report["layout"] == "issues"
    coverage = report["temporalCoverage"]
    assert coverage["checkedFrames"] == 121 and coverage["maxGap"] == 0 and not coverage["reasons"]
    [hit] = coverage["intervals"]
    assert (hit["first"], hit["last"], hit["hits"], hit["severity"]) == (1.2, 47 / 30, 12, "transient")
    assert hit["kind"] == "overlap" and not hit["boundary"] and not hit["intentional"]
    assert report["diagnostics"][0]["time"] == hit["representative"] == 41 / 30
    assert set(Path("out").iterdir()) == {Path("out/sheet.png")}


def test_standard_samples_pure_tween_midpoint_and_preserves_partial_request():
    class Tween(m.Scene):
        def construct(self):
            label = m.Text("B").shift(3 * m.LEFT)
            self.add(m.Text("AAA"), label)
            self.play(label.animate.shift(6 * m.RIGHT), run_time=1)
            self.wait(1)

    report = native._take(Tween, {"action": "inspect", "strategy": "standard", "times": [0.21]})
    assert report["partial"] and "duration" not in report and report["timeline"] == [1]
    assert report["sampledAt"] == report["checkedAt"] == [0.2]
    coverage = report["temporalCoverage"]
    assert coverage["reasons"] == ["sampled", "partial"] and 1 < coverage["checkedFrames"] < 30
    [hit] = coverage["intervals"]
    assert hit["representative"] == 0.5 and hit["severity"] == "single"


def test_standard_sees_first_frame_after_object_appears():
    class Appears(m.Scene):
        def construct(self):
            self.add(m.Text("A"))
            self.wait(0.4)
            label = m.Text("B").shift(0.08 * m.RIGHT)
            self.add(label)
            self.play(label.animate.shift(5 * m.RIGHT), rate_func=m.linear, run_time=0.2)

    report = native._take(Appears, {"action": "inspect", "strategy": "standard"})
    [hit] = report["temporalCoverage"]["intervals"]
    assert hit["first"] == 0.4 and hit["boundary"]
    assert report["layout"] == "issues" and report["sampledAt"] == [0.4, 0.6]


def test_one_frame_hit_matches_preview_and_decoded_frame():
    class Flash(m.Scene):
        def construct(self):
            label = m.Text("42")
            label.add_updater(lambda mob: mob.move_to((0.08 if self.time == 5 / 30 else 3) * m.RIGHT))
            self.add(m.Text("A"), label)
            self.wait(0.4)

    report = native._take(Flash, {"action": "render", "strategy": "thorough"})
    [hit] = report["temporalCoverage"]["intervals"]
    assert hit["focus"] == "number" and hit["severity"] == "single"
    at = hit["representative"]
    assert at == hit["first"] == hit["last"] == 5 / 30
    assert native._take(Flash, {"action": "frame", "at": at})["actualTime"] == at
    with Image.open("out/frame.png") as image:
        preview = np.asarray(image.convert("L")) > 100
    Path("out/video.mp4").replace("input.mp4")
    assert native.process({"action": "decode", "at": at})["actualTime"] == at
    with Image.open("out/frame.png") as image:
        decoded = np.asarray(image.convert("L")) > 100
    assert np.count_nonzero(preview ^ decoded) < np.count_nonzero(preview) * 0.08
    assert not decoded[:, 800:].any()


def test_intent_scoped_to_objects_and_inclusive_time_keeps_diagnostics():
    class Pairs(m.Scene):
        def construct(self):
            a, b = m.Text("A"), m.Text("B").shift(0.08 * m.RIGHT)
            self.add(a, b, a.copy().shift(m.UP), b.copy().shift(m.UP))
            allow_overlap(self, b, a, start=2 / 30, end=4 / 30)
            self.wait(0.6)

    report = native._take(Pairs, {"action": "inspect", "strategy": "thorough"})
    assert report["layout"] == "issues" and report["diagnostics"]
    intervals = report["temporalCoverage"]["intervals"]
    [allowed] = [hit for hit in intervals if hit["intentional"]]
    assert (allowed["first"], allowed["last"], allowed["hits"]) == (2 / 30, 4 / 30, 3)
    assert [hit["hits"] for hit in intervals if hit["objects"] == allowed["objects"]] == [2, 3, 14]
    [other] = [hit for hit in intervals if hit["objects"] != allowed["objects"]]
    assert other["hits"] == 19 and other["severity"] == "persistent" and other["boundary"]
    assert set(other["objects"]).isdisjoint(allowed["objects"])


def test_clean_tick_separates_hits_for_same_objects_even_if_draw_order_changes():
    class Again(m.Scene):
        def construct(self):
            a, b = m.Text("A"), m.Text("B").shift(0.08 * m.RIGHT)
            self.add(a, b)
            self.wait(0.1)
            b.shift(3 * m.RIGHT)
            self.wait(1 / 30)
            b.shift(3 * m.LEFT)
            self.remove(a)
            self.add(a)
            self.wait(0.1)

    report = native._take(Again, {"action": "inspect", "strategy": "thorough"})
    first, second = report["temporalCoverage"]["intervals"]
    assert first["objects"] == second["objects"]
    assert (first["last"], second["first"]) == (2 / 30, 4 / 30)


def test_invalid_intent_windows_and_unknown_strategy_are_rejected():
    scene, a, b = m.Scene(), m.Dot(), m.Dot()
    for start, end in [(-1, 0), (2, 1), (0, 21), (None, 1), (True, 2), (0, float("nan"))]:
        with pytest.raises(ValueError):
            allow_overlap(scene, a, b, start=start, end=end)
    with pytest.raises(ValueError):
        allow_overlap(scene, a, a, start=0, end=1)
    with pytest.raises(native.Rejected):
        native._take(Crossing, {"action": "inspect", "strategy": "every"})


def test_held_frame_and_all_explicit_sheets_fit_without_budget_loss():
    class Hold(m.Scene):
        def construct(self):
            self.add(m.Text("A"), m.Text("B").shift(0.08 * m.RIGHT))
            self.pause(19)

    times = [tick / 30 for tick in range(35)]
    report = native._take(Hold, {"action": "inspect", "strategy": "thorough", "times": [*times, "end"]})
    assert report["sampledAt"] == report["checkedAt"] == [*times, 19]
    assert len(list(Path("out").glob("*.png"))) == 6
    coverage = report["temporalCoverage"]
    assert not coverage["budgetExhausted"] and coverage["checkedFrames"] == 571
    [hit] = coverage["intervals"]
    assert hit["hits"] == 571 and hit["last"] == 19


def test_sparse_hits_never_establish_continuity_and_late_motion_is_checked():
    class Long(m.Scene):
        def construct(self):
            moving = m.Text("A")
            self.add(m.Text("B").shift(0.08 * m.RIGHT), moving)
            self.play(moving.animate.shift(0.02 * m.RIGHT), run_time=19)

    report = native._take(Long, {"action": "inspect", "strategy": "thorough", "times": [1 / 30, "end"]})
    coverage = report["temporalCoverage"]
    assert report["sampledAt"] == [1 / 30, 19]
    assert coverage["budgetExhausted"] and 0 < coverage["checkedFrames"] < 571
    assert 0 < coverage["maxGap"] < 0.2 and set(coverage["reasons"]) == {"sampled", "budget", "truncated"}
    assert coverage["intervals"][0]["hits"] == 3
    assert all(hit["severity"] != "persistent" for hit in coverage["intervals"])
    assert len(coverage["intervals"]) == 64 and len(json.dumps(report).encode()) < 65536


def test_formula_offscreen_and_numeric_occlusion_are_separate():
    class Hidden(m.Scene):
        def construct(self):
            self.add(m.MathTex("x+y").shift(10 * m.RIGHT), m.Text("42"), m.Square(fill_opacity=1))

    report = native._take(Hidden, {"action": "inspect", "strategy": "thorough"})
    assert {(hit["kind"], hit["focus"]) for hit in report["temporalCoverage"]["intervals"]} == {
        ("runs off", "formula"), ("covered", "number"),
    }


@pytest.mark.parametrize("hide", [lambda mob: mob.set_opacity(0), lambda mob: mob.scale(0)])
def test_formula_disappears_while_retained_but_not_during_fades_or_after_removal(hide):
    class Formula(m.Scene):
        def construct(self):
            formula = m.MathTex("a+b")
            self.play(m.FadeIn(formula), run_time=0.2)
            self.play(m.FadeOut(formula), run_time=0.2)
            other = m.MathTex("x+y")
            self.add(other)
            self.wait(0.1)
            hide(other)
            self.wait(0.1)
            self.remove(other)
            self.wait(0.1)

    report = native._take(Formula, {"action": "inspect", "strategy": "thorough"})
    [hit] = [hit for hit in report["temporalCoverage"]["intervals"] if hit["kind"] == "disappeared"]
    assert hit["focus"] == "formula" and hit["code"] == "layout_issue"
    assert (hit["first"], hit["last"], hit["hits"]) == (0.5, 17 / 30, 3)
    assert any(issue["code"] == "layout_issue" for issue in report["diagnostics"])


def test_3d_and_between_frame_samples_never_claim_unobserved_ticks():
    class World(m.ThreeDScene):
        def construct(self):
            self.add(m.Dot())
            self.wait(1)

    report = native._take(World, {"action": "inspect", "strategy": "thorough"})
    assert report["layout"] == "skipped_3d" and report["checkedAt"] == []
    coverage = report["temporalCoverage"]
    assert coverage["checkedFrames"] == 0 and coverage["reasons"] == ["skipped_3d"]
    assert coverage["maxGap"] == 31 / 30 and not coverage["intervals"]

    class Fractional(m.Scene):
        def construct(self):
            self.wait(0.05)

    report = native._take(Fractional, {"action": "inspect"})
    assert report["checkedAt"] == [0.05] and report["temporalCoverage"]["checkedFrames"] == 0
    assert report["temporalCoverage"]["maxGap"] == 3 / 30
