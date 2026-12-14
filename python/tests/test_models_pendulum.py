from math import cos, pi, radians, sin, sqrt, tau

import numpy as np
import pytest

from kd1_learning.models import solve


PENDULUM = {"mass": 1, "length": 1, "gravity": 9.81, "angleDeg": 5,
            "omega": 0, "duration": 6, "step": 0.002}


def simulate(at=None, **changes):
    probe = None if at is None else {"axis": "time", "at": at, "quantities": ["angle"]}
    result = solve("mechanics.pendulum", {**PENDULUM, **changes}, probe)
    return result.data, {o["name"]: o for o in result.observations}


def test_mass_cancels_from_motion_but_not_energy():
    light, one = simulate()
    heavy, two = simulate(mass=2)
    for key in ("time", "angle", "angularVelocity", "smallAngle"):
        np.testing.assert_array_equal(light[key], heavy[key])
    np.testing.assert_array_equal(light["energy"] * 2, heavy["energy"])
    assert one["period"]["value"] == two["period"]["value"]
    assert two["energy"]["value"] == 2 * one["energy"]["value"]


def test_length_scaling_and_same_direction_crossings():
    _, short = simulate()
    _, long = simulate(length=4)
    for obs in (short, long):
        first, second = obs["crossing1"]["value"], obs["crossing2"]["value"]
        assert obs["period"]["value"] == second - first
        assert second == pytest.approx(5 * first, abs=2e-8)
        assert obs["period"]["value"] > obs["smallAnglePeriod"]["value"]
    assert long["period"]["value"] == pytest.approx(2 * short["period"]["value"], abs=2e-8)
    assert short["smallAnglePeriod"]["value"] == pytest.approx(2.006, abs=0.0005)
    assert long["smallAnglePeriod"]["value"] == pytest.approx(4.012, abs=0.0005)


@pytest.mark.parametrize("degrees", [5, 60])
def test_ten_second_step_convergence_energy_and_period(degrees):
    coarse, _ = simulate(angleDeg=degrees, duration=10)
    fine, obs = simulate(angleDeg=degrees, duration=10, step=0.001)
    np.testing.assert_allclose(coarse["time"], fine["time"][::2], atol=1e-14, rtol=0)
    np.testing.assert_allclose(coarse["angle"], fine["angle"][::2], atol=1e-5, rtol=0)
    for data in (coarse, fine):
        energy = data["energy"]
        assert np.max(np.abs(energy / energy[0] - 1)) < 1e-5
    assert obs["relativeDrift"]["value"] == pytest.approx(np.max(np.abs(energy / energy[0] - 1)), abs=1e-15)
    # Independent quadrature of the full nonlinear period integral.
    phase = np.linspace(0, pi / 2, 1025)
    modulus = sin(radians(degrees) / 2)
    integral = np.trapezoid(1 / np.sqrt(1 - (modulus * np.sin(phase)) ** 2), phase)
    expected = 4 * integral / sqrt(9.81)
    assert obs["period"]["value"] == pytest.approx(expected, abs=1e-8)
    if degrees == 60:
        assert expected / obs["smallAnglePeriod"]["value"] > 1.07
        assert np.max(np.abs(fine["angle"] - fine["smallAngle"])) > 1


@pytest.mark.parametrize("omega", [-1, 1])
def test_nonstationary_start_at_equilibrium_counts_initial_crossing(omega):
    _, obs = simulate(angleDeg=0, omega=omega)
    assert obs["crossing1"]["value"] == 0
    assert obs["crossing2"]["value"] == obs["period"]["value"]
    assert obs["period"]["value"] > tau / sqrt(9.81)


def test_equilibrium_has_no_measured_period_or_relative_drift():
    data, obs = simulate(angleDeg=0)
    for name in ("angle", "angularVelocity", "energy", "smallAngle"):
        assert not data[name].any()
    for name in ("crossing1", "crossing2", "period", "relativeDrift"):
        assert obs[name]["status"] == "undefined"
        assert "value" not in obs[name]
    assert obs["smallAnglePeriod"]["value"] == pytest.approx(tau / sqrt(9.81))


def test_incomplete_window_does_not_turn_a_half_cycle_into_a_period():
    _, before = simulate(duration=0.1)
    _, half = simulate(duration=1.8)
    assert before["crossing1"]["status"] == "insufficient_samples"
    assert half["crossing1"]["value"] == pytest.approx(0.502, abs=0.001)
    for obs in (before, half):
        for name in ("crossing2", "period"):
            assert obs[name]["status"] == "insufficient_samples"
            assert "value" not in obs[name]


def test_probe_uses_physical_time_fractional_rk_step_and_si_units():
    args = {"length": 2, "mass": 3, "angleDeg": -60, "omega": 0.7}
    t = 0.3335
    data, obs = simulate(at=t, **args)
    partial, end = simulate(duration=t, **args)
    assert data["at"] == partial["time"][-1] == t
    assert data["time"][-1] == 6
    assert np.all(np.diff(partial["time"]) > 0)
    for name, unit in (("angle", "rad"), ("angularVelocity", "rad/s"), ("energy", "J"),
                       ("energyChange", "J"), ("smallAngle", "rad"), ("period", "s"), ("relativeDrift", "1")):
        assert obs[name]["unit"] == unit
        assert obs[name]["status"] == "approximate"
        assert obs[name]["error"]
        if name not in ("period", "relativeDrift"):
            assert obs[name]["value"] == pytest.approx(end[name]["value"], abs=1e-14, rel=1e-14)
    q, w, small = data["sample"](t)
    assert (q, w, small) == tuple(obs[name]["value"] for name in ("angle", "angularVelocity", "smallAngle"))
    frequency = sqrt(9.81 / 2)
    assert small == pytest.approx(-pi / 3 * cos(frequency * t) + 0.7 / frequency * sin(frequency * t))
    assert obs["energy"]["value"] == pytest.approx(3 * (2 * w**2 + 2 * 9.81 * (1 - cos(q))))
    assert obs["energyChange"]["value"] == obs["energy"]["value"] - data["energy"][0]
    with pytest.raises(ValueError):
        data["sample"](6.001)


def test_tiny_amplitude_energy_avoids_cosine_cancellation():
    _, obs = simulate(angleDeg=1e-10, at=0)
    assert obs["angle"]["value"] == radians(1e-10)
    assert obs["energy"]["value"] == pytest.approx(9.81 * radians(1e-10) ** 2 / 2, abs=0)
    assert obs["energyChange"]["value"] == 0
    assert obs["period"]["value"] == pytest.approx(tau / sqrt(9.81), abs=1e-8)


@pytest.mark.parametrize("changes", [
    {"mass": 0}, {"length": -1}, {"gravity": float("inf")}, {"angleDeg": 151},
    {"omega": float("nan")}, {"duration": 11}, {"step": 0.0015},
    {"angleDeg": 0, "gravity": 4, "omega": 4}, {"omega": -7},
    {"at": -0.01}, {"at": 6.001}, {"at": float("nan")},
])
def test_invalid_domain_is_not_a_trajectory(changes):
    with pytest.raises(ValueError):
        simulate(**changes)
