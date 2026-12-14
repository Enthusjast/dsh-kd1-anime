import numpy as np
import pytest

from kd1_learning.models import solve


SQUARE = {"function": "square", "x0": 1, "h": 1}
STRETCH = {"a": 2, "b": 0, "c": 0, "d": 1, "x": 1, "y": 1}


def observations(solution):
    return {o["name"]: o for o in solution.observations}


@pytest.mark.parametrize("x0, h, slope", [(1, 1, 3), (1, 0.1, 2.1), (1, -0.1, 1.9),
                                         (2, 0.1, 4.1), (2, -0.1, 3.9), (1, 1e-30, 2)])
def test_square_difference_quotient(x0, h, slope):
    solution = solve("calculus.secant", {**SQUARE, "x0": x0, "h": h})
    obs = observations(solution)
    assert obs["secantSlope"]["status"] == "exact"
    assert obs["secantSlope"]["value"] == slope
    assert obs["derivative"]["value"] == 2 * x0
    assert obs["deltaX"]["value"] == h
    assert obs["deltaY"]["value"] == pytest.approx(slope * h, rel=2e-16, abs=0)
    for x, y in (solution.data["p"], solution.data["q"]):
        assert y == solution.data["f"](x)


def test_coincident_points_keep_the_limit_not_a_fictitious_secant():
    p = {**SQUARE, "x0": 2, "h": -0.1}
    solution = solve("calculus.secant", p, {"axis": "h", "at": 0, "quantities": ["secantSlope", "derivative"]})
    obs = observations(solution)
    assert p["h"] == -0.1 and solution.parameters["h"] == 0
    assert solution.data["p"] == solution.data["q"] == (2, 4)
    assert obs["secantSlope"]["status"] == "undefined"
    assert "value" not in obs["secantSlope"] and obs["secantSlope"]["reason"]
    assert obs["derivative"]["value"] == 4
    assert obs["deltaY"]["value"] == 0


@pytest.mark.parametrize("h, slope", [(-0.1, -1), (0.1, 1), (0, None)])
def test_absolute_value_cusp(h, slope):
    obs = observations(solve("calculus.secant", {"function": "abs", "x0": 0, "h": h}))
    assert obs["secantSlope"].get("value") == slope
    assert obs["leftDerivative"]["value"] == -1
    assert obs["rightDerivative"]["value"] == 1
    assert obs["derivative"]["status"] == "undefined"
    assert "value" not in obs["derivative"]


@pytest.mark.parametrize("x0, h, slope", [(-1, 1e-30, -1), (1, -1e-30, 1), (-1, 1, -1),
                                         (1, -4, -0.5), (-1, 4, 0.5), (-0.1, 0.2, 0)])
def test_absolute_value_branches_and_crossings(x0, h, slope):
    obs = observations(solve("calculus.secant", {"function": "abs", "x0": x0, "h": h}))
    assert obs["secantSlope"]["value"] == slope
    assert obs["derivative"]["value"] == (1 if x0 > 0 else -1)
    assert obs["deltaY"]["value"] == pytest.approx(h * slope, abs=0)


def test_matrix_action_is_row_major_and_probes_are_read_only():
    p = {**STRETCH, "a": 1, "b": 3, "c": -1, "d": 4}
    solution = solve("linear.map2d", p, {"axis": "x", "at": 2, "quantities": ["mappedX"]})
    obs = observations(solution)
    assert p["x"] == 1 and solution.parameters["x"] == 2
    assert (obs["mappedX"]["value"], obs["mappedY"]["value"]) == (5, 2)
    assert obs["determinant"]["value"] == 7
    assert obs["discriminant"]["value"] == -3
    data = solution.data
    np.testing.assert_array_equal(data["matrix"] @ data["vector"], data["mapped"])
    np.testing.assert_array_equal(data["mapped"], [5, 2])


@pytest.mark.parametrize("changes, eigenvalue", [
    ({"a": -2, "y": 0}, -2), ({"x": 0, "d": -3}, -3), ({"a": 0, "y": 0}, 0),
    ({"a": 0.1, "b": 0.2, "c": 0.3, "d": 0}, 0.3),
    ({"a": 1, "b": 1, "y": 0}, 1),
])
def test_eigenvectors_including_reversed_and_collapsed(changes, eigenvalue):
    obs = observations(solve("linear.map2d", {**STRETCH, **changes}))
    assert obs["eigenvalue"]["value"] == eigenvalue
    assert obs["eigenvalue"]["unit"] == "1"


@pytest.mark.parametrize("changes, status", [
    ({"x": 0, "y": 0}, "undefined"), ({}, "undefined"), ({"y": 1e-30}, "undefined"),
    ({"a": 0, "b": -1, "c": 1, "d": 0}, "out_of_domain"),
])
def test_no_real_eigenvalue_for_selected_vector(changes, status):
    obs = observations(solve("linear.map2d", {**STRETCH, **changes}))
    assert obs["eigenvalue"]["status"] == status
    assert "value" not in obs["eigenvalue"] and obs["eigenvalue"]["reason"]


def test_tiny_nonzero_determinant_does_not_become_zero():
    obs = observations(solve("linear.map2d", {**STRETCH, "a": 1e-200, "d": 1e-200}))
    assert obs["determinant"]["status"] == "out_of_domain"
    assert "value" not in obs["determinant"]


@pytest.mark.parametrize("model, p, probe", [
    ("calculus.secant", {**SQUARE, "h": float("nan")}, None),
    ("calculus.secant", {**SQUARE, "x0": True}, None),
    ("calculus.secant", {**SQUARE, "function": "cos"}, None),
    ("calculus.secant", SQUARE, {"axis": "h", "at": -10.1}),
    ("calculus.secant", SQUARE, {"axis": "x0", "at": 3}),
    ("linear.map2d", {**STRETCH, "a": -6}, None),
    ("linear.map2d", STRETCH, {"axis": "y", "at": 6}),
    ("linear.map2d", STRETCH, {"axis": "b", "at": 0}),
])
def test_reject_out_of_scope_inputs(model, p, probe):
    with pytest.raises(ValueError):
        solve(model, p, probe)
