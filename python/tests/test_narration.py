"""Only locally generated H.264 holds and synthetic test tones enter these tests."""

from fractions import Fraction
from pathlib import Path
import struct

import av
import numpy as np
import pytest

from dsh_kd1_anime import native, narration


@pytest.fixture
def movie(tmp_path, monkeypatch):
    monkeypatch.chdir(tmp_path)
    Path("out").mkdir()
    with av.open("input.mp4", "w", options={"video_track_timescale": "30"}) as output:
        stream = output.add_stream("libx264", rate=30)
        codec = stream.codec_context
        codec.width, codec.height = 1280, 720
        codec.pix_fmt = "yuv420p"
        codec.options = {"preset": "ultrafast", "tune": "zerolatency"}
        for pts, duration, color in [(0, 29, 16), (29, 32, 225)]:
            frame = av.VideoFrame.from_ndarray(np.full((720, 1280, 3), color, dtype=np.uint8), format="rgb24")
            frame.pts, frame.time_base = pts, Fraction(1, 30)
            for packet in stream.encode(frame):
                packet.duration = duration
                output.mux(packet)
        output.mux(stream.encode(None))
    assert native._video({"action": "verify"})["duration"] == 61 / 30
    return Path("input.mp4").read_bytes()


def tone():
    pcm = (np.sin(np.arange(4410) / 7) * 12000).astype("<i2").tobytes()
    return struct.pack("<I", len(pcm)) + pcm


def packets(path):
    with av.open(path) as source:
        return [(p.pts * p.time_base, p.duration * p.time_base, bytes(p)) for p in source.demux(video=0) if p.size]


def test_narration_keeps_holds_and_aligns_speech_without_padding_the_video(movie):
    intervals = [{"start": 0.25, "end": 0.45}, {"start": 1, "end": 1.5}]
    Path("speech.pcm").write_bytes(tone() * 2)
    result = narration.mux({"intervals": intervals})
    assert result["duration"] == 61 / 30
    assert Path("input.mp4").read_bytes() == movie
    assert packets("out/video.mp4") == packets("input.mp4")
    Path("out/video.mp4").replace("input.mp4")
    verified = native._video({"action": "verify"})
    assert verified["duration"] == 61 / 30
    with av.open("input.mp4") as output:
        sound = output.streams.audio[0].codec_context
        assert (sound.name, sound.rate, sound.channels) == ("aac", 48000, 1)
        pcm = np.concatenate([f.to_ndarray()[0] for f in output.decode(audio=0)])
        assert pcm.size == 61 * 1600
        for start in (0.25, 1):
            i = round(start * 48000)
            assert np.max(np.abs(pcm[i - 9600:i - 2400])) < 0.005
            assert np.max(np.abs(pcm[i + 2400:i + 7200])) > 0.1
            assert np.max(np.abs(pcm[i + 12000:i + 18000])) < 0.005
    assert narration.mux({"intervals": intervals}) == {"error": "invalid_media"}


def test_overlong_speech_reports_actual_duration_without_truncation(movie):
    Path("speech.pcm").write_bytes(tone() * 2)
    intervals = [{"start": 0, "end": 1}, {"start": 1, "end": 1.1}]
    assert narration.mux({"intervals": intervals}) == {"error": "narration_too_long", "cue": 1, "samples": 9600}
    assert Path("input.mp4").read_bytes() == movie
    assert not Path("out/video.mp4").exists()


def test_invalid_times_and_audio_are_never_mixed(movie):
    Path("speech.pcm").write_bytes(tone() * 2)
    for start, end in [(0.5, 1.5), (1, 3), (1, float("nan")), (True, 2), (1.5, 1.5)]:
        intervals = [{"start": 0, "end": 1}, {"start": start, "end": end}]
        assert narration.mux({"intervals": intervals}) == {"error": "invalid_arguments"}
    request = {"intervals": [{"start": 0, "end": 1}]}
    assert narration.mux(request) == {"error": "invalid_media"}  # Extra voice data.
    Path("speech.pcm").write_bytes(struct.pack("<I", 4410) + bytes(4410))
    assert narration.mux(request) == {"error": "narration_unavailable"}
    assert Path("input.mp4").read_bytes() == movie
    assert not Path("out/video.mp4").exists()
