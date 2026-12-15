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
    for page in ("authoring", "team", "roles", "design", "review", "troubleshooting"):
        assert SKILL / f"references/{page}.md" in visited


@requires_guides
def test_authoring_examples_follow_tool_contract():
    schema = json.loads((ROOT / "protocol/scenes/v1.json").read_text())
    validate = fastjsonschema.compile({**schema, "$ref": "#/definitions/call"})
    guide = (SKILL / "references/authoring.md").read_text()
    examples = [json.loads(block) for block in re.findall(r"```json\n(.*?)\n```", guide, re.S)]
    assert {item["action"] for item in examples} == {"inspect", "render", "frame", "describe", "measure"}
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
    ("layout", ["Pairs"]), ("math", ["Terms"]), ("motion", ["Measure", "Viewpoint"]),
    ("plots", ["Branches"]),
])
def test_standalone_handbook_snippets(page, classes, tmp_path):
    content = (GUIDES / f"{page}.md").read_text()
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


def gold(image):
    r, g, b = image.transpose(2, 0, 1)
    return (r > 1.2 * g) & (g > 1.3 * b) & (r > 30)


def teal(image):
    r, g, b = image.transpose(2, 0, 1)
    return (g > 140) & (g > b + 10) & (g > r + 50)


@pytest.mark.usefixtures("studio")
def test_flashback_moves_the_same_edited_event_to_the_opening(monkeypatch):
    kind = runpy.run_path(str(SKILL / "scenes/narrative.py"))["Narrative"]
    inspect(kind)
    before = gold(frame(kind, 0))
    monkeypatch.setitem(kind.construct.__globals__, "ending", "站上峰顶")
    inspect(kind)
    after = gold(frame(kind, 0))
    for image in (before, after):
        assert np.where(image[:360])[1].mean() == pytest.approx(1081, abs=15)
        assert np.where(image[360:])[1].mean() == pytest.approx(469, abs=15)
    assert (before[:360] != after[:360]).sum() > 100
    assert (before[360:] != after[360:]).sum() > 100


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


@pytest.mark.usefixtures("studio")
def test_with_constant_shear_only_the_height_changes_area(monkeypatch):
    lesson = runpy.run_path(str(SKILL / "scenes/flatten.py"))
    kind = lesson["FlattenMap"]
    inspect(kind, [0, 1.5, 3, "end"])
    for progress, area in [(0, 1), (0.5, 0.5), (1, 0)]:
        first, second = lesson["columns"](progress)
        assert second[0] == pytest.approx(0.65)
        assert np.cross(first, second)[2] == pytest.approx(area)
    middle = frame(kind, 1.5)
    collapsed = frame(kind, 3)
    monkeypatch.setitem(kind.construct.__globals__, "d", 0.5)
    inspect(kind, [1.5, 3, "end"])
    assert np.cross(*lesson["columns"](1))[2] == pytest.approx(0.5)
    halfway = frame(kind, 3)
    # The same parallelogram and both readouts should reappear at the new endpoint.
    for region in (np.s_[220:520, 650:], np.s_[535:645, 650:]):
        expected = gold(middle[region])
        assert (gold(collapsed[region]) != expected).sum() > 100
        np.testing.assert_array_equal(gold(halfway[region]), expected)
    assert 100 < gold(collapsed[220:520, 650:]).sum() < gold(halfway[220:520, 650:]).sum() / 5


@pytest.mark.usefixtures("studio")
def test_side_projection_returns_to_same_view_after_apparent_collapse():
    lesson = runpy.run_path(str(SKILL / "scenes/projection.py"))
    kind = lesson["SideProjection"]
    inspect(kind, [0, 1, 2, 3, 3.8, "end"])
    a, b, _, c = np.asarray(lesson["corners"]()) / lesson["unit"]
    assert np.linalg.norm(np.cross(b - a, c - a)) == pytest.approx(1)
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
def test_two_secants_close_in_but_quotient_is_undefined_at_zero():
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

    assert 0 < separation(3) < 0.2 * separation(0)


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
