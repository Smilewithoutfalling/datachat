"""#150 依赖许可证审计：闸门 + 生成 THIRD_PARTY_NOTICES.txt（docs/roadmap/phase6-desktop.md §5）。

输入（.github/workflows/licenses.yml 在 windows-latest 上生成，与安装包同一平台）：
  --py    pip-licenses --format=json --with-urls --with-license-file --no-license-path
          （只装 requirements.txt + packaging/requirements-build.txt 的干净 venv）
  --js    license-checker --production --json（ui/web）
  --rs    cargo about generate --format json -c scripts/licenses/about.toml（只算 x86_64-pc-windows-msvc）

闸门：每个包的许可证表达式按 SPDX 求值——OR 任一分支放行即可，AND 要全部放行；ALLOWED 之外的
（GPL / AGPL / LGPL / SSPL / 未知……）一律红，除非（生态, 包名）在 EXCEPTIONS 里、许可证串含指定关键字且写了理由。
  python scripts/licenses/notices.py --py py.json --js js.json --rs rs.json --check
  python scripts/licenses/notices.py ... -o THIRD_PARTY_NOTICES.txt
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import io
import json
import re
import sys

# 放行的许可证（SPDX id），每条写理由。只收 S 同意过的；新增一条要先经 S 同意并在这里写明出处。
ALLOWED = {
    # 常规宽松许可证：只要求保留版权与许可声明，NOTICES 已满足（phase6 §5 第 1 条）
    "MIT": "宽松，保留声明即可",
    "Apache-2.0": "宽松，保留声明与 NOTICE 即可；与本仓库许可证相同",
    "BSD-2-Clause": "宽松，保留声明即可",
    "BSD-3-Clause": "宽松，保留声明即可；另有不得用作者名背书条款，我们不用",
    "ISC": "宽松，等同 MIT",
    # 宽松但少见：S 2026-12-01 14:26 北京同意（#150 节点 1 第 4 条建议）
    "Unlicense": "放弃版权，S 12-01 14:26 同意",
    "0BSD": "无署名要求的 BSD，S 12-01 14:26 同意",
    "CC0-1.0": "公有领域贡献，S 12-01 14:26 同意",
    "MIT-0": "无署名要求的 MIT，S 12-01 14:26 同意",
    "Zlib": "宽松，S 12-01 14:26 同意",
    "Unicode-3.0": "Unicode 数据许可，宽松，S 12-01 14:26 同意",
    "CDLA-Permissive-2.0": "宽松数据许可，S 12-01 14:26 同意",
    "MIT-CMU": "MIT 变体，S 12-01 14:26 同意",
    "PSF-2.0": "Python 软件基金会许可，S 12-01 14:26 同意",
    "CNRI-Python": "Python 历史许可，S 12-01 14:26 同意",
    # 文件级弱 copyleft：不改它们的源文件，NOTICES 写明许可证与源码地址（S 12-01 14:26 同意，#150 节点 1 第 2 条建议）
    "MPL-2.0": "文件级弱 copyleft；未修改源文件，NOTICES 给出源码地址，S 12-01 14:26 同意",
}

# 逐包例外，按（生态, 包名小写）匹配，并绑定许可证串的关键字，许可证变了就不再放行。理由必须写清。
EXCEPTIONS = {
    ("py", "pyinstaller"): ("GPL", "GPL-2.0-or-later WITH Bootloader-exception：只在构建时用；打进程序的 bootloader "
                                   "带例外，打出来的程序不受 GPL 约束（phase6 §5 第 2 条；S 12-01 14:26 同意）"),
}

# 只在构建时用、不进安装包的 Python 包：过闸门，但不写进 NOTICES。
BUILD_ONLY = {"pyinstaller-hooks-contrib", "altgraph", "pefile", "macholib", "pip-licenses", "prettytable", "wcwidth",
              "pip", "setuptools", "wheel", "tomli"}

# pip 元数据 / classifier 的写法 → SPDX
ALIASES = {
    "mit license": "MIT", "mit": "MIT", "the mit license": "MIT", "mit-0": "MIT-0",
    "bsd license": "BSD-3-Clause", "bsd": "BSD-3-Clause", "new bsd license": "BSD-3-Clause", "bsd-3-clause license": "BSD-3-Clause",
    "3-clause bsd license": "BSD-3-Clause", "bsd 3-clause": "BSD-3-Clause", "modified bsd license": "BSD-3-Clause",
    "bsd-2-clause license": "BSD-2-Clause", "simplified bsd": "BSD-2-Clause",
    "apache software license": "Apache-2.0", "apache license 2.0": "Apache-2.0", "apache 2.0": "Apache-2.0",
    "apache-2.0 license": "Apache-2.0", "apache license, version 2.0": "Apache-2.0", "apache2.0": "Apache-2.0", "apache 2": "Apache-2.0",
    "isc license": "ISC", "isc license (iscl)": "ISC",
    "mozilla public license 2.0 (mpl 2.0)": "MPL-2.0", "mpl 2.0": "MPL-2.0", "mpl-2.0 license": "MPL-2.0",
    "python software foundation license": "PSF-2.0", "psf": "PSF-2.0",
    "the unlicense (unlicense)": "Unlicense",
    }

LICENSE_TEXT_HINTS = [  # license 字段直接放了全文时，按开头识别（如 tiktoken）
    (re.compile(r"^\s*MIT License", re.I), "MIT"),
    (re.compile(r"Permission is hereby granted, free of charge", re.I), "MIT"),
    (re.compile(r"^\s*Apache License\s+Version 2\.0", re.I), "Apache-2.0"),
    (re.compile(r"Redistribution and use in source and binary forms", re.I), "BSD-3-Clause"),
]


def spdx_atom(s: str) -> str:
    s = " ".join(s.split())
    if len(s) > 120 or "\n" in s:
        for pat, spdx in LICENSE_TEXT_HINTS:
            if pat.search(s):
                return spdx
        return "UNKNOWN"
    return ALIASES.get(s.lower(), s)


def _tokens(expr: str) -> list[str]:
    toks, cur = [], []
    for t in re.findall(r"\(|\)|[^\s()]+", expr):
        if t in ("(", ")") or t.upper() in ("AND", "OR"):
            if cur:
                toks.append(" ".join(cur))
                cur = []
            toks.append(t if t in "()" else t.upper())
        else:
            cur.append(t)
    if cur:
        toks.append(" ".join(cur))
    return toks


def allowed(expr: str) -> bool:
    """SPDX 表达式求值：OR 任一分支放行即可，AND 要全部放行；AND 比 OR 优先，支持括号。解析不了的一律不放行。"""
    expr = " ".join((expr or "").split()) if len(expr or "") <= 120 else (expr or "")
    if not expr.strip() or expr.upper() in {"UNKNOWN", "NONE", "UNLICENSED"}:
        return False
    if ";" in expr:  # pip 元数据「Apache; GPLv2」= 任选
        return any(allowed(p) for p in expr.split(";") if p.strip())
    if len(expr) <= 120 and "/" in expr and "://" not in expr:  # 旧式 crates 元数据「MIT/Apache-2.0」= 任选
        expr = re.sub(r"\s*/\s*", " OR ", expr)
    if len(expr) > 120 or "\n" in expr or not re.search(r"\s(AND|OR)\s", expr, re.I):
        return spdx_atom(expr) in ALLOWED  # 单个许可证（含「MIT License (MIT)」这类带括号的写法）
    toks, pos = _tokens(expr), [0]

    def peek():
        return toks[pos[0]] if pos[0] < len(toks) else None

    def take():
        pos[0] += 1
        return toks[pos[0] - 1]

    def or_():
        vals = [and_()]
        while peek() == "OR":
            take()
            vals.append(and_())
        return any(vals)

    def and_():
        vals = [atom()]
        while peek() == "AND":
            take()
            vals.append(atom())
        return all(vals)

    def atom():
        t = take() if peek() is not None else None
        if t == "(":
            v = or_()
            if take() != ")":
                raise ValueError(expr)
            return v
        if t in (None, ")", "AND", "OR"):
            raise ValueError(expr)
        return spdx_atom(t) in ALLOWED

    try:
        v = or_()
        return v and peek() is None
    except (ValueError, IndexError):
        return False


def norm_text(t: str) -> str:
    return "\n".join(line.rstrip() for line in (t or "").replace("\r\n", "\n").strip().split("\n"))


def load_py(path):
    rows = []
    for r in json.load(open(path, encoding="utf-8")):
        lic = r.get("License", "")
        if lic.upper() == "UNKNOWN" and r.get("LicenseText", "").strip() not in {"", "UNKNOWN"}:
            lic = spdx_atom(r["LicenseText"])
        rows.append({"eco": "py", "name": r["Name"], "version": r["Version"], "license": lic,
                     "url": r.get("URL", "") if r.get("URL") != "UNKNOWN" else "",
                     "text": norm_text(r.get("LicenseText", "") if r.get("LicenseText") != "UNKNOWN" else "")})
    return rows


def load_js(path):
    rows = []
    for k, v in json.load(open(path, encoding="utf-8")).items():
        name, ver = k.rsplit("@", 1)
        if name == "datachat-web":
            continue
        lic = v.get("licenses", "")
        lic = " OR ".join(lic) if isinstance(lic, list) else lic
        text = ""
        if v.get("licenseFile") and not re.search(r"readme", v["licenseFile"], re.I):
            try:
                text = norm_text(open(v["licenseFile"], encoding="utf-8", errors="replace").read())
            except OSError:
                pass
        rows.append({"eco": "js", "name": name, "version": ver, "license": lic.rstrip("*"),
                     "url": v.get("repository", ""), "text": text})
    return rows


def load_rs(path):
    d = json.load(open(path, encoding="utf-8"))
    texts: dict[tuple, list[str]] = {}
    for lic in d.get("licenses", []):
        for u in lic.get("used_by", []):
            c = u.get("krate") or u.get("crate") or u
            texts.setdefault((c["name"], c["version"]), []).append(norm_text(lic.get("text", "")))
    rows = []
    for c in d.get("crates", []):
        p = c.get("package", c)
        if p.get("source") is None and p.get("name") in {"datachat", "datachat-desktop", "app"}:
            continue
        rows.append({"eco": "rs", "name": p["name"], "version": p["version"],
                     "license": c.get("license") or p.get("license") or "UNKNOWN",
                     "url": p.get("repository") or f"https://crates.io/crates/{p['name']}",
                     "text": "\n\n".join(texts.get((p["name"], p["version"]), []))})
    return rows


def check(rows) -> list[str]:
    bad = []
    for r in rows:
        exc = EXCEPTIONS.get((r["eco"], r["name"].lower()))
        if exc and exc[0] in r["license"]:
            continue
        if not allowed(r["license"]):
            bad.append(f"{r['eco']}: {r['name']} {r['version']}  [{r['license'][:100]}]")
    return bad


HEAD = """DataChat 第三方软件声明 / Third-Party Notices
================================================

DataChat 以 Apache License 2.0 发布。本安装包内含下列第三方软件，各自遵循其原有许可证。
MPL-2.0 组件未经修改，源码见各项目地址。本文件由 scripts/licenses/notices.py 生成，请勿手改。

随包分发的运行时：
- Python 3.11（Python Software Foundation License 2.0）  https://www.python.org/
- PyInstaller bootloader（GPL-2.0-or-later WITH Bootloader-exception；例外条款允许以任意许可证分发
  由它打出的程序）  https://github.com/pyinstaller/pyinstaller
"""

SECTION = {"py": "Python 依赖", "js": "前端（npm production）", "rs": "桌面壳（Rust crates，x86_64-pc-windows-msvc）"}


def render(rows) -> str:
    rows = [r for r in rows if not (r["eco"] == "py" and r["name"].lower() in BUILD_ONLY | {"pyinstaller"})]
    out = io.StringIO()
    out.write(HEAD)
    groups: dict[str, list] = {}
    for r in rows:
        if r["text"]:
            groups.setdefault(hashlib.sha256(r["text"].encode()).hexdigest()[:12], []).append(r)
    ref = {(r["eco"], r["name"], r["version"]): h for h, rs in groups.items() for r in rs}
    for eco in ("py", "js", "rs"):
        part = sorted((r for r in rows if r["eco"] == eco), key=lambda r: (r["name"].lower(), r["version"]))
        if not part:
            continue
        out.write(f"\n\n## {SECTION[eco]}（{len(part)} 项）\n\n")
        for r in part:
            lic = " ".join(r["license"].split())
            lic = lic if len(lic) <= 80 else spdx_atom(lic)
            h = ref.get((r["eco"], r["name"], r["version"]))
            out.write(f"- {r['name']} {r['version']}  [{lic}]" + (f"  {r['url']}" if r["url"] else "")
                      + (f"  （全文 #{h}）" if h else "") + "\n")
    out.write("\n\n## 许可证全文\n")
    for h, rs in sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        names = ", ".join(sorted({f"{r['name']} {r['version']}" for r in rs}))
        out.write(f"\n\n---------------------------------------------------------------- #{h}\n适用于：{names}\n\n")
        out.write(rs[0]["text"] + "\n")
    return out.getvalue()


def main(argv=None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--py"); ap.add_argument("--js"); ap.add_argument("--rs")
    ap.add_argument("--check", action="store_true", help="只跑闸门")
    ap.add_argument("-o", help="写 THIRD_PARTY_NOTICES.txt")
    ap.add_argument("--summary", help="写一份 CSV 汇总（工件用）")
    a = ap.parse_args(argv)
    rows = (load_py(a.py) if a.py else []) + (load_js(a.js) if a.js else []) + (load_rs(a.rs) if a.rs else [])
    bad = check(rows)
    print(f"共 {len(rows)} 个包（py {sum(r['eco']=='py' for r in rows)}，js {sum(r['eco']=='js' for r in rows)}，"
          f"rs {sum(r['eco']=='rs' for r in rows)}）；不放行 {len(bad)} 个")
    for b in bad:
        print("  ✗", b)
    notext = [f"{r['eco']}: {r['name']} {r['version']}" for r in rows if not r["text"] and r["name"].lower() not in BUILD_ONLY]
    if notext:
        print(f"提示：{len(notext)} 个包没取到许可证全文（NOTICES 里只列名称、许可证和地址）：" + "；".join(notext[:20]))
    if a.summary:
        with open(a.summary, "w", encoding="utf-8", newline="") as f:
            w = csv.writer(f)
            w.writerow(["eco", "name", "version", "license", "allowed", "exception", "url"])
            for r in rows:
                w.writerow([r["eco"], r["name"], r["version"], r["license"][:200], allowed(r["license"]),
                            EXCEPTIONS.get((r["eco"], r["name"].lower()), ("", ""))[1], r["url"]])
    if a.o:
        with open(a.o, "w", encoding="utf-8", newline="\n") as f:
            f.write(render(rows))
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
