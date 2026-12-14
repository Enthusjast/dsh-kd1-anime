"""One JSON request per isolated process. Native renderers never own protocol stdout."""

import hashlib
import json
import math
import os
from pathlib import Path
import sys

import fastjsonschema


PACKAGE = Path(__file__).resolve().parent
SCHEMA_DIR = PACKAGE / "protocol"
# Editable uv checkout; the non-editable wheel includes a private schema copy.
if not SCHEMA_DIR.is_dir():
    SCHEMA_DIR = PACKAGE.parents[2] / "protocol" / "v1"


def validator(name):
    return fastjsonschema.compile(
        json.loads((SCHEMA_DIR / f"{name}.json").read_text(encoding="utf-8")),
        use_default=False,
    )


def finite(value):
    number = float(value)
    if not math.isfinite(number):
        raise ValueError("要求有限数值")
    return number


def parse(raw):
    if len(raw) > 65536:
        raise ValueError("协议请求超过 64 KiB")
    request = json.loads(raw.decode("utf-8"), parse_float=finite, parse_constant=finite)
    validator("request")(request)
    return request


def check_media(path, meta):
    if path.is_symlink() or not path.is_file() or not 0 < path.stat().st_size <= 32 * 1024**2:
        raise ValueError("渲染产物大小或文件类型不合规")
    if path.suffix == ".png":
        from PIL import Image
        with Image.open(path, formats=["PNG"]) as image:
            if image.size != (1280, 720):
                raise ValueError("图片尺寸不符")
            image.load()
    else:
        import av
        with av.open(str(path), format="mp4") as container:
            video, = container.streams.video
            if (video.width, video.height) != (1280, 720) or video.average_rate != meta["fps"]:
                raise ValueError("视频尺寸或帧率不符")
            count = 0
            for frame in container.decode(video):
                if frame.time is None or abs(frame.time - count / meta["fps"]) > 0.001:
                    raise ValueError("视频时间轴不连续")
                count += 1
            if not count or abs(count - meta["duration"] * meta["fps"]) > 1.001:
                raise ValueError("视频长度不符")
    with path.open("rb") as stream:
        digest = hashlib.file_digest(stream, "sha256").hexdigest()
    return dict(meta, path=path.name, bytes=path.stat().st_size, sha256=digest)


def process(request):
    from .models import solve

    model = request["model"]
    probe = request.get("probe")
    try:
        sample = probe
        if model == "mechanics.pendulum" and "base" in request:
            # Only compare instantaneous quantities within both observation windows.
            at = min(request["parameters"]["duration"], request["base"]["duration"])
            sample = {"axis": "time", "at": at}
        current = solve(model, request["parameters"], sample)
        base = solve(model, request["base"], sample) if "base" in request else None
    except ValueError as error:
        return dict(status="error", code="invalid_arguments", message=str(error)[:512])
    except ArithmeticError:
        return dict(status="error", code="accuracy_failed", message="数值误差超限，尝试缩小步长或减小初速度。")

    from .export import render

    observations = {o["name"]: o for o in current.observations}
    result = dict(
        status="ok",
        observations=[observations[k] for k in probe["quantities"]] if probe else current.observations,
        assumptions=current.assumptions,
    )
    if model == "mechanics.pendulum":
        result["assumptions"].append(
            f"瞬时量取物理时间 t = {current.data['at']} s；周期和最大漂移使用各自完整观测区间。"
        )
    if base:
        result["baseObservations"] = base.observations
        result["differences"] = [
            dict(name=old["name"], unit=old["unit"], value=new["value"] - old["value"])
            for old in base.observations
            if "value" in old and "value" in (new := observations[old["name"]])
            and old["unit"] == new["unit"]
        ]
    output = request["output"]
    metadata = render(model, current, base, probe, output)
    result["artifacts"] = [check_media(Path(f"result.{output}"), metadata)]
    return result


def main():
    with os.fdopen(os.dup(1), "wb") as channel:
        os.dup2(2, 1)
        try:
            request = parse(sys.stdin.buffer.read(65537))
        except (ValueError, RecursionError, fastjsonschema.JsonSchemaException):
            print("invalid_request: 请求不符合 kd1 协议 v1", file=sys.stderr)
            return 2
        try:
            response = process(request)
        except ImportError as exc:
            response = dict(status="error", code="dependency_missing",
                            message=f"无法导入 {exc.name}，请运行 kd1-env setup。")
        except (OSError, RuntimeError, ValueError) as exc:
            print(str(exc)[:500], file=sys.stderr)
            response = dict(status="error", code="render_failed",
                            message="绘制或媒体校验失败。请运行 kd1-env doctor 检查环境。")
        response.update(protocolVersion=1, requestId=request["requestId"])
        validator("response")(response)
        channel.write(json.dumps(response, ensure_ascii=False, allow_nan=False).encode("utf-8"))
    return 0


if __name__ == "__main__":
    sys.exit(main())
