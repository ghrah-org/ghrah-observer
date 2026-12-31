# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""Observer 桌面层本地认证、锁屏与账号设置的同源 HTTP 路由。"""

import json

from aiohttp import web

from .auth import COOKIE_NAME, AuthStore
from .auth_validation import AuthError
from .http_errors import error as _error
from .registration import DEFAULT_REQUEST_BODY_BYTES

NO_STORE = {"Cache-Control": "no-store"}


def check_origin(request: web.Request) -> web.Response | None:
    """校验 POST 请求的同源 Origin 请求头。"""
    origin = request.headers.get("Origin")
    if origin and origin != f"{request.scheme}://{request.host}":
        return _error("INVALID_ORIGIN", 403)
    return None


def require_session(
    auth: AuthStore | None, request: web.Request
) -> tuple[dict | None, web.Response | None]:
    """校验桌面会话是否已登录且未锁定，失败时返回 401 或 423。"""
    if auth is None:
        return None, None
    state = auth.authenticate_session(request.cookies.get(COOKIE_NAME))
    if state is None:
        return None, _error("UNAUTHENTICATED", 401)
    user, locked = state
    if locked:
        return None, _error("SESSION_LOCKED", 423)
    return user, None


async def _read_json_object(
    request: web.Request, max_bytes: int = DEFAULT_REQUEST_BODY_BYTES
) -> tuple[dict | None, web.Response | None]:
    try:
        body = await request.clone(client_max_size=max_bytes).read()
    except web.HTTPRequestEntityTooLarge:
        return None, _error("INVALID_ARGUMENT", 413)
    if not body:
        return None, _error("INVALID_ARGUMENT", 400)
    if request.content_type != "application/json":
        return None, _error("INVALID_ARGUMENT", 415)
    try:
        parsed = json.loads(body.decode("utf-8"))
        if not isinstance(parsed, dict):
            return None, _error("INVALID_ARGUMENT", 400)
        json.dumps(parsed, ensure_ascii=False, allow_nan=False).encode("utf-8")
    except ValueError, RecursionError:
        return None, _error("INVALID_ARGUMENT", 400)
    return parsed, None


def register_auth_routes(app: web.Application, auth: AuthStore | None) -> None:
    """向 Observer HTTP 应用挂载本地桌面账号与锁屏路由。"""

    def auth_response(payload: dict, *, status: int = 200) -> web.Response:
        return web.json_response(payload, status=status, headers=NO_STORE)

    def set_cookie(request: web.Request, response: web.Response, token: str) -> None:
        assert auth is not None
        response.set_cookie(
            COOKIE_NAME,
            token,
            httponly=True,
            samesite="Lax",
            path="/",
            max_age=auth.session_ttl_seconds,
            secure=request.scheme == "https",
        )

    async def auth_status(request: web.Request) -> web.Response:
        if auth is None:
            return auth_response(
                {
                    "enabled": False,
                    "authenticated": True,
                    "locked": False,
                    "has_users": False,
                    "user": None,
                    "accounts": [],
                }
            )
        state = auth.authenticate_session(request.cookies.get(COOKIE_NAME))
        user, locked = state if state is not None else (None, False)
        return auth_response(
            {
                "enabled": True,
                "authenticated": user is not None,
                "locked": locked,
                "has_users": auth.has_users(),
                "user": user,
                "accounts": auth.list_accounts(),
            }
        )

    async def auth_register(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        payload, failure = await _read_json_object(request)
        if failure is not None:
            return failure
        assert payload is not None
        if not payload.keys() <= {"username", "password", "display_name"}:
            return _error("INVALID_ARGUMENT", 400)
        try:
            user, token = auth.register(
                payload.get("username"), payload.get("password"), payload.get("display_name")
            )
        except AuthError as exc:
            return _error(exc.code, exc.status, message=exc.message)
        auth.revoke(request.cookies.get(COOKIE_NAME))
        response = auth_response({"user": user, "locked": False, "accounts": auth.list_accounts()})
        set_cookie(request, response, token)
        return response

    async def auth_login(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        payload, failure = await _read_json_object(request)
        if failure is not None:
            return failure
        assert payload is not None
        if not payload.keys() <= {"username", "password"}:
            return _error("INVALID_ARGUMENT", 400)
        try:
            user, token = auth.login(payload.get("username"), payload.get("password"))
        except AuthError as exc:
            return _error(exc.code, exc.status, message=exc.message)
        auth.revoke(request.cookies.get(COOKIE_NAME))
        response = auth_response({"user": user, "locked": False, "accounts": auth.list_accounts()})
        set_cookie(request, response, token)
        return response

    async def auth_logout(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        auth.revoke(request.cookies.get(COOKIE_NAME))
        response = auth_response({"logged_out": True, "accounts": auth.list_accounts()})
        response.del_cookie(COOKIE_NAME, path="/")
        return response

    async def auth_lock(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        try:
            user = auth.lock(request.cookies.get(COOKIE_NAME))
        except AuthError as exc:
            return _error(exc.code, exc.status, message=exc.message)
        return auth_response({"locked": True, "user": user})

    async def auth_unlock(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        payload, failure = await _read_json_object(request)
        if failure is not None:
            return failure
        assert payload is not None
        if payload.keys() != {"password"}:
            return _error("INVALID_ARGUMENT", 400)
        try:
            user = auth.unlock(request.cookies.get(COOKIE_NAME), payload["password"])
        except AuthError as exc:
            return _error(exc.code, exc.status, message=exc.message)
        return auth_response({"locked": False, "user": user})

    async def auth_password(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        user, failure = require_session(auth, request)
        if failure is not None:
            return failure
        assert user is not None
        payload, body_failure = await _read_json_object(request)
        if body_failure is not None:
            return body_failure
        assert payload is not None
        if payload.keys() != {"current_password", "new_password"}:
            return _error("INVALID_ARGUMENT", 400)
        try:
            auth.change_password(
                user["user_id"], payload["current_password"], payload["new_password"]
            )
        except AuthError as exc:
            return _error(exc.code, exc.status, message=exc.message)
        return auth_response({"changed": True})

    async def auth_profile(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        user, failure = require_session(auth, request)
        if failure is not None:
            return failure
        assert user is not None
        payload, body_failure = await _read_json_object(request)
        if body_failure is not None:
            return body_failure
        assert payload is not None
        if not payload or not payload.keys() <= {"display_name", "preferences"}:
            return _error("INVALID_ARGUMENT", 400)
        kwargs = {key: payload[key] for key in ("display_name", "preferences") if key in payload}
        try:
            updated = auth.update_profile(user["user_id"], **kwargs)
        except AuthError as exc:
            return _error(exc.code, exc.status, message=exc.message)
        return auth_response({"user": updated, "accounts": auth.list_accounts()})

    async def auth_users(request: web.Request) -> web.Response:
        if auth is None:
            return _error("ROUTE_UNAVAILABLE", 404)
        if (rejected := check_origin(request)) is not None:
            return rejected
        _, failure = require_session(auth, request)
        if failure is not None:
            return failure
        payload, body_failure = await _read_json_object(request)
        if body_failure is not None:
            return body_failure
        assert payload is not None
        if payload.keys() != {"username"}:
            return _error("INVALID_ARGUMENT", 400)
        try:
            found = auth.lookup_user(payload["username"])
        except AuthError as exc:
            return _error(exc.code, exc.status, message=exc.message)
        return auth_response({"user": found})

    app.router.add_get("/observer/auth/status", auth_status)
    app.router.add_post("/observer/auth/register", auth_register)
    app.router.add_post("/observer/auth/login", auth_login)
    app.router.add_post("/observer/auth/logout", auth_logout)
    app.router.add_post("/observer/auth/lock", auth_lock)
    app.router.add_post("/observer/auth/unlock", auth_unlock)
    app.router.add_post("/observer/auth/password", auth_password)
    app.router.add_post("/observer/auth/profile", auth_profile)
    app.router.add_post("/observer/auth/users", auth_users)
