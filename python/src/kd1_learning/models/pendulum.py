from math import cos, pi, radians, sin, sqrt, tau

import numpy as np

from ._common import Solution, approximate, exact, unavailable


def _rk4(q: float, w: float, k: float, dt: float) -> tuple[float, float]:
    """One step of q' = w, w' = -k sin(q), with k = g/L."""
    half = dt / 2
    a1 = -k * sin(q)
    w2 = w + half * a1
    a2 = -k * sin(q + half * w)
    w3 = w + half * a2
    a3 = -k * sin(q + half * w2)
    w4 = w + dt * a3
    a4 = -k * sin(q + dt * w3)
    return (q + dt / 6 * (w + 2 * (w2 + w3) + w4),
            w + dt / 6 * (a1 + 2 * (a2 + a3) + a4))


def _trajectory(q: float, w: float, k: float, step: float, duration: float):
    n = int(duration / step)
    if n * step < duration:
        n += 1
    time = np.arange(n + 1, dtype=float) * step
    time[-1] = duration
    if q == 0 and w == 0:
        return time, np.zeros_like(time), np.zeros_like(time)
    angle, speed = np.empty_like(time), np.empty_like(time)
    angle[0], speed[0] = q, w
    for i in range(1, n + 1):
        dt = step if i < n else duration - float(time[i - 1])
        q, w = _rk4(q, w, k, dt)
        angle[i], speed[i] = q, w
    if angle.min() <= -pi or angle.max() >= pi:
        raise ValueError("数值轨迹越过最高点，无法可靠描述临界摆动。")
    return time, angle, speed


def _crossings(time: np.ndarray, angle: np.ndarray, w0: float) -> list[float]:
    # Follow the first crossing direction. At q(0)=0 with nonzero speed, t=0 counts.
    times = [] if angle[0] else [0.0]
    if angle[0] > 0 or (not angle[0] and w0 < 0):
        mask = (angle[:-1] > 0) & (angle[1:] <= 0)
    else:
        mask = (angle[:-1] < 0) & (angle[1:] >= 0)
    for i in np.flatnonzero(mask)[:2 - len(times)]:
        portion = angle[i] / (angle[i] - angle[i + 1])
        times.append(float(time[i] + portion * (time[i + 1] - time[i])))
    return times


def _reference_period(natural_period: float, q0: float, speed_ratio: float) -> float:
    # Independent accuracy check: T/T₀ = 1/AGM(1, cos(amplitude/2)).
    a, b = 1.0, cos(q0 / 2) * sqrt((1 - speed_ratio) * (1 + speed_ratio))
    while a - b > 1e-15:
        a, b = (a + b) / 2, sqrt(a * b)
    return natural_period / a


def _timing(times: list[float], rest: bool, reference: float, step: float) -> list[dict]:
    if rest:
        return [unavailable(name, "摆球静止于最低点，没有过零运动。")
                for name in ("crossing1", "crossing2", "period")]
    result = []
    for i, name in enumerate(("crossing1", "crossing2")):
        if i >= len(times):
            result.append(unavailable(name, "观测区间内未记录到该次同向过零。", "insufficient_samples"))
        elif times[i] == 0:
            result.append(exact(name, 0, "initial_crossing", "s"))
        else:
            result.append(approximate(name, times[i], "s", "rk4_zero_interpolation",
                                      f"由相邻积分点线性插值，时间间隔不超过 {step} s。"))
    if len(times) < 2:
        result.append(unavailable("period", "需要连续两次同方向过零，请延长观测时间。", "insufficient_samples"))
    else:
        period = times[1] - times[0]
        deviation = abs(period / reference - 1)
        if deviation > 1e-5:
            raise ValueError("测得周期与非线性理论周期的相对偏差超过 10⁻⁵，请减小步长或远离临界运动。")
        result.append(approximate("period", period, "s", "same_direction_crossings",
                                  f"两次同向过零的时间差，与非线性理论周期的相对偏差为 {deviation:.3g}。"))
    return result


def pendulum(p: dict, at: float | None) -> Solution:
    m, length, g = p["mass"], p["length"], p["gravity"]
    step, duration = p["step"], p["duration"]
    q0, w0 = radians(p["angleDeg"]), p["omega"]
    k = g / length
    frequency = sqrt(k)
    critical_speed = 2 * frequency * cos(q0 / 2)
    if abs(w0) >= critical_speed:
        raise ValueError("初始能量达到或超过最高点势能，不支持临界运动或整周旋转。")
    rest = p["angleDeg"] == 0 and w0 == 0
    time, angle, speed = _trajectory(q0, w0, k, step, duration)

    def linear(t):
        phase = frequency * t
        return q0 * np.cos(phase) + (w0 / frequency) * np.sin(phase)

    def mechanical_energy(q, w):
        # The half-angle form avoids cancellation in 1 - cos(q) at small amplitudes.
        return m * (0.5 * (length * w) ** 2 + 2 * g * length * np.sin(q / 2) ** 2)

    small_angle = np.zeros_like(time) if rest else linear(time)
    energy = np.zeros_like(time) if rest else mechanical_energy(angle, speed)
    initial = float(energy[0])
    if rest:
        drift_observation = unavailable("relativeDrift", "初始机械能为零，无法定义相对漂移。")
    else:
        if initial == 0:
            raise ValueError("初始能量过小，浮点精度不足以校验轨迹。")
        drift = max(energy.max() - initial, initial - energy.min()) / initial
        if drift > 1e-5:
            raise ValueError("最大机械能相对漂移超过 10⁻⁵，无法保证当前轨迹的精度。")
        drift_observation = approximate("relativeDrift", drift, "1", "max_relative_energy_drift",
                                        "全程积分点上 |E(t)−E(0)|/E(0) 的最大值，不是角度误差界。")

    def state(t: float, i: int) -> tuple[float, float, float]:
        if time[i] == t:
            return float(angle[i]), float(speed[i]), float(small_angle[i])
        q, w = _rk4(float(angle[i - 1]), float(speed[i - 1]), k, t - float(time[i - 1]))
        return q, w, float(linear(t))

    def sample(t: float) -> tuple[float, float, float]:
        if not 0 <= t <= duration:
            raise ValueError("物理时刻超出观测区间。")
        return state(t, int(time.searchsorted(t)))

    if at is None:
        at = duration
    index = int(time.searchsorted(at))
    q, w, small = state(at, index)
    current = float(energy[index] if time[index] == at else mechanical_energy(q, w))
    natural_period = tau / frequency
    linear_error = "用 θ 代替 sin θ，仅在摆幅足够小时近似非线性运动。"
    observations = []
    for name, value, unit in (
        ("angle", q, "rad"), ("angularVelocity", w, "rad/s"),
        ("energy", current, "J"), ("energyChange", current - initial, "J"),
    ):
        if rest or at == 0:
            observations.append(exact(name, value, "equilibrium" if rest else "initial_condition", unit))
        else:
            observations.append(approximate(name, value, unit, "rk4",
                                            f"四阶积分步长 {step} s，不足一步时按实际余量积分。"))
    observations.extend([
        approximate("smallAnglePeriod", natural_period, "s", "linearized_period", linear_error),
        approximate("smallAngle", small, "rad", "linearized_solution", linear_error),
        drift_observation,
    ])
    times = [] if rest else _crossings(time, angle, w0)
    reference = _reference_period(natural_period, q0, abs(w0) / critical_speed)
    observations.extend(_timing(times, rest, reference, step))
    assumptions = [
        "质点摆球，无摩擦、无空气阻力，约束无质量且长度不变，不考虑绳松弛。",
        "质量用 kg，摆长用 m，重力加速度用 m/s²；初始角由度转弧度，初始角速度用 rad/s。",
        "以最低点为零势能，求解 θ″=−(g/L)sin θ；质量不影响轨迹。",
        "周期取整个观测区间内前两次同方向过零的时差；小角固有周期是线性近似，不是实测值。",
    ]
    return Solution(p, observations, assumptions, {
        "time": time, "angle": angle, "angularVelocity": speed, "smallAngle": small_angle,
        "energy": energy, "at": at, "sample": sample,
    })
