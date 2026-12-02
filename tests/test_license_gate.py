"""#150：许可证闸门的表达式求值（scripts/licenses/notices.py）。CI 另有「注入 GPL 必须红」的回退实验（licenses.yml）。"""
import json
import os
import sys

import pytest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "scripts", "licenses"))
import notices  # noqa: E402


@pytest.mark.parametrize("expr", [
    "MIT", "MIT OR Apache-2.0", "MIT/Apache-2.0", "Apache-2.0 / MIT", "(MIT OR Apache-2.0) AND Unicode-3.0",
    "MPL-2.0 AND (Apache-2.0 OR MIT)", "Mozilla Public License 2.0 (MPL 2.0)", "MIT OR Apache-2.0 OR LGPL-2.1-or-later",
    "BSD License", "Apache2.0", "Unlicense OR MIT", "CDLA-Permissive-2.0",
    "Apache Software License; GNU General Public License v2 (GPLv2)",
])
def test_allowed(expr):
    assert notices.allowed(expr)


@pytest.mark.parametrize("expr", [
    "GPL-3.0", "GPL-2.0-or-later", "GNU General Public License v2 (GPLv2)", "LGPL-2.1-or-later", "AGPL-3.0-only",
    "SSPL-1.0", "UNKNOWN", "", "GPL-3.0 AND (MIT OR Apache-2.0)", "GPL-3.0/LGPL-2.0", "(MIT AND GPL-3.0", "Custom",
    # 未经 S 同意的许可证、过宽的别名（#150 只读审查 12-01）
    "HPND", "BSL-1.0", "Python-2.0", "Unicode-DFS-2016", "Apache-2.0 WITH LLVM-exception", "Public Domain", "Apache",
])
def test_rejected(expr):
    assert not notices.allowed(expr)


def test_license_text_in_field():
    assert notices.allowed("MIT License\n\nCopyright (c) 2022 OpenAI\n\nPermission is hereby granted, free of charge, " + "x" * 200)


def test_gate_and_exceptions(tmp_path, capsys):
    py = [
        {"Name": "pyinstaller", "Version": "6.22.3", "License": "GNU General Public License v2 (GPLv2)", "URL": "", "LicenseText": "GPL"},
        {"Name": "pandas", "Version": "3.0.6", "License": "BSD License", "URL": "u", "LicenseText": "BSD text"},
    ]
    js = {"left-pad@1.0.0": {"licenses": "MIT"}, "evil@2.0.0": {"licenses": "GPL-3.0"}}
    (tmp_path / "py.json").write_text(json.dumps(py), encoding="utf-8")
    (tmp_path / "js.json").write_text(json.dumps(js), encoding="utf-8")
    args = ["--py", str(tmp_path / "py.json"), "--js", str(tmp_path / "js.json"), "--check"]
    assert notices.main(args) == 1
    assert "evil 2.0.0" in capsys.readouterr().out
    del js["evil@2.0.0"]
    (tmp_path / "js.json").write_text(json.dumps(js), encoding="utf-8")
    out = tmp_path / "N.txt"
    assert notices.main(args[:-1] + ["-o", str(out)]) == 0
    text = out.read_text(encoding="utf-8")
    assert "pandas 3.0.6" in text and "left-pad 1.0.0" in text
    assert "pyinstaller 6.22.3" not in text  # 构建工具不列进运行时清单；bootloader 在文件头单独说明
    assert "PyInstaller bootloader" in text


def test_every_exception_has_reason():
    assert all(len(v[1]) > 20 for v in notices.EXCEPTIONS.values())
    assert all(len(v) > 5 for v in notices.ALLOWED.values())


def test_exception_scoped_by_ecosystem_and_license():
    rows = [
        {"eco": "py", "name": "PyInstaller", "version": "1", "license": "GNU General Public License v2 (GPLv2)"},
        {"eco": "js", "name": "pyinstaller", "version": "1", "license": "GPL-3.0"},
        {"eco": "py", "name": "pyinstaller", "version": "2", "license": "SSPL-1.0"},
    ]
    bad = notices.check(rows)
    assert len(bad) == 2 and "js: pyinstaller" in bad[0] and "SSPL" in bad[1]


# ── #186：打包与审计共用 Python 版本锁 ─────────────────────────────────────
_ROOT = os.path.join(os.path.dirname(__file__), "..")
_CONSTRAINTS = "packaging/constraints-win-py311.txt"


def _norm(name):
    import re
    return re.sub(r"[-_.]+", "-", name).lower()


def _constraints():
    out = {}
    for line in open(os.path.join(_ROOT, _CONSTRAINTS), encoding="utf-8"):
        line = line.split("#", 1)[0].strip()
        if line:
            n, v = line.split("==")
            out[_norm(n)] = v
    return out


def test_constraints_match_notices_python_section():
    """constraints 去掉构建期工具后 = NOTICES 列的 Python 包与版本，一项不多一项不少（NOTICES 由 CI 校验为最新）。"""
    text = open(os.path.join(_ROOT, "THIRD_PARTY_NOTICES.txt"), encoding="utf-8").read()
    sec = text.split("## Python 依赖", 1)[1].split("\n## ", 1)[0]
    listed = {_norm(l.split()[1]): l.split()[2] for l in sec.splitlines() if l.startswith("- ")}
    build_only = {_norm(n) for n in notices.BUILD_ONLY | {"pyinstaller"}}
    shipped = {n: v for n, v in _constraints().items() if n not in build_only}
    assert listed and listed == shipped


def test_constraints_agree_with_requirements_pins():
    """requirements*.txt 里锁的版本（Windows + 3.11 生效的那些）必须与 constraints 一致，否则 pip 直接冲突。"""
    c = _constraints()
    for req in ("requirements.txt", "packaging/requirements-build.txt"):
        for line in open(os.path.join(_ROOT, req), encoding="utf-8"):
            line = line.split("#", 1)[0].strip()
            if not line or "==" not in line:
                continue
            spec, _, marker = line.partition(";")
            if "linux" in marker or ">= \"3.12\"" in marker:
                continue
            n, v = (s.strip() for s in spec.split("=="))
            assert c.get(_norm(n)) == v, f"{req}: {n}=={v} 与 constraints 不一致"


@pytest.mark.parametrize("wf", ["release", "desktop", "sidecar", "licenses"])
def test_packaging_workflows_install_with_constraints(wf):
    """打包（release/desktop/sidecar）与审计（licenses）装 Python 依赖都必须带 -c 同一份 constraints。"""
    s = open(os.path.join(_ROOT, ".github", "workflows", f"{wf}.yml"), encoding="utf-8").read()
    installs = [l for l in s.splitlines() if "pip install" in l and "requirements.txt" in l]
    assert installs, wf
    for l in installs:
        assert f"-c {_CONSTRAINTS}" in l, f"{wf}: {l.strip()}"
