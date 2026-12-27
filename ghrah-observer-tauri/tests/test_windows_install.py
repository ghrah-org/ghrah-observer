# SPDX-License-Identifier: Apache-2.0
"""Windows 整包首装、升级预检和安装器错误传递。"""

import importlib.util
import json
import os
import socket
import subprocess
from pathlib import Path
from unittest.mock import Mock, call

import pytest

PACKAGING = Path(__file__).resolve().parents[1] / "packaging"


def _load(name):
    spec = importlib.util.spec_from_file_location(name, PACKAGING / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _status(phase, generation="old"):
    return {
        "data": {
            "state": phase,
            "generation": generation,
            "installation": {"state": "ready", "generation": generation},
        }
    }


@pytest.fixture
def setup(tmp_path):
    deploy = _load("windows_install")
    runtime = _load("runtime")
    app, stage, state = (tmp_path / name for name in ("app", "stage", "state"))
    stage.mkdir()
    (stage / "host.json").write_bytes(b"new")
    deploy._check_paths = Mock()
    deploy._verify = Mock()
    deploy._publish = Mock(side_effect=lambda stage, app, existing, apply: apply())
    deploy.time = Mock()
    deploy.time.monotonic.return_value = 1
    runtime.stop = Mock()
    runtime.install = Mock()
    runtime._cli = Mock()
    runtime.preview = Mock()
    psutil = Mock()
    psutil.process_iter.return_value = []
    return (
        deploy,
        runtime,
        app,
        lambda: deploy._deploy(stage, app, app / "python", state, runtime, psutil),
    )


def test_first_install_and_no_takeover_of_running_instance(setup):
    deploy, runtime, app, run = setup
    runtime.preview.return_value = None, None
    run()
    assert deploy._publish.call_args.args[2] is False
    runtime.install.assert_called_once()
    runtime.preview.return_value = _status("running"), "new"
    with pytest.raises(ValueError, match="原安装目录"):
        run()
    runtime.stop.assert_not_called()
    deploy._publish.assert_called_once()


@pytest.mark.parametrize(("before", "after"), [("starting", "running"), ("stopping", "stopped")])
def test_transient_state_is_rechecked_before_update(setup, before, after):
    deploy, runtime, app, run = setup
    app.mkdir()
    (app / "host.json").write_bytes(b"old")
    runtime.preview.side_effect = [(_status(before), "new"), (_status(after), "new")]
    runtime._cli.return_value = _status(after)
    run()
    assert runtime.preview.call_count == 2
    assert runtime.stop.call_count == int(after == "running")
    assert deploy._publish.call_args.args[2] is True
    runtime.install.assert_called_once()


@pytest.mark.parametrize("phase", ["starting", "stopping"])
def test_timeout_reports_phase_without_changing_files(setup, phase):
    deploy, runtime, app, run = setup
    runtime.preview.return_value = _status(phase), "new"
    deploy.time.monotonic.side_effect = [0, 16]
    with pytest.raises(ValueError, match=phase):
        run()
    deploy._publish.assert_not_called()
    runtime.stop.assert_not_called()
    assert not app.exists()


def test_changed_candidate_during_wait_is_rejected(setup):
    deploy, runtime, _, run = setup
    runtime.preview.side_effect = [(_status("stopping"), "new"), (_status("stopped"), "other")]
    runtime._cli.return_value = _status("stopped")
    with pytest.raises(ValueError, match="安装计划已改变"):
        run()
    deploy._publish.assert_not_called()


def test_failed_and_legacy_cannot_bypass_preflight(setup):
    deploy, runtime, _, run = setup
    runtime.preview.return_value = _status("legacy"), "new"
    with pytest.raises(ValueError, match="legacy"):
        run()
    runtime.preview.return_value = _status("failed"), "new"
    runtime.require_inactive = Mock(side_effect=ValueError("端口仍在监听"))
    with pytest.raises(ValueError, match="仍在监听"):
        run()
    deploy._publish.assert_not_called()
    runtime.stop.assert_not_called()


def test_failed_check_repeated_at_commit_and_reopen(tmp_path):
    runtime = _load("runtime")
    failure = _status("failed")
    runtime.preview = Mock(return_value=(failure, "new"))
    runtime.require_inactive = Mock()
    previous = _status("failed", "new")
    previous["data"]["generation"] = "old"
    live = _status("running", "new")
    live["data"].update(init={"live": True}, addresses={"observer": "http://127.0.0.1"})
    runtime._cli = Mock(side_effect=[_status("installed", "new"), previous, previous, live])
    runtime.os = Mock(name="windows")
    runtime.os.name = "nt"
    runtime.install(tmp_path, tmp_path / "python")
    assert runtime.connect(tmp_path) == live
    assert runtime.require_inactive.call_args_list == [
        call(tmp_path, failure),
        call(tmp_path, previous),
    ]
    assert runtime._cli.call_args == call(tmp_path, "start", "--version", "new")


def test_failed_session_with_real_toolchain(tmp_path):
    pytest.importorskip("ghrah_toolchain.instances", exc_type=ModuleNotFoundError)
    import psutil

    runtime = _load("runtime")
    root = tmp_path / "instances/desktop"
    root.mkdir(parents=True)
    record = root / ".session.json"
    session = {
        "schema": 1,
        "backend": "init",
        "token": "a" * 32,
        "state": "failed",
        "generation": "old",
        "pid": os.getpid(),
        "created": psutil.Process().create_time(),
    }
    record.write_text(json.dumps(session))
    with pytest.raises(ValueError, match="仍在运行"):
        runtime.require_inactive(tmp_path, _status("failed"))
    session["created"] = 1
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        url = f"http://127.0.0.1:{listener.getsockname()[1]}"
        session["init"] = {"services": {"observer": {"details": {"observer_url": url}}}}
        record.write_text(json.dumps(session))
        with pytest.raises(ValueError, match="仍在监听"):
            runtime.require_inactive(tmp_path, _status("failed"))
    runtime.require_inactive(tmp_path, _status("failed"))
    assert json.loads(record.read_bytes()) == session


def test_unicode_error_channel_and_recovery_hint(tmp_path):
    deploy = _load("windows_install")
    error = subprocess.CalledProcessError(1, "ghrah", stderr="实例正在切换状态，请先正常停机")
    error.add_note("请保留备份目录 D:/九夏/工作区")
    deploy._report(error, tmp_path, tmp_path)
    text = (tmp_path / "install-error.txt").read_text(encoding="utf-8")
    message = (tmp_path / "install-error.u16").read_text(encoding="utf-16-le")
    assert "请保留备份目录" in message and error.stderr in message
    assert message == " ".join(text.split())
    script = (PACKAGING / "windows.nsi").read_text(encoding="utf-8")
    assert "ExecToLog" not in script
    assert "FileReadUTF16LE" in script and "install-error.u16" in script
