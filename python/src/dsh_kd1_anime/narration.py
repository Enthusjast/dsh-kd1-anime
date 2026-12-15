"""Offline speech and packet-copy muxing run in separate processes.

The Linux speech process receives plain text only. The native media sandbox
receives only PCM, sample windows, and a previously verified silent movie.
"""

from fractions import Fraction
from pathlib import Path
import struct
import sys


VOICE_RATE = 22050
RATE = 48000


def _speak():
    import ctypes as c
    import json
    import resource

    sys.path.append(str(Path(__file__).parent))
    from isolation import restrict_syscalls

    for kind, limit in ((resource.RLIMIT_AS, 256 << 20), (resource.RLIMIT_CPU, 8),
                        (resource.RLIMIT_CORE, 0), (resource.RLIMIT_FSIZE, 0)):
        resource.setrlimit(kind, (limit, limit))
    restrict_syscalls()
    # Synchronous retrieval: no playback device, daemon, file, socket or subprocess.
    system = "/usr/lib/x86_64-linux-gnu"
    lib = c.CDLL(system + "/libespeak-ng.so.1")
    if lib.espeak_Initialize(2, 0, system.encode(), 0x8000) != VOICE_RATE:
        sys.exit(1)
    lines = json.loads(sys.stdin.buffer.read(16384))
    if not lines:  # An explicit user-requested capability probe.
        sys.exit(int(all(lib.espeak_SetVoiceByName(v) for v in (b"cmn", b"en"))))
    remaining = 20 * VOICE_RATE * 2
    pcm = bytearray()
    overflow = False

    @c.CFUNCTYPE(c.c_int, c.c_void_p, c.c_int, c.c_void_p)
    def collect(data, samples, events):
        nonlocal overflow
        if data and samples > 0:
            if len(pcm) + samples * 2 > remaining:
                overflow = True
                return 1  # Stop synthesis. ctypes cannot propagate callback exceptions.
            pcm.extend(c.string_at(data, samples * 2))
        return 0

    lib.espeak_SetSynthCallback(collect)
    for line in lines:
        voice = {"zh": b"cmn", "en": b"en"}[line["language"]]
        if lib.espeak_SetVoiceByName(voice):
            sys.exit(1)
        text = line["text"].encode("utf-8")
        # espeakCHARS_UTF8 only: no SSML or phoneme directives.
        status = lib.espeak_Synth(text, c.c_size_t(len(text) + 1), 0, 1, 0, 1, None, None)
        if overflow:
            sys.exit(3)
        if status or not pcm:
            sys.exit(1)
        remaining -= len(pcm)
        sys.stdout.buffer.write(struct.pack("<I", len(pcm)))
        sys.stdout.buffer.write(pcm)
        pcm.clear()


def _soundtrack(intervals, samples):
    import av
    import numpy as np

    if not isinstance(intervals, list) or not 1 <= len(intervals) <= 32:
        return {"error": "invalid_arguments"}
    track = np.zeros((1, samples), dtype=np.float32)
    previous = 0
    with open("speech.pcm", "rb") as speech:
        for index, interval in enumerate(intervals):
            start, end = interval["start"], interval["end"]
            if (type(start) not in (int, float) or type(end) not in (int, float)
                    or not previous <= start < end <= samples / RATE):
                return {"error": "invalid_arguments"}
            previous = end
            start, end = round(start * RATE), round(end * RATE)
            size, = struct.unpack("<I", speech.read(4))
            if not 0 < size <= 20 * VOICE_RATE * 2 or size % 2:
                return {"error": "invalid_media"}
            pcm = np.frombuffer(speech.read(size), dtype="<i2", count=size // 2)
            if not pcm.any():
                return {"error": "narration_unavailable"}
            voice = av.AudioFrame.from_ndarray(pcm[None, :], format="s16", layout="mono")
            voice.sample_rate = VOICE_RATE
            resampler = av.AudioResampler(format="fltp", layout="mono", rate=RATE)
            frames = resampler.resample(voice) + resampler.resample(None)
            measured = sum(frame.samples for frame in frames)
            if not measured:
                return {"error": "invalid_media"}
            if measured > end - start:
                return {"error": "narration_too_long", "cue": index, "samples": measured}
            for frame in frames:
                track[:, start:start + frame.samples] = frame.to_ndarray()
                start += frame.samples
        if speech.read(1):
            return {"error": "invalid_media"}
    return track


def _packets(source, stream, target, transcode):
    if not transcode:
        for packet in source.demux(stream):
            if packet.size:
                packet.stream = target
                yield packet
        return
    # A held GX picture can precede B pictures in decode order. Its long DTS
    # interval then puts the following packets' DTS after their PTS. Rebuild
    # just the voiced copy, in presentation order and without lossy conversion.
    for frame in source.decode(stream):
        duration = frame.duration
        for packet in target.encode(frame):
            if packet.pts != frame.pts:
                raise ValueError('Unexpected frame reordering')
            packet.duration = duration
            yield packet
    if target.encode(None):
        raise ValueError('Unexpected encoder delay')


def mux(request):
    """Only the existing native launcher mounts these three fixed media files."""
    import av

    from .native import FPS, MAX_FRAMES, SIZES

    with av.open("input.mp4", format="mov", options={"enable_drefs": "0"}) as source:
        if len(source.streams) != 1 or len(source.streams.video) != 1:
            return {"error": "invalid_media"}
        video = source.streams.video[0]
        codec = video.codec_context
        if (codec.name != "h264" or (codec.width, codec.height) not in SIZES.values()
                or video.duration is None):
            return {"error": "invalid_media"}
        ticks = video.duration * video.time_base * FPS
        if ticks.denominator != 1 or not 0 < video.frames <= ticks <= MAX_FRAMES:
            return {"error": "invalid_media"}
        samples = int(ticks) * RATE // FPS
        track = _soundtrack(request["intervals"], samples)
        if isinstance(track, dict):
            return track
        options = {"movie_timescale": str(RATE), "video_track_timescale": str(video.time_base.denominator)}
        with av.open("out/video.mp4", mode="w", format="mp4", options=options) as output:
            transcode = codec.has_b_frames and video.frames < ticks
            if transcode:
                target = output.add_stream('libx264', rate=FPS)
                target.width, target.height = codec.width, codec.height
                target.pix_fmt = codec.pix_fmt
                target.codec_context.time_base = video.time_base
                target.codec_context.thread_count = 2
                target.codec_context.options = {'preset': 'veryfast', 'tune': 'zerolatency', 'crf': '0', 'bf': '0'}
            else:
                target = output.add_stream_from_template(video)
            audio = output.add_stream("aac", rate=RATE)
            audio.codec_context.layout = "mono"
            audio.codec_context.bit_rate = 96000
            position = 0
            for packet in _packets(source, video, target, transcode):
                through = (packet.pts + packet.duration) * packet.time_base * RATE
                output.mux(packet)
                while position < samples and position < through:
                    chunk = av.AudioFrame.from_ndarray(track[:, position:position + 1024], format="fltp", layout="mono")
                    chunk.sample_rate = RATE
                    chunk.time_base = Fraction(1, RATE)
                    chunk.pts = position
                    output.mux(audio.encode(chunk))
                    position += chunk.samples
            if position != samples:
                return {"error": "invalid_media"}
            output.mux(audio.encode(None))
        return {"duration": samples / RATE, "width": codec.width, "height": codec.height}


if __name__ == "__main__":
    _speak()
