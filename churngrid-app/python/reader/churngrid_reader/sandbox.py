"""Shuts a process in before it looks at a file from outside (SEC-23).

Afterwards it can use the files it already has open and memory, and nothing else: no opening, no network, no starting
programs, not even another thread. Only Linux can do this. A real installation always runs on Linux.
"""

import ctypes
import platform
import struct
import sys

# What reading and calculating needs: (x86-64, ARM). Anything not named here fails
ALLOWED = {
    "read": (0, 63),
    "write": (1, 64),
    "close": (3, 57),
    "fstat": (5, 80),
    "lseek": (8, 62),
    "pread64": (17, 67),
    "mmap": (9, 222),
    "mprotect": (10, 226),
    "munmap": (11, 215),
    "brk": (12, 214),
    "mremap": (25, 216),
    "madvise": (28, 233),
    "rt_sigaction": (13, 134),
    "rt_sigprocmask": (14, 135),
    "rt_sigreturn": (15, 139),
    "sigaltstack": (131, 132),
    "sched_yield": (24, 124),
    "futex": (202, 98),
    "clock_gettime": (228, 113),
    "getrandom": (318, 278),
    "getpid": (39, 172),
    "gettid": (186, 178),
    "tgkill": (234, 131),
    "exit": (60, 93),
    "exit_group": (231, 94),
}
# The kernel's name for each kind of processor, and where the `seccomp` call is
MACHINES = {"x86_64": (0, 0xC000003E, 317), "aarch64": (1, 0xC00000B7, 277)}

LOAD, IF_EQUAL, IF_AT_LEAST, ANSWER = 0x20, 0x15, 0x35, 0x06
ALLOW, KILL, NOT_PERMITTED = 0x7FFF0000, 0x80000000, 0x00050001
DIE_WITH_PARENT, NO_NEW_RIGHTS = 1, 38
FILTER_MODE, EVERY_THREAD = 1, 1


class _Program(ctypes.Structure):
    _fields_ = (("length", ctypes.c_ushort), ("steps", ctypes.c_char_p))


def _filter(column: int, machine: int) -> bytes:
    def step(code: int, value: int, yes: int = 0, no: int = 0) -> bytes:
        return struct.pack("=HBBI", code, yes, no, value)

    numbers = [pair[column] for pair in ALLOWED.values()]
    steps = [
        step(LOAD, 4),
        step(IF_EQUAL, machine, 1, 0),
        step(ANSWER, KILL),
        step(LOAD, 0),
        # A second way to make the same calls, which would slip past the numbers below
        step(IF_AT_LEAST, 0x40000000, 0, 1),
        step(ANSWER, KILL),
        *(step(IF_EQUAL, number, len(numbers) - i, 0) for i, number in enumerate(numbers)),
        step(ANSWER, NOT_PERMITTED),
        step(ANSWER, ALLOW),
    ]
    return b"".join(steps)


def close_down(memory: int, seconds: int) -> bool:
    """False where the system cannot do it. On Linux it works or raises, so nothing is ever read half shut in."""
    if sys.platform != "linux":
        return False
    import resource

    libc = ctypes.CDLL(None, use_errno=True)

    def must(answer: int) -> None:
        if answer != 0:
            raise OSError(ctypes.get_errno(), "The process could not be shut in")

    column, machine, seccomp = MACHINES[platform.machine()]
    for what, most in (
        (resource.RLIMIT_AS, memory),
        (resource.RLIMIT_CPU, seconds),
        (resource.RLIMIT_CORE, 0),
        (resource.RLIMIT_FSIZE, 0),
    ):
        resource.setrlimit(what, (most, most))
    must(libc.prctl(DIE_WITH_PARENT, 9, 0, 0, 0))
    must(libc.prctl(NO_NEW_RIGHTS, 1, 0, 0, 0))
    steps = _filter(column, machine)
    program = _Program(len(steps) // 8, steps)
    must(libc.syscall(seccomp, FILTER_MODE, EVERY_THREAD, ctypes.byref(program)))
    return True
