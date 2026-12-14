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


@pytest.mark.parametrize("expr", ["unknown+1", "open(0)", "().__class__", "u+t", "2**(3**(4**5)) + globals()"])
def test_rejects_unavailable_expressions_before_rendering(tmp_path, monkeypatch, expr):
    monkeypatch.chdir(tmp_path)
    scene = {"elements": [{"type": "point", "x": expr, "y": 0}]}
    result = process(request("自己设计的函数", scene))
    assert result["code"] == "invalid_arguments"
    assert not list(tmp_path.iterdir())
