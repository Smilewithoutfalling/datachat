"""#227 设置页「关于与诊断」：GET /diagnostics、GET /diagnostics/log。"""
import os

from fastapi.testclient import TestClient

from app.server import diagnostics
from app.server.app import create_app
from tests.test_server import H, TOKEN


def _c(tmp_path):
    return TestClient(create_app(str(tmp_path / "home"), TOKEN))


def _write_log(tmp_path, text: str):
    home = tmp_path / "home"
    home.mkdir(exist_ok=True)
    (home / "server.log").write_text(text, encoding="utf-8")


def test_needs_token(tmp_path):
    c = _c(tmp_path)
    assert c.get("/diagnostics").status_code == 401
    assert c.get("/diagnostics/log").status_code == 401


def test_no_log_file(tmp_path):
    c = _c(tmp_path)
    r = c.get("/diagnostics/log", headers=H).json()
    assert r == {"lines": [], "exists": False, "limit": 200}
    d = c.get("/diagnostics", headers=H).json()
    assert d["log_file"] is False and d["recent_errors"] == []


def test_summary_has_connection_without_key(tmp_path, monkeypatch):
    monkeypatch.setenv("DEEPSEEK_API_KEY", "sk-should-never-appear-123456")
    c = _c(tmp_path)
    d = c.get("/diagnostics", headers=H).json()
    assert d["home"] == str(tmp_path / "home")
    assert d["mode"] == "browser"
    assert set(d["connection"]) == {"name", "provider", "model", "host"}
    assert "sk-should-never-appear" not in str(d)
    assert TOKEN not in str(d)


def test_lines_bounds(tmp_path):
    _write_log(tmp_path, "".join(f"line {i}\n" for i in range(600)))
    c = _c(tmp_path)
    assert c.get("/diagnostics/log?lines=0", headers=H).status_code == 422
    assert c.get("/diagnostics/log?lines=501", headers=H).status_code == 422
    r = c.get("/diagnostics/log?lines=3", headers=H).json()
    assert r["lines"] == ["line 597", "line 598", "line 599"] and r["exists"] is True
    assert len(c.get("/diagnostics/log", headers=H).json()["lines"]) == 200
    assert len(c.get("/diagnostics/log?lines=500", headers=H).json()["lines"]) == 500


def test_only_reads_tail(tmp_path):
    big = "x" * 1000 + "\n"
    _write_log(tmp_path, "FIRST LINE\n" + big * 400 + "last\n")
    assert os.path.getsize(tmp_path / "home" / "server.log") > diagnostics.TAIL_BYTES
    lines, _ = diagnostics.tail_lines(str(tmp_path / "home"), 500)
    assert lines[-1] == "last" and "FIRST LINE" not in lines
    assert all(len(x) in (1000, 4) for x in lines)       # 半截的第一行被丢掉


def test_redaction(tmp_path):
    _write_log(tmp_path, "\n".join([
        f"2026-12-04 10:00:00,000 INFO uvicorn.access GET /charts/a.png?token={TOKEN}&x=1 200",
        f"2026-12-04 10:00:01,000 INFO x token is {TOKEN} here",
        "2026-12-04 10:00:02,000 INFO x Authorization: Bearer abc.DEF-123_xyz",
        "2026-12-04 10:00:03,000 WARNING x upstream said sk-abcdef1234567890 is invalid",
        '2026-12-04 10:00:04,000 WARNING x payload {"api_key": "plainsecret1"} api-key=othersecret2',
        "2026-12-04 10:00:05,000 INFO x nothing to hide",
    ]) + "\n")
    out = "\n".join(_c(tmp_path).get("/diagnostics/log", headers=H).json()["lines"])
    for secret in (TOKEN, "abc.DEF-123_xyz", "sk-abcdef1234567890", "plainsecret1", "othersecret2"):
        assert secret not in out, secret
    assert "?token=***&x=1" in out and "Bearer ***" in out and "sk-***" in out
    assert "nothing to hide" in out


def test_recent_errors_newest_first_max_five(tmp_path):
    rows = [f"2026-12-04 10:00:0{i},123 WARNING app.core.errors user_error trace={i:x}{'a' * 31} kind=llm: Boom"
            for i in range(7)]
    _write_log(tmp_path, "\n".join(rows + ["2026-12-04 10:01:00,000 INFO x ok"]) + "\n")
    errs = _c(tmp_path).get("/diagnostics", headers=H).json()["recent_errors"]
    assert len(errs) == 5
    assert errs[0] == {"time": "2026-12-04 10:00:06", "code": "6aaaaaaa", "kind": "llm"}
    assert errs[-1]["code"] == "2aaaaaaa"
