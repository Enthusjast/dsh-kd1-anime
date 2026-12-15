import math

import pytest

from dsh_kd1_anime.lesson import solve


POINT = {"type": "point", "x": 0, "y": 0}


def snapshot(expr, **parameters):
    scene = {"elements": [POINT], "readings": [{"name": "result", "expr": expr}]}
    return solve("自选内容", scene, parameters).observations[0]


def test_named_text_does_not_require_equations_or_expand_a_parameter_twice():
    label = "{first} → {second} × {n}"
    scene = {"elements": [{"type": "text", "label": label, "x": 6, "y": 3}]}
    lesson = solve("阅读顺序", scene, {"first": "序章", "second": "{first}", "n": 2})
    assert lesson.label(label) == "序章 → {first} × 2"
    assert lesson.observations == []
    assert lesson.assumptions == []
    assert lesson.time == 0 and lesson.duration == 3
    assert scene["elements"][0]["label"] == label


def test_substituted_labels_respect_the_text_limit():
    with pytest.raises(ValueError):
        solve("标签", {"elements": [{**POINT, "label": "{s}{s}"}]}, {"s": "甲" * 33})


@pytest.mark.parametrize("label", ["{missing}", "{a!r}", "{a:.2f}", "{a[0]}", "{a.real}", "{a", "a}"])
def test_label_substitution_is_not_a_format_language(label):
    with pytest.raises(ValueError):
        solve("标签", {"elements": [{**POINT, "label": label}]}, {"a": 2})


def test_parameter_probe_changes_geometry_and_all_readings_without_mutating_the_request():
    scene = {
        "duration": 2, "time": 0.5, "assumptions": ["时间单位为秒"],
        "elements": [{"type": "curve", "x": "u", "y": "a*u+t", "from": -2, "to": 0}],
        "readings": [{"name": "first", "expr": "a + t", "unit": "m"},
                     {"name": "second", "expr": "-a ** 2"}],
    }
    parameters = {"a": 3}
    lesson = solve("任意曲线", scene, parameters, {"axis": "a", "at": 4, "quantities": ["second"]})
    assert lesson.time == 0.5 and parameters["a"] == 3 and lesson.parameters["a"] == 4
    assert lesson.label("a={a}") == "a=4"
    assert lesson.value("a*u+t", 2, -1.5) == -4
    assert lesson.assumptions == ["时间单位为秒"]
    first, second = lesson.observations
    assert (first["name"], first["value"], first["unit"]) == ("first", 4.5, "m")
    assert first["status"] == "approximate" and first["method"] == "expression" and first["error"]
    assert (second["value"], second["unit"]) == (-16, "1")
    assert solve("任意曲线", scene, parameters).observations[0]["value"] == 3.5


def test_time_probe_is_inclusive_and_domain_holes_are_sample_local():
    scene = {
        "duration": 2, "time": 1, "elements": [{**POINT, "x": "1/t"}],
        "readings": [{"name": "a", "expr": "1/t"}, {"name": "b", "expr": "t if 0 <= t < 2 else 10"}],
    }
    lesson = solve("样本", scene, {}, {"axis": "t", "at": 2})
    assert lesson.time == 2 and scene["time"] == 1
    assert [item["value"] for item in lesson.observations] == [0.5, 10]
    assert lesson.value("1/t", 0) is None
    assert lesson.readings(0)[0]["status"] == "undefined"
    assert [item["value"] for item in lesson.readings(1)] == [1, 1]


@pytest.mark.parametrize("expr, expected", [
    (4.5, 4.5), ("2 ** 3 ** 2", 512), ("-2 ** 2 + +a*3", 2),
    ("max(-a, min(1, 3, abs(-a)))", 1), ("log(e) + log(8, 2) + exp(0)", 5),
    ("sin(pi / 2) + cos(0) + tan(pi / 4)", 3), ("sqrt(a) / a", math.sqrt(2) / 2),
    ("1/t if t != 0 else 5", 5), ("a < 0 < 1/t", 0), ("t == 0", 1),
])
def test_numeric_language(expr, expected):
    assert snapshot(expr, a=2)["value"] == pytest.approx(expected)


@pytest.mark.parametrize("expr,status", [
    ("1/0", "undefined"), ("sqrt(-1)", "undefined"), ("log(0)", "undefined"), ("(-1)**0.5", "undefined"),
    ("exp(900)", "overflow"), ("exp(t+900)", "overflow"), ("2**65", "budget_exceeded"),
    ("1**-65", "budget_exceeded"), ("(1000**40) * 0", "budget_exceeded"),
])
def test_domain_and_resource_limits_never_report_nonfinite_or_fabricated_values(expr, status):
    result = snapshot(expr)
    assert result["status"] == status and result["reason"] and "value" not in result
    assert {"undefined": "定义域", "overflow": "溢出", "budget_exceeded": "计算预算"}[status] in result["reason"]


@pytest.mark.parametrize("expr", [
    "missing", "s + 1", "u", "unknown() if t else 1", "True", "None", "2j", "1e309", "1000001",
    "__import__('math')", "t.real", "().__class__", "(lambda: 1)()", "eval(1)", "t[0]", "[1] * 1000000",
    "sin(x=1)", "max(1)", "abs(1, 2)", "log()", "sin(*a)", "a // 2", "a ^ 3", "1 +", "1 # comment",
    "-" * 17 + "1", "max(" + "1," * 64 + ")", " " * 160 + "1",
])
def test_expressions_are_validated_in_full_before_rendering(expr):
    with pytest.raises(ValueError):
        snapshot(expr, s="2", a=1)


@pytest.mark.parametrize("name", ["t", "u", "e", "pi", "min", "sqrt", "if", "constructor", "prototype", "2nd", "α"])
def test_parameter_names_cannot_shadow_the_grammar(name):
    with pytest.raises(ValueError):
        solve("参数", {"elements": [POINT]}, {name: 1})


@pytest.mark.parametrize("probe", [
    {"axis": "t", "at": -1}, {"axis": "t", "at": 4}, {"axis": "s", "at": 1},
    {"axis": "a", "at": math.inf}, {"axis": "b", "at": 1},
    {"axis": "a", "at": 2, "quantities": ["unknown"]},
])
def test_probe_rejects_invalid_axes_values_and_quantities(probe):
    with pytest.raises(ValueError):
        solve("探查", {"elements": [POINT]}, {"a": 1, "s": "2"}, probe)


@pytest.mark.parametrize("overrides", [
    {"xMin": 12}, {"yMax": 1e-7}, {"duration": 2, "time": 3},
    {"duration": 2, "keyTimes": [1, 2.1]},
    {"elements": [{**POINT, "start": 2, "end": 1}]}, {"elements": [{**POINT, "end": 4}]},
    {"elements": [{"type": "curve", "x": "u", "y": 1, "from": 1}]},
    {"elements": [{"type": "circle", "x": 1, "y": 2, "radius": "missing"}]},
    {"elements": [{"type": "curve", "x": "u", "y": 1}, {**POINT, "x": "u"}]},
    {"readings": [{"name": "a", "expr": 1}, {"name": "a", "expr": 2}]},
])
def test_cross_field_constraints(overrides):
    with pytest.raises(ValueError):
        solve("场景", {"elements": [POINT], **overrides}, {})
