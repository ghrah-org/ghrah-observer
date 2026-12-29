# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""Observer 桌面级本地账号、会话与锁屏持久化存储。"""

import asyncio
import json
import os
import secrets
import sqlite3
import time
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path

from .auth_validation import (
    AuthError,
    dummy_verify,
    hash_password,
    merge_preferences,
    normalize_display_name,
    normalize_username,
    token_digest,
    validate_password,
    verify_password,
)

COOKIE_NAME = "ghrah_session"
SESSION_TTL_SECONDS = 7 * 24 * 3600
_UNSET = object()

_SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    user_id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    preferences TEXT NOT NULL DEFAULT '{}',
    is_admin INTEGER NOT NULL DEFAULT 0 CHECK (is_admin IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(user_id) ON DELETE CASCADE,
    expires_at REAL NOT NULL,
    locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1)),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS sessions_by_user ON sessions (user_id);
CREATE INDEX IF NOT EXISTS sessions_by_expiry ON sessions (expires_at);
"""


def actor_payload(user: dict) -> dict:
    """构造转发给受信任后端构件的精简用户身份。"""
    return {
        "user_id": user["user_id"],
        "username": user["username"],
        "display_name": user["display_name"],
        "is_admin": user["is_admin"],
    }


def _user_from_row(row: sqlite3.Row) -> dict:
    try:
        preferences = json.loads(row["preferences"])
        if not isinstance(preferences, dict):
            preferences = {}
    except ValueError:
        preferences = {}
    return {
        "user_id": row["user_id"],
        "username": row["username"],
        "display_name": row["display_name"],
        "is_admin": bool(row["is_admin"]),
        "preferences": preferences,
    }


class AuthStore:
    """基于本地 SQLite 的桌面用户、会话与锁屏状态存储。"""

    def __init__(self, path: Path, *, session_ttl_seconds: int = SESSION_TTL_SECONDS) -> None:
        self.path = path.resolve()
        self.session_ttl_seconds = session_ttl_seconds
        self._session_listeners: set[asyncio.Event] = set()
        self.path.parent.mkdir(parents=True, exist_ok=True)
        self._db = sqlite3.connect(self.path, isolation_level=None)
        self._db.row_factory = sqlite3.Row
        self._db.execute("PRAGMA journal_mode = WAL")
        self._db.execute("PRAGMA foreign_keys = ON")
        self._db.execute("PRAGMA busy_timeout = 5000")
        self._db.executescript(_SCHEMA)
        cols = {row["name"] for row in self._db.execute("PRAGMA table_info(sessions)").fetchall()}
        if "locked" not in cols:
            self._db.execute(
                "ALTER TABLE sessions ADD COLUMN locked INTEGER NOT NULL DEFAULT 0 "
                "CHECK (locked IN (0, 1))"
            )
        try:
            os.chmod(self.path, 0o600)
        except OSError:
            pass

    def close(self) -> None:
        """关闭认证数据库连接。"""
        self._db.close()

    def _notify_sessions(self) -> None:
        for listener in self._session_listeners:
            listener.set()

    @contextmanager
    def session_changes(self) -> Iterator[asyncio.Event]:
        """订阅会话锁定或吊销变化，便于实时关闭桌面连接。"""
        event = asyncio.Event()
        self._session_listeners.add(event)
        try:
            yield event
        finally:
            self._session_listeners.discard(event)

    def has_users(self) -> bool:
        """检查是否已存在注册用户。"""
        return self._db.execute("SELECT 1 FROM users LIMIT 1").fetchone() is not None

    def list_accounts(self) -> list[dict]:
        """返回供桌面登录器展示的本机用户公开清单，不含内部标识与口令。"""
        rows = self._db.execute(
            """
            SELECT username, display_name, is_admin
            FROM users
            ORDER BY is_admin DESC, created_at ASC, username ASC
            """
        ).fetchall()
        return [
            {
                "username": row["username"],
                "display_name": row["display_name"],
                "is_admin": bool(row["is_admin"]),
            }
            for row in rows
        ]

    def register(
        self, username: object, password: object, display_name: object = None
    ) -> tuple[dict, str]:
        """注册本地桌面用户并签发会话，首个注册用户自动成为管理员。"""
        normalized = normalize_username(username)
        raw_password = validate_password(password)
        shown = normalize_display_name(display_name, fallback=normalized)
        password_hash = hash_password(raw_password)
        user_id = uuid.uuid4().hex
        token = secrets.token_urlsafe(32)
        expires_at = time.time() + self.session_ttl_seconds
        self._db.execute("BEGIN IMMEDIATE")
        try:
            count_row = self._db.execute("SELECT COUNT(*) AS total FROM users").fetchone()
            is_admin = 1 if count_row["total"] == 0 else 0
            try:
                self._db.execute(
                    """
                    INSERT INTO users (user_id, username, display_name, password_hash, is_admin)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (user_id, normalized, shown, password_hash, is_admin),
                )
            except sqlite3.IntegrityError as exc:
                raise AuthError("CONFLICT", 409, "用户名已存在") from exc
            self._db.execute(
                "INSERT INTO sessions (token_hash, user_id, expires_at, locked) "
                "VALUES (?, ?, ?, 0)",
                (token_digest(token), user_id, expires_at),
            )
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        user = {
            "user_id": user_id,
            "username": normalized,
            "display_name": shown,
            "is_admin": bool(is_admin),
            "preferences": {},
        }
        return user, token

    def login(self, username: object, password: object) -> tuple[dict, str]:
        """校验用户名与口令并签发新的未锁定桌面会话。"""
        if not isinstance(username, str) or not isinstance(password, str) or not password:
            raise AuthError("INVALID_CREDENTIALS", 401, "用户名或密码错误")
        normalized = username.strip().lower()
        row = self._db.execute(
            """
            SELECT user_id, username, display_name, password_hash, preferences, is_admin
            FROM users
            WHERE username = ?
            """,
            (normalized,),
        ).fetchone()
        if row is None:
            dummy_verify(password)
            raise AuthError("INVALID_CREDENTIALS", 401, "用户名或密码错误")
        if not verify_password(password, row["password_hash"]):
            raise AuthError("INVALID_CREDENTIALS", 401, "用户名或密码错误")
        token = secrets.token_urlsafe(32)
        now = time.time()
        expires_at = now + self.session_ttl_seconds
        self._db.execute("BEGIN IMMEDIATE")
        try:
            self._db.execute("DELETE FROM sessions WHERE expires_at <= ?", (now,))
            self._db.execute(
                "INSERT INTO sessions (token_hash, user_id, expires_at, locked) "
                "VALUES (?, ?, ?, 0)",
                (token_digest(token), row["user_id"], expires_at),
            )
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        return _user_from_row(row), token

    def authenticate_session(self, token: str | None) -> tuple[dict, bool] | None:
        """校验会话令牌并返回 (用户信息, 是否锁定)，失效则返回 None。"""
        if not token or not isinstance(token, str):
            return None
        now = time.time()
        row = self._db.execute(
            """
            SELECT u.user_id, u.username, u.display_name, u.preferences, u.is_admin,
                   s.expires_at, s.locked
            FROM sessions s
            JOIN users u ON u.user_id = s.user_id
            WHERE s.token_hash = ?
            """,
            (token_digest(token),),
        ).fetchone()
        if row is None:
            return None
        if row["expires_at"] <= now:
            self.revoke(token)
            return None
        return _user_from_row(row), bool(row["locked"])

    def authenticate(self, token: str | None) -> dict | None:
        """仅在会话有效且未锁定时返回当前用户信息。"""
        state = self.authenticate_session(token)
        if state is None or state[1]:
            return None
        return state[0]

    def lock(self, token: str | None) -> dict:
        """锁定当前有效桌面会话，阻断后续应用接口访问直到解锁。"""
        state = self.authenticate_session(token)
        if state is None or token is None:
            raise AuthError("UNAUTHENTICATED", 401, "当前未登录")
        self._db.execute(
            "UPDATE sessions SET locked = 1 WHERE token_hash = ?",
            (token_digest(token),),
        )
        self._notify_sessions()
        return state[0]

    def unlock(self, token: str | None, password: object) -> dict:
        """校验当前会话用户的口令并解除桌面锁定。"""
        if not token or not isinstance(token, str):
            raise AuthError("UNAUTHENTICATED", 401, "会话已失效，请重新登录")
        now = time.time()
        row = self._db.execute(
            """
            SELECT u.user_id, u.username, u.display_name, u.password_hash,
                   u.preferences, u.is_admin, s.expires_at
            FROM sessions s
            JOIN users u ON u.user_id = s.user_id
            WHERE s.token_hash = ?
            """,
            (token_digest(token),),
        ).fetchone()
        if row is None or row["expires_at"] <= now:
            self.revoke(token)
            raise AuthError("UNAUTHENTICATED", 401, "会话已失效，请重新登录")
        if not isinstance(password, str) or not password:
            raise AuthError("INVALID_CREDENTIALS", 401, "密码错误")
        if not verify_password(password, row["password_hash"]):
            raise AuthError("INVALID_CREDENTIALS", 401, "密码错误")
        self._db.execute(
            "UPDATE sessions SET locked = 0 WHERE token_hash = ?",
            (token_digest(token),),
        )
        self._notify_sessions()
        return _user_from_row(row)

    def revoke(self, token: str | None) -> None:
        """吊销指定会话令牌。"""
        if not token or not isinstance(token, str):
            return
        self._db.execute("DELETE FROM sessions WHERE token_hash = ?", (token_digest(token),))
        self._notify_sessions()

    def update_profile(
        self,
        user_id: str,
        *,
        display_name: object = _UNSET,
        preferences: object = _UNSET,
    ) -> dict:
        """更新用户显示名称与个人桌面偏好设置。"""
        if display_name is _UNSET and preferences is _UNSET:
            raise AuthError("INVALID_ARGUMENT", 400, "未提供要更新的字段")
        self._db.execute("BEGIN IMMEDIATE")
        try:
            row = self._db.execute(
                """
                SELECT user_id, username, display_name, preferences, is_admin
                FROM users
                WHERE user_id = ?
                """,
                (user_id,),
            ).fetchone()
            if row is None:
                raise AuthError("UNAUTHENTICATED", 401, "用户会话已失效")
            user = _user_from_row(row)
            next_name = (
                normalize_display_name(display_name)
                if display_name is not _UNSET
                else user["display_name"]
            )
            if preferences is not _UNSET:
                next_prefs, encoded_prefs = merge_preferences(user["preferences"], preferences)
            else:
                next_prefs = user["preferences"]
                encoded_prefs = row["preferences"]
            self._db.execute(
                "UPDATE users SET display_name = ?, preferences = ? WHERE user_id = ?",
                (next_name, encoded_prefs, user_id),
            )
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise
        return {**user, "display_name": next_name, "preferences": next_prefs}

    def change_password(self, user_id: str, current_password: object, new_password: object) -> None:
        """校验原口令后更新本地桌面用户的登录密码。"""
        if not isinstance(current_password, str) or not current_password:
            raise AuthError("INVALID_CREDENTIALS", 401, "当前密码错误")
        validated_new = validate_password(new_password)
        new_hash = hash_password(validated_new)
        self._db.execute("BEGIN IMMEDIATE")
        try:
            row = self._db.execute(
                "SELECT password_hash FROM users WHERE user_id = ?",
                (user_id,),
            ).fetchone()
            if row is None:
                raise AuthError("UNAUTHENTICATED", 401, "用户会话已失效")
            if not verify_password(current_password, row["password_hash"]):
                raise AuthError("INVALID_CREDENTIALS", 401, "当前密码错误")
            self._db.execute(
                "UPDATE users SET password_hash = ? WHERE user_id = ?",
                (new_hash, user_id),
            )
            self._db.execute("COMMIT")
        except BaseException:
            self._db.execute("ROLLBACK")
            raise

    def lookup_user(self, username: object) -> dict | None:
        """按用户名精确查找可见账号标识，用于项目成员协作授权。"""
        if not isinstance(username, str):
            raise AuthError("INVALID_ARGUMENT", 400, "用户名无效")
        normalized = username.strip().lower()
        if not normalized:
            raise AuthError("INVALID_ARGUMENT", 400, "用户名不能为空")
        row = self._db.execute(
            "SELECT user_id, username, display_name FROM users WHERE username = ?",
            (normalized,),
        ).fetchone()
        if row is None:
            return None
        return {
            "user_id": row["user_id"],
            "username": row["username"],
            "display_name": row["display_name"],
        }
