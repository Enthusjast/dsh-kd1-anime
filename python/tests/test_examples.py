"""Render only the repository's trusted teaching fixtures, never workspace lessons."""

import json
import re
import runpy
import tomllib
from datetime import date
from importlib.metadata import version
from pathlib import Path

import av
import fastjsonschema
import manimgx as m
import numpy as np
import pytest
from PIL import Image

from dsh_kd1_anime import native
from dsh_kd1_anime.teaching import _bindings

ROOT = Path(__file__).resolve().parents[2]
SKILL = ROOT / "skills/dsh-kd1-anime"
GUIDES = SKILL / "references/manimgx"
requires_guides = pytest.mark.skipif(
    not GUIDES.exists() and not (SKILL / "scenes/index.md").exists()
    and not (SKILL / "references/authoring.md").exists(),
    reason="Optional GX teaching guides are absent from this code-only checkout",
)


@pytest.fixture(scope="module")
def gx_version():
    python = ROOT / "python"
    project = tomllib.loads((python / "pyproject.toml").read_text())
    packages = tomllib.loads((python / "uv.lock").read_text())["package"]
    [gx] = [pkg for pkg in packages if pkg["name"] == "manimgx"]
    assert version("manimgx") == gx["version"]
    assert f"manimgx=={gx['version']}" in project["project"]["dependencies"]
    return gx["version"]


@requires_guides
def test_offline_api_provenance_matches_locked_wheel(gx_version):
    for page in ("index", "layout", "math", "motion", "plots", "rendering"):
        _, header, content = (GUIDES / f"{page}.md").read_text().split("---", 2)
        metadata = dict(line.split(": ", 1) for line in header.strip().splitlines())
        assert metadata["gxVersion"] == gx_version
        assert re.fullmatch("[0-9a-f]{40}", metadata["commit"])
        assert metadata["license"] == "MIT"
        date.fromisoformat(metadata["verified"])
        assert f"https://github.com/academa-labs/manimgx/blob/{metadata['commit']}/{metadata['upstream']}" in content


@requires_guides
def test_skill_links_reach_all_teaching_materials_without_directory_search():
    pending = [SKILL / "SKILL.md"]
    visited = set()
    while pending:
        page = pending.pop()
        if page in visited:
            continue
        visited.add(page)
        if page.suffix != ".md":
            continue
        for link in re.findall(r"\]\(([^)]+)\)", page.read_text()):
            if link.startswith("https://"):
                continue
            target = (page.parent / link.split("#")[0]).resolve()
            assert not Path(link).is_absolute() and target.is_relative_to(SKILL), (page, link)
            assert target.is_file(), (page, link)
            pending.append(target)
    assert set(SKILL.rglob("*.md")) | set((SKILL / "scenes").glob("*.py")) == visited
    for page in ("authoring", "team", "roles", "design", "review", "troubleshooting", "pedagogy"):
        assert SKILL / f"references/{page}.md" in visited


@requires_guides
def test_authoring_examples_follow_tool_contract():
    schema = json.loads((ROOT / "protocol/scenes/v1.json").read_text())
    validate = fastjsonschema.compile({**schema, "$ref": "#/definitions/call"})
    guide = (SKILL / "references/authoring.md").read_text()
    examples = [json.loads(block) for block in re.findall(r"```json\n(.*?)\n```", guide, re.S)]
    assert {item["action"] for item in examples} == {"inspect", "render", "frame", "describe", "measure", "select", "notes"}
    for item in examples:
        validate(item)


@pytest.fixture
def studio(tmp_path, monkeypatch, gx_version):
    monkeypatch.chdir(tmp_path)
    (tmp_path / "out").mkdir()
    for key in ("pixel_width", "pixel_height", "frame_rate"):
        monkeypatch.setattr(m.config, key, getattr(m.config, key))


def inspect(kind, times=()):
    report = native._take(kind, {"action": "inspect", "times": times})
    assert report["diagnostics"] == []
    assert report["layout"] == ("skipped_3d" if issubclass(kind, m.ThreeDScene) else "passed")
    with Image.open("out/sheet.png") as sheet:
        sheet.verify()


@requires_guides
@pytest.mark.usefixtures("studio")
@pytest.mark.parametrize("page, classes", [
    ("manimgx/layout", ["Pairs"]), ("manimgx/math", ["Terms"]), ("manimgx/motion", ["Measure", "Viewpoint"]),
    ("manimgx/plots", ["Branches"]), ("design", ["AreaLesson"]),
])
def test_standalone_handbook_snippets(page, classes, tmp_path):
    content = (SKILL / f"references/{page}.md").read_text()
    snippets = re.findall(r"```python\n(.*?)\n```", content, re.S)
    for code, name in zip(snippets, classes, strict=True):
        source = tmp_path / f"{name}.py"
        source.write_text(code, encoding="utf-8")
        kind = runpy.run_path(str(source))[name]
        inspect(kind, [1.1, "end"] if name == "Terms" else [])


def frame(kind, seconds):
    report = native._take(kind, {"action": "frame", "at": seconds})
    assert report["actualTime"] == seconds
    with Image.open("out/frame.png") as image:
        assert image.size == (1280, 720)
        return np.asarray(image.convert("RGB")).astype(np.int16)


@pytest.mark.usefixtures("studio")
def test_addition_exposes_signed_heights_before_showing_the_sum():
    lesson = runpy.run_path(str(SKILL / "scenes/pointwise_sum.py"))
    kind = lesson["PointwiseSum"]
    inspect(kind, [0, 2, 4, 6, "end"])
    values = lesson["measure"](4)["values"]
    assert values["sum_height"]["value"] == pytest.approx(2**-0.5 + .5)
    assert values["x"]["value"] == pytest.approx(np.pi / 4)
    opposing = lesson["measure"](6.75)["values"]
    assert opposing["right_height"]["value"] == pytest.approx(-.5)
    assert opposing["sum_height"]["value"] == pytest.approx(2**-0.5 - .5)
    for t, x in [(5, -np.pi), (6, 0), (7, np.pi), (8, np.pi)]:
        assert lesson["measure"](t)["values"]["x"]["value"] == pytest.approx(x)
    assert not gold(frame(kind, 0)).any()
    joined = frame(kind, 4)
    y, x = np.where(gold(joined[:, :640]))
    assert x.mean() == pytest.approx(433, abs=3)
    assert y.mean() == pytest.approx(211, abs=3)
    assert teal(joined[220:260, 429:437]).sum() > 100
    assert gold(joined[:, 650:]).sum() > 100
    assert gold(frame(kind, 6)[350:370, 350:370]).sum() > 40


@pytest.mark.usefixtures("studio")
def test_projection_eliminates_the_other_frequency():
    lesson = runpy.run_path(str(SKILL / "scenes/projection_inner_product.py"))
    kind = lesson["ProjectionInnerProduct"]
    inspect(kind, [0, 2, 5, 8, 10, "end"])
    x = np.linspace(-np.pi, np.pi, 4096, endpoint=False)
    wave = np.sin(x) + np.sin(2*x) / 2
    values = lesson["measure"](12)["values"]
    for n in (1, 2):
        projection = 2 * np.mean(wave * np.sin(n*x))
        assert values[f"coefficient_{n}"]["value"] == pytest.approx(projection, abs=1e-6)
    cancel = frame(kind, 4)
    square = frame(kind, 6)
    assert np.count_nonzero(np.abs(cancel[130:570, :640] - square[130:570, :640]) > 50) > 1500
    assert np.count_nonzero(np.abs(square[130:570, 640:] - frame(kind, 9)[130:570, 640:]) > 50) > 1500


@pytest.mark.usefixtures("studio")
def test_partial_sum_resolves_peak_near_jump_and_changes_scale():
    lesson = runpy.run_path(str(SKILL / "scenes/partial_sum_error.py"))
    kind = lesson["PartialSumError"]
    inspect(kind, [0, 2, 5, 8, 10, "end"])
    assert lesson["measure"](6)["values"]["terms"]["value"] == 1
    values = lesson["measure"](11)["values"]
    assert values["terms"]["value"] == 5
    assert values["peak_x"]["value"] == pytest.approx(np.pi / 10)
    assert values["peak_height"]["value"] == pytest.approx(1.18233, abs=1e-4)
    first, fifth, zoom = (frame(kind, t)[120:590] for t in (6, 9, 11))
    assert (gold(first[:, :640]) != gold(fifth[:, :640])).sum() > 500
    assert np.count_nonzero(np.abs(zoom - fifth) > 50) > 3000

def gold(image):
    r, g, b = image.transpose(2, 0, 1)
    return (r > 1.2 * g) & (g > 1.3 * b) & (r > 30)


def teal(image):
    r, g, b = image.transpose(2, 0, 1)
    return (g > 140) & (g > b + 10) & (g > r + 50)


@pytest.mark.usefixtures("studio")
def test_swapping_perpendicular_components_changes_direction_but_preserves_speed(monkeypatch):
    kind = runpy.run_path(str(SKILL / "scenes/velocity_components.py"))["VelocityComponents"]
    images = []
    for vx, vy in [(4, 3), (3, 4)]:
        monkeypatch.setitem(kind.construct.__globals__, "vx", vx)
        monkeypatch.setitem(kind.construct.__globals__, "vy", vy)
        inspect(kind)
        image = gold(frame(kind, 0))
        # Sample the vector halfway from tail to head, away from its arrowhead and label.
        x = round(640 + 90 * (-5.6 + vx / 2))
        y = round(360 - 90 * (-1.8 + vy / 2))
        assert image[y-4:y+5, x-4:x+5].any()
        images.append(image)
    before, after = images
    assert not after[383:391, 312:320].any()
    assert (before[:, 640:1000] != after[:, 640:1000]).sum() > 100
    assert before[:, 1090:].any()
    assert np.array_equal(before[:, 1090:], after[:, 1090:])


@pytest.mark.usefixtures("studio")
def test_delay_updates_label_and_marker_but_not_reference_clock(monkeypatch):
    lesson = runpy.run_path(str(SKILL / "scenes/delay.py"))
    kind = lesson["Delay"]
    labels = []
    for delay, percent, expected_x in [(2.0, 50, 640), (4.0, 25, 460)]:
        monkeypatch.setitem(kind.construct.__globals__, "delay", delay)
        inspect(kind, [0, 1, 2, 4, "end"])
        reading = lesson["measure"](1)
        assert reading["physicalTime"] == 1
        assert reading["values"]["progress"] == {"value": percent, "unit": "%"}
        assert lesson["measure"](4.25)["physicalTime"] == 4
        assert lesson["measure"](4.25)["values"]["progress"]["value"] == 100
        image = frame(kind, 1)
        assert np.where(gold(image[250:300]))[1].mean() == pytest.approx(expected_x, abs=2)
        assert np.where(teal(image[475:525]))[1].mean() == pytest.approx(460, abs=2)
        labels.append(gold(image[175:245]))
    assert (labels[0] != labels[1]).sum() > 30


@pytest.mark.usefixtures("studio")
def test_average_speed_reports_rounding_and_undefined_origin():
    lesson = runpy.run_path(str(SKILL / "scenes/measurement.py"))
    kind = lesson["Measurement"]
    inspect(kind, [0, 1, 2, "end"])
    measure = lesson["measure"]
    start = measure(0)["values"]
    assert start["distance"] == {"value": 0, "unit": "m"}
    assert start["speed"]["unit"] == "m/s" and start["speed"]["reason"]
    assert "value" not in start["speed"]
    for when, metres, speed in [(1.237, 1.530169, 1.24), (2, 4, 2), (3.2, 9, 3)]:
        reading = measure(when)
        assert reading["physicalTime"] == min(3, when)
        values = reading["values"]
        assert values["distance"] == {"value": pytest.approx(metres), "unit": "m"}
        assert values["speed"]["value"] == speed
        assert values["speed"]["unit"] == "m/s" and "0.005" in values["speed"]["error"]
    assert np.where(gold(frame(kind, 2)[330:390]))[1].mean() == pytest.approx(595, abs=2)


@pytest.fixture
def numerals(studio):
    # Independent glyph samples, not another frame from the lesson being assessed.
    class Numerals(m.Scene):
        def construct(self):
            for y, value in ((2, -0.5), (0, 0), (-2, 0.5)):
                self.add(m.DecimalNumber(value, color=m.GOLD).move_to(y * m.UP))

    reference = gold(frame(Numerals, 0))
    return {d: reference[y - 30:y + 30, 575:705] for y, d in [(180, -0.5), (360, 0), (540, 0.5)]}


def endpoint_evidence(image, d, numerals):
    # At 720p one unit is 252 px. The image of (0,0) is at (703,369).
    # Allow a 3 px half stroke on either side, including on a collapsed edge.
    mask = gold(image)
    body = mask[80:640, 650:]
    rows, cols = np.nonzero(body)
    errors = set()
    top, bottom = sorted([369, 369 - 252 * d])
    if (not rows.size or abs(rows.min() + 80 - top) > 4 or abs(rows.max() + 80 - bottom) > 4
            or abs(cols.min() + 650 - 703) > 10 or abs(cols.max() + 650 - (703 + 252 * 1.65)) > 10
            or abs(rows.size / 252**2 - abs(d)) > 0.05):
        errors.add("geometry")
    for name, center, value in (("height", 794, d), ("area", 1131, abs(d))):
        expected = numerals[value]
        # Register to the nearest pixel; allow antialiasing, not a different digit or sign.
        mismatch = min(np.count_nonzero(expected != mask[636:696, x - 65:x + 65])
                       for x in range(center - 1, center + 2))
        # A half-pixel translation changes up to 19% of the ink; 0.00 vs 0.50 changes ≥39%.
        if mismatch > expected.sum() * 0.24:
            errors.add(name)
    return errors


@pytest.mark.parametrize("d", [0, 0.5, -0.5])
def test_workspace_rewrites_can_pass_layout_with_incorrect_math(tmp_path, monkeypatch, numerals, d):
    source = (ROOT / "tests/fixtures/flatten_workspace.py").read_text().replace("d = 0.0", f"d = {d}")
    # A stale label and a stale polygon both look correct for the first, collapsed version.
    for name, code, wrong in [
        ("correct", source, set()),
        ("stale_label", source.replace("area = abs(d)", "area = 0"), {"area"}),
        ("stale_shape", source.replace("height = d", "height = 0"), {"geometry"}),
    ]:
        workspace = tmp_path / name
        (workspace / "out").mkdir(parents=True)
        monkeypatch.chdir(workspace)
        (workspace / "scene.py").write_text(code, encoding="utf-8")
        kind = runpy.run_path(str(workspace / "scene.py"))["WorkspaceMap"]
        inspect(kind, [3, "end"])
        assert endpoint_evidence(frame(kind, 3), d, numerals) == (wrong if d else set()), name


@pytest.mark.parametrize("d", [0, 0.5, -0.5])
def test_with_constant_shear_only_the_height_changes_area(numerals, d):
    with _bindings({"d": d}):
        lesson = runpy.run_path(str(SKILL / "scenes/flatten.py"))
    kind = lesson["FlattenMap"]
    inspect(kind, [0, 1.5, 3, "end"])
    for t, elapsed in [(0, 0), (0.5, 0), (1.5, 1), (2.5, 2), (3, 2), (4, 2)]:
        first, second = lesson["columns"](t)
        assert second[0] == pytest.approx(0.65)
        determinant = np.cross(first, second)[2]
        assert determinant == pytest.approx(1 + (d - 1) * elapsed / 2)
        result = native._measurement(lesson["measure"](t), None)
        assert result["physicalTime"] == elapsed
        values = result["values"]
        for key in ("signed_height", "determinant"):
            assert values[key]["value"] == pytest.approx(determinant)
        assert values["area_ratio"]["value"] == pytest.approx(abs(determinant))
    assert not endpoint_evidence(frame(kind, 3), d, numerals)
    if d == 0:
        assert not endpoint_evidence(frame(kind, 1.5), 0.5, numerals)


@pytest.mark.usefixtures("studio")
def test_side_projection_returns_to_same_view_after_apparent_collapse():
    lesson = runpy.run_path(str(SKILL / "scenes/projection.py"))
    kind = lesson["SideProjection"]
    inspect(kind, [0, 1, 2, 3, 3.8, "end"])
    for t, angle in [(0, 45), (0.5, 45), (1, 67.5), (1.5, 90), (2, 90), (3, 67.5), (3.8, 45)]:
        a, b, c, d = np.asarray(lesson["state"](t).corners()) / lesson["unit"]
        area = np.linalg.norm(np.cross(c - a, d - b)) / 2
        assert area == pytest.approx(1)
        values = native._measurement(lesson["measure"](t), None)["values"]
        assert values["physical_area"]["value"] == pytest.approx(area)
        assert values["view_angle"] == {"value": pytest.approx(angle), "unit": "°"}
    first, side, last = (frame(kind, t)[160:540] for t in (0, 2, 3.8))
    np.testing.assert_array_equal(first[:, :640], side[:, :640])
    np.testing.assert_array_equal(gold(first), gold(last))
    assert 100 < gold(side).sum() < gold(first).sum() / 6


@pytest.mark.usefixtures("studio")
@pytest.mark.parametrize("coefficient", [6, 8])
def test_missing_corner_and_both_added_terms_appear_together(coefficient, monkeypatch):
    kind = runpy.run_path(str(SKILL / "scenes/complete_square.py"))["CompleteSquare"]
    monkeypatch.setitem(kind.construct.__globals__, "coefficient", coefficient)
    inspect(kind)
    before = gold(frame(kind, 1.5))
    after = gold(frame(kind, 3))
    # Exclude the two dimension labels above and to the right of the gap.
    assert not before[205:280, 410:510].any()
    assert after[205:280, 410:510].mean() > 0.95
    assert not before[:, 640:].any()
    assert after[220:320, 800:960].sum() > 100
    assert after[220:320, 1000:].sum() > 100


@pytest.mark.usefixtures("studio")
def test_two_secants_close_in_but_quotient_is_undefined_at_zero(monkeypatch):
    lesson = runpy.run_path(str(SKILL / "scenes/secant_limit.py"))
    kind = lesson["SecantLimit"]
    inspect(kind)
    for h, expected in [(-0.08, 1.52), (0.08, 1.68)]:
        assert lesson["slope"](h) == pytest.approx(expected)
    with pytest.raises(ZeroDivisionError):
        lesson["slope"](0)

    def separation(seconds):
        # At a common x beyond both moving points, compare vertical intercepts.
        stripe = frame(kind, seconds)[:, 426:430]
        return np.where(gold(stripe))[0].mean() - np.where(teal(stripe))[0].mean()

    initial = separation(0)
    assert 0 < separation(3) < 0.2 * initial
    # One quarter of the motion: GX smooth is a normalized logistic, not linear.
    def logistic(t):
        return 1 / (1 + np.exp(-10 * (t - 0.5)))

    quarter = (logistic(0.25) - logistic(0)) / (logistic(1) - logistic(0))
    distance = 0.68 - 0.6 * quarter
    assert separation(1) / initial == pytest.approx(distance / 0.68, abs=0.02)
    for t, expected in [(0, 0.68), (1, distance), (2.5, 0.08), (3, 0.08)]:
        values = native._measurement(lesson["measure"](t), None)["values"]
        for side, h in (("left", -expected), ("right", expected)):
            assert values[f"{side}_h"]["value"] == pytest.approx(h)
            assert values[f"{side}_slope"]["value"] == pytest.approx(1.6 + h)
        assert values["limit"]["value"] == pytest.approx(1.6)
    monkeypatch.setitem(kind.construct.__globals__, "stop_h", 0)
    values = native._measurement(lesson["measure"](3), None)["values"]
    for side in ("left", "right"):
        reading = values[f"{side}_slope"]
        assert reading["reason"] and "value" not in reading
    assert values["limit"]["value"] == pytest.approx(1.6)
    inspect(kind, [3, "end"])


@pytest.mark.usefixtures("studio")
@pytest.mark.parametrize("length, gravity", [(1, 9.81), (4, 9.81), (9, 9.81), (9, 1.62)])
def test_pendulum_parameters_keep_one_clock(length, gravity):
    with _bindings({"length_m": length, "gravity": gravity}):
        lesson = runpy.run_path(str(SKILL / "scenes/pendulum_compare.py"))
    for t in (0, 1.25, 2, 4, 4.5):
        reading = native._measurement(lesson["measure"](t), None)
        elapsed = min(t, 4)
        assert reading["physicalTime"] == elapsed
        values = reading["values"]
        assert values["physical_time"] == {"value": elapsed, "unit": "s"}
        for i, metres in enumerate((1, length), 1):
            w = np.sqrt(gravity / metres)
            angle = np.pi / 15 * np.cos(elapsed * w)
            speed = -np.pi / 15 * w * np.sin(elapsed * w)
            assert values[f"angle_{i}"] == {"value": pytest.approx(angle), "unit": "rad"}
            assert values[f"angular_velocity_{i}"] == {"value": pytest.approx(speed), "unit": "rad/s"}
            assert values[f"period_{i}"]["value"] == pytest.approx(2 * np.pi / w)
            assert values[f"period_{i}"]["unit"] == "s"
            assert values[f"first_zero_{i}"] == {"value": pytest.approx(np.pi / (2 * w)), "unit": "s"}
        assert values["period_2"]["value"] / values["period_1"]["value"] == pytest.approx(np.sqrt(length))
    # All four conditions share a 2 s observation. The longer rod spans 360 px at 720p.
    image = frame(lesson["PendulumCompare"], 2)
    theta = np.pi / 15 * np.cos(2 * np.sqrt(gravity / length))
    expected_x = 640 + 3.1 * 90 + 360 * np.sin(theta)
    bob = gold(image[545:590, 650:])
    assert np.where(bob)[1].mean() + 650 == pytest.approx(expected_x, abs=2)


def test_pendulum_crossing_uses_unrounded_angles_and_an_unchanged_control():
    def experiment(length):
        with _bindings({"length_m": length, "gravity": 9.81}):
            return runpy.run_path(str(SKILL / "scenes/pendulum_compare.py"))["measure"]

    measure = experiment(4)
    at_one = measure(1)["values"]
    for length in (1, 9):
        changed = experiment(length)(1)["values"]
        for key in ("physical_time", "period_1", "angle_1", "angular_velocity_1", "first_zero_1"):
            assert changed[key] == at_one[key]
    crossing = np.pi / np.sqrt(9.81)
    assert at_one["first_zero_2"]["value"] == pytest.approx(crossing)
    assert at_one["angle_2"]["value"] > 0 and at_one["angular_velocity_2"]["value"] < 0
    # The two display values both round to 0.000 rad, but the bob changes sides.
    before = measure(crossing - 0.0001)["values"]
    after = measure(crossing + 0.0001)["values"]
    assert 0 < before["angle_2"]["value"] < 0.0005
    assert -0.0005 < after["angle_2"]["value"] < 0
    assert before["angular_velocity_2"]["value"] < 0 and after["angular_velocity_2"]["value"] < 0


@pytest.mark.usefixtures("studio")
def test_pendulums_share_physical_time_in_still_and_decoded_movie(monkeypatch):
    lesson = runpy.run_path(str(SKILL / "scenes/pendulum_compare.py"))
    kind = lesson["PendulumCompare"]
    assert lesson["period"](4) == pytest.approx(2 * lesson["period"](1))
    image = frame(kind, 2)
    assert teal(image[280:320, 370:400]).sum() > 120
    assert gold(image[535:590, 815:875]).sum() > 120
    # Encode a small real movie to check the shared clock without a full-size video in CI.
    monkeypatch.setitem(native.SIZES, "draft", (640, 360))
    result = native._take(kind, {"action": "render"})
    assert result["layout"] == "passed"
    with av.open("out/video.mp4") as movie:
        at = {picture.time: picture.to_ndarray(format="rgb24").astype(np.int16)
              for picture in movie.decode(video=0) if picture.time in (0, 2)}
    assert at[0].shape == at[2].shape == (360, 640, 3)
    for seconds, expected_x in [(0, 497), (2, 422)]:
        assert np.where(gold(at[seconds][265:300]))[1].mean() == pytest.approx(expected_x, abs=4)
        assert np.where(teal(at[seconds][140:160]))[1].mean() == pytest.approx(190, abs=4)


@pytest.mark.usefixtures("studio")
def test_unit_square_collapses_but_basis_vectors_survive():
    lesson = runpy.run_path(str(SKILL / "scenes/linear_map.py"))
    kind = lesson["LinearMap"]
    inspect(kind)
    for progress, area in [(0, 1), (0.5, 0.5), (1, 0)]:
        assert np.cross(*lesson["columns"](progress))[2] == pytest.approx(area)
    during = frame(kind, 1.5)[300:360, 240:340]
    end = frame(kind, 3)[:, :600]
    assert (during[:, :, 2] > during[:, :, 0] + 20).mean() > 0.95
    assert not end[300:360, 240:340].any()
    assert teal(end[360:410]).sum() > 100 and gold(end[360:410]).sum() > 100


@pytest.mark.usefixtures("studio")
def test_side_view_reduces_projected_area_not_section_area():
    lesson = runpy.run_path(str(SKILL / "scenes/section_3d.py"))
    kind = lesson["Section3D"]
    inspect(kind)
    vertices = np.asarray(lesson["corners"]())
    np.testing.assert_allclose(vertices[:, 2], 0.55 * vertices[:, 0])
    assert np.linalg.matrix_rank(vertices - vertices[0]) == 2
    oblique = gold(frame(kind, 0))[100:620]
    edge_on = gold(frame(kind, 2))[100:620]
    assert 100 < edge_on.sum() < oblique.sum() / 6
