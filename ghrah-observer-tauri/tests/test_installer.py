# SPDX-License-Identifier: Apache-2.0
"""对受信的本地安装器执行冷安装、重装、启动与停机验收。"""

import hashlib
import importlib.util
import json
import marshal
import os
import subprocess
from pathlib import Path
from urllib.request import ProxyHandler, build_opener

import pytest


def _checked_cache(source: Path, root: Path) -> Path:
    cache = Path(importlib.util.cache_from_source(str(source)))
    raw = cache.read_bytes()
    assert raw[:4] == importlib.util.MAGIC_NUMBER
    assert int.from_bytes(raw[4:8], "little") == 3
    assert raw[8:16] == importlib.util.source_hash(source.read_bytes())
    assert marshal.loads(raw[16:]).co_filename == str(source.relative_to(root))
    return cache


def _service_cache(current: Path) -> Path:
    venv = current / "env/.venv"
    return _checked_cache(
        venv / "lib/python3.15/site-packages/ghrah_service_manager/services.py", venv
    )


@pytest.mark.skipif(not os.getenv("GHRAH_DESKTOP_ROOT"), reason="需指定系统包内的程序目录")
def test_cold_install_and_reopen(tmp_path):
    root = Path(os.environ["GHRAH_DESKTOP_ROOT"]).resolve(strict=True)
    data = tmp_path / "user data"
    env = {"HOME": str(tmp_path), "XDG_DATA_HOME": str(data), "PATH": "/usr/bin:/bin"}

    def run(*args):
        return subprocess.check_output(args, env=env, cwd=tmp_path, timeout=210)

    files = json.loads((root / "bundle.json").read_bytes())["files"]
    (lib,) = (root / "python").glob("*/lib/python3.15")
    for source in (lib / "pathlib/__init__.py", lib / "site-packages/ghrah_toolchain/cli.py"):
        cache = _checked_cache(source, root)
        assert (
            files[cache.relative_to(root).as_posix()]
            == hashlib.sha256(cache.read_bytes()).hexdigest()
        )
    run(root / "ghrah-desktop", "--install")
    base = data / "ghrah-observer-desktop"
    launcher = root / "ghrah-desktop"
    current = base / "state/instances/desktop/current"
    original = current.lstat()
    cache = _service_cache(current)
    compiled_at = cache.stat().st_mtime_ns
    assert (current / "env/.venv/bin/python").resolve().is_relative_to(root / "python")
    assert json.loads(run(launcher, "--status"))["data"]["state"] == "stopped"
    assert not (data / "applications/org.ghrah.observer.desktop.desktop").exists()

    def connect():
        return json.loads(run(root / "bin/python", "-I", "-B", root / "runtime.py", "open"))["data"]

    try:
        first = connect()
        assert first["state"] == "running"
        url = first["addresses"]["observer"] + "/desktop"
        with build_opener(ProxyHandler({})).open(url, timeout=5) as response:
            assert response.status == 200 and response.url == url
        run(root / "ghrah-desktop", "--install")
        second = connect()
        assert first["pid"] == second["pid"]
        assert first["generation"] == second["generation"]
        assert current.lstat().st_ino == original.st_ino
        assert current.lstat().st_mtime_ns == original.st_mtime_ns
        assert cache.stat().st_mtime_ns == compiled_at
    finally:
        assert json.loads(run(launcher, "--stop"))["data"]["state"] == "stopped"
    try:
        restarted = connect()
        assert restarted["generation"] == first["generation"]
        assert restarted["state"] == "running"
    finally:
        assert json.loads(run(launcher, "--stop"))["data"]["state"] == "stopped"


@pytest.mark.skipif(
    not (os.getenv("GHRAH_DESKTOP_PREVIOUS") and os.getenv("GHRAH_DESKTOP_ROOT")),
    reason="需指定旧安装器和新包的程序目录",
)
def test_upgrade_retains_instance_and_snapshot(tmp_path):
    previous = Path(os.environ["GHRAH_DESKTOP_PREVIOUS"]).resolve(strict=True)
    root = Path(os.environ["GHRAH_DESKTOP_ROOT"]).resolve(strict=True)
    data = tmp_path / "user data"
    env = {"HOME": str(tmp_path), "XDG_DATA_HOME": str(data), "PATH": "/usr/bin:/bin"}

    def run(*args):
        return subprocess.check_output(args, env=env, cwd=tmp_path, timeout=360)

    run(previous, "--install-only")
    base = data / "ghrah-observer-desktop"
    inst = base / "state/instances/desktop"
    old = (inst / "current").resolve(strict=True)
    config = inst / "distro.toml"
    custom = config.read_bytes().replace(b"snapshot_keep = 3", b"snapshot_keep = 4")
    config.write_bytes(custom)
    doc = inst / "data/用户 文档.txt"
    doc.write_bytes(b"old user content")
    run(root / "ghrah-desktop", "--install")
    current = (inst / "current").resolve(strict=True)
    assert old != current and old.is_dir()
    _service_cache(current)
    assert config.read_bytes() == custom
    (snapshot,) = (inst / "snapshots").glob("*/META.toml")
    assert (
        (snapshot.parent / "data" / doc.name).read_bytes()
        == doc.read_bytes()
        == b"old user content"
    )
    python = (current / "env/.venv/bin/python").resolve()
    assert python.is_relative_to(root / "python")
    try:
        started = json.loads(run(root / "bin/python", "-I", "-B", root / "runtime.py", "open"))
        assert started["data"]["generation"] == current.name
        assert started["data"]["init"]["live"]
        assert config.read_bytes() == custom and doc.read_bytes() == b"old user content"
    finally:
        run(root / "ghrah-desktop", "--stop")
    run(root / "ghrah-desktop", "--install")
    assert list((inst / "snapshots").glob("*/META.toml")) == [snapshot]
