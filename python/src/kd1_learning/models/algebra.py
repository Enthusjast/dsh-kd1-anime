from fractions import Fraction

import numpy as np

from ._common import Solution, exact, unavailable


def secant(p: dict) -> Solution:
    # Preserve decimal inputs even when x0 + h rounds back to x0 on screen.
    x = Fraction(str(p["x0"]))
    h = Fraction(str(p["h"]))
    if p["function"] == "square":
        f = np.square
        left = right = 2 * x
        slope = 2 * x + h if h else None
        method = "factored_difference"
        rule = "平方函数在 h≠0 时差商为 2x₀+h，令 h 趋近 0 得到导数 2x₀。"
    else:
        f = abs
        left = -1 if x <= 0 else 1
        right = -1 if x < 0 else 1
        slope = (abs(x + h) - abs(x)) / h if h else None
        method = "piecewise_abs"
        rule = "绝对值函数在负半轴斜率为 −1，正半轴斜率为 1，原点左右导数不同。"

    observations = [
        exact("secantSlope", slope, method) if h else
        unavailable("secantSlope", "h=0 时两点重合，原差商的分母为零。"),
        exact("derivative", left, "analytic_limit") if left == right else
        unavailable("derivative", "原点左右导数不相等，导数不存在。"),
        exact("deltaX", h, "increment"),
        exact("deltaY", h * slope if h else 0, method),
        exact("leftDerivative", left, "left_limit"),
        exact("rightDerivative", right, "right_limit"),
    ]
    x0, x1 = float(x), float(x + h)
    return Solution(p, observations, ["原差商仅在 h≠0 时有定义，极限不等于直接代入。", rule], {
        "p": (x0, float(f(x0))), "q": (x1, float(f(x1))), "f": f,
    })


def map2d(p: dict) -> Solution:
    # Decimal rational arithmetic avoids rounding a near-eigenvector into a match.
    a, b, c, d, x, y = (Fraction(str(p[k])) for k in "abcdxy")
    u, v = a * x + b * y, c * x + d * y
    det = a * d - b * c
    disc = (a + d) ** 2 - 4 * det
    if not x and not y:
        eigen = unavailable("eigenvalue", "零向量没有方向，不是特征向量。")
    elif disc < 0:
        eigen = unavailable("eigenvalue", "判别式为负，矩阵没有实特征方向。", "out_of_domain")
    elif x * v != y * u:
        eigen = unavailable("eigenvalue", "变换结果不是原向量的倍数，所选向量不是特征向量。")
    else:
        eigen = exact("eigenvalue", u / x if x else v / y, "eigenvector_equation")
    observations = [
        exact("mappedX", u, "matrix_vector_product"),
        exact("mappedY", v, "matrix_vector_product"),
        eigen,
        exact("determinant", det, "determinant_2x2"),
        exact("discriminant", disc, "trace_squared_minus_4det"),
    ]
    assumptions = [
        "在实平面内，按行排列矩阵 [[a,b],[c,d]]，左乘列向量 (x,y)。",
        "只检验给定非零向量是否满足 Av=λv；λ<0 表示反向，λ=0 表示映到原点。",
    ]
    return Solution(p, observations, assumptions, {
        "matrix": np.array([[a, b], [c, d]], dtype=float),
        "vector": np.array([x, y], dtype=float),
        "mapped": np.array([u, v], dtype=float),
    })
