"""Resolve a schema-validated scene for a snapshot, animation or probe."""

from dataclasses import dataclass, field
import keyword
import re

from .expressions import Expression, RESERVED, number


_IDENTIFIER = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,31}")
_PLACEHOLDER = re.compile(r"\{(" + _IDENTIFIER.pattern + r")\}|[{}]")


def _check_name(name: str) -> None:
    if (not _IDENTIFIER.fullmatch(name) or keyword.iskeyword(name)
            or name in ("constructor", "prototype")):
        raise ValueError("名称须为字母开头、长度不超过 32 的非保留 ASCII 标识符。")


_REASONS = {
    "undefined": "表达式在此处无定义，请检查分母或函数定义域。",
    "overflow": "浮点计算溢出，无法报告有限数值。",
    "budget_exceeded": "超出插件计算预算（幂指数绝对值最多 64，中间值绝对值最多 1e100），不能据此判定无定义。",
}


@dataclass(slots=True)
class Lesson:
    topic: str
    scene: dict
    parameters: dict
    time: float
    duration: float
    assumptions: list[str]
    observations: list[dict] = field(init=False)
    warnings: set[str] = field(default_factory=set, init=False)
    _expressions: dict[str, Expression] = field(default_factory=dict, init=False)

    def _prepare(self, expr: str | float, *, curve: bool = False) -> None:
        if not isinstance(expr, str):
            number(expr)
            return
        if expr not in self._expressions:
            self._expressions[expr] = Expression(expr, self.parameters)
        if self._expressions[expr].uses_u and not curve:
            raise ValueError("仅曲线坐标可使用变量 u。")

    def value(self, expr: str | float, t: float, u: float | None = None) -> float | None:
        if isinstance(expr, str):
            value = self._expressions[expr].evaluate(t, u)
            return None if isinstance(value, str) else value
        return float(expr)

    def label(self, text: str) -> str:
        def replace(match):
            name = match[1]
            if name not in self.parameters:
                raise ValueError("标签仅支持用 {参数名} 引用已定义的参数。")
            return str(self.parameters[name])

        return _PLACEHOLDER.sub(replace, text)

    def readings(self, t: float) -> list[dict]:
        results = []
        for reading in self.scene.get("readings", ()):
            name = reading["name"]
            expr = reading["expr"]
            value = self._expressions[expr].evaluate(t) if isinstance(expr, str) else float(expr)
            if isinstance(value, str):
                results.append(dict(name=name, status=value, reason=_REASONS[value]))
            else:
                results.append(dict(name=name, status="approximate", value=value,
                                    unit=reading.get("unit", "1"), method="expression",
                                    error="双精度浮点计算，未估计舍入误差。"))
        return results


def solve(topic: str, scene: dict, parameters: dict, probe: dict | None = None) -> Lesson:
    for name, value in parameters.items():
        _check_name(name)
        if name in RESERVED:
            raise ValueError(f"参数名 {name} 与表达式变量、常量或函数冲突。")
        if not isinstance(value, str):
            number(value)

    for axis, maximum in (("x", 12), ("y", 6)):
        low = number(scene.get(axis + "Min", 0))
        high = number(scene.get(axis + "Max", maximum))
        if high < low + 1e-6:
            raise ValueError(f"{axis} 轴上界必须比下界至少大 0.000001。")

    duration = number(scene.get("duration", 3), 0.1, 10)
    time = number(scene.get("time", 0), 0, duration)
    for key_time in scene.get("keyTimes", ()):
        number(key_time, 0, duration)
    if probe is not None:
        axis = probe["axis"]
        if axis == "t":
            time = number(probe["at"], 0, duration)
        elif axis in parameters and not isinstance(parameters[axis], str):
            number(probe["at"])
            parameters = {**parameters, axis: probe["at"]}
        else:
            raise ValueError("探查轴必须是 t 或已定义的数值参数。")

    lesson = Lesson(topic, scene, parameters, time, duration, scene.get("assumptions", []))
    for element in scene["elements"]:
        start = number(element.get("start", 0), 0, duration)
        number(element.get("end", duration), start, duration)
        curve = element["type"] == "curve"
        if curve and number(element.get("from", 0)) >= number(element.get("to", 1)):
            raise ValueError("曲线区间须满足 from < to。")
        for key in ("x", "y", "x2", "y2", "radius", "width", "height"):
            if key in element:
                lesson._prepare(element[key], curve=curve)
        if "label" in element and len(lesson.label(element["label"])) > 64:
            raise ValueError("元素标签替换参数后不能超过 64 个字符。")

    names = set()
    for reading in scene.get("readings", ()):
        name = reading["name"]
        _check_name(name)
        if name in names:
            raise ValueError(f"读数名称 {name} 重复。")
        names.add(name)
        lesson._prepare(reading["expr"])
        if "label" in reading and len(lesson.label(reading["label"])) > 24:
            raise ValueError("读数标签替换参数后不能超过 24 个字符。")
    if probe is not None and "quantities" in probe:
        requested = probe["quantities"]
        if len(set(requested)) != len(requested) or not names.issuperset(requested):
            raise ValueError("探查量必须是已定义且不重复的读数名称。")
    lesson.observations = lesson.readings(time)
    return lesson
