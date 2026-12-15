"""Run with the native Windows venv. Scene execution must never fall back to the parent."""

import hashlib
import json
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import unittest
import uuid


@unittest.skipUnless(sys.platform == 'win32', 'requires Windows x64')
class WindowsScenes(unittest.TestCase):
    def test_isolated_movie(self):
        worker = Path(__file__).resolve().parents[1] / 'src/dsh_kd1_anime'
        launcher = worker / 'windows.py'
        key = hashlib.sha256(sys.executable.encode() + b''.join(file.read_bytes() for file in sorted(worker.rglob('*.py')) if file != launcher)).hexdigest()
        with tempfile.TemporaryDirectory() as folder, socket.socket() as listener:
            listener.bind(('127.0.0.1', 0))
            listener.listen()
            with socket.create_connection(listener.getsockname(), timeout=2):
                listener.accept()[0].close()
            root = Path(folder)
            sentinel = root / 'private.txt'
            sentinel.write_text('private')

            def run(action, source=None, video=None, *, box=None, sheets=(), error=None, **options):
                box = box or root / action
                box.mkdir()
                for page in sheets:
                    shutil.copyfile(page, box / page.name)
                if source:
                    (box / 'scene.py').write_text(source, encoding='utf-8')
                if video:
                    (box / 'input.mp4').write_bytes(video)
                result = subprocess.run([sys.executable, '-I', '-B', '-S', str(launcher), sys.executable,
                                         key, action, str(box), 'KD1.' + uuid.uuid4().hex],
                                        input=json.dumps(dict(action=action, **options)).encode(),
                                        stdout=subprocess.PIPE, timeout=120, check=True)
                self.assertEqual(result.stdout, b'ready')
                if action != 'probe':
                    report = json.loads((box / 'out/report.json').read_bytes())
                    self.assertEqual(report['diagnostics'], [{'code': error}] if error else [])
                    return report

            run('probe')
            lesson = f'''import os, socket, subprocess, sys
from pathlib import Path
import manimgx as m
assert 'KD1_CANARY' not in os.environ
for operation in (lambda: Path({str(sentinel)!r}).read_bytes(), lambda: Path('scene.py').write_text('bad'),
                  lambda: Path('out/extra').write_text('bad'), lambda: Path(sys.executable).with_suffix('.x').touch(),
                  lambda: subprocess.run([sys.executable, '-V'], check=True)):
    try: operation()
    except OSError: pass
    else: raise RuntimeError('unexpected access')
with socket.socket() as sock:
    sock.settimeout(1)
    try: sock.connect({listener.getsockname()!r})
    except OSError: pass
    else: raise RuntimeError('network was not blocked')
class Lesson(m.Scene):
    def construct(self):
        self.add(m.Text('傅里叶展开').shift(m.UP))
        point = m.Dot().shift(m.LEFT)
        self.add(point)
        self.play(point.animate.shift(2*m.RIGHT), run_time=0.3)
'''
            run('inspect', lesson, sceneClass='Lesson')
            for count in (7, 21):
                with self.subTest(sampleCount=count):
                    raw = root / f'inspect-{count}'
                    clean = root / f'sheets-{count}'
                    times = [n / 30 for n in range(count - 1)] + ['end']
                    inspection = run('inspect', lesson + '        self.wait(1)\n', box=raw, sceneClass='Lesson', times=times)
                    self.assertEqual(len(inspection['sampledAt']), count)
                    names = ['sheet.png', 'sheet-2.png'] if count == 7 else ['sheet.png', 'sheet-2.png', 'sheet-3.png', 'sheet-4.png']
                    pages = [raw / 'out' / name for name in names]
                    run('sheets', box=clean, sheets=pages, sampleCount=count)
                    self.assertEqual({p.name for p in (clean / 'out').iterdir() if p.stat().st_size}, {'report.json', *names})
                    if count == 21:
                        with pages[1].open('r+b') as page:
                            page.truncate(32)
                        damaged = root / 'damaged'
                        run('sheets', box=damaged, sheets=pages, sampleCount=count, error='invalid_media')
                        self.assertEqual((damaged / 'out' / names[1]).stat().st_size, 0)
            run('render', lesson, sceneClass='Lesson', preset='draft')
            movie = (root / 'render/out/video.mp4').read_bytes()
            self.assertGreater(len(movie), 500)
            facts = run('verify', video=movie, preset='draft', reviewFrames=[0, .1, .2, 'end'])
            self.assertEqual(facts['reviewTimes'], [0, .1, .2, .3])
            self.assertIs(facts['audio'], False)
            self.assertEqual({p.name for p in (root / 'verify/out').iterdir()},
                             {'report.json', 'poster.png', *(f'review-{n}.png' for n in range(1, 5))})
            self.assertEqual((facts['width'], facts['height']), (1280, 720))
            self.assertEqual(run('decode', video=movie, at=0, preset='draft')['actualTime'], 0)
            self.assertEqual((root / 'verify/out/review-1.png').read_bytes(), (root / 'decode/out/frame.png').read_bytes())
            self.assertEqual(sentinel.read_text(), 'private')


if __name__ == '__main__':
    unittest.main()
