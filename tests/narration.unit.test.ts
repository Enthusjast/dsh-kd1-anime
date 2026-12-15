import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { root } from '../src/config.js'
import { narrate, narrationAvailable } from '../src/media/narration.js'
import { isolationAvailable } from '../src/runtime/capability.js'

const python = join(root, 'python/.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
const signal = new AbortController().signal
const cue = { start: 0, end: 1, text: 'One' }

it('rejects markup, directives, oversized or overlapping cues before speech synthesis', async () => {
  const invalid = [[], ...['', ' ', 'a\0b', '\u0001a', '[[x]]', '<audio src="file://anything"/>', 'a'.repeat(257)]
    .map(text => [{ ...cue, text }]), [cue, cue], [{ ...cue, start: -1 }], [{ ...cue, end: Number.NaN }],
    [{ ...cue, end: 21 }], [{ ...cue, start: 1 }],
    Array.from({ length: 33 }, (_, i) => ({ text: 'a', start: i / 2, end: (i + 1) / 2 })),
    Array.from({ length: 5 }, (_, i) => ({ text: 'a'.repeat(256), start: i, end: i + 1 }))]
  for (const cues of invalid) {
    await expect(narrate(python, Buffer.of(1), cues, signal)).rejects.toMatchObject({ code: 'invalid_arguments' })
  }
  await expect(narrate(python, Buffer.alloc(0), [cue], signal)).rejects.toMatchObject({ code: 'invalid_media' })
  await expect(narrate('python', Buffer.of(1), [cue], signal)).rejects.toMatchObject({ code: 'narration_unavailable' })
})

it('respects cancellation for both capability and generation', async () => {
  const reason = new Error('cancel')
  const aborted = AbortSignal.abort(reason)
  await expect(narrationAvailable(aborted)).rejects.toBe(reason)
  await expect(narrate(python, Buffer.of(1), [cue], aborted)).rejects.toBe(reason)
})

const local = await narrationAvailable(signal) && await isolationAvailable(python)
describe.skipIf(!local)('installed local voice and real sandbox', () => {
  it('narrates native B frames followed by an extended final hold without changing pixels or ticks', async () => {
    const source = execFileSync(python, ['-I', '-B', '-c', `
import av,sys,tempfile,manimgx as m
from pathlib import Path
class Motion(m.Scene):
    def construct(self):
        dot = m.Dot().shift(m.LEFT)
        self.add(dot)
        self.play(dot.animate.shift(m.RIGHT*2),run_time=4)
        self.wait(.5)
m.config.pixel_width,m.config.pixel_height,m.config.frame_rate = 1280,720,30
with tempfile.TemporaryDirectory() as folder:
    path = Path(folder)/'hold.mp4'
    Motion().render(str(path))
    with av.open(str(path)) as movie:
        assert any(p.pts is not None and p.pts < p.dts for p in movie.demux(video=0))
    sys.stdout.buffer.write(path.read_bytes())`])
    const bytes = await narrate(python, source, [{ ...cue, end: 2 }], signal)
    const pictures = (input: Buffer) => execFileSync(python, ['-I', '-B', '-c', `
import io,sys,av,hashlib
with av.open(io.BytesIO(sys.stdin.buffer.read())) as movie:
    print([(f.pts*f.time_base, f.duration*f.time_base, hashlib.sha256(f.to_ndarray()).hexdigest()) for f in movie.decode(video=0)])`], {input}).toString()
    expect(pictures(bytes)).toEqual(pictures(source))
  }, 30000)
  it('muxes and independently verifies AAC while leaving a silent hold reusable', async () => {
    const source = execFileSync(python, ['-I', '-B', '-c', `
import av, io, sys, numpy as np
from fractions import Fraction
buf = io.BytesIO()
with av.open(buf, 'w', format='mp4', options={'video_track_timescale':'30'}) as movie:
    video = movie.add_stream('libx264', rate=30)
    video.codec_context.width, video.codec_context.height = 1280, 720
    video.codec_context.options = {'preset':'ultrafast', 'tune':'zerolatency'}
    frame = av.VideoFrame.from_ndarray(np.zeros((720,1280,3), dtype=np.uint8), format='rgb24')
    frame.pts, frame.time_base = 0, Fraction(1, 30)
    for packet in video.encode(frame):
        packet.duration = 91
        movie.mux(packet)
    movie.mux(video.encode(None))
sys.stdout.buffer.write(buf.getvalue())`])
    const original = Buffer.from(source)
    const cues = [cue, { start: 1.25, end: 3, text: process.platform === 'linux' ? '一\n二' : 'Two' }]
    const result = await narrate(python, source, cues, signal)
    expect(result.includes(Buffer.from('mp4a'))).toBe(true)
    await expect(narrate(python, result, [cue], signal)).rejects.toMatchObject({ code: 'invalid_media' })
    await expect(narrate(python, source, [{ ...cue, end: 0.001 }], signal)).rejects.toMatchObject({ code: 'narration_too_long' })
    await expect(narrate(python, source, [{ ...cue, end: 4 }], signal)).rejects.toMatchObject({ code: 'invalid_arguments' })
    expect(source.equals(original)).toBe(true)
  }, 30000)
})
