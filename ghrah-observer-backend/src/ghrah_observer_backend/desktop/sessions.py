# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""按用户隔离的活跃桌面会话注册表，供服务端读取拓扑并向实时桌面派发协议命令。"""

from __future__ import annotations

import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any

from aiohttp import web

from ..auth import AuthStore
from ..auth_routes import NO_STORE, require_session
from .protocol import encode
from .state import Desktop

type DispatchFn = Callable[[str], Awaitable[dict[str, Any]]]


@dataclass(frozen=True, slots=True)
class ActiveDesktopSession:
    """单条活跃 /desktop WebSocket 会话的服务端句柄。"""

    desktop_id: str
    owner_user_id: str
    desktop: Desktop
    dispatch_command: DispatchFn


class DesktopSessionHub:
    """维护当前在线的桌面会话，严格按登录用户隔离查询与命令派发。"""

    def __init__(self) -> None:
        self._sessions: dict[str, ActiveDesktopSession] = {}

    def register(self, session: ActiveDesktopSession) -> None:
        """登记新建立的桌面 WebSocket 会话。"""
        self._sessions[session.desktop_id] = session

    def unregister(self, desktop_id: str) -> None:
        """连接关闭、锁屏或退出时注销桌面会话。"""
        self._sessions.pop(desktop_id, None)

    def list_for_user(self, owner_user_id: str) -> list[dict[str, Any]]:
        """返回指定用户当前在线的全部桌面会话快照摘要。"""
        items: list[dict[str, Any]] = []
        for session in self._sessions.values():
            if session.owner_user_id != owner_user_id:
                continue
            snap = encode(session.desktop.snapshot())
            items.append(
                {
                    "desktop": session.desktop_id,
                    "catalog": snap["catalog"],
                    "revision": snap["revision"],
                    "apps": snap["apps"],
                    "surfaces": snap["surfaces"],
                    "slots": snap["slots"],
                    "applications": snap["applications"],
                    "loans": snap["loans"],
                    "lenders": snap["lenders"],
                    "hosts": snap.get("hosts", []),
                }
            )
        return items

    def get(self, desktop_id: str) -> ActiveDesktopSession | None:
        """按桌面标识查找活跃会话。"""
        return self._sessions.get(desktop_id)


def _owner(user: dict[str, Any] | None) -> str:
    return str(user["user_id"]) if user is not None else "anonymous"


def register_desktop_session_routes(
    app: web.Application, auth: AuthStore | None, hub: DesktopSessionHub
) -> None:
    """注册同源桌面会话查询与受控跨窗命令派发接口。"""

    async def list_sessions(request: web.Request) -> web.Response:
        user, failure = require_session(auth, request)
        if failure is not None:
            return failure
        return web.json_response({"items": hub.list_for_user(_owner(user))}, headers=NO_STORE)

    async def run_command(request: web.Request) -> web.Response:
        user, failure = require_session(auth, request)
        if failure is not None:
            return failure
        desktop_id = request.match_info["desktop_id"]
        session = hub.get(desktop_id)
        if session is None:
            return web.json_response(
                {"error": "NOT_FOUND", "message": "目标桌面会话不存在或已断开"},
                status=404,
                headers=NO_STORE,
            )
        if session.owner_user_id != _owner(user):
            return web.json_response(
                {"error": "ACCESS_DENIED", "message": "无权操作其他用户的桌面会话"},
                status=403,
                headers=NO_STORE,
            )
        try:
            body = await request.json()
        except ValueError:
            return web.json_response(
                {"error": "INVALID_ARGUMENT", "message": "请求体必须为 JSON 对象"},
                status=400,
                headers=NO_STORE,
            )
        if not isinstance(body, dict) or not isinstance(body.get("action"), str):
            return web.json_response(
                {"error": "INVALID_ARGUMENT", "message": "缺少有效的桌面命令 action"},
                status=400,
                headers=NO_STORE,
            )
        snap = session.desktop.snapshot()
        payload = {
            **body,
            "desktop": desktop_id,
            "request": body.get("request", snap.revision + 1),
            "catalog": body.get("catalog", snap.catalog.revision),
            "revision": body.get("revision", snap.revision),
        }
        result = await session.dispatch_command(json.dumps(payload, ensure_ascii=False))
        receipt = result.get("receipt") or {}
        if receipt.get("error") is not None:
            code = receipt["error"]
            status = 409 if code == "STALE_REVISION" else 400
            return web.json_response(
                {"error": code, "snapshot": result}, status=status, headers=NO_STORE
            )
        return web.json_response({"snapshot": result}, headers=NO_STORE)

    app.router.add_get("/observer/desktop/sessions", list_sessions)
    app.router.add_post("/observer/desktop/sessions/{desktop_id}/command", run_command)
