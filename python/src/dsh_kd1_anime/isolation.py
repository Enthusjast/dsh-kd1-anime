"""Trusted Linux launcher. Only the second invocation, inside bwrap, loads the worker."""

import ctypes as c
import errno
import os
from pathlib import Path
import re
import resource
import stat
import sys


MIB = 1024 * 1024
# The host opens exactly these files, never a name supplied by a scene. Individual
# mounts plus RLIMIT_FSIZE bound aggregate writes even for a malicious encoder.
SHEETS = ("sheet.png", *(f"sheet-{i}.png" for i in range(2, 7)))
FILES = {
    "inspect": ("scene.py", SHEETS),
    "sheets": (None, SHEETS),
    "measure": ("scene.py", ()),
    "frame": ("scene.py", ("frame.png",)),
    "render": ("scene.py", ("video.mp4",)),
    "verify": ("input.mp4", ("poster.png", *(f"review-{i}.png" for i in range(1, 5)))),
    "narrate": ("input.mp4", ("video.mp4",)),
    "decode": ("input.mp4", ("frame.png",)),
    "png": ("input.png", ("frame.png",)),
}


def attempt(args: list[str], path: str, action: str, assets: tuple[str, ...]) -> None:
    source, outputs = FILES[action]
    # Walk from / without following links, including links in parent components.
    flags = os.O_DIRECTORY | os.O_NOFOLLOW | os.O_PATH
    directory = os.open("/", flags)
    for name in Path(path).parts[1:]:
        child = os.open(name, flags, dir_fd=directory)
        os.close(directory)
        directory = child
    info = os.fstat(directory)
    if info.st_uid != os.getuid() or stat.S_IMODE(info.st_mode) != 0o700:
        raise PermissionError

    def bind_input(name, limit, dest):
        fd = os.open(name, os.O_PATH | os.O_NOFOLLOW, dir_fd=directory)
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > limit:
            raise PermissionError
        os.set_inheritable(fd, True)
        args.extend(("--ro-bind-fd", str(fd), f"/work/{dest}"))

    if action == "sheets":
        if len(assets) != 1 or not re.fullmatch(r"[1-6]", assets[0]):
            raise PermissionError
        outputs = SHEETS[:int(assets[0])]
        for name in outputs:
            bind_input(name, 16 * MIB, name)
    else:
        limit = {"scene.py": 128 * 1024, "input.mp4": 32 * MIB, "input.png": 16 * MIB}
        bind_input(source, limit[source], source)
        if action == "narrate":
            bind_input("speech.pcm", 2 * MIB, "speech.pcm")
        if len(assets) > 4 or (assets and source != "scene.py"):
            raise PermissionError
        for name in assets:
            if not re.fullmatch(r"[A-Za-z0-9_-]{1,64}\.(png|jpg|csv|json)", name):
                raise PermissionError
            bind_input(name, 4 * MIB, f"assets/{name}")
    os.mkdir("out", 0o700, dir_fd=directory)
    out = os.open("out", flags, dir_fd=directory)
    for name in ("report.json", *outputs):
        fd = os.open(name, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600, dir_fd=out)
        os.set_inheritable(fd, True)
        args.extend(("--bind-fd", str(fd), f"/work/out/{name}"))


def launch(python: str, action: str, path: str = "", *assets: str) -> None:
    if os.getuid() == 0 or os.uname().machine != "x86_64":
        raise PermissionError
    executable = Path(python).resolve(strict=True)
    version = executable.name
    if version not in ("python3.13", "python3.14"):
        raise PermissionError
    stdlib = executable.parents[1] / "lib" / version
    packages = Path(python).parents[1] / "lib" / version / "site-packages"
    runner = Path(__file__).parent
    args = [
        "/usr/bin/bwrap", "--die-with-parent", "--new-session", "--clearenv",
        "--unshare-user", "--disable-userns", "--unshare-pid", "--as-pid-1",
        "--unshare-net", "--unshare-ipc", "--unshare-uts", "--unshare-cgroup",
        "--hostname", "scene", "--cap-drop", "ALL", "--dir", "/work", "--chdir", "/work",
        "--size", str(192 * MIB), "--tmpfs", "/tmp", "--dev-bind", "/dev/null", "/dev/null",
    ]
    for key, value in {
        "HOME": "/tmp", "TMPDIR": "/tmp", "XDG_CACHE_HOME": "/tmp", "XDG_RUNTIME_DIR": "/tmp",
        "LC_ALL": "C.UTF-8", "OPENBLAS_NUM_THREADS": "1", "OMP_NUM_THREADS": "1",
        "LP_NUM_THREADS": "2", "RAYON_NUM_THREADS": "2", "MALLOC_ARENA_MAX": "2",
    }.items():
        args.extend(("--setenv", key, value))

    def readonly(src: Path, dest: str) -> None:
        args.extend(("--ro-bind", str(src), dest))

    loader = "/lib64/ld-linux-x86-64.so.2"
    readonly(Path(loader), loader)
    for name in (
        "libc.so.6", "libm.so.6", "libmvec.so.1", "libdl.so.2", "libpthread.so.0", "libutil.so.1", "librt.so.1",
        "libgcc_s.so.1", "libstdc++.so.6", "libz.so.1", "libffi.so.8", "libseccomp.so.2",
        "libvulkan.so.1", "libexpat.so.1", "liblzma.so.5", "libbz2.so.1.0", "libcrypto.so.3", "libssl.so.3",
    ):
        file = f"/lib/x86_64-linux-gnu/{name}"
        readonly(Path(file), file)
    readonly(executable, "/rt/bin/python")
    readonly(stdlib, f"/rt/lib/{version}")
    # A base interpreter can have unrelated global packages. -S alone hides
    # them from import resolution but not from direct filesystem access.
    if (stdlib / "site-packages").exists():
        site = f"/rt/lib/{version}/site-packages"
        args.extend(("--tmpfs", site, "--remount-ro", site))
    for name in (
        "manimgx", "manimgx.libs", "manimgx_fonts", "manimgx_fonts_cjk", "isosurfaces", "networkx",
        "pathops", "svgelements", "typing_extensions.py", "numpy", "numpy.libs", "av", "av.libs",
        "PIL", "pillow.libs", "typer", "shellingham", "annotated_doc", "rich", "markdown_it",
        "mdurl", "pygments",
    ):
        readonly(packages / name, f"/deps/{name}")
    for name in ("__init__.py", "native.py", "diagnostics.py", "temporal.py", "teaching/__init__.py", "teaching/layout.py"):
        readonly(runner / name, f"/deps/dsh_kd1_anime/{name}")
    if action == "narrate":
        readonly(runner / "narration.py", "/deps/dsh_kd1_anime/narration.py")
    # Probe the same descriptor-binding primitive even with no workspace.
    fd = os.open(__file__, os.O_PATH)
    os.set_inheritable(fd, True)
    args.extend(("--ro-bind-fd", str(fd), "/isolation.py"))
    if action != "probe":
        attempt(args, path, action, assets)
    args.extend(("--remount-ro", "/", "--", "/rt/bin/python", "-I", "-B", "-S", "/isolation.py", action))
    os.execv(args[0], args)


def restrict_syscalls() -> None:
    # libseccomp rejects other ABIs. A single address space and thread group
    # make AS/CPU limits aggregate. No exec, fork, sockets, mount, namespace,
    # ptrace, io_uring, device ioctls, fd passing or unbounded memfd storage.
    lib = c.CDLL("libseccomp.so.2")
    lib.seccomp_init.restype = c.c_void_p
    deny = 0x00050000  # SCMP_ACT_ERRNO
    allow = 0x7FFF0000  # SCMP_ACT_ALLOW
    ctx = c.c_void_p(lib.seccomp_init(deny | errno.EPERM))
    if not ctx:
        raise PermissionError

    class Comparison(c.Structure):
        _fields_ = [("arg", c.c_uint), ("op", c.c_uint), ("a", c.c_uint64), ("b", c.c_uint64)]

    def rule(name: str, action: int = allow, comparison: Comparison | None = None) -> None:
        nr = lib.seccomp_syscall_resolve_name(name.encode("ascii"))
        arg = c.byref(comparison) if comparison is not None else None
        if nr < 0 or lib.seccomp_rule_add_array(ctx, action, nr, int(arg is not None), arg):
            raise PermissionError

    for name in """
        read write open openat close stat lstat fstat newfstatat statx statfs fstatfs access faccessat
        readlink readlinkat getdents64 lseek pread64 pwrite64 readv writev fcntl dup dup2 dup3
        truncate ftruncate fsync fdatasync unlink unlinkat mkdir mkdirat rmdir rename renameat renameat2
        getcwd chdir fchdir umask mmap mprotect munmap mremap madvise brk msync mincore
        rt_sigaction rt_sigprocmask rt_sigreturn sigaltstack tgkill restart_syscall
        futex set_robust_list rseq sched_getaffinity sched_yield sched_getparam sched_getscheduler
        nanosleep clock_nanosleep clock_gettime clock_getres gettimeofday time times getrusage
        getpid getppid gettid getuid geteuid getgid getegid getgroups getrlimit uname sysinfo
        getrandom poll ppoll select pselect6 eventfd2 epoll_create1 epoll_ctl epoll_wait exit exit_group
    """.split():
        rule(name)
    # SCMP_CMP_EQ. glibc falls back from clone3 to clone with exactly the
    # pthread flags. clone3 stores its flags behind an unchecked pointer.
    rule("clone3", deny | errno.ENOSYS)
    rule("clone", comparison=Comparison(0, 4, 0x3D0F00, 0))
    rule("prlimit64", comparison=Comparison(2, 4, 0, 0))  # read only
    rule("prctl", comparison=Comparison(0, 4, 15, 0))  # PR_SET_NAME only
    if lib.seccomp_load(ctx):
        raise PermissionError
    lib.seccomp_release(ctx)


def inside(action: str) -> None:
    if os.getpid() != 1 or os.getuid() == 0 or os.getcwd() != "/work":
        raise PermissionError
    # A numerical call has just one writable report, no video or GPU scratch files.
    file_limit = 256 * MIB if action in {"inspect", "frame", "render"} else 16 * MIB
    if action == "measure":
        file_limit = 64 * 1024
    elif action == "narrate":
        file_limit = 32 * MIB
    for kind, maximum in (
        (resource.RLIMIT_AS, 3 * 1024 * MIB), (resource.RLIMIT_CPU, 8 if action == "measure" else 180),
        (resource.RLIMIT_NPROC, 128), (resource.RLIMIT_NOFILE, 256),
        # Lavapipe maps a large sparse scratch file even for a single frame.
        (resource.RLIMIT_FSIZE, file_limit),
        (resource.RLIMIT_CORE, 0), (resource.RLIMIT_MEMLOCK, 0),
    ):
        resource.setrlimit(kind, (maximum, maximum))
    restrict_syscalls()
    os.write(1, b"ready")
    if action == "probe":
        return
    # Disconnect all host pipes before importing native dependencies or the scene.
    import io
    import runpy
    sys.stdin = io.TextIOWrapper(io.BytesIO(sys.stdin.buffer.read()), encoding="utf-8")
    with open("/dev/null", "r+b", buffering=0) as null:
        for fd in range(3):
            os.dup2(null.fileno(), fd)
    sys.path.append("/deps")
    # GX's CLI import interprets argv[1] and would start a GPU for diagnostics.
    sys.argv = ["dsh_kd1_anime.native"]
    runpy.run_module("dsh_kd1_anime.native", run_name="__main__", alter_sys=True)


if __name__ == "__main__":
    if len(sys.argv) == 2:
        inside(sys.argv[1])
    else:
        launch(*sys.argv[1:])
