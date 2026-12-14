"""Explicit local rendering diagnostic, never run during plugin activation."""

import json
import sys
from importlib.metadata import version

from .__main__ import SCHEMA_DIR, process, validator


def main(output):
    schema = validator("request")
    model = "calculus.secant" if output == "png" else "mechanics.pendulum"
    fields = json.loads((SCHEMA_DIR / "request.json").read_text())["definitions"][model]["properties"]
    parameters = {key: field["default"] for key, field in fields.items()}
    if output == "mp4":
        parameters["duration"] = 0.2
    request = dict(protocolVersion=1, requestId="diagnostic", operation="visualize",
                   model=model, modelVersion=1, parameters=parameters, output=output)
    schema(request)
    result = process(request)
    if result["status"] != "ok":
        sys.exit(result["message"])
    print("ManimGX", version("manimgx"), result["artifacts"][0])


if __name__ == "__main__":
    main(sys.argv[1])
