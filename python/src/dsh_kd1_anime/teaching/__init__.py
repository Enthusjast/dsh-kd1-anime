"""Optional teaching helpers. Each worker loads exactly one lesson."""

from contextlib import contextmanager
from contextvars import ContextVar
import math
import re

from .layout import Caption, MeasurementLabel, TeachingLayout

__all__ = ["Caption", "MeasurementLabel", "TeachingLayout", "parameter"]

_pending = ContextVar("lesson_parameters", default=None)


def _number(value):
    return type(value) in (int, float) and math.isfinite(value)


@contextmanager
def _bindings(values):
    if values is not None and (not isinstance(values, dict) or not 1 <= len(values) <= 16 or any(
        not isinstance(k, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,63}", k) or not _number(v)
        for k, v in values.items()
    )):
        raise ValueError("参数须为有限数值")
    pending = None if values is None else values.copy()
    token = _pending.set(pending)
    try:
        yield
        if pending:
            raise ValueError("存在未绑定参数")
    finally:
        _pending.reset(token)


def parameter(name, *, default, minimum, maximum, step, label, unit):
    """Return the declared default or the checked instance's value at import time."""
    pending = _pending.get()
    value = default if pending is None else pending.pop(name)
    if not all(_number(x) for x in (default, minimum, maximum, step, value)) or step <= 0 or minimum >= maximum:
        raise ValueError("参数定义无效")
    for x in (default, value):
        ticks = (x - minimum) / step
        if not minimum <= x <= maximum or not math.isfinite(ticks) or abs(ticks - round(ticks)) > 1e-8:
            raise ValueError("参数超出范围或不符合步长")
    return value
