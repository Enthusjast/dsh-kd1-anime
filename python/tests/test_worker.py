from kd1_learning.__main__ import process


def test_window_change_compares_instantaneous_values_at_the_same_physical_time(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    base = dict(mass=1, length=1, gravity=9.81, angleDeg=5, omega=0, step=.002, duration=6)
    response = process(dict(model="mechanics.pendulum", base=base, output="png",
                            parameters={**base, "duration": .3335}))
    assert response["status"] == "ok"
    differences = {d["name"]: d["value"] for d in response["differences"]}
    for key in ("angle", "angularVelocity", "energy", "energyChange", "smallAngle"):
        assert differences[key] == 0
    assert "period" not in differences
    assert "0.3335 s" in response["assumptions"][-1]
    for name, status in [("baseObservations", "approximate"), ("observations", "insufficient_samples")]:
        assert next(o for o in response[name] if o["name"] == "period")["status"] == status
