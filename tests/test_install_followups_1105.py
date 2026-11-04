"""1105（GPT 审查 B1 / B3）：首次登录等读取服务准备好；两个库同时装读取组件共用一把锁。不出网、不起进程。"""
from __future__ import annotations

import subprocess
import time
import zipfile

import pytest

from link_brain import procs, storage
from link_brain.sources.xiaohongshu import accounts
from link_brain.sources.xiaohongshu import reader_install as ri


class _Api:
    def __init__(self, down_for: int):
        self.calls = []
        self.down_for = down_for

    def __call__(self, method, route, *, timeout=45, body=None):
        self.calls.append((method, route, timeout))
        if len(self.calls) <= self.down_for:
            raise accounts.ReaderError("DISCONNECTED")
        return {"state": "idle"}


def _fake_exe(tmp_path, monkeypatch):
    exe = tmp_path / "fake-lbr.exe"
    exe.write_bytes(b"")
    monkeypatch.setenv("LINK_BRAIN_XHS_EXE", str(exe))
    monkeypatch.setenv("LINK_BRAIN_HOME", str(tmp_path / "lbhome"))
    return exe


def test_login_wait_is_long_only_before_the_browser_exists(tmp_path, monkeypatch):
    """第一次点登录：读取服务要先下载内置浏览器，等 300 秒；浏览器目录已经在了照旧 40 秒。"""
    monkeypatch.setenv("XHS_PROFILE_DIR", str(tmp_path / "profile"))
    assert accounts.first_launch() is True
    assert accounts.login_wait_s() == 300.0
    (tmp_path / "profile").mkdir()
    assert accounts.first_launch() is False
    assert accounts.login_wait_s() == 40.0


def test_ensure_reader_keeps_waiting_after_recent_spawn_when_asked_to_wait_long(tmp_path, monkeypatch):
    """几分钟前刚拉起、还没应答：登录（wait>40）在这里等它应答，不再立刻报 DISCONNECTED；后台的短等调用照旧立刻报；都不再拉起。"""
    _fake_exe(tmp_path, monkeypatch)
    monkeypatch.setattr(accounts.time, "sleep", lambda s: None)
    spawned = []
    monkeypatch.setattr(procs, "spawn_detached", lambda *a, **k: spawned.append(a))
    monkeypatch.setattr(subprocess, "Popen", lambda *a, **k: (_ for _ in ()).throw(AssertionError("不许 Popen")))
    accounts.home().mkdir(parents=True, exist_ok=True)
    accounts._spawn_stamp().write_text(str(time.time()), "utf-8")   # 刚拉起过
    api = _Api(down_for=3)
    monkeypatch.setattr(accounts, "api", api)
    assert accounts.ensure_reader(wait=300) == {"state": "idle"}
    assert spawned == [], "拉起间隔内不再拉起"
    assert len(api.calls) == 4, "第一次探测 + 等它应答的轮询"
    api2 = _Api(down_for=99)
    monkeypatch.setattr(accounts, "api", api2)
    with pytest.raises(accounts.ReaderError) as exc:
        accounts.ensure_reader()   # 默认 40 秒的后台调用：照旧立刻报
    assert exc.value.code == "DISCONNECTED"
    assert len(api2.calls) == 1


def _env(tmp_path, monkeypatch):
    home = tmp_path / "lbhome"
    home.mkdir(exist_ok=True)
    monkeypatch.setenv("LINK_BRAIN_HOME", str(home))
    monkeypatch.setenv("LINK_BRAIN_XHS_TOOL_DIR", str(tmp_path / "no-tools"))
    monkeypatch.delenv("LINK_BRAIN_XHS_EXE", raising=False)
    return home


def _pkg(tmp_path, files):
    pkg = tmp_path / "reader-pkg.zip"
    with zipfile.ZipFile(pkg, "w") as zf:
        for name, data in files.items():
            zf.writestr(name, data)
    return pkg.as_uri(), ri.sha256_of(pkg)


def test_reader_install_takes_shared_lock_and_reuses_the_other_vaults_install(tmp_path, monkeypatch):
    """装之前没有读取组件、拿到锁时已经有了 = 另一个库刚装好：直接复用，不再下载解压。"""
    home = _env(tmp_path, monkeypatch)
    url, sha = _pkg(tmp_path, {"link-brain-reader.exe": b"EXE"})
    seen = []
    real_lock = storage.file_lock

    def lock(name, wait_s=0, *, owner="", **kw):
        seen.append((name, wait_s))
        if name == "setup-reader":   # 「前者」在锁里装好了
            (home / "bin").mkdir(parents=True, exist_ok=True)
            (home / "bin" / "link-brain-reader.exe").write_bytes(b"BY-OTHER")
        return real_lock(name, wait_s, owner=owner, **kw)
    monkeypatch.setattr(storage, "file_lock", lock)
    out = ri.install(url=url, sha256=sha)
    assert out["ok"] is True and "另一个库" in out["message"]
    assert (home / "bin" / "link-brain-reader.exe").read_bytes() == b"BY-OTHER", "没有重装覆盖"
    assert ("setup-reader", ri.INSTALL_LOCK_WAIT_S) in seen, "跨库一把锁、等前者装完"


def test_reader_install_reports_busy_when_lock_never_frees(tmp_path, monkeypatch):
    _env(tmp_path, monkeypatch)
    url, sha = _pkg(tmp_path, {"link-brain-reader.exe": b"EXE"})

    def lock(name, wait_s=0, *, owner="", **kw):
        raise storage.LockBusy(name, {"owner": "另一个库"})
    monkeypatch.setattr(storage, "file_lock", lock)
    out = ri.install(url=url, sha256=sha)
    assert out["ok"] is False and out["code"] == "TRANSIENT.BUSY"
    assert not (tmp_path / "lbhome" / "bin").exists(), "没拿到锁就不动 bin"
