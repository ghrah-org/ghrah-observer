# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""Observer 桌面 Agent 接管计划的按用户审计与幂等回执存储。"""

from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from aiohttp import web

from ..auth import AuthStore
from ..auth_routes import NO_STORE, require_session

VALID_STATUSES = frozenset({"executed", "rejected", "undone", "failed", "partial"})
MAX_STEPS = 24


def _now() -> str:
    return datetime.now(UTC).isoformat()


class TakeoverAuditStore:
    """按登录用户隔离存储桌面接管计划的执行/拒绝/撤销记录。"""

    def __init__(self, path: Path | None = None) -> None:
        self._memory: dict[tuple[str, str], dict[str, Any]] | None = None
        self._conn: sqlite3.Connection | None = None
        if path is not None:
            path.parent.mkdir(parents=True, exist_ok=True)
            self._conn = sqlite3.connect(str(path), check_same_thread=False)
            self._conn.row_factory = sqlite3.Row
            self._conn.execute("PRAGMA journal_mode=WAL")
            self._conn.execute(
                """
                CREATE TABLE IF NOT EXISTS desktop_takeover_audit (
                    owner_user_id TEXT NOT NULL,
                    plan_id TEXT NOT NULL,
                    turn_id TEXT NOT NULL,
                    status TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    steps_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    PRIMARY KEY (owner_user_id, plan_id)
                )
                """
            )
            self._conn.commit()
        else:
            self._memory = {}

    def close(self) -> None:
        """关闭 SQLite 审计连接。"""
        if self._conn is not None:
            self._conn.close()
            self._conn = None

    def list_records(self, owner_user_id: str, *, limit: int = 50) -> list[dict[str, Any]]:
        """列出当前用户最近的桌面接管记录。"""
        safe_limit = max(1, min(int(limit), 200))
        if self._conn is None:
            assert self._memory is not None
            items = [
                record for (owner, _), record in self._memory.items() if owner == owner_user_id
            ]
            items.sort(key=lambda item: str(item["updated_at"]), reverse=True)
            return items[:safe_limit]
        rows = self._conn.execute(
            """
            SELECT plan_id, turn_id, status, summary, steps_json, created_at, updated_at
            FROM desktop_takeover_audit
            WHERE owner_user_id = ?
            ORDER BY updated_at DESC
            LIMIT ?
            """,
            (owner_user_id, safe_limit),
        ).fetchall()
        return [self._decode(row) for row in rows]

    def record(
        self,
        owner_user_id: str,
        *,
        plan_id: str,
        turn_id: str,
        status: str,
        summary: str,
        steps: list[dict[str, Any]],
    ) -> dict[str, Any]:
        """幂等写入或更新一条桌面接管计划回执。"""
        if not plan_id or len(plan_id) > 128:
            raise ValueError("plan_id 长度无效")
        if len(turn_id) > 128:
            raise ValueError("turn_id 长度无效")
        if status not in VALID_STATUSES:
            raise ValueError("status 不受支持")
        if len(summary) > 300:
            raise ValueError("summary 过长")
        if len(steps) > MAX_STEPS:
            raise ValueError("steps 数量超过上限")
        now = _now()
        if self._conn is None:
            assert self._memory is not None
            key = (owner_user_id, plan_id)
            prev = self._memory.get(key)
            created = str(prev["created_at"]) if prev is not None else now
            entry = {
                "plan_id": plan_id,
                "turn_id": turn_id,
                "status": status,
                "summary": summary,
                "steps": steps,
                "created_at": created,
                "updated_at": now,
            }
            self._memory[key] = entry
            return entry
        encoded = json.dumps(steps, ensure_ascii=False)
        existing = self._conn.execute(
            """
            SELECT created_at FROM desktop_takeover_audit
            WHERE owner_user_id = ? AND plan_id = ?
            """,
            (owner_user_id, plan_id),
        ).fetchone()
        created = existing["created_at"] if existing is not None else now
        self._conn.execute(
            """
            INSERT INTO desktop_takeover_audit (
                owner_user_id, plan_id, turn_id, status, summary, steps_json, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(owner_user_id, plan_id) DO UPDATE SET
                turn_id = excluded.turn_id,
                status = excluded.status,
                summary = excluded.summary,
                steps_json = excluded.steps_json,
                updated_at = excluded.updated_at
            """,
            (owner_user_id, plan_id, turn_id, status, summary, encoded, created, now),
        )
        self._conn.commit()
        return {
            "plan_id": plan_id,
            "turn_id": turn_id,
            "status": status,
            "summary": summary,
            "steps": steps,
            "created_at": created,
            "updated_at": now,
        }

    @staticmethod
    def _decode(row: sqlite3.Row) -> dict[str, Any]:
        return {
            "plan_id": row["plan_id"],
            "turn_id": row["turn_id"],
            "status": row["status"],
            "summary": row["summary"],
            "steps": json.loads(row["steps_json"]),
            "created_at": row["created_at"],
            "updated_at": row["updated_at"],
        }


def _owner(user: dict[str, Any] | None) -> str:
    return str(user["user_id"]) if user is not None else "anonymous"


def register_takeover_audit_routes(
    app: web.Application, auth: AuthStore | None, store: TakeoverAuditStore
) -> None:
    """在 Observer HTTP 应用中注册同源桌面接管审计接口。"""

    async def get_audit(request: web.Request) -> web.Response:
        user, failure = require_session(auth, request)
        if failure is not None:
            return failure
        raw_limit = request.query.get("limit", "50")
        try:
            limit = int(raw_limit)
        except ValueError:
            limit = 50
        return web.json_response(
            {"items": store.list_records(_owner(user), limit=limit)}, headers=NO_STORE
        )

    async def post_audit(request: web.Request) -> web.Response:
        user, failure = require_session(auth, request)
        if failure is not None:
            return failure
        try:
            body = await request.json()
        except ValueError:
            return web.json_response(
                {"error": "INVALID_ARGUMENT", "message": "请求体必须为 JSON 对象"},
                status=400,
                headers=NO_STORE,
            )
        if not isinstance(body, dict):
            return web.json_response(
                {"error": "INVALID_ARGUMENT", "message": "请求体必须为 JSON 对象"},
                status=400,
                headers=NO_STORE,
            )
        plan_id = body.get("plan_id")
        turn_id = body.get("turn_id", "")
        status = body.get("status")
        summary = body.get("summary", "")
        steps = body.get("steps", [])
        if (
            not isinstance(plan_id, str)
            or not isinstance(turn_id, str)
            or not isinstance(status, str)
            or not isinstance(summary, str)
            or not isinstance(steps, list)
            or not all(isinstance(step, dict) for step in steps)
        ):
            return web.json_response(
                {"error": "INVALID_ARGUMENT", "message": "审计记录字段格式无效"},
                status=400,
                headers=NO_STORE,
            )
        try:
            item = store.record(
                _owner(user),
                plan_id=plan_id.strip(),
                turn_id=turn_id.strip(),
                status=status.strip(),
                summary=summary.strip(),
                steps=steps,
            )
        except ValueError as exc:
            return web.json_response(
                {"error": "INVALID_ARGUMENT", "message": str(exc)},
                status=400,
                headers=NO_STORE,
            )
        return web.json_response({"item": item}, headers=NO_STORE)

    app.router.add_get("/observer/desktop/audit", get_audit)
    app.router.add_post("/observer/desktop/audit", post_audit)
