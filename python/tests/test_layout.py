"""GX layout helpers must leave the reference geometry and font size intact."""

import manimgx as m
import numpy as np
import pytest
from PIL import Image

from dsh_kd1_anime import native
from dsh_kd1_anime.teaching import Caption, MeasurementLabel, TeachingLayout


def test_equal_columns_do_not_distort_the_diagram():
    layout = TeachingLayout(m.Scene(), preset="compare")
    left = m.Square(side_length=2.2)
    right = m.Square(side_length=2.2)
    assert layout.place(left, "left") is left
    layout.place(right, "right")
    assert left.width == pytest.approx(2.2) == right.width
    assert left.get_center()[0] == pytest.approx(-right.get_center()[0])
    assert left.get_center()[1] == pytest.approx(right.get_center()[1])
    assert left.get_right()[0] < right.get_left()[0]


def test_overflow_is_actionable_without_shrinking_or_moving_any_part():
    layout = TeachingLayout(m.Scene())
    formula = m.MathTex(r"x_i^2-\frac{1}{2}").shift(1.2 * m.UP)
    before = formula.get_center()
    size = formula.font_size
    with pytest.raises(ValueError, match="right 行.*需要.*可用.*分页"):
        layout.align([formula, m.Text("长公式分行后逐项对齐，保留每一项的正负号和单位")], "right")
    np.testing.assert_allclose(formula.get_center(), before)
    assert formula.font_size == pytest.approx(size)
    with pytest.raises(ValueError, match="left 列.*需要.*可用"):
        layout.stack([m.Square(3), m.Square(3)], "left")
    with pytest.raises(ValueError, match="title.*需要.*可用"):
        layout.place(m.Text("必须换行的中文标题" * 4), "title")
    with pytest.raises(ValueError, match="最小字号"):
        layout.place(m.VGroup(m.Text("单位"), m.MathTex("-x^2", font_size=18)), "left")


def test_avoid_keeps_labels_on_screen_without_moving_the_point_or_curve():
    layout = TeachingLayout(m.Scene())
    dot = m.Dot(6.5 * m.RIGHT)
    line = m.Line(5 * m.RIGHT, 6.5 * m.RIGHT)
    label = m.Text("零点", font_size=32).move_to(dot)
    assert layout.avoid(label, [dot, line], buff=0.2) is label
    assert label.get_right()[0] <= m.config.frame_width / 2 - 0.45 + 1e-8
    assert abs(label.get_center()[1]) >= label.height / 2 + dot.height / 2 + 0.2 - 1e-8
    np.testing.assert_allclose(dot.get_center(), 6.5 * m.RIGHT)
    np.testing.assert_allclose(line.get_start(), 5 * m.RIGHT)
    before = label.get_center()
    with pytest.raises(ValueError, match="#0 Rectangle"):
        layout.avoid(label, [m.Rectangle(width=15, height=9)])
    np.testing.assert_allclose(label.get_center(), before)
    with pytest.raises(ValueError, match="只能移动文字"):
        layout.avoid(dot, [label])


def test_replace_leaves_author_references_and_failed_replacements_intact():
    scene = m.Scene()
    axis = m.Line(m.LEFT, m.RIGHT)
    scene.add(axis)
    layout = TeachingLayout(scene)
    old = layout.replace("right", m.MathTex("x_1=-1"))
    with pytest.raises(ValueError, match="参照物"):
        layout.replace("right", m.VGroup(axis, m.Text("说明")))
    with pytest.raises(ValueError, match="可用"):
        layout.replace("right", m.Square(10))
    assert scene.mobjects == [axis, old]
    new = layout.replace("right", m.MathTex("x_2=2"))
    assert scene.mobjects == [axis, new]
    np.testing.assert_allclose(axis.get_start(), m.LEFT)


def test_caption_replaces_only_its_own_text_and_keeps_safe_margins():
    scene = m.Scene()
    title = Caption(scene, edge=m.UP, margin=0.6).replace("固定参照")
    caption = Caption(scene, margin=0.65)
    first = caption.replace("读数保留两位小数")
    assert title.get_top()[1] == pytest.approx(m.config.frame_height / 2 - 0.6)
    assert first.get_bottom()[1] == pytest.approx(-m.config.frame_height / 2 + 0.65)
    with pytest.raises(ValueError, match="参照物"):
        caption.replace(m.VGroup(title, m.Text("新说明")))
    with pytest.raises(ValueError, match="可用"):
        caption.replace("不可越过边距的长说明" * 5)
    assert scene.mobjects == [title, first]
    second = caption.replace("过零看未舍入的角度\n运动方向看角速度")
    assert scene.mobjects == [title, second]
    assert second.get_bottom()[1] == pytest.approx(first.get_bottom()[1])
    assert second.get_top()[1] > first.get_top()[1]


def test_measurement_updates_preserve_raw_value_center_and_unit_gap():
    reading = {"value": -0.004, "unit": "rad/s"}
    label = MeasurementLabel(lambda: reading).shift(2 * m.LEFT)
    center = label.get_center()
    assert label.number.get_value() < 0
    for value, unit in [(-123.567, "rad/s"), (0.004, "rad/s"), (1, "1"), (-0.5, "rad·s⁻¹")]:
        reading.update(value=value, unit=unit)
        label.update()
        assert label.number.get_value() == value
        np.testing.assert_allclose(label.get_center(), center, atol=1e-8)
        if unit == "1":
            assert label.width == pytest.approx(label.number.width)
        else:
            assert label[1].text == unit
            assert label[1].get_left()[0] > label.number.get_right()[0]
    with pytest.raises(ValueError, match="有限"):
        MeasurementLabel({"unit": "m/s", "reason": "经过时间为零"})


def test_nondefault_camera_and_3d_world_geometry_are_not_relaid_out():
    scene = m.Scene()
    layout = TeachingLayout(scene)
    scene.camera.frame.shift(m.RIGHT)
    with pytest.raises(ValueError, match="二维取景"):
        layout.place(m.Text("说明"), "title")
    side = m.ThreeDScene()
    layout = TeachingLayout(side)
    side.set_camera_orientation(phi=75 * m.DEGREES)
    title = layout.replace("title", m.Text("固定说明", font_size=34))
    assert title in side.camera.fixed_in_frame_mobjects
    with pytest.raises(ValueError, match="屏幕固定文字"):
        layout.place(m.Square(), "left")
    with pytest.raises(ValueError, match="屏幕固定对象"):
        layout.avoid(title, [m.Dot()])


def test_tiny_negative_reading_rounds_only_its_visible_glyphs(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "out").mkdir()
    for key in ("pixel_width", "pixel_height", "frame_rate"):
        monkeypatch.setattr(m.config, key, getattr(m.config, key))

    class Rounded(m.Scene):
        def construct(self):
            for y, places, shown in ((1, 2, 0), (-1, 3, -0.004)):
                label = MeasurementLabel({"value": -0.0041, "unit": "1"}, decimals=places)
                expected = m.DecimalNumber(shown, num_decimal_places=places)
                self.add(label.move_to(2 * m.LEFT + y * m.UP), expected.move_to(2 * m.RIGHT + y * m.UP))

    native._take(Rounded, {"action": "frame", "at": 0, "preset": "draft"})
    with Image.open("out/frame.png") as image:
        ink = np.asarray(image.convert("L")) > 80
    for y in (270, 450):
        actual = ink[y - 30:y + 30, 370:550]
        expected = ink[y - 30:y + 30, 730:910]
        assert expected.any() and np.count_nonzero(actual != expected) < 0.02 * expected.sum()


@pytest.mark.parametrize("preset, width, height", [("draft", 1280, 720), ("final", 1920, 1080)])
def test_long_chinese_title_and_signed_units_render_inside_zones(tmp_path, monkeypatch, preset, width, height):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "out").mkdir()
    for key in ("pixel_width", "pixel_height", "frame_rate"):
        monkeypatch.setattr(m.config, key, getattr(m.config, key))

    class Readings(m.Scene):
        def construct(self):
            layout = TeachingLayout(self, preset="vertical")
            Caption(self, edge=m.UP, font_size=34).replace("同一时刻比较两根单摆的瞬时角速度，注意方向与单位")
            speed = MeasurementLabel({"value": -123.454, "unit": "rad·s⁻¹"})
            self.add(layout.align([m.MathTex(r"\omega_2="), speed], "top"))
            self.add(layout.stack([m.MathTex(r"T_1^2=4\pi^2 L_1/g"),
                                   m.MathTex(r"T_2^2=4\pi^2 L_2/g")], "bottom", aligned_edge=m.LEFT))

    report = native._take(Readings, {"action": "inspect", "preset": preset})
    assert report["layout"] == "passed"
    native._take(Readings, {"action": "frame", "at": 0, "preset": preset})
    with Image.open("out/frame.png") as image:
        assert image.size == (width, height)
        ink = np.asarray(image.convert("L")) > 80
    y, x = np.nonzero(ink)
    margin = height * 0.45 / 8 - 1
    assert margin < x.min() < x.max() < width - margin
    assert margin < y.min() < y.max() < height - margin
    # The long title, number with unit, and both independent equations remain visible.
    bands = np.flatnonzero(np.diff(np.r_[False, ink.any(axis=1), False]))
    assert len(bands) == 8
    assert (bands[1::2] - bands[::2]).min() > height * 0.035
