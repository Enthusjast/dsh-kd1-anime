"""Trusted Windows launcher. Never imports the lesson in the parent process."""

from contextlib import contextmanager
import ctypes as c
from ctypes import wintypes as w
import hashlib
import os
from pathlib import Path
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time


kernel = c.WinDLL('kernel32', use_last_error=True)
userenv = c.WinDLL('userenv', use_last_error=True)
security = c.WinDLL('advapi32', use_last_error=True)
kernel.CreateJobObjectW.restype = w.HANDLE
MIB = 1024 ** 2
SYSTEM = Path(os.environ['SystemRoot']) / 'System32'
SHEETS = ('sheet.png', *(f'sheet-{n}.png' for n in range(2, 7)))
OUTPUTS = {
    'inspect': SHEETS, 'sheets': SHEETS,
    'measure': [], 'frame': ['frame.png'], 'render': ['video.mp4'],
    'png': ['frame.png'], 'decode': ['frame.png'], 'probe': [], 'narrate': ['video.mp4'],
    'verify': ['poster.png', *(f'review-{n}.png' for n in range(1, 5))],
}


class BasicLimits(c.Structure):
    _fields_ = [('process_time', c.c_int64), ('job_time', c.c_int64), ('flags', w.DWORD),
                ('min_working', c.c_size_t), ('max_working', c.c_size_t), ('processes', w.DWORD),
                ('affinity', c.c_size_t), ('priority', w.DWORD), ('scheduling', w.DWORD)]


class Limits(c.Structure):
    _fields_ = [('basic', BasicLimits), ('io', c.c_uint64 * 6), ('memory', c.c_size_t),
                ('job_memory', c.c_size_t), ('peak', c.c_size_t), ('peak_job', c.c_size_t)]


class Startup(c.Structure):
    _fields_ = [('cb', w.DWORD), ('reserved', w.LPWSTR), ('desktop', w.LPWSTR), ('title', w.LPWSTR),
                ('settings', w.DWORD * 8), ('show', w.WORD), ('padding', w.WORD), ('reserved2', c.c_void_p),
                ('stdin', w.HANDLE), ('stdout', w.HANDLE), ('stderr', w.HANDLE), ('attributes', c.c_void_p)]


class Process(c.Structure):
    _fields_ = [('process', w.HANDLE), ('thread', w.HANDLE), ('pid', w.DWORD), ('tid', w.DWORD)]


class Grant(c.Structure):
    _fields_ = [('sid', c.c_void_p), ('attributes', w.DWORD)]


class Capabilities(c.Structure):
    _fields_ = [('container', c.c_void_p), ('grants', c.POINTER(Grant)), ('count', w.DWORD), ('reserved', w.DWORD)]


def require(ok):
    if not ok:
        raise c.WinError(c.get_last_error())


def grant(path, sid, access):
    # Only freshly created private directories, never the workspace, existing venv or global Python.
    subprocess.run([SYSTEM / 'icacls.exe', path, '/grant', f'*{sid}:{access}'],
                   check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def runtime(python, key, capability):
    """Build a read-only view without exposing unrelated packages or changing hard-linked ACLs."""
    if not re.fullmatch('[0-9a-f]{64}', key) or sys.version_info[:2] not in {(3, 13), (3, 14)}:
        raise ValueError('Invalid runtime')
    root = Path(os.environ['LOCALAPPDATA']) / 'dsh-kd1-anime' / 'runtimes'
    target = root / key
    if target.is_dir():
        return target
    root.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(dir=root))
    try:
        grant(stage, capability, '(OI)(CI)RX')
        base = Path(sys.base_prefix)
        ignore = shutil.ignore_patterns('__pycache__', 'site-packages', 'test', 'tests', '*.pyc')
        for item in ('Lib', 'DLLs'):
            shutil.copytree(base / item, stage / item, ignore=ignore, copy_function=shutil.copyfile)
        for binary in [base / 'python.exe', *base.glob('*.dll')]:
            shutil.copyfile(binary, stage / binary.name)
        site = Path(python).parent.parent / 'Lib' / 'site-packages'
        deps = stage / 'deps'
        deps.mkdir()
        for item in ('PIL', 'annotated_doc', 'av', 'av.libs', 'colorama', 'isosurfaces', 'manimgx', 'manimgx_fonts',
                     'manimgx_fonts_cjk', 'markdown_it', 'mdurl', 'networkx', 'numpy', 'numpy.libs', 'pathops',
                     'pygments', 'rich', 'shellingham', 'svgelements', 'typer', 'typing_extensions.py'):
            if (site / item).is_dir():
                shutil.copytree(site / item, deps / item, ignore=ignore, copy_function=shutil.copyfile)
            else:
                shutil.copyfile(site / item, deps / item)
        worker = deps / 'dsh_kd1_anime'
        (worker / 'teaching').mkdir(parents=True)
        for item in ('__init__.py', 'native.py', 'narration.py', 'diagnostics.py', 'temporal.py',
                     'teaching/__init__.py', 'teaching/layout.py'):
            shutil.copyfile(Path(__file__).parent / item, worker / item)
        try:
            stage.rename(target)
        except FileExistsError:
            if not target.is_dir():
                raise
    finally:
        if stage.exists():
            shutil.rmtree(stage)
    return target


def run(box, home, caps, action):
    # Attach the kill-on-close job at creation, before even the Python loader can run.
    job = w.HANDLE(kernel.CreateJobObjectW(None, None))
    require(job)
    limits = Limits()
    limits.basic.flags = 0x2000 | 0x100 | 0x8 | 0x2  # KILL_ON_JOB_CLOSE, PROCESS_MEMORY, ACTIVE_PROCESS, PROCESS_TIME
    limits.basic.process_time = (8 if action == 'measure' else 180) * 10_000_000
    limits.basic.processes = 1
    limits.memory = 3072 * MIB
    require(kernel.SetInformationJobObject(job, 9, c.byref(limits), c.sizeof(limits)))
    ui = w.DWORD(0xff)
    require(kernel.SetInformationJobObject(job, 4, c.byref(ui), c.sizeof(ui)))
    size = c.c_size_t()
    # SECURITY_CAPABILITIES and JOB_LIST. The job's active-process limit is one;
    # no breakaway flag is set. Creation-time child policy breaks Python DLL initialization.
    attributes = [(0x20009, caps), (0x2000d, job)]
    kernel.InitializeProcThreadAttributeList(None, len(attributes), 0, c.byref(size))
    table = c.create_string_buffer(size.value)
    require(kernel.InitializeProcThreadAttributeList(table, len(attributes), 0, c.byref(size)))
    for key, value in attributes:
        require(kernel.UpdateProcThreadAttribute(table, 0, key, c.byref(value), c.sizeof(value), None, None))
    startup = Startup(cb=c.sizeof(Startup), attributes=c.addressof(table))
    proc = Process()
    env = {'SystemRoot': str(SYSTEM.parent), 'PATH': str(SYSTEM), 'TMP': str(box / 'tmp'), 'TEMP': str(box / 'tmp'),
           'USERPROFILE': str(box), 'LOCALAPPDATA': str(box / 'tmp'), 'APPDATA': str(box / 'tmp'),
           'OPENBLAS_NUM_THREADS': '1', 'OMP_NUM_THREADS': '1', 'RAYON_NUM_THREADS': '2'}
    block = c.create_unicode_buffer(''.join(f'{k}={v}\0' for k, v in sorted(env.items(), key=lambda item: item[0].upper())))
    entry = '''import sys, json, pathlib
sys.path.append(str(pathlib.Path(sys.executable).parent / 'deps'))
from dsh_kd1_anime.native import process
if sys.argv[1] != 'probe':
    request = json.loads(pathlib.Path('request.json').read_bytes())
    sys.argv = ['dsh_kd1_anime.native']
    result = process(request)
    pathlib.Path('out/report.json').write_text(json.dumps(result, allow_nan=False), encoding='utf-8')
'''
    exe = str(home / 'python.exe')
    command = c.create_unicode_buffer(subprocess.list2cmdline([exe, '-I', '-B', '-S', '-X', 'utf8', '-c', entry, action]))
    # No inherited handles, no ambient network capability, no parent process environment.
    require(kernel.CreateProcessW(exe, command, None, None, False, 0x08080400, block, str(box), c.byref(startup), c.byref(proc)))
    kernel.CloseHandle(w.HANDLE(proc.thread))
    kernel.DeleteProcThreadAttributeList(table)
    process = w.HANDLE(proc.process)
    try:
        while kernel.WaitForSingleObject(process, 100) == 258:
            counters = (c.c_uint64 * 6)()
            require(kernel.GetProcessIoCounters(process, c.byref(counters)))
            if counters[4] > 256 * MIB:
                raise PermissionError('Excessive output')
        status = w.DWORD()
        require(kernel.GetExitCodeProcess(process, c.byref(status)))
        if status.value != 0:
            raise RuntimeError(f'Worker exit {status.value:#x}')
    finally:
        kernel.CloseHandle(job)
        kernel.CloseHandle(process)


def remove_profile(name):
    # Job termination may finish just before Windows releases the profile hive.
    for delay in (0, .05, .15, .3, .5, 1):
        if delay:
            time.sleep(delay)
        result = userenv.DeleteAppContainerProfile(name) & 0xffffffff
        if result in (0, 0x80070002, 0x80070003, 0x80070490):  # already removed or not created
            return
        if result not in (0x80070020, 0x800700aa, 0x80070005):  # sharing violation, busy, access denied
            break
    raise PermissionError(f'Cannot remove isolated identity: {result:#x}')


@contextmanager
def container(name):
    sid = c.c_void_p()
    if userenv.CreateAppContainerProfile(name, 'KD1', 'Isolated lesson', None, 0, c.byref(sid)):
        raise PermissionError('Cannot create isolated identity')
    try:
        yield sid
    finally:
        security.FreeSid(sid)
        remove_profile(name)


def launch(python, key, action, directory, profile):
    if c.sizeof(c.c_void_p) != 8 or action not in OUTPUTS:
        raise ValueError('Unsupported worker')
    # A unique SID grants access only to this invocation. The single custom capability
    # permits read/execute of its frozen interpreter, not internet or user libraries.
    words = struct.unpack('<8I', hashlib.sha256(('kd1.runtime.' + key).encode()).digest())
    capability = 'S-1-15-3-1024-' + '-'.join(map(str, words))
    read = c.c_void_p()
    require(security.ConvertStringSidToSidW(capability, c.byref(read)))
    grant_entry = Grant(read, 4)
    home = runtime(python, key, capability)
    box = Path(directory)
    (box / 'request.json').write_bytes(sys.stdin.buffer.read(65536))
    (box / 'out').mkdir()
    (box / 'tmp').mkdir()
    with container(profile) as sid:
        caps = Capabilities(sid, c.pointer(grant_entry), 1, 0)
        text = w.LPWSTR()
        require(security.ConvertSidToStringSidW(sid, c.byref(text)))
        grant(box, text.value, '(OI)(CI)RX')
        if action != 'probe':
            grant(box / 'out', text.value, '(OI)(IO)W')
            for name in ['report.json', *OUTPUTS[action]]:
                (box / 'out' / name).touch(exist_ok=False)
        if action == 'render':
            grant(box / 'tmp', text.value, '(OI)(CI)M')
        run(box, home, caps, action)
    os.write(1, b'ready')


if __name__ == '__main__':
    if not re.fullmatch(r'KD1\.[0-9a-f]{32}', sys.argv[-1]):
        raise ValueError('Invalid isolated identity')
    if len(sys.argv) == 3 and sys.argv[1] == '--cleanup':
        remove_profile(sys.argv[2])
    else:
        launch(*sys.argv[1:])
