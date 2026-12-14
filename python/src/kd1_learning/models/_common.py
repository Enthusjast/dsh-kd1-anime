from dataclasses import dataclass


@dataclass(slots=True)
class Solution:
    parameters: dict
    observations: list[dict]
    assumptions: list[str]
    data: dict  # View-only arrays and evaluators; never part of the wire format.


def unavailable(name: str, reason: str, status: str = "undefined") -> dict:
    return {"name": name, "status": status, "reason": reason}


def exact(name: str, value, method: str, unit: str = "1") -> dict:
    number = float(value)
    if number == 0 and value != 0:
        return unavailable(name, "结果过小，无法用浮点数表示。", "out_of_domain")
    return {"name": name, "status": "exact", "value": number, "unit": unit, "method": method}


def approximate(name: str, value: float, unit: str, method: str, error: str) -> dict:
    return {
        "name": name, "status": "approximate", "value": float(value),
        "unit": unit, "method": method, "error": error,
    }
