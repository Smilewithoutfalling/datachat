"""设置页「关于与诊断」（#227）：GET /diagnostics、GET /diagnostics/log。

只读 home/server.log 的末尾（最多 TAIL_BYTES），返回前打码。打码只做「去掉能直接拿来用的凭据」：
本次启动的 token、Authorization: Bearer …、URL 里的 ?token=…、sk- 开头的 Key、api_key=… / api-key: …。
日志本身已经不写 Key（T11：user_error 只写类型名和原文，Key 在 llm 层打码），这里是第二道。
"""
from __future__ import annotations

import os
import platform
import re
import sys
from urllib.parse import urlsplit

LOG_NAME = "server.log"
TAIL_BYTES = 256 * 1024
LINES_DEFAULT, LINES_MAX = 200, 500
RECENT_ERRORS = 5
MASK = "***"

_BEARER = re.compile(r"(?i)(bearer\s+)[A-Za-z0-9._~+/=-]+")
_TOKEN_QS = re.compile(r"([?&]token=)[^&\s\"']*")
_SK = re.compile(r"\bsk-[A-Za-z0-9_-]{6,}")
_API_KEY = re.compile(r"(?i)(api[_-]?key[\"']?\s*[:=]\s*[\"']?)[^\s\"',;&]+")
# app/core/errors.py user_error：logger.warning("user_error trace=%s kind=%s...")
_USER_ERROR = re.compile(r"^(\S+ \S+) \w+ \S+ user_error trace=([0-9a-f]{8,}) kind=(\w+)")


def redact(line: str, token: str | None) -> str:
    if token:
        line = line.replace(token, MASK)
    line = _BEARER.sub(rf"\1{MASK}", line)
    line = _TOKEN_QS.sub(rf"\1{MASK}", line)
    line = _SK.sub(f"sk-{MASK}", line)
    return _API_KEY.sub(rf"\1{MASK}", line)


def log_path(home: str) -> str:
    return os.path.join(home, LOG_NAME)


def tail_lines(home: str, n: int) -> tuple[list[str], bool]:
    """→ (最后 n 行, 文件是否存在)。只读末尾 TAIL_BYTES，第一行可能是半截，丢掉。"""
    path = log_path(home)
    try:
        with open(path, "rb") as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - TAIL_BYTES))
            data = f.read()
    except FileNotFoundError:
        return [], False
    lines = data.decode("utf-8", errors="replace").splitlines()
    if size > TAIL_BYTES and lines:
        lines = lines[1:]
    return lines[-n:] if n > 0 else [], True


def recent_errors(lines: list[str]) -> list[dict]:
    out = []
    for ln in reversed(lines):
        m = _USER_ERROR.match(ln)
        if m:
            out.append({"time": m.group(1).split(",")[0], "code": m.group(2)[:8], "kind": m.group(3)})
            if len(out) >= RECENT_ERRORS:
                break
    return out


def host_of(url: str | None) -> str:
    if not url:
        return ""
    try:
        return urlsplit(url).hostname or ""
    except ValueError:
        return ""


def summary(home: str, conn: dict, *, desktop: bool) -> dict:
    lines, exists = tail_lines(home, LINES_MAX)
    return {
        "home": home,
        "log_file": exists,
        "mode": "desktop" if desktop else "browser",
        "python": platform.python_version(),
        "platform": f"{platform.system()} {platform.release()}".strip(),
        "frozen": bool(getattr(sys, "frozen", False)),
        "connection": conn,
        "recent_errors": recent_errors(lines),
    }


def log(home: str, token: str | None, lines: int) -> dict:
    n = max(1, min(LINES_MAX, lines))
    got, exists = tail_lines(home, n)
    return {"lines": [redact(x, token) for x in got], "exists": exists, "limit": n}
