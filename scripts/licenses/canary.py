"""#150 闸门自测：给三套许可证报告各造一份注入了 GPL-3.0 包（gpl-canary）的副本，供 licenses.yml 验证闸门必红。

用法：python scripts/licenses/canary.py lic-py.json lic-js.json lic-rs.json
输出：lic-py-canary.json、lic-js-canary.json、lic-rs-canary.json（与输入同目录）
"""
import json
import sys


def main(py, js, rs):
    d = json.load(open(py, encoding="utf-8"))
    d.append({"Name": "gpl-canary", "Version": "1.0.0", "License": "GNU General Public License v3 (GPLv3)",
              "URL": "", "LicenseText": "GPL"})
    json.dump(d, open(py.replace(".json", "-canary.json"), "w", encoding="utf-8"))
    d = json.load(open(js, encoding="utf-8"))
    d["gpl-canary@1.0.0"] = {"licenses": "GPL-3.0"}
    json.dump(d, open(js.replace(".json", "-canary.json"), "w", encoding="utf-8"))
    d = json.load(open(rs, encoding="utf-8"))
    d.setdefault("crates", []).append({"package": {"name": "gpl-canary", "version": "1.0.0", "source": "registry"},
                                       "license": "GPL-3.0-only"})
    json.dump(d, open(rs.replace(".json", "-canary.json"), "w", encoding="utf-8"))


if __name__ == "__main__":
    main(*sys.argv[1:4])
