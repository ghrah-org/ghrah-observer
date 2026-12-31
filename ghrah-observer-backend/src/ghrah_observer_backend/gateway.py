# SPDX-License-Identifier: Apache-2.0
"""转发已发布的业务操作，读取请求后再次检查原路由资格。"""

import asyncio
import json
from time import monotonic

from aiohttp import web

from .auth import COOKIE_NAME, AuthStore, actor_payload
from .auth_routes import check_origin, require_session
from .entity.gateway import ForwardError
from .entity.publication import Publication
from .http_errors import error, failure
from .registry import Registry
from .uploads import upload

_ACTIVE_STATES = frozenset({"pending", "processing", "pausing", "resume_queued"})
_ACTIVE_POLL_S = 0.09
_IDLE_POLL_S = 0.65
_HEARTBEAT_S = 15.0


def _encode(value: object) -> str:
    return json.dumps(value, allow_nan=False)


def _accepts_actor(publication: Publication) -> bool:
    return (
        publication.target is not None
        and publication.target.startswith("/scheme/project/")
        and publication.target.endswith("/browser")
    )


async def _arguments(request: web.Request, limit: int) -> dict[str, object] | web.Response:
    try:
        body = await request.clone(client_max_size=limit).read()
    except web.HTTPRequestEntityTooLarge:
        return error("INVALID_ARGUMENT", 413)
    if not body:
        return {}
    if request.content_type != "application/json":
        return error("INVALID_ARGUMENT", 415)
    try:
        arguments = json.loads(body.decode("utf-8"))
        if not isinstance(arguments, dict):
            return error("INVALID_ARGUMENT", 400)
        json.dumps(arguments, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except ValueError, RecursionError:
        return error("INVALID_ARGUMENT", 400)
    return arguments


async def dispatch(
    registry: Registry, request: web.Request, *, auth: AuthStore | None = None
) -> web.Response:
    """调用仍有效的发布句柄，结束时归还在途引用。"""
    user, auth_failure = require_session(auth, request)
    if auth_failure is not None:
        return auth_failure
    match = registry.route(request.method, request.path)
    if match is None:
        return error("ROUTE_UNAVAILABLE", 404)
    publication, route = match
    arguments: dict[str, object] = {}
    if request.method == "POST":
        if (rejected := check_origin(request)) is not None:
            return rejected
        if route.upload is None:
            parsed = await _arguments(request, route.request_body_bytes)
            if isinstance(parsed, web.Response):
                return parsed
            if "_actor" in parsed:
                return error("INVALID_ARGUMENT", 400)
            arguments = parsed
    current = registry.route(request.method, request.path)
    if current is None or current[0] is not publication or current[1] is not route:
        return error("ROUTE_UNAVAILABLE", 404)
    actor = actor_payload(user) if user is not None and _accepts_actor(publication) else None
    if actor is not None and route.upload is None:
        arguments = {**arguments, "_actor": actor}
    with registry.targets.borrow(publication.publication_id) as call:
        try:
            if route.upload is not None:
                result = await upload(request, registry, publication, route, call, actor=actor)
            else:
                result = await call(route.action, arguments, timeout_ms=route.timeout_ms)
            try:
                return web.json_response(result.value, dumps=_encode)
            except ValueError, TypeError, RecursionError:
                return failure(ForwardError("PROTOCOL_ERROR", result.effect))
        except ForwardError as exc:
            return failure(exc)


def _has_active_turn(value: object) -> bool:
    if not isinstance(value, dict):
        return False
    turns = value.get("turns")
    if not isinstance(turns, list):
        return False
    return any(isinstance(t, dict) and t.get("state") in _ACTIVE_STATES for t in turns)


async def stream_room_transcript(
    registry: Registry, request: web.Request, *, auth: AuthStore | None = None
) -> web.StreamResponse:
    """以 SSE 推送 Room 对话与活动轮次流式预览，复用同一路由授权与主体上下文。"""
    user, auth_failure = require_session(auth, request)
    if auth_failure is not None:
        return auth_failure
    project_id = request.query.get("project_id", "").strip()
    room_id = request.query.get("room_id", "").strip()
    if not project_id or not room_id:
        return error("INVALID_ARGUMENT", 400)
    match = registry.route("POST", "/api/project-room/transcript")
    if match is None:
        return error("ROUTE_UNAVAILABLE", 404)

    token = request.cookies.get(COOKIE_NAME)
    response = web.StreamResponse(
        headers={
            "Content-Type": "text/event-stream",
            "Cache-Control": "no-store",
            "X-Accel-Buffering": "no",
        }
    )
    await response.prepare(request)
    last_payload: str | None = None
    last_sent = monotonic()
    try:
        while True:
            if auth is not None:
                state = auth.authenticate_session(token)
                if state is None:
                    await response.write(b'event: auth\ndata: {"code":"UNAUTHENTICATED"}\n\n')
                    break
                user, locked = state
                if locked:
                    await response.write(b'event: auth\ndata: {"code":"SESSION_LOCKED"}\n\n')
                    break
            current = registry.route("POST", "/api/project-room/transcript")
            if current is None:
                await response.write(b'event: error\ndata: {"code":"ROUTE_UNAVAILABLE"}\n\n')
                break
            publication, route = current
            args: dict[str, object] = {"project_id": project_id, "room_id": room_id}
            if user is not None and _accepts_actor(publication):
                args["_actor"] = actor_payload(user)
            try:
                with registry.targets.borrow(publication.publication_id) as call:
                    result = await call(route.action, args, timeout_ms=route.timeout_ms)
            except ForwardError as exc:
                await response.write(
                    f"event: error\ndata: {_encode({'code': exc.code})}\n\n".encode()
                )
                break
            encoded = _encode(result.value)
            now = monotonic()
            if encoded != last_payload:
                await response.write(f"event: transcript\ndata: {encoded}\n\n".encode())
                last_payload = encoded
                last_sent = now
            elif now - last_sent >= _HEARTBEAT_S:
                await response.write(b": heartbeat\n\n")
                last_sent = now
            await asyncio.sleep(_ACTIVE_POLL_S if _has_active_turn(result.value) else _IDLE_POLL_S)
    except ConnectionError, OSError, asyncio.CancelledError:
        pass
    return response
