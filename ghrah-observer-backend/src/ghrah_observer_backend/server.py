# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""Observer 的同源 HTTP 边界、本地桌面认证与目录通知。"""

import asyncio
import json
import os
import shutil
import sys
from contextlib import aclosing
from functools import partial
from pathlib import Path
from uuid import uuid4

from aiohttp import web

from .auth import COOKIE_NAME, AuthStore
from .auth_routes import NO_STORE, register_auth_routes, require_session
from .catalog import Program
from .desktop.adapter import Adapters
from .desktop.audit import TakeoverAuditStore, register_takeover_audit_routes
from .desktop.display import Displays
from .desktop.icons import DesktopIcons
from .desktop.sessions import DesktopSessionHub, register_desktop_session_routes
from .desktop.socket import serve_desktop
from .entity.context import RegistryError
from .gateway import dispatch, stream_room_transcript
from .registration import DEFAULT_REQUEST_BODY_BYTES
from .registry import Registry

_PICK_FOLDER_SCRIPT = """on run argv
    activate
    if (count of argv) > 0 then
        set targetDir to POSIX file (item 1 of argv)
        return POSIX path of (choose folder with prompt "选择项目文件夹" default location targetDir)
    else
        return POSIX path of (choose folder with prompt "选择项目文件夹")
    end if
end run
"""


def _host_home() -> Path:
    override = os.environ.get("GHRAH_DESKTOP_HOST_ROOT", "").strip()
    return Path(override).expanduser().resolve() if override else Path.home().resolve()


async def _host_locations(auth: AuthStore | None, request: web.Request) -> web.Response:
    _, failure = require_session(auth, request)
    if failure is not None:
        return failure
    home = _host_home()
    candidates: list[dict[str, str]] = []
    if home.is_dir():
        candidates.append({"label": "此计算机", "path": str(home)})
    for label, sub in (
        ("桌面", "Desktop"),
        ("文稿", "Documents"),
        ("工作区", "Workspace"),
        ("下载", "Downloads"),
    ):
        target = home / sub
        try:
            resolved = target.resolve(strict=True)
            if resolved.is_dir():
                candidates.append({"label": label, "path": str(resolved)})
        except OSError:
            continue
    return web.json_response(
        {"default_path": str(home) if home.is_dir() else "", "candidates": candidates},
        headers=NO_STORE,
    )


async def _pick_folder(
    auth: AuthStore | None, lock: asyncio.Lock, request: web.Request
) -> web.Response:
    _, failure = require_session(auth, request)
    if failure is not None:
        return failure
    initial_raw = ""
    try:
        payload = await request.json()
        if isinstance(payload, dict) and isinstance(payload.get("initial_path"), str):
            initial_raw = payload["initial_path"].strip()
    except Exception:
        pass
    override = os.environ.get("GHRAH_DESKTOP_PICK_FOLDER", "").strip()
    if override == "__CANCEL__":
        return web.json_response({"supported": True, "cancelled": True}, headers=NO_STORE)
    if override == "__UNSUPPORTED__":
        return web.json_response({"supported": False}, headers=NO_STORE)
    if override:
        try:
            chosen = Path(override).expanduser().resolve(strict=True)
        except OSError:
            return web.json_response(
                {"error": "INVALID_PATH", "message": "所选目录不存在或无法访问"},
                status=400,
                headers=NO_STORE,
            )
        if not chosen.is_dir():
            return web.json_response(
                {"error": "INVALID_PATH", "message": "所选路径不是有效目录"},
                status=400,
                headers=NO_STORE,
            )
        return web.json_response(
            {
                "supported": True,
                "cancelled": False,
                "path": str(chosen),
                "name": chosen.name or str(chosen),
            },
            headers=NO_STORE,
        )
    if lock.locked():
        return web.json_response(
            {"supported": True, "cancelled": True, "busy": True}, headers=NO_STORE
        )
    initial_dir: Path | None = None
    if initial_raw:
        try:
            candidate = Path(initial_raw).expanduser().resolve(strict=True)
            if candidate.is_dir():
                initial_dir = candidate
        except OSError:
            initial_dir = None
    async with lock:
        cmd: list[str] | None = None
        if sys.platform == "darwin":
            cmd = ["osascript", "-e", _PICK_FOLDER_SCRIPT]
            if initial_dir is not None:
                cmd.append(str(initial_dir))
        elif sys.platform.startswith("linux") and (
            os.environ.get("DISPLAY") or os.environ.get("WAYLAND_DISPLAY")
        ):
            zenity = shutil.which("zenity")
            if zenity:
                cmd = [zenity, "--file-selection", "--directory", "--title=选择项目文件夹"]
                if initial_dir is not None:
                    cmd.append(f"--filename={str(initial_dir).rstrip('/')}/")
        if cmd is None:
            return web.json_response({"supported": False}, headers=NO_STORE)
        proc: asyncio.subprocess.Process | None = None
        try:
            proc = await asyncio.create_subprocess_exec(
                *cmd,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.PIPE,
            )
            raw_out, raw_err = await asyncio.wait_for(proc.communicate(), timeout=180)
        except TimeoutError:
            if proc is not None and proc.returncode is None:
                proc.kill()
                await proc.wait()
            return web.json_response({"supported": True, "cancelled": True}, headers=NO_STORE)
        except OSError as exc:
            return web.json_response({"supported": False, "error": str(exc)}, headers=NO_STORE)
        out = raw_out.decode("utf-8", errors="replace").strip()
        err = raw_err.decode("utf-8", errors="replace").strip()
        if proc.returncode != 0:
            lowered = err.lower()
            if (
                "-128" in err
                or "user canceled" in lowered
                or "cancelled" in lowered
                or (sys.platform.startswith("linux") and proc.returncode == 1 and not err)
            ):
                return web.json_response({"supported": True, "cancelled": True}, headers=NO_STORE)
            return web.json_response(
                {"supported": False, "error": err or "系统文件夹选择器不可用"},
                headers=NO_STORE,
            )
        if not out:
            return web.json_response({"supported": True, "cancelled": True}, headers=NO_STORE)
        try:
            chosen = Path(out).expanduser().resolve(strict=True)
        except OSError:
            return web.json_response(
                {"error": "INVALID_PATH", "message": "所选目录不存在或无法访问"},
                status=400,
                headers=NO_STORE,
            )
        if not chosen.is_dir():
            return web.json_response(
                {"error": "INVALID_PATH", "message": "所选路径不是有效目录"},
                status=400,
                headers=NO_STORE,
            )
        return web.json_response(
            {
                "supported": True,
                "cancelled": False,
                "path": str(chosen),
                "name": chosen.name or str(chosen),
            },
            headers=NO_STORE,
        )


async def _browse_folders(auth: AuthStore | None, request: web.Request) -> web.Response:
    _, failure = require_session(auth, request)
    if failure is not None:
        return failure
    home = _host_home()
    raw_path = request.query.get("path", "").strip()
    show_hidden = request.query.get("show_hidden", "").strip() in {"1", "true"}
    try:
        target = Path(raw_path).expanduser().resolve(strict=True) if raw_path else home
    except OSError:
        return web.json_response(
            {"error": "INVALID_PATH", "message": "目录不存在或无法访问"},
            status=400,
            headers=NO_STORE,
        )
    if not target.is_dir():
        return web.json_response(
            {"error": "INVALID_PATH", "message": "所选路径不是有效目录"},
            status=400,
            headers=NO_STORE,
        )
    entries: list[dict[str, str]] = []
    try:
        for entry in target.iterdir():
            if not show_hidden and entry.name.startswith("."):
                continue
            try:
                if not entry.is_dir():
                    continue
                resolved = entry.resolve(strict=True)
            except OSError:
                continue
            entries.append({"name": entry.name, "path": str(resolved)})
    except PermissionError:
        return web.json_response(
            {"error": "ACCESS_DENIED", "message": "无权访问该目录"},
            status=403,
            headers=NO_STORE,
        )
    except OSError:
        return web.json_response(
            {"error": "INVALID_PATH", "message": "无法读取该目录内容"},
            status=400,
            headers=NO_STORE,
        )
    entries.sort(key=lambda item: item["name"].casefold())
    limit = 200
    parent = str(target.parent) if target.parent != target else None
    return web.json_response(
        {
            "path": str(target),
            "name": target.name or str(target),
            "parent": parent,
            "home": str(home) if home.is_dir() else "",
            "entries": entries[:limit],
            "truncated": len(entries) > limit,
        },
        headers=NO_STORE,
    )


def _check_schema(request: web.Request) -> None:
    if request.query.getall("schema", ["1"]) != ["1"]:
        raise web.HTTPBadRequest(text="目录只支持单个 schema=1")


async def _directory(
    registry: Registry, auth: AuthStore | None, request: web.Request
) -> web.Response:
    _, failure = require_session(auth, request)
    if failure is not None:
        return failure
    _check_schema(request)
    return web.json_response(registry.snapshot(), headers=NO_STORE)


async def _events(
    registry: Registry, auth: AuthStore | None, request: web.Request
) -> web.StreamResponse:
    _, failure = require_session(auth, request)
    if failure is not None:
        return failure
    _check_schema(request)
    token = request.cookies.get(COOKIE_NAME)
    response = web.StreamResponse(
        headers={"Content-Type": "text/event-stream", "Cache-Control": "no-store"}
    )
    await response.prepare(request)
    try:
        async with aclosing(registry.snapshots()) as snapshots:
            async for snapshot in snapshots:
                if auth is not None and auth.authenticate(token) is None:
                    break
                if snapshot is None:
                    await response.write(b": heartbeat\n\n")
                else:
                    await response.write(f"data: {json.dumps(snapshot)}\n\n".encode())
    except ConnectionError, OSError:
        pass
    return response


# 仅允许发行图库里的只读文件。个人壁纸不经过服务端。
_WALLPAPERS = {
    f"wall-{name}{size}.webp"
    for name in (
        "blue-mystic",
        "pink-house",
        "i-see-stars",
        "morning-at-sea",
        "nature-mirror",
        "phare-du-petit-minou",
    )
    for size in ("", "-small")
} | {"wallpapers.json", "CC0-1.0.txt"}


def application(
    registry: Registry,
    shell: Path,
    theme_css: Path | None = None,
    auth: AuthStore | None = None,
    *,
    lenders: frozenset[str] = frozenset(),
    tabbed: frozenset[str] = frozenset(),
    adapters: Adapters | None = None,
    programs: Adapters | None = None,
    audit: TakeoverAuditStore | None = None,
    program_icons: dict[str, bytes] | None = None,
    borrow_hosts: frozenset[str] = frozenset(),
    borrow_programs: frozenset[str] = frozenset(),
) -> web.Application:
    """提供 Web 壳、组件产物、目录、桌面通道、本地认证和动态路由。"""
    app = web.Application(client_max_size=DEFAULT_REQUEST_BODY_BYTES)
    revalidate = {"Cache-Control": "no-cache"}

    async def index(_request: web.Request) -> web.FileResponse:
        return web.FileResponse(shell / "index.html", headers=revalidate)

    async def theme(_request: web.Request) -> web.StreamResponse:
        if theme_css is None:
            return web.Response(text="", content_type="text/css")
        return web.FileResponse(theme_css, headers={**revalidate, "Content-Type": "text/css"})

    async def static(request: web.Request) -> web.FileResponse:
        asset = request.match_info["asset"]
        if asset in _WALLPAPERS:
            target = shell / asset
            if target.is_symlink() or not target.is_file():
                raise web.HTTPNotFound()
            return web.FileResponse(target, headers=revalidate)
        if asset not in {"app.js", "style.css", "vue.js"}:
            raise web.HTTPNotFound()
        return web.FileResponse(shell / asset, headers=revalidate)

    async def module(request: web.Request) -> web.FileResponse:
        item = registry.visible(request.match_info["component"])
        if (
            item is None
            or item.component in registry.applications.incompatible
            or request.match_info["asset"] not in (item.module_asset, item.module)
        ):
            raise web.HTTPNotFound()
        try:
            path = registry.artifacts.path(item.component, item.module)
        except RegistryError as exc:
            raise web.HTTPNotFound() from exc
        return web.FileResponse(path, headers=revalidate)

    displays = Displays()
    session_hub = DesktopSessionHub()
    bindings = dict(adapters or {})
    launchers = []
    for title, adapter in (programs or {}).items():
        program = Program(uuid4().hex, title)
        launchers.append(program)
        bindings[program.publication] = adapter
    icons = DesktopIcons(
        registry,
        {
            p.publication: program_icons[p.title]
            for p in launchers
            if program_icons and p.title in program_icons
        },
    )

    async def icon(request: web.Request) -> web.Response:
        image = icons.visible().get(request.match_info["publication"])
        if image is None:
            raise web.HTTPNotFound()
        return web.Response(
            body=image,
            content_type="image/svg+xml",
            headers={
                "Content-Security-Policy": "default-src 'none'; sandbox",
                "X-Content-Type-Options": "nosniff",
                "Cross-Origin-Resource-Policy": "same-origin",
                "Cache-Control": "private, no-cache",
            },
        )

    register_auth_routes(app, auth)
    register_takeover_audit_routes(app, auth, audit or TakeoverAuditStore())
    register_desktop_session_routes(app, auth, session_hub)
    pick_lock = asyncio.Lock()
    app.router.add_get("/observer/desktop/icons/{publication}", icon)
    app.router.add_get("/observer/desktop/host-locations", partial(_host_locations, auth))
    app.router.add_post("/observer/desktop/pick-folder", partial(_pick_folder, auth, pick_lock))
    app.router.add_get("/observer/desktop/browse-folders", partial(_browse_folders, auth))
    app.router.add_get("/observer/display/v1", partial(displays.serve, auth=auth))
    app.router.add_get(
        "/observer/desktop/v1",
        partial(
            serve_desktop,
            registry=registry,
            lenders=lenders,
            tabbed=tabbed,
            adapters=bindings,
            programs=tuple(launchers),
            icons=icons,
            displays=displays,
            auth=auth,
            hub=session_hub,
            borrow_hosts=borrow_hosts,
            borrow_programs=borrow_programs,
        ),
    )
    app.router.add_get("/desktop", index)
    app.router.add_get("/", index)
    app.router.add_get("/shell/theme.css", theme)
    app.router.add_get("/shell/{asset}", static)
    app.router.add_get("/components/{component}/{asset}", module)
    app.router.add_get("/observer/directory", partial(_directory, registry, auth))
    app.router.add_get("/observer/events", partial(_events, registry, auth))
    app.router.add_get(
        "/api/project-room/stream", partial(stream_room_transcript, registry, auth=auth)
    )
    app.router.add_route("*", "/api/{path:.+}", partial(dispatch, registry, auth=auth))
    return app
