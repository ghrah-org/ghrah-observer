# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""验证 Observer /api/project-room/stream SSE 鉴权与实时推送变更。"""

from __future__ import annotations

import json
from contextlib import contextmanager
from types import SimpleNamespace

import pytest
from aiohttp.test_utils import TestClient, TestServer
from ghrah_observer_backend.auth import AuthStore
from ghrah_observer_backend.server import application


class _FakeTargets:
    def __init__(self, snapshots: list[dict]) -> None:
        self._snapshots = snapshots
        self.calls: list[tuple[str, dict]] = []

    @contextmanager
    def borrow(self, _pub_id: str):
        async def call(action: str, args: dict, *, timeout_ms: int | None = None):
            self.calls.append((action, dict(args)))
            idx = min(len(self.calls) - 1, len(self._snapshots) - 1)
            return SimpleNamespace(value=self._snapshots[idx], effect="NO_EFFECT")

        yield call


class _FakeRegistry:
    def __init__(self, snapshots: list[dict]) -> None:
        self.assets: dict[str, object] = {}
        self.targets = _FakeTargets(snapshots)
        self._pub = SimpleNamespace(
            publication_id="pub-1",
            target="/scheme/project/default/browser",
        )
        self._route = SimpleNamespace(action="room_chat_read", timeout_ms=5000)

    def route(self, method: str, path: str):
        if method == "POST" and path == "/api/project-room/transcript":
            return self._pub, self._route
        return None


@pytest.mark.asyncio
async def test_room_stream_requires_auth_and_pushes_preview_deltas(tmp_path) -> None:
    shell = tmp_path / "shell"
    shell.mkdir()
    (shell / "index.html").write_text("ok", encoding="utf-8")
    auth = AuthStore(tmp_path / "auth.sqlite3")
    reg = _FakeRegistry(
        [
            {
                "turns": [
                    {
                        "turn_id": "t1",
                        "state": "processing",
                        "preview": {"seq": 1, "text": "第一段", "reasoning": "", "tool_names": []},
                    }
                ]
            },
            {
                "turns": [
                    {
                        "turn_id": "t1",
                        "state": "completed",
                        "reply": {"message_id": "m1", "text": "第一段完整回复"},
                    }
                ]
            },
        ]
    )
    app = application(reg, shell, auth=auth)
    try:
        async with TestClient(TestServer(app)) as client:
            # 未登录拒绝
            unauth = await client.get("/api/project-room/stream?project_id=p1&room_id=r1")
            assert unauth.status == 401

            # 创建管理员登录
            reg_resp = await client.post(
                "/observer/auth/register",
                json={"username": "admin", "password": "password123"},
            )
            assert reg_resp.status == 200

            # 建立 SSE 连接，应顺序收到两帧不同快照（processing 预览 -> completed 终态）
            async with client.get("/api/project-room/stream?project_id=p1&room_id=r1") as resp:
                assert resp.status == 200
                assert resp.content_type == "text/event-stream"
                received: list[dict] = []
                event_name = ""
                async for raw in resp.content:
                    line = raw.decode("utf-8").strip()
                    if line.startswith("event:"):
                        event_name = line.split(":", 1)[1].strip()
                    elif line.startswith("data:") and event_name == "transcript":
                        received.append(json.loads(line.split(":", 1)[1].strip()))
                        if len(received) >= 2:
                            break
            assert received[0]["turns"][0]["preview"]["text"] == "第一段"
            assert received[1]["turns"][0]["state"] == "completed"
            assert "_actor" in reg.targets.calls[0][1]
    finally:
        auth.close()
