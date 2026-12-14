"""Explicit local rendering diagnostic, never run during plugin activation."""

import sys
from importlib.metadata import version

from .__main__ import process, validator


def main(output):
    scene = {
        "duration": 0.2,
        "elements": [
            {"type": "text", "x": 6, "y": 4, "label": "中文、负号与公式：−α² + β²"},
            {"type": "point", "x": "2 + 40*t", "y": 2, "color": "gold"},
        ],
        "readings": [{"name": "position", "expr": "2 + 40*t", "label": "位置"}],
    }
    request = dict(protocolVersion=2, requestId="diagnostic", operation="visualize",
                   topic="本地绘制检查", scene=scene, parameters={}, output=output)
    validator("request")(request)
    result = process(request)
    if result["status"] != "ok":
        sys.exit(result["message"])
    print("ManimGX", version("manimgx"), result["artifacts"][0])


if __name__ == "__main__":
    main(sys.argv[1])
