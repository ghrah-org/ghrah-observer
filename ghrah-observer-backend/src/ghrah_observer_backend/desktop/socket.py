# SPDX-License-Identifier: Apache-2.0
"""同一连接串行提交目录、浏览器命令和受信适配器事实。"""

import asyncio
from contextlib import nullcontext
from dataclasses import replace

from aiohttp import WSMsgType, web

from ..auth import COOKIE_NAME, AuthStore
from ..auth_routes import require_session
from ..catalog import Program
from ..registry import Registry
from .adapter import Adapters, Bindings
from .display import Displays
from .icons import DesktopIcons
from .native import NativeFact, NativeSession, Signal
from .protocol import MissingRequestError, dispatch, encode
from .sessions import ActiveDesktopSession, DesktopSessionHub
from .state import Desktop

MAX_PENDING = 16
SEND_TIMEOUT = 10


async def serve_desktop(
    request: web.Request,
    registry: Registry,
    *,
    lenders: frozenset[str],
    adapters: Adapters,
    programs: tuple[Program, ...],
    displays: Displays,
    icons: DesktopIcons | None = None,
    auth: AuthStore | None = None,
    hub: DesktopSessionHub | None = None,
    tabbed: frozenset[str] = frozenset(),
    borrow_hosts: frozenset[str] = frozenset(),
    borrow_programs: frozenset[str] = frozenset(),
) -> web.StreamResponse:
    """一个连接一张桌面。会话状态变化即推送，锁屏或登出时立即关闭连接。"""
    if request.headers.get("Origin") != f"{request.scheme}://{request.host}":
        raise web.HTTPForbidden()
    user, failure = require_session(auth, request)
    if failure is not None:
        return failure
    owner_user_id = str(user["user_id"]) if user is not None else "anonymous"
    token = request.cookies.get(COOKIE_NAME)
    socket = web.WebSocketResponse(heartbeat=20, max_msg_size=4096)
    await socket.prepare(request)
    close_code = 1000
    catalog = replace(registry.catalog(), programs=programs)
    native = frozenset(catalog.roots.intersection(adapters))
    desktop = Desktop(
        catalog,
        lenders=lenders,
        applications=registry.applications,
        tabbed=tabbed,
        native_entries=native,
        borrow_hosts=borrow_hosts,
        borrow_programs=borrow_programs,
    )
    outgoing: asyncio.Queue[dict[str, object]] = asyncio.Queue(maxsize=MAX_PENDING)

    def enqueue(payload: dict[str, object]) -> None:
        # 旧壳严格检查快照字段。仅在新壳主动请求时附上有图标的发布号。
        if icons is not None and request.query.get("icons") == "1" and (available := icons.visible()):
            payload["icons"] = sorted(available)
        outgoing.put_nowait(payload)

    async def send() -> None:
        while True:
            payload = await outgoing.get()
            try:
                async with asyncio.timeout(SEND_TIMEOUT):
                    await socket.send_json(payload)
            except TimeoutError:
                await socket.close(code=1013)
                return

    async def update(
        *,
        message: str | None = None,
        event: tuple[str, NativeFact] | None = None,
        external: bool = False,
    ) -> dict[str, object] | None:
        # 同一事件循环内从读取到入队不挂起。满队列时先停止接纳，不覆盖旧回执。
        if socket.closed:
            return None
        if outgoing.full():
            writer.cancel()
            await socket.close(code=1013)
            return None
        before = desktop.snapshot()
        desktop.reconcile(replace(registry.catalog(), programs=programs))
        failure = None
        if event is not None:
            instance, fact = event
            session = desktop.snapshot().session(instance)
            if session is not None:
                error = desktop.observe(instance, fact)
                if error is None and fact is Signal.START_FAILED:
                    failure = next(a.entry for a in before.topology.instances if a.id == instance)
        receipt = dispatch(desktop, message) if message is not None else None
        snapshot = desktop.snapshot()
        if receipt is None and snapshot is before:
            return None
        bindings.sync(snapshot)
        streams = bindings.streams()
        encoded = encode(snapshot, receipt, launch_failed=failure, streams=streams)
        if external:
            # 外部服务端命令不携带浏览器侧请求回执，仅在结构更新时向浏览器推送新快照。
            if snapshot is not before:
                enqueue(encode(snapshot, None, launch_failed=failure, streams=streams))
            return encoded
        enqueue(encoded)
        return encoded

    async def dispatch_external(message: str) -> dict[str, object]:
        result = await update(message=message, external=True)
        return result if result is not None else encode(desktop.snapshot())

    async def report(instance: str, fact: NativeFact) -> NativeSession | None:
        await update(event=(instance, fact))
        return desktop.snapshot().session(instance)

    with (
        registry.changes() as changed,
        auth.session_changes() if auth is not None else nullcontext() as auth_changed,
    ):

        async def publish() -> None:
            while True:
                await changed.wait()
                changed.clear()
                await update()

        async def guard_auth() -> None:
            if auth is None or auth_changed is None:
                return
            while True:
                await auth_changed.wait()
                auth_changed.clear()
                state = auth.authenticate_session(token)
                if state is None:
                    await socket.close(code=4401)
                    return
                if state[1]:
                    await socket.close(code=4423)
                    return

        desktop_id = desktop.snapshot().topology.root
        if hub is not None:
            hub.register(
                ActiveDesktopSession(desktop_id, owner_user_id, desktop, dispatch_external)
            )
        try:
            async with asyncio.TaskGroup() as tasks:
                bindings = Bindings(adapters, report, tasks, displays)
                enqueue(encode(desktop.snapshot()))
                writer = tasks.create_task(send())
                watcher = tasks.create_task(publish())
                auth_watcher = tasks.create_task(guard_auth()) if auth is not None else None
                try:
                    async for message in socket:
                        if message.type != WSMsgType.TEXT:
                            close_code = 1008
                            break
                        if auth is not None:
                            state = auth.authenticate_session(token)
                            if state is None or state[1]:
                                close_code = 4423 if state else 4401
                                break
                        try:
                            await update(message=message.data)
                        except MissingRequestError:
                            close_code = 1008
                            break
                finally:
                    watcher.cancel()
                    writer.cancel()
                    if auth_watcher is not None:
                        auth_watcher.cancel()
                    bindings.close()
        except* ConnectionError:
            pass
        finally:
            if hub is not None:
                hub.unregister(desktop_id)
            await socket.close(code=close_code)
    return socket
