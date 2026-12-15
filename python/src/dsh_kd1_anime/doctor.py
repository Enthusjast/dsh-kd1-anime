"""Diagnose this installed wheel only. Never load a workspace scene here."""

from importlib.metadata import version
from pathlib import Path
import sys


def check_installation():
    import av
    import manimgx
    import numpy
    from PIL import Image
    from . import diagnostics, native, temporal
    from .teaching import TeachingLayout, parameter

    if parameter('scale', default=1, minimum=0, maximum=2, step=0.5, label='比例', unit='1') != 1:
        raise RuntimeError('无法加载教学参数。')

    if version('manimgx') != '0.1.1' or not Path(__file__).with_name('isolation.py').is_file():
        raise RuntimeError('需要完整的原生场景工作进程和 ManimGX 0.1.1。')


def render(format_name):
    import av
    import manimgx as m
    from PIL import Image

    class Calibration(m.Scene):
        def construct(self):
            self.add(m.Text('中文与公式').shift(m.UP), m.MathTex(r'\alpha^2 - \beta^2').shift(m.DOWN))
            if format_name == 'mp4':
                point = m.Dot().shift(m.LEFT)
                self.add(point)
                self.play(point.animate.shift(2 * m.RIGHT), run_time=0.2)

    m.config.pixel_width, m.config.pixel_height, m.config.frame_rate = 1280, 720, 30
    scene = Calibration()
    if format_name == 'png':
        def capture(frame):
            Image.frombuffer('RGBA', (1280, 720), frame.pixels(), 'raw', 'RGBA', 0, 1).save('doctor.png')

        scene.render(frames=capture)
        with Image.open('doctor.png', formats=['PNG']) as image:
            image.load()
            if image.size != (1280, 720) or all(a == b for a, b in image.getextrema()[:3]):
                raise RuntimeError('静帧为空或尺寸不符。')
    else:
        scene.render('doctor.mp4')
        with av.open('doctor.mp4') as video:
            count = 0
            for frame in video.decode(video=0):
                if (frame.width, frame.height) != (1280, 720):
                    raise RuntimeError('视频尺寸不符。')
                count += 1
            if count < 2:
                raise RuntimeError('编码结果无法解码为有效短片。')


if __name__ == '__main__':
    action, = sys.argv[1:]
    if action == 'install':
        check_installation()
    elif action in ('png', 'mp4'):
        render(action)
    else:
        sys.exit('doctor: install | png | mp4')
    print('ManimGX', version('manimgx'), action, '通过（仅验证随包程序，不授予用户代码执行权限）')
