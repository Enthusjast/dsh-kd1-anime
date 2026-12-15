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
    not GUIDES.exists() and not (SKILL / "references/authoring.md").exists(),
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
def test_authoring_examples_follow_tool_contract():
    schema = json.loads((ROOT / "protocol/scenes/v1.json").read_text())
    validate = fastjsonschema.compile({**schema, "$ref": "#/definitions/call"})
    guide = (SKILL / "references/authoring.md").read_text()
    examples = [json.loads(block) for block in re.findall(r"```json\n(.*?)\n```", guide, re.S)]
    assert {item["action"] for item in examples} == {"inspect", "render", "frame", "describe"}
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
