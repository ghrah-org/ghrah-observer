# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""桌面活跃会话控制、按用户隔离命令派发与接管审计持久化测试。"""

from aiohttp.test_utils import TestClient, TestServer
from ghrah_observer_backend.auth import AuthStore
from ghrah_observer_backend.desktop.audit import TakeoverAuditStore
from ghrah_observer_backend.registry import Registry
from ghrah_observer_backend.server import application


async def test_desktop_session_command_pushes_to_live_socket_without_receipt(tmp_path):
    """服务端命令直接推进在线桌面并向浏览器推送无回执结构快照。"""
    registry = Registry(None, {})
    async with TestClient(TestServer(application(registry, tmp_path))) as client:
        origin = str(client.make_url("/").origin())
        async with client.ws_connect("/observer/desktop/v1", origin=origin) as socket:
            initial = await socket.receive_json()
            desktop_id = initial["desktop"]

            sessions = await client.get("/observer/desktop/sessions")
            assert sessions.status == 200
            items = (await sessions.json())["items"]
            assert len(items) == 1 and items[0]["desktop"] == desktop_id

            resp = await client.post(
                f"/observer/desktop/sessions/{desktop_id}/command",
                json={"action": "launch", "target": "@preferences"},
            )
            assert resp.status == 200
            body = await resp.json()
            assert body["snapshot"]["apps"][0]["entry"] == "@preferences"

            pushed = await socket.receive_json()
            assert "receipt" not in pushed
            assert pushed["revision"] == initial["revision"] + 1
            assert pushed["apps"][0]["entry"] == "@preferences"

            stale = await client.post(
                f"/observer/desktop/sessions/{desktop_id}/command",
                json={"action": "launch", "target": "@preferences", "revision": 0},
            )
            assert stale.status == 409
            assert (await stale.json())["error"] == "STALE_REVISION"

        after = await client.get("/observer/desktop/sessions")
        assert (await after.json())["items"] == []


async def test_desktop_sessions_and_audit_enforce_auth_lock_and_user_isolation(tmp_path):
    """桌面会话控制与接管审计严格执行 401/423 鉴权及跨用户 403 隔离。"""
    auth = AuthStore(tmp_path / "auth.sqlite3")
    audit_path = tmp_path / "audit.sqlite3"
    audit = TakeoverAuditStore(audit_path)
    registry = Registry(None, {})
    try:
        app = application(registry, tmp_path, auth=auth, audit=audit)
        async with (
            TestClient(TestServer(app)) as alice,
            TestClient(TestServer(app)) as bob,
        ):
            assert (await alice.get("/observer/desktop/sessions")).status == 401
            assert (await alice.get("/observer/desktop/audit")).status == 401

            r1 = await alice.post(
                "/observer/auth/register",
                json={"username": "alice", "password": "password1", "display_name": "甲"},
            )
            assert r1.status == 200
            r2 = await bob.post(
                "/observer/auth/register",
                json={"username": "bob", "password": "password2", "display_name": "乙"},
            )
            assert r2.status == 200

            origin_a = str(alice.make_url("/").origin())
            origin_b = str(bob.make_url("/").origin())
            async with (
                alice.ws_connect("/observer/desktop/v1", origin=origin_a) as ws_a,
                bob.ws_connect("/observer/desktop/v1", origin=origin_b) as ws_b,
            ):
                desk_a = (await ws_a.receive_json())["desktop"]
                desk_b = (await ws_b.receive_json())["desktop"]
                alice_sessions = await (await alice.get("/observer/desktop/sessions")).json()
                bob_sessions = await (await bob.get("/observer/desktop/sessions")).json()
                assert [item["desktop"] for item in alice_sessions["items"]] == [desk_a]
                assert [item["desktop"] for item in bob_sessions["items"]] == [desk_b]

                denied = await bob.post(
                    f"/observer/desktop/sessions/{desk_a}/command",
                    json={"action": "launch", "target": "@preferences"},
                )
                assert denied.status == 403
                assert (await denied.json())["error"] == "ACCESS_DENIED"

            saved = await alice.post(
                "/observer/desktop/audit",
                json={
                    "plan_id": "turn1:abcd1234",
                    "turn_id": "turn1",
                    "status": "executed",
                    "summary": "打开编辑器并写入方案",
                    "steps": [
                        {
                            "target": "editor",
                            "action": "write_document",
                            "status": "done",
                            "summary": "已写入",
                        }
                    ],
                },
            )
            assert saved.status == 200
            assert len((await (await alice.get("/observer/desktop/audit")).json())["items"]) == 1
            assert (await (await bob.get("/observer/desktop/audit")).json())["items"] == []

            assert (await alice.post("/observer/auth/lock")).status == 200
            assert (await alice.get("/observer/desktop/sessions")).status == 423
            assert (await alice.get("/observer/desktop/audit")).status == 423
    finally:
        audit.close()
        auth.close()

    # 重开持久化审计库后，甲的记录依然可恢复。
    reopened = TakeoverAuditStore(audit_path)
    auth_check = AuthStore(tmp_path / "auth.sqlite3")
    try:
        assert len(auth_check.list_accounts()) == 2
        alice_record = auth_check.lookup_user("alice")
        assert alice_record is not None
        rows = reopened.list_records(alice_record["user_id"])
        assert len(rows) == 1 and rows[0]["plan_id"] == "turn1:abcd1234"
        assert rows[0]["status"] == "executed"
    finally:
        auth_check.close()
        reopened.close()


async def test_desktop_folder_discovery_pick_and_browse_enforce_auth(tmp_path, monkeypatch):
    """宿主目录探测、原生选择覆盖与目录浏览遵守 401/423 鉴权并正确过滤隐藏目录。"""
    home_dir = tmp_path / "home"
    docs_dir = home_dir / "Documents"
    project_dir = docs_dir / "demo-app"
    project_dir.mkdir(parents=True)
    (docs_dir / ".git").mkdir()
    (docs_dir / "notes.txt").write_text("hi", encoding="utf-8")
    monkeypatch.setenv("GHRAH_DESKTOP_HOST_ROOT", str(home_dir))

    auth = AuthStore(tmp_path / "auth.sqlite3")
    registry = Registry(None, {})
    try:
        app = application(registry, tmp_path, auth=auth)
        async with TestClient(TestServer(app)) as client:
            assert (await client.get("/observer/desktop/host-locations")).status == 401
            assert (await client.post("/observer/desktop/pick-folder", json={})).status == 401
            assert (await client.get("/observer/desktop/browse-folders")).status == 401

            reg = await client.post(
                "/observer/auth/register",
                json={"username": "alice", "password": "password1", "display_name": "甲"},
            )
            assert reg.status == 200

            locs = await client.get("/observer/desktop/host-locations")
            assert locs.status == 200
            loc_body = await locs.json()
            assert loc_body["default_path"] == str(home_dir.resolve())
            assert any(item["label"] == "文稿" for item in loc_body["candidates"])

            monkeypatch.setenv("GHRAH_DESKTOP_PICK_FOLDER", str(project_dir))
            picked = await client.post("/observer/desktop/pick-folder", json={})
            assert picked.status == 200
            picked_body = await picked.json()
            assert picked_body == {
                "supported": True,
                "cancelled": False,
                "path": str(project_dir.resolve()),
                "name": "demo-app",
            }

            monkeypatch.setenv("GHRAH_DESKTOP_PICK_FOLDER", "__CANCEL__")
            cancelled = await client.post("/observer/desktop/pick-folder", json={})
            assert cancelled.status == 200
            assert (await cancelled.json()) == {"supported": True, "cancelled": True}

            monkeypatch.setenv("GHRAH_DESKTOP_PICK_FOLDER", "__UNSUPPORTED__")
            unsupported = await client.post("/observer/desktop/pick-folder", json={})
            assert unsupported.status == 200
            assert (await unsupported.json()) == {"supported": False}

            browsed = await client.get(
                "/observer/desktop/browse-folders", params={"path": str(docs_dir)}
            )
            assert browsed.status == 200
            browse_body = await browsed.json()
            assert browse_body["path"] == str(docs_dir.resolve())
            assert browse_body["parent"] == str(home_dir.resolve())
            assert [e["name"] for e in browse_body["entries"]] == ["demo-app"]

            assert (await client.post("/observer/auth/lock")).status == 200
            assert (await client.post("/observer/desktop/pick-folder", json={})).status == 423
            assert (await client.get("/observer/desktop/browse-folders")).status == 423
    finally:
        auth.close()
