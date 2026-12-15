"""One sandbox request. Media validation runs separately, with no scene mounted."""

import json
import math
import re
import sys
from bisect import bisect_right
from contextlib import nullcontext
from fractions import Fraction
from pathlib import Path
from shutil import copyfile
from tempfile import TemporaryDirectory
from types import FunctionType

from PIL import Image

SOURCE = Path("scene.py")
OUT = Path("out")
SIZES = {"draft": (1280, 720), "final": (1920, 1080)}
# GX Sheets: 960×540 tiles, 28 px captions, 8 px gutters, at most 2×3.
SHEET_SIZES = ((960, 568), (1928, 568), (1928, 1144), (1928, 1144), (1928, 1720), (1928, 1720))
FPS = 30
MAX_FRAMES = 20 * FPS
MAX_SAMPLES = 36
MAX_QUANTITIES = 16
QUANTITY = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]{0,63}")


class Rejected(Exception):
    def __init__(self, code: str):
        self.code = code


def _report(**fields):
    return {"layout": "unchecked", "checkedAt": [], "timeline": [], "diagnostics": [], **fields}


def _index(at):
    if at == "end":
        return None
    if not 0 <= at <= 20:
        raise Rejected("time_out_of_range")
    # Compare observed timestamps directly, including the float for k/30.
    return bisect_right(range(MAX_FRAMES + 1), at, key=lambda k: k / FPS) - 1


def _location():
    # GX's _written would stop at this worker's sampling adapter, not the scene.
    source = str(SOURCE.absolute())
    frame = sys._getframe(1)
    while frame and frame.f_code is not _take.__code__:
        if frame.f_code.co_filename == source:
            return frame.f_code.co_filename, frame.f_lineno
        frame = frame.f_back
    return None


def _take(kind, request):
    import manimgx as gx
    from manimgx.cli import diagnostics, storyboard
    from manimgx.rendering.film import Cut

    from .diagnostics import classify
    from .temporal import Coverage

    action = request["action"]
    strategy = request.get("strategy", "fast")
    if strategy not in ("fast", "standard", "thorough") or (action == "frame" and "strategy" in request):
        raise Rejected("unsupported_api")
    coverage = Coverage(strategy, FPS, MAX_FRAMES) if action != "frame" else None
    times = request.get("times", [])
    if len(times) > MAX_SAMPLES:
        raise Rejected("sample_limit")
    pending = sorted({_index(t) for t in times if t != "end"}, reverse=True)
    target = _index(request.get("at", "end"))
    size = SIZES[request.get("preset", "draft")]
    gx.config.pixel_width, gx.config.pixel_height = size
    gx.config.frame_rate = FPS
    sheets = storyboard.Sheets(OUT / "sheet.png") if action == "inspect" else None
    layout = diagnostics.Layout()
    sampled = []
    partial = False
    actual = None

    def sample(when, where, seen=None):
        if len(sampled) >= MAX_SAMPLES:
            raise Rejected("sample_limit")
        sampled.append(float(when))
        if seen is None and not made.three_d:
            seen = diagnostics.view(made)
        marks = [] if seen is None else layout.see((when, where), seen)
        if seen is not None and strategy == "fast":
            # A play can end between video frames. Keep that exact sheet time
            # without claiming to have observed a nearby encoded frame.
            tick = round(when * FPS)
            if tick / FPS == float(when) and tick not in coverage.checked:
                coverage.observe(made, (tick,), seen, [p for _, p in marks], where)
        if sheets:
            pixels = made.film.picture(made.camera, made.display_list())
            tile = storyboard.tile(pixels, *size)
            if marks:
                storyboard._mark(tile, seen, marks)
            caption = f"t={float(when):g}s"
            if where:
                caption += f" scene.py:{where[1]}"
            sheets.add(caption, tile)
        return marks

    class Sampling(gx.Scene):
        # As in GX inspect, read the mutable world at the sampled instants. The
        # frame sink may run later, after the world has already changed.
        def _pure_tweens(self, anim, alpha):
            if motion or (pending and pending[-1] < self.frame + len(alpha)):
                return None
            return super()._pure_tweens(anim, alpha)

        def _run(self, end, act=None, stop=None, frozen=False, boundaries=None):
            if motion:
                coverage.plan(self.frame, end, boundaries)
            super()._run(end, act, stop, frozen, boundaries)

        def _emit(self, repeat=1):
            nonlocal target
            if self.frame + repeat > MAX_FRAMES:
                raise Rejected("duration_limit")
            closing = self.num_plays == len(self.film.plays)
            if closing and action == "frame" and target is None:
                target = self.frame
            if repeat > 0 and (motion or (pending and pending[-1] < self.frame + repeat)):
                requested = []
                while pending and pending[-1] < self.frame + repeat:
                    requested.append(pending.pop())
                ticks = coverage.select(self.frame, repeat, requested, closing) if motion else ()
                if ticks or requested:
                    seen = None if self.three_d else diagnostics.view(self)
                    where = _location()
                    for tick in requested:
                        marks = sample(Fraction(tick, FPS), where, seen)
                    if ticks:
                        problems = [p for _, p in marks] if requested else diagnostics.at(seen)
                        coverage.observe(self, ticks, seen, problems, where)
            super()._emit(repeat)

    def ended(play, animations):
        nonlocal partial
        if play.end > 20:
            raise Rejected("duration_limit")
        if len(made.film.plays) > 256:
            raise Rejected("sample_limit")
        if action == "frame":
            return
        coverage.edges.add(made.frame)
        if not times:
            sample(play.end, play.where)
        elif not pending and "end" not in times:
            partial = True
            raise Cut

    def capture(frame):
        nonlocal actual
        if target is not None and frame.index <= target < frame.index + frame.repeat:
            # A held frame arrives only once. Its draw callback expires at the next frame.
            image = Image.frombuffer("RGBA", size, frame.pixels(), "raw", "RGBA", 0, 1)
            image.save(OUT / "frame.png")
            actual = target / FPS

    observed = type(kind.__name__, (kind, Sampling), {"__module__": kind.__module__})
    made = observed()
    motion = coverage is not None and strategy != "fast" and not made.three_d
    try:
        # AppContainer rewrites TEMP; the launcher already owns a per-call scratch directory.
        scratch_dir = nullcontext()
        if action == "render":
            scratch_dir = nullcontext("tmp") if sys.platform == "win32" else TemporaryDirectory(dir="/tmp")
        with scratch_dir as scratch:
            video = Path(scratch) / "video.mp4" if scratch else None
            film = made.render(video, plays=ended, frames=capture if action == "frame" else None)
            if video:
                copyfile(video, OUT / "video.mp4")
        if pending or (action == "frame" and actual is None):
            raise Rejected("time_out_of_range")
        if action != "frame" and ("end" in times or not times and not film.plays):
            last = Fraction(film.frame_count - 1, FPS)
            if not sampled or sampled[-1] != float(last):
                sample(last, film.plays[-1].where if film.plays else None)
    finally:
        if sheets:
            sheets.close()

    result = _report(timeline=[float(play.end) for play in film.plays], fps=FPS, partial=partial)
    if not partial:
        result["duration"] = film.frame_count / FPS
    if action != "inspect":
        result.update(width=size[0], height=size[1])
    if action == "frame":
        return dict(result, actualTime=actual)
    result["sampledAt"] = sampled
    result["temporalCoverage"] = coverage.report(film.frame_count, partial, made.three_d)
    if made.three_d:
        return dict(result, layout="skipped_3d")
    issues = result["diagnostics"]
    for key in layout.numbers:
        problem = layout.found[key]
        for when, where in problem.moments:
            diagnostic = {"code": classify(problem), "time": float(when)}
            if where and where[0] == str(SOURCE.absolute()):
                diagnostic["sourceLine"] = where[1]
            if diagnostic not in issues:
                issues.append(diagnostic)
            if len(issues) == 64:
                break
        if len(issues) == 64:
            break
    for hit in result["temporalCoverage"]["intervals"]:
        if len(issues) == 64:
            break
        when = hit["representative"]
        if any(item["code"] == hit["code"] and item["time"] == when for item in issues):
            continue
        diagnostic = {"code": hit["code"], "time": when}
        where = coverage.locations.get(when)
        if where and where[0] == str(SOURCE.absolute()):
            diagnostic["sourceLine"] = where[1]
        issues.append(diagnostic)
    return dict(result, layout="issues" if issues else "passed", checkedAt=sampled)


def _finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def _text(value, limit=256):
    return isinstance(value, str) and len(value) <= limit and bool(value.strip())


def _measurement(result, quantities):
    if (not isinstance(result, dict) or result.keys() != {"physicalTime", "method", "conditions", "values"}
            or not _finite(result["physicalTime"]) or not _text(result["method"]) or not _text(result["conditions"])):
        raise Rejected("measurement_failed")
    values = result["values"]
    if not isinstance(values, dict) or not 1 <= len(values) <= MAX_QUANTITIES:
        raise Rejected("measurement_failed")
    # Validate the entire result before selecting names, including unrequested readings.
    for name, reading in values.items():
        if (not isinstance(name, str) or not QUANTITY.fullmatch(name)
                or not isinstance(reading, dict) or not _text(reading.get("unit"), 32)):
            raise Rejected("measurement_failed")
        if "value" in reading:
            if (reading.keys() - {"unit", "value", "error"} or not _finite(reading["value"])
                    or ("error" in reading and not _text(reading["error"]))):
                raise Rejected("measurement_failed")
        elif reading.keys() != {"unit", "reason"} or not _text(reading["reason"]):
            raise Rejected("measurement_failed")
    if quantities is None:
        return result
    if any(name not in values for name in quantities):
        raise Rejected("unknown_quantity")
    return {**result, "values": {name: values[name] for name in quantities}}


def _measure(request):
    if (request.keys() - {"action", "sceneClass", "assets", "at", "duration", "quantities", "parameters"}
            or not re.fullmatch(r"[a-zA-Z_][a-zA-Z_0-9]{0,79}", request.get("sceneClass", ""))):
        raise Rejected("measurement_failed")
    at, duration = request.get("at"), request.get("duration")
    if not _finite(at) or not _finite(duration) or not 0 < duration <= 20 or not 0 <= at <= duration:
        raise Rejected("time_out_of_range")
    names = request.get("quantities")
    if "quantities" in request and (not isinstance(names, list) or not 1 <= len(names) <= MAX_QUANTITIES
            or not all(isinstance(name, str) and QUANTITY.fullmatch(name) for name in names)
            or len(set(names)) != len(names)):
        raise Rejected("measurement_failed")

    from manimgx.cli.scenes import pick

    module = _load(request)
    pick(SOURCE, module, request["sceneClass"])
    measure = vars(module).get("measure")
    if not isinstance(measure, FunctionType) or measure.__module__ != module.__name__:
        raise Rejected("missing_measure")
    return _report(duration=duration, measurement=_measurement(measure(at), names))


def _load(request):
    from manimgx.cli.scenes import load

    if "parameters" not in request:
        return load(SOURCE)
    from .teaching import _bindings

    with _bindings(request["parameters"]):
        return load(SOURCE)


def _scene(request):
    from manimgx.cli.scenes import Mistake, pick

    try:
        kind = pick(SOURCE, _load(request), request["sceneClass"])
    except Mistake:
        raise Rejected("missing_scene") from None
    return _take(kind, request)


def _clean_png(source: Path, target: Path, expected: tuple[int, int] | None = None):
    with source.open("rb") as stream:
        # Pillow's verify stops at the IEND header, before its CRC.
        stream.seek(-12, 2)
        if stream.read(12) != b"\0\0\0\0IEND\xaeB`\x82":
            raise Rejected("invalid_media")
        with Image.open(stream, formats=["PNG"]) as image:
            valid_size = (image.size == expected if expected is not None else
                          image.size in SHEET_SIZES or image.size in SIZES.values())
            if not valid_size or image.mode not in ("RGB", "RGBA") or image.is_animated:
                raise Rejected("invalid_media")
            image.verify()
        with Image.open(stream, formats=["PNG"]) as image:
            image.load()
            image.info.clear()
            image.save(target)
            return image.size


def _png():
    width, height = _clean_png(Path("input.png"), OUT / "frame.png")
    return _report(width=width, height=height)


def _sheets(request):
    count = request.get("sampleCount")
    if request.keys() != {"action", "sampleCount"} or type(count) is not int or not 1 <= count <= MAX_SAMPLES:
        raise Rejected("invalid_media")
    pages = (count + 5) // 6
    names = [Path("sheet.png"), *(Path(f"sheet-{page}.png") for page in range(2, pages + 1))]
    if set(Path().glob("sheet*.png")) != set(names):
        raise Rejected("invalid_media")
    for page, name in enumerate(names):
        cells = min(count - page * 6, 6)
        _clean_png(name, OUT / name, SHEET_SIZES[cells - 1])
    return _report()


def _video(request):
    import av

    verify = request["action"] == "verify"
    with av.open("input.mp4", format="mov", options={"enable_drefs": "0"}) as movie:
        audio = movie.streams.audio
        if len(movie.streams.video) != 1 or len(audio) > 1 or len(movie.streams) != 1 + len(audio):
            raise Rejected("invalid_media")
        stream = movie.streams.video[0]
        codec = stream.codec_context
        size = codec.width, codec.height
        # GX encodes a hold as a single H.264 frame lasting several 30 Hz
        # ticks. average_rate is therefore not the nominal scene frame rate.
        if (size not in SIZES.values() or ("preset" in request and size != SIZES[request["preset"]])
                or codec.name != "h264" or stream.duration is None
                or (stream.time_base != Fraction(1, FPS) and stream.average_rate != FPS)):
            raise Rejected("invalid_media")
        ticks = stream.duration * stream.time_base * FPS
        if (ticks.denominator != 1 or not 0 < stream.frames <= ticks <= MAX_FRAMES
                or movie.duration is None or abs(movie.duration / av.time_base - ticks / FPS) > 0.001):
            raise Rejected("invalid_media")
        ticks = int(ticks)
        if audio:
            sound = audio[0].codec_context
            if sound.name != "aac" or sound.rate != 48000 or sound.channels not in (1, 2):
                raise Rejected("invalid_media")
            sound.options = {"err_detect": "explode"}
        target = ticks // 2 if verify else _index(request["at"])
        if target is None:
            target = ticks - 1
        if target >= ticks:
            raise Rejected("time_out_of_range")
        reviews = {}
        if "reviewFrames" in request:
            times = request["reviewFrames"]
            if not verify or not isinstance(times, list) or not 1 <= len(times) <= 4:
                raise Rejected("invalid_media")
            for at in times:
                if at != "end" and (not _finite(at) or not 0 <= at < ticks / FPS):
                    raise Rejected("time_out_of_range")
                reviews[ticks - 1 if at == "end" else _index(at)] = None
        # Preserve first-request order for file slots. Convert a held picture only
        # once, and publish nothing until the last video and audio samples pass.
        pending = sorted({target, *reviews}, reverse=True)
        pictures = {}
        codec.options = {"err_detect": "explode"}
        codec.thread_count = 2
        position = count = samples = 0
        for frame in movie.decode():
            if frame.is_corrupt or frame.pts is None:
                raise Rejected("invalid_media")
            if isinstance(frame, av.AudioFrame):
                if frame.pts * frame.time_base * 48000 != samples:
                    raise Rejected("invalid_media")
                samples += frame.samples
                if samples > ticks * 48000 // FPS:
                    raise Rejected("invalid_media")
                continue
            length = frame.duration * frame.time_base * FPS
            if ((frame.width, frame.height) != size or frame.pts * frame.time_base * FPS != position
                    or length.denominator != 1 or not 0 < length <= ticks - position):
                raise Rejected("invalid_media")
            if pending and pending[-1] < position + length:
                try:
                    picture = frame.to_image()
                except (OSError, ValueError):
                    if position <= target < position + length:
                        raise
                    picture = None
                while pending and pending[-1] < position + length:
                    pictures[pending.pop()] = picture
            count += 1
            position += int(length)
        if count != stream.frames or position != ticks or (audio and samples != ticks * 48000 // FPS):
            raise Rejected("invalid_media")
        pictures[target].save(OUT / ("poster.png" if verify else "frame.png"))
        report = _report(width=size[0], height=size[1], duration=ticks / FPS, fps=FPS, actualTime=target / FPS)
        if verify:
            report["audio"] = bool(audio)
        if reviews:
            for slot, tick in enumerate(reviews, 1):
                if pictures[tick] is None:
                    continue
                try:
                    pictures[tick].save(OUT / f"review-{slot}.png")
                except OSError:
                    continue  # The verified movie and mandatory poster are still usable.
                reviews[tick] = tick / FPS
            report["reviewTimes"] = list(reviews.values())
        return report


def _error(error, media):
    if isinstance(error, Rejected):
        code = error.code
    elif isinstance(error, ImportError):
        bad_api = error.name in {"manim", "manimlib"} or (
            error.name == "manimgx" and not isinstance(error, ModuleNotFoundError)
        )
        code = "unsupported_api" if bad_api else "dependency_missing"
    elif media:
        code = "invalid_media"
    elif isinstance(error, SyntaxError):
        code = "syntax_error"
    elif isinstance(error, (AttributeError, NameError, NotImplementedError, TypeError)):
        code = "unsupported_api"
    else:
        code = "runtime_error"
    issue = {"code": code}
    if not media:
        source = str(SOURCE.absolute())
        trace = error.__traceback__
        while trace:
            if trace.tb_frame.f_code.co_filename == source:
                issue["sourceLine"] = trace.tb_lineno
            trace = trace.tb_next
        if isinstance(error, SyntaxError) and error.filename == source and error.lineno:
            issue["sourceLine"] = error.lineno
    return _report(diagnostics=[issue])


def process(request):
    action = request["action"]
    try:
        if action == "measure":
            return _measure(request)
        if action == "png":
            return _png()
        if action == "sheets":
            return _sheets(request)
        if action in {"verify", "decode"}:
            return _video(request)
        if action == "narrate":
            from .narration import mux

            return mux(request)
        if "strategy" in request and (action not in {"inspect", "render"} or request["strategy"] not in ("fast", "standard", "thorough")):
            raise Rejected("runtime_error")
        return _scene(request)
    except (Exception, SystemExit) as error:
        # Neither exception text nor stdout from the scene belongs in a report.
        if action == "measure" and not isinstance(error, Rejected):
            return _report(diagnostics=[{"code": "measurement_failed"}])
        return _error(error, action in {"verify", "decode", "png", "sheets", "narrate"})


if __name__ == "__main__":
    report = process(json.load(sys.stdin))
    (OUT / "report.json").write_text(json.dumps(report, allow_nan=False), encoding="utf-8")
