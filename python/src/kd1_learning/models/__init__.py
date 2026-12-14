from ._common import Solution
from .algebra import map2d, secant
from .pendulum import pendulum

__all__ = ["Solution", "solve"]

_BOUNDS = {
    "calculus.secant": {"x0": (-10, 10), "h": (-10, 10)},
    "mechanics.pendulum": {
        "mass": (0.001, 1000), "length": (0.1, 100), "gravity": (0.1, 30),
        "angleDeg": (-150, 150), "omega": (-10, 10), "duration": (0.1, 10),
        "step": (0.001, 0.002),
    },
    "linear.map2d": {k: (-5, 5) for k in "abcdxy"},
}


def _check(name: str, value, low: float, high: float) -> None:
    if type(value) not in (float, int) or not low <= value <= high:
        raise ValueError(f"{name} 必须是 [{low}, {high}] 内的有限数。")


def solve(model: str, parameters: dict, probe: dict | None = None) -> Solution:
    if model not in _BOUNDS:
        raise ValueError("不支持该实验模型。")
    bounds = _BOUNDS[model]
    if model == "calculus.secant" and parameters.get("function") not in ("square", "abs"):
        raise ValueError("function 仅支持 square 或 abs。")
    for name, limits in bounds.items():
        _check(name, parameters.get(name), *limits)
    if len(parameters) != len(bounds) + (model == "calculus.secant"):
        raise ValueError("包含该模型不支持的参数。")

    at = None
    if probe is not None:
        axis, at = probe.get("axis"), probe.get("at")
        if model == "mechanics.pendulum":
            if axis != "time":
                raise ValueError("单摆只能按物理时间 time 探查。")
            _check("time", at, 0, parameters["duration"])
        else:
            axes = ("h",) if model == "calculus.secant" else ("x", "y")
            if axis not in axes:
                raise ValueError(f"该模型只支持沿 {'、'.join(axes)} 探查。")
            _check(axis, at, *bounds[axis])
            parameters = {**parameters, axis: at}

    if model == "calculus.secant":
        return secant(parameters)
    if model == "linear.map2d":
        return map2d(parameters)
    if parameters["step"] not in (0.001, 0.002):
        raise ValueError("积分步长 step 必须是 0.001 或 0.002 秒。")
    return pendulum(parameters, at)
