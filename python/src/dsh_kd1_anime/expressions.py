"""Build small numeric functions from a closed expression grammar, never Python code."""

import ast
from collections.abc import Callable
import math
import operator
import re


type Function = Callable[[float, float], float]

_UNARY = {ast.UAdd: operator.pos, ast.USub: operator.neg}
_BINARY = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv}
_COMPARE = {
    ast.Eq: operator.eq, ast.NotEq: operator.ne, ast.Lt: operator.lt,
    ast.LtE: operator.le, ast.Gt: operator.gt, ast.GtE: operator.ge,
}
_FUNCTIONS = {
    "sin": math.sin, "cos": math.cos, "tan": math.tan, "sqrt": math.sqrt,
    "abs": abs, "exp": math.exp, "log": math.log, "min": min, "max": max,
}
_CONSTANTS = {"pi": math.pi, "e": math.e}
RESERVED = {"t", "u", *_FUNCTIONS, *_CONSTANTS}


def number(value, low: float = -1e6, high: float = 1e6) -> float:
    if type(value) not in (int, float) or not low <= value <= high:
        raise ValueError(f"数值必须是 [{low}, {high}] 内的有限数。")
    return float(value)


class _BudgetExceeded(ArithmeticError):
    pass


def _bounded(value: float) -> float:
    if not -1e100 <= value <= 1e100:
        if not math.isfinite(value):
            raise OverflowError
        raise _BudgetExceeded
    return value


def _power(base: float, exponent: float) -> float:
    if abs(exponent) > 64:
        raise _BudgetExceeded
    # Floating-point power only: no arbitrary-sized integers or complex numbers.
    return _bounded(math.pow(base, exponent))


class Expression:
    def __init__(self, source: str, parameters: dict):
        if not re.fullmatch(r"[A-Za-z0-9_.,+*/()<>!= -]{1,160}", source):
            raise ValueError("表达式须使用不超过 160 个字符的算术语法。")
        try:
            root = ast.parse(source.strip(), mode="eval").body
        except SyntaxError:
            raise ValueError("表达式语法错误。") from None

        self.uses_u = False
        uses_time = False
        remaining = 64

        def build(node: ast.expr, depth: int = 1) -> Function:
            nonlocal remaining, uses_time
            remaining -= 1
            if depth > 16 or remaining < 0:
                raise ValueError("表达式过于复杂，请减少运算或嵌套。")
            if isinstance(node, ast.Constant):
                value = number(node.value)
                return lambda t, u: value
            if isinstance(node, ast.Name):
                if node.id == "t":
                    uses_time = True
                    return lambda t, u: t
                if node.id == "u":
                    self.uses_u = True
                    return lambda t, u: u
                value = _CONSTANTS.get(node.id, parameters.get(node.id))
                if value is None or isinstance(value, str):
                    raise ValueError(f"{node.id} 不是已定义的数值变量。")
                value = float(value)
                return lambda t, u: value
            if isinstance(node, ast.UnaryOp) and type(node.op) in _UNARY:
                unary = _UNARY[type(node.op)]
                operand = build(node.operand, depth + 1)
                return lambda t, u: unary(operand(t, u))
            if isinstance(node, ast.BinOp):
                left = build(node.left, depth + 1)
                right = build(node.right, depth + 1)
                if isinstance(node.op, ast.Pow):
                    return lambda t, u: _power(left(t, u), right(t, u))
                if type(node.op) in _BINARY:
                    binary = _BINARY[type(node.op)]
                    return lambda t, u: _bounded(binary(left(t, u), right(t, u)))
            if isinstance(node, ast.IfExp):
                test = build(node.test, depth + 1)
                yes = build(node.body, depth + 1)
                no = build(node.orelse, depth + 1)
                return lambda t, u: yes(t, u) if test(t, u) else no(t, u)
            if isinstance(node, ast.Compare) and all(type(op) in _COMPARE for op in node.ops):
                left = build(node.left, depth + 1)
                steps = [(_COMPARE[type(op)], build(arg, depth + 1))
                         for op, arg in zip(node.ops, node.comparators)]

                def compare(t, u):
                    previous = left(t, u)
                    for op, operand in steps:
                        current = operand(t, u)
                        if not op(previous, current):
                            return 0.0
                        previous = current
                    return 1.0

                return compare
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and not node.keywords:
                name = node.func.id
                fn = _FUNCTIONS.get(name)
                if fn is None:
                    raise ValueError(f"表达式不支持函数 {name}。")
                args = [build(arg, depth + 1) for arg in node.args]
                if name in ("min", "max") and len(args) > 2:
                    return lambda t, u: fn(arg(t, u) for arg in args)
                if name in ("min", "max", "log") and len(args) == 2:
                    return lambda t, u: _bounded(fn(args[0](t, u), args[1](t, u)))
                if name not in ("min", "max") and len(args) == 1:
                    return lambda t, u: _bounded(fn(args[0](t, u)))
                raise ValueError(f"函数 {name} 参数个数不正确。")
            raise ValueError("表达式含不支持的运算或语法。")

        self._function = build(root)
        if not uses_time and not self.uses_u:
            constant = self.evaluate(0.0)
            self._function = lambda t, u: constant

    def evaluate(self, t: float, u: float | None = None) -> float | str:
        if self.uses_u and u is None:
            return "undefined"
        try:
            return self._function(float(t), 0.0 if u is None else float(u))
        except _BudgetExceeded:
            return "budget_exceeded"
        except OverflowError:
            return "overflow"
        except (ZeroDivisionError, ValueError):
            return "undefined"
