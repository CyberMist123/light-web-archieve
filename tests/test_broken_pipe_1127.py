"""1127：Obsidian 关掉后 detached 子进程的 stdout/stderr 管道断开（Windows EINVAL / BrokenPipeError），不应把正在跑的同步炸成失败。"""

from __future__ import annotations

import contextlib
import errno
import io
import os
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from link_brain import cli, read  # noqa: E402


class _FakeRawBin:
    def __init__(self, exc: BaseException):
        self.exc = exc
        self.writes = 0
        self.flushes = 0

    def write(self, data: bytes) -> int:
        self.writes += 1
        raise self.exc

    def writelines(self, lines) -> None:
        self.writes += 1
        raise self.exc

    def flush(self) -> None:
        self.flushes += 1
        raise self.exc


class _FakePipeStream:
    def __init__(self, exc: BaseException, fd: int = 99):
        self.exc = exc
        self._fd = fd
        self.buffer = _FakeRawBin(exc)
        self.writes = 0
        self.flushes = 0

    def fileno(self) -> int:
        return self._fd

    def write(self, s: str) -> int:
        self.writes += 1
        raise self.exc

    def writelines(self, lines) -> None:
        self.writes += 1
        raise self.exc

    def flush(self) -> None:
        self.flushes += 1
        raise self.exc


@pytest.mark.parametrize(
    "exc",
    [
        OSError(errno.EINVAL, "Invalid argument"),
        OSError(errno.EPIPE, "Broken pipe"),
        BrokenPipeError(errno.EPIPE, "Broken pipe"),
    ],
)
def test_safe_std_stream_survives_broken_pipe_on_print_and_redirect(monkeypatch, exc):
    redirected = []
    monkeypatch.setattr(cli, "_redirect_fd_to_devnull", lambda s: redirected.append(s))

    raw = _FakePipeStream(exc, fd=98)
    safe = cli._SafeStdStream(raw)

    # 模拟 favorites.py：`with contextlib.redirect_stdout(sys.stderr): print(...)`
    with contextlib.redirect_stdout(safe):
        print("[sync-favorites] 歇 60 秒再看下一篇", file=safe)
        print("stdout redirected line")
        safe.writelines(["a\n", "b\n"])
        safe.flush()
        safe.buffer.write(b"{}\n")
        safe.buffer.flush()

    assert redirected == [raw]
    assert safe._broken is True
    # 第一次写入断管后即切换到静默空操作，不再重复往坏管道里写
    assert raw.writes == 1


def test_safe_std_stream_preserves_non_pipe_oserror(monkeypatch):
    monkeypatch.setattr(cli, "_redirect_fd_to_devnull", lambda s: None)
    raw = _FakePipeStream(OSError(errno.ENOSPC, "No space left on device"), fd=97)
    safe = cli._SafeStdStream(raw)

    with pytest.raises(OSError) as ei:
        safe.write("hello\n")
    assert ei.value.errno == errno.ENOSPC


def test_guard_std_pipes_ignores_streams_without_fileno(monkeypatch):
    mem_out = io.StringIO()
    mem_err = io.StringIO()
    real_out = _FakePipeStream(OSError(errno.EINVAL, "Invalid argument"), fd=96)
    monkeypatch.setattr(sys, "stdout", mem_out)
    monkeypatch.setattr(sys, "stderr", mem_err)

    cli._guard_std_pipes()
    assert sys.stdout is mem_out
    assert sys.stderr is mem_err

    monkeypatch.setattr(sys, "stdout", real_out)
    cli._guard_std_pipes()
    assert isinstance(sys.stdout, cli._SafeStdStream)
    wrapped = sys.stdout
    cli._guard_std_pipes()
    assert sys.stdout is wrapped


def test_real_closed_os_pipe_does_not_crash():
    r_fd, w_fd = os.pipe()
    os.close(r_fd)
    fh = os.fdopen(w_fd, "w", encoding="utf-8", closefd=True)
    safe = cli._SafeStdStream(fh)
    try:
        # 关闭读端后写入/刷新在 Windows/POSIX 会触发 BrokenPipeError 或 EINVAL；均被安全接住
        with contextlib.redirect_stdout(safe):
            for i in range(5):
                print(f"[sync-favorites] keep running {i}", file=safe, flush=True)
    finally:
        try:
            fh.close()
        except OSError:
            pass


@pytest.mark.parametrize(
    "exc",
    [
        OSError(errno.EINVAL, "Invalid argument"),
        BrokenPipeError(errno.EPIPE, "Broken pipe"),
    ],
)
def test_dump_json_survives_broken_pipe(monkeypatch, exc):
    class _BrokenStdout:
        class _Buf:
            def write(self, _data: bytes) -> int:
                raise exc

            def flush(self) -> None:
                raise exc

        buffer = _Buf()

        def flush(self) -> None:
            pass

        def fileno(self) -> int:
            raise ValueError("no real fd in test")

    monkeypatch.setattr(sys, "stdout", _BrokenStdout())
    read.dump_json({"ok": True, "message": "测试标题"})
