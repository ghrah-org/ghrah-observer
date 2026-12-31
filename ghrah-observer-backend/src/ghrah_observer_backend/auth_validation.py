# SPDX-FileCopyrightText: 2026 chenxya <chenxya@ghrah.org>
#
# SPDX-License-Identifier: Apache-2.0

"""Observer 本地账号口令哈希与字段校验辅助函数。"""

import hashlib
import hmac
import json
import re
import secrets

MAX_PREFERENCES_BYTES = 4096
_SCRYPT_N = 16384
_SCRYPT_R = 8
_SCRYPT_P = 1
_SCRYPT_DKLEN = 32
_USERNAME_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,31}$")
_DUMMY_SALT = b"ghrah-observer-dummy-salt"


class AuthError(Exception):
    """本地认证、锁屏或资料更新失败。"""

    def __init__(self, code: str, status: int, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.status = status
        self.message = message


def hash_password(password: str) -> str:
    """使用随机盐和 scrypt 生成口令摘要。"""
    salt = secrets.token_bytes(16)
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )
    return f"scrypt${_SCRYPT_N}${_SCRYPT_R}${_SCRYPT_P}${salt.hex()}${digest.hex()}"


def verify_password(password: str, stored: str) -> bool:
    """以常量时间比对明文口令与已存摘要。"""
    parts = stored.split("$")
    if len(parts) != 6 or parts[0] != "scrypt":
        return False
    try:
        n, r, p = int(parts[1]), int(parts[2]), int(parts[3])
        salt = bytes.fromhex(parts[4])
        expected = bytes.fromhex(parts[5])
    except ValueError:
        return False
    digest = hashlib.scrypt(
        password.encode("utf-8"),
        salt=salt,
        n=n,
        r=r,
        p=p,
        dklen=len(expected),
    )
    return hmac.compare_digest(digest, expected)


def dummy_verify(password: str) -> None:
    """在用户名不存在时执行等量计算以平衡响应时间。"""
    hashlib.scrypt(
        password.encode("utf-8"),
        salt=_DUMMY_SALT,
        n=_SCRYPT_N,
        r=_SCRYPT_R,
        p=_SCRYPT_P,
        dklen=_SCRYPT_DKLEN,
    )


def token_digest(token: str) -> str:
    """计算会话令牌的 SHA-256 摘要。"""
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def normalize_username(value: object) -> str:
    """规范化并校验本地登录用户名。"""
    if not isinstance(value, str):
        raise AuthError("INVALID_ARGUMENT", 400, "用户名格式无效")
    normalized = value.strip().lower()
    if not _USERNAME_RE.fullmatch(normalized):
        raise AuthError(
            "INVALID_ARGUMENT",
            400,
            "用户名需为 2-32 位小写字母、数字、点、下划线或连字符，且以字母或数字开头",
        )
    return normalized


def validate_password(value: object) -> str:
    """校验口令长度与字符合法性。"""
    if not isinstance(value, str) or "\x00" in value or not 6 <= len(value) <= 128:
        raise AuthError("INVALID_ARGUMENT", 400, "密码长度需为 6-128 个字符")
    return value


def normalize_display_name(value: object, fallback: str | None = None) -> str:
    """规范化并校验用户显示名称。"""
    if value is None and fallback is not None:
        return fallback
    if not isinstance(value, str):
        raise AuthError("INVALID_ARGUMENT", 400, "显示名称无效")
    name = value.strip()
    if not 1 <= len(name) <= 40 or any(ord(ch) < 32 or ord(ch) == 127 for ch in name):
        raise AuthError("INVALID_ARGUMENT", 400, "显示名称需为 1-40 个可见字符")
    return name


def merge_preferences(current: dict, patch: object) -> tuple[dict, str]:
    """合并用户偏好字典并限制 JSON 序列化体积。"""
    if not isinstance(patch, dict):
        raise AuthError("INVALID_ARGUMENT", 400, "偏好设置须为对象")
    merged = dict(current)
    for key, value in patch.items():
        if not isinstance(key, str) or not 1 <= len(key) <= 64:
            raise AuthError("INVALID_ARGUMENT", 400, "偏好键名无效")
        if value is None:
            merged.pop(key, None)
        else:
            merged[key] = value
    try:
        encoded = json.dumps(merged, ensure_ascii=False, allow_nan=False)
    except (TypeError, ValueError, RecursionError) as exc:
        raise AuthError("INVALID_ARGUMENT", 400, "偏好设置无法序列化") from exc
    if len(encoded.encode("utf-8")) > MAX_PREFERENCES_BYTES:
        raise AuthError("INVALID_ARGUMENT", 400, "偏好设置超出大小限制")
    return merged, encoded
