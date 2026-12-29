# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

from dataclasses import dataclass

from aiohttp.test_utils import TestClient, TestServer
from ghrah_kernel.context import ProviderContext
from ghrah_kernel.integration.identity import Subject
from ghrah_observer_backend.auth import COOKIE_NAME, AuthStore
from ghrah_observer_backend.server import application
from registry_fixture import Registry


@dataclass
class _InvocationResult:
    value: object
    error: object = None
    delivery_status: str = "DELIVERED"
    effect_evidence: str = "NO_EFFECT"


class _Caller:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict]] = []
        self.closed: list[str] = []

    async def open_receipt(self, _path: str, *, actions: list[str]) -> dict:
        return {"domain_id": "domain:1", "handle_id": "handle:1"}

    async def invoke(self, handle: str, action: str, args: dict, *, timeout_ms: int = 1500) -> str:
        self.calls.append((handle, action, dict(args)))
        return f"inv:{len(self.calls)}"

    async def wait(self, _invocation: str, *, timeout_ms: int = 1500) -> _InvocationResult:
        return _InvocationResult({"ok": True})

    async def close(self, handle: str) -> None:
        self.closed.append(handle)


async def _publish_subject(tmp_path) -> tuple[_Caller, Registry]:
    (tmp_path / "project.js").write_bytes(b"export {};")
    (tmp_path / "index.html").write_bytes(b"<html></html>")
    (tmp_path / "app.js").write_bytes(b"export {};")
    (tmp_path / "style.css").write_bytes(b"")
    (tmp_path / "vue.js").write_bytes(b"export {};")
    caller = _Caller()
    registry = Registry(caller, {"subject": tmp_path, "other": tmp_path})
    await registry.admit("subject", "domain:1")
    ctx = ProviderContext(
        Subject("ghrah", "subject", "service").ref,
        "session:1",
        "domain:1",
        "system",
        "scheme:1",
        "registry",
    )
    await registry.publish(
        ctx,
        {
            "component": "subject",
            "target": "/scheme/project/default/browser",
            "node": "project.management",
            "module": "project.js",
            "routes": [
                {
                    "method": "POST",
                    "path": "/api/subject/project/project-list",
                    "action": "project_list",
                }
            ],
        },
    )
    await registry.admit("other", "domain:1")
    other_ctx = ProviderContext(
        Subject("ghrah", "other", "service").ref,
        "session:1",
        "domain:1",
        "system",
        "scheme:1",
        "registry",
    )
    await registry.publish(
        other_ctx,
        {
            "component": "other",
            "target": "/scheme/agentconf/default/browser",
            "node": "other.panel",
            "module": "project.js",
            "routes": [
                {
                    "method": "POST",
                    "path": "/api/other/read",
                    "action": "read",
                }
            ],
        },
    )
    return caller, registry


async def test_auth_disabled_status_and_actor_spoofing_blocked(tmp_path):
    caller, registry = await _publish_subject(tmp_path)
    async with TestClient(TestServer(application(registry, tmp_path))) as client:
        status = await client.get("/observer/auth/status")
        assert status.status == 200
        assert await status.json() == {
            "enabled": False,
            "authenticated": True,
            "locked": False,
            "has_users": False,
            "user": None,
            "accounts": [],
        }
        spoof = await client.post(
            "/api/subject/project/project-list",
            json={"_actor": {"user_id": "a" * 32}},
        )
        assert spoof.status == 400
        assert (await spoof.json())["error"] == "INVALID_ARGUMENT"
        assert caller.calls == []
        ok = await client.post("/api/subject/project/project-list", json={})
        assert ok.status == 200
        assert caller.calls == [("handle:1", "project_list", {})]


async def test_local_register_login_logout_profile_and_actor_propagation(tmp_path):
    caller, registry = await _publish_subject(tmp_path)
    store = AuthStore(tmp_path / "auth.sqlite3")
    try:
        async with TestClient(TestServer(application(registry, tmp_path, auth=store))) as client:
            status = await client.get("/observer/auth/status")
            assert status.status == 200
            assert await status.json() == {
                "enabled": True,
                "authenticated": False,
                "locked": False,
                "has_users": False,
                "user": None,
                "accounts": [],
            }

            assert (await client.get("/observer/directory")).status == 401
            assert (await client.post("/api/subject/project/project-list", json={})).status == 401

            reg = await client.post(
                "/observer/auth/register",
                json={"username": "Alice", "password": "password123", "display_name": "爱丽丝"},
            )
            assert reg.status == 200
            assert COOKIE_NAME in reg.cookies
            alice = (await reg.json())["user"]
            assert alice["username"] == "alice"
            assert alice["display_name"] == "爱丽丝"
            assert alice["is_admin"] is True

            dup = await client.post(
                "/observer/auth/register",
                json={"username": "alice", "password": "password123"},
            )
            assert dup.status == 409

            assert (await client.get("/observer/directory")).status == 200

            spoof = await client.post(
                "/api/subject/project/project-list",
                json={"_actor": {"user_id": "b" * 32}},
            )
            assert spoof.status == 400

            listed = await client.post("/api/subject/project/project-list", json={"limit": 10})
            assert listed.status == 200
            assert caller.calls[-1][1] == "project_list"
            assert caller.calls[-1][2]["limit"] == 10
            assert caller.calls[-1][2]["_actor"] == {
                "user_id": alice["user_id"],
                "username": "alice",
                "display_name": "爱丽丝",
                "is_admin": True,
            }

            other = await client.post("/api/other/read", json={"x": 1})
            assert other.status == 200
            assert caller.calls[-1] == ("handle:1", "read", {"x": 1})

            prof = await client.post(
                "/observer/auth/profile",
                json={"display_name": "Alice Chen", "preferences": {"theme": "dark"}},
            )
            assert prof.status == 200
            updated = (await prof.json())["user"]
            assert updated["display_name"] == "Alice Chen"
            assert updated["preferences"] == {"theme": "dark"}

            prof2 = await client.post(
                "/observer/auth/profile",
                json={"preferences": {"model": "glm-5", "theme": None}},
            )
            assert prof2.status == 200
            assert (await prof2.json())["user"]["preferences"] == {"model": "glm-5"}

            logout = await client.post("/observer/auth/logout")
            assert logout.status == 200
            assert (await client.get("/observer/directory")).status == 401
            assert (await client.post("/api/subject/project/project-list", json={})).status == 401

            bad_login = await client.post(
                "/observer/auth/login",
                json={"username": "alice", "password": "wrong-password"},
            )
            assert bad_login.status == 401
            assert (await bad_login.json())["error"] == "INVALID_CREDENTIALS"

            reg_bob = await client.post(
                "/observer/auth/register",
                json={"username": "bob", "password": "password456", "display_name": "鲍勃"},
            )
            assert reg_bob.status == 200
            bob = (await reg_bob.json())["user"]
            assert bob["is_admin"] is False

            found = await client.post("/observer/auth/users", json={"username": "ALICE"})
            assert found.status == 200
            assert await found.json() == {
                "user": {
                    "user_id": alice["user_id"],
                    "username": "alice",
                    "display_name": "Alice Chen",
                }
            }
            missing = await client.post("/observer/auth/users", json={"username": "nobody"})
            assert missing.status == 200
            assert await missing.json() == {"user": None}
    finally:
        store.close()


async def test_desktop_session_lock_unlock_password_and_switch_user(tmp_path):
    _, registry = await _publish_subject(tmp_path)
    store = AuthStore(tmp_path / "auth.sqlite3")
    try:
        async with TestClient(TestServer(application(registry, tmp_path, auth=store))) as client:
            reg = await client.post(
                "/observer/auth/register",
                json={"username": "alice", "password": "password123", "display_name": "爱丽丝"},
            )
            assert reg.status == 200
            alice_token = reg.cookies[COOKIE_NAME].value
            assert (await reg.json())["accounts"] == [
                {"username": "alice", "display_name": "爱丽丝", "is_admin": True}
            ]

            locked = await client.post("/observer/auth/lock")
            assert locked.status == 200
            assert (await locked.json())["locked"] is True

            status = await (await client.get("/observer/auth/status")).json()
            assert status["authenticated"] is True
            assert status["locked"] is True
            assert status["user"]["username"] == "alice"

            assert (await client.get("/observer/directory")).status == 423
            api_locked = await client.post("/api/subject/project/project-list", json={})
            assert api_locked.status == 423
            assert (await api_locked.json())["error"] == "SESSION_LOCKED"
            assert (
                await client.post("/observer/auth/profile", json={"display_name": "锁定修改"})
            ).status == 423

            bad_unlock = await client.post("/observer/auth/unlock", json={"password": "wrong"})
            assert bad_unlock.status == 401

            good_unlock = await client.post(
                "/observer/auth/unlock", json={"password": "password123"}
            )
            assert good_unlock.status == 200
            assert (await good_unlock.json())["locked"] is False
            assert (await client.post("/api/subject/project/project-list", json={})).status == 200

            bad_pw = await client.post(
                "/observer/auth/password",
                json={"current_password": "wrong", "new_password": "newpassword9"},
            )
            assert bad_pw.status == 401
            ok_pw = await client.post(
                "/observer/auth/password",
                json={"current_password": "password123", "new_password": "newpassword9"},
            )
            assert ok_pw.status == 200

            assert (await client.post("/observer/auth/lock")).status == 200
            switch = await client.post(
                "/observer/auth/register",
                json={"username": "bob", "password": "bobpassword", "display_name": "鲍勃"},
            )
            assert switch.status == 200
            assert store.authenticate_session(alice_token) is None
            assert len((await switch.json())["accounts"]) == 2
            assert (await client.post("/api/subject/project/project-list", json={})).status == 200

            assert (await client.post("/observer/auth/logout")).status == 200
            relogin = await client.post(
                "/observer/auth/login",
                json={"username": "alice", "password": "newpassword9"},
            )
            assert relogin.status == 200
    finally:
        store.close()


async def test_desktop_websocket_requires_unlocked_session_and_closes_on_lock(tmp_path):
    _, registry = await _publish_subject(tmp_path)
    store = AuthStore(tmp_path / "auth.sqlite3")
    try:
        async with TestClient(TestServer(application(registry, tmp_path, auth=store))) as client:
            origin = str(client.make_url("/")).rstrip("/")
            unauth_ws = await client.get("/observer/desktop/v1", headers={"Origin": origin})
            assert unauth_ws.status == 401
            unauth_disp = await client.get("/observer/display/v1", headers={"Origin": origin})
            assert unauth_disp.status == 401

            reg = await client.post(
                "/observer/auth/register",
                json={"username": "alice", "password": "password123", "display_name": "爱丽丝"},
            )
            assert reg.status == 200

            async with client.ws_connect("/observer/desktop/v1", headers={"Origin": origin}) as ws:
                snapshot = await ws.receive_json()
                assert snapshot["schema"] == 1
                assert (await client.post("/observer/auth/lock")).status == 200
                closed = await ws.receive()
                assert closed.type.name in ("CLOSE", "CLOSED")
                assert ws.close_code == 4423

            locked_ws = await client.get("/observer/desktop/v1", headers={"Origin": origin})
            assert locked_ws.status == 423
    finally:
        store.close()
