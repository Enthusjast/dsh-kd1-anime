import json

import pytest

from dsh_kd1_anime.__main__ import parse, process, validator


def request(topic, scene, **fields):
    data = {"protocolVersion": 2, "requestId": "test-worker", "operation": "visualize",
            "output": "png", "topic": topic, "parameters": {}, "scene": scene, **fields}
    return parse(json.dumps(data, ensure_ascii=False).encode())


def test_text_only_lesson_needs_no_numeric_parameters(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    scene = {"elements": [
        {"type": "text", "x": 3, "y": 3, "label": "起因"},
        {"type": "arrow", "x": 4, "y": 3, "x2": 8, "y2": 3},
        {"type": "text", "x": 9, "y": 3, "label": "结果"},
    ]}
    result = process(request("阅读理解：寻找因果关系", scene))
    validator("response")(dict(result, protocolVersion=2, requestId="test-worker"))
    assert result["observations"] == []
    assert result["artifacts"][0]["layout"] == "passed"


def test_compare_only_differences_defined_in_both_conditions(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    scene = {"time": 1.25, "elements": [{"type": "point", "x": "t * speed", "y": 2}],
             "readings": [{"name": "distance", "expr": "speed*t", "unit": "km"},
                          {"name": "pace", "expr": "60/speed", "unit": "min/km"}]}
    result = process(request("配速与距离", scene, operation="compare", base={"speed": 0}, parameters={"speed": 4}))
    assert result["observations"][1]["value"] == 15
    assert result["baseObservations"][1]["status"] == "undefined"
    assert result["differences"] == [{"name": "distance", "unit": "km", "value": 5}]


def test_at_time_overrides_both_panels_without_mutating_input(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    scene = {"time": 0, "elements": [{"type": "point", "x": "t/delay", "y": 3}],
             "readings": [{"name": "progress", "expr": "100*t/delay", "unit": "%"}]}
    data = request("网络延迟", scene, operation="compare", base={"delay": 2}, parameters={"delay": 4}, atTime=1)
    result = process(data)
    assert data["scene"]["time"] == 0
    assert result["baseObservations"][0]["value"] == 50
    assert result["observations"][0]["value"] == 25
    assert result["artifacts"][0]["checkedAt"] == [1]
    assert process({**data, "atTime": 4})["code"] == "invalid_arguments"


def test_data_probe_skips_graphics_and_reports_only_actual_parameters(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    scene = {"elements": [dict(type="text", x=3, y=3, label="起点"), dict(type="text", x=3.1, y=3, label="终点")],
             "readings": [dict(name="interval", expr="1/rate"), dict(name="power", expr="2**65"),
                          dict(name="large", expr="exp(999)")]}
    data = request("只读数值", scene, operation="probe", output="data", parameters={"rate": 24},
                   probe=dict(axis="rate", at=0, quantities=["large", "interval", "power"]))
    result = process(data)
    validator("response")(dict(result, protocolVersion=2, requestId="test-worker"))
    assert result["effectiveParameters"] == {"rate": 0} and data["parameters"] == {"rate": 24}
    assert [o["status"] for o in result["observations"]] == ["overflow", "undefined", "budget_exceeded"]
    assert result["artifacts"] == [] and not list(tmp_path.iterdir())


def test_mid_scene_overlap_is_a_scene_problem_not_an_environment_failure(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    scene = {"duration": 1, "elements": [
        dict(type="text", x=4, y=3, label="Original"),
        dict(type="text", x=4.1, y=3, label="Overlap", start=.2, end=.2),
    ]}
    result = process(request("排版", scene, output="mp4"))
    validator("response")(dict(result, protocolVersion=2, requestId="test-worker"))
    assert result["code"] == "layout_overlap"
    assert "0.2" in result["message"] and "错开" in result["message"] and "doctor" not in result["message"]


@pytest.mark.parametrize("expr", ["unknown+1", "open(0)", "().__class__", "u+t", "2**(3**(4**5)) + globals()"])
def test_rejects_unavailable_expressions_before_rendering(tmp_path, monkeypatch, expr):
    monkeypatch.chdir(tmp_path)
    scene = {"elements": [{"type": "point", "x": expr, "y": 0}]}
    result = process(request("自己设计的函数", scene))
    assert result["code"] == "invalid_arguments"
    assert not list(tmp_path.iterdir())
