"""原型（proto/genie-shell）：预览表全表排序 / 按值筛选（/datasets/{id}/values、/view）与会话导出 HTML（/sessions/{id}/export）。"""
import base64
import os

from fastapi.testclient import TestClient

from app.server.app import create_app
from tests.test_server import H, TOKEN, upload

CSV = "城市,销量,备注\n北京,120,a\n上海,150,\n广州,90,b\n上海,30,c\n北京,,d\n"
PNG = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * 16).decode()


def setup(tmp_path):
    p = tmp_path / "t.csv"
    p.write_text(CSV, encoding="utf-8")
    c = TestClient(create_app(str(tmp_path / "home"), TOKEN))
    return c, upload(c, str(p))["id"]


def test_values_counts_full_table(tmp_path):
    c, ds = setup(tmp_path)
    r = c.get(f"/datasets/{ds}/values", params={"table": "df", "col": 0}, headers=H)
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["rows"] == 5 and d["distinct"] == 3 and not d["truncated"]
    assert {v["value"]: v["count"] for v in d["values"]} == {"北京": 2, "上海": 2, "广州": 1}
    nulls = c.get(f"/datasets/{ds}/values", params={"table": "df", "col": 1}, headers=H).json()
    assert any(v["value"] is None for v in nulls["values"])


def test_values_errors(tmp_path):
    c, ds = setup(tmp_path)
    assert c.get(f"/datasets/{ds}/values", params={"table": "nope", "col": 0}, headers=H).status_code == 404
    assert c.get(f"/datasets/{ds}/values", params={"table": "df", "col": 9}, headers=H).status_code == 422
    assert c.get(f"/datasets/{ds}/values", params={"table": "df", "col": 0}).status_code == 401


def test_view_filter_sort_numeric_nulls_last(tmp_path):
    c, ds = setup(tmp_path)
    body = {"table": "df", "sort_col": 1, "sort_dir": "desc", "filters": {}, "rows": 10}
    d = c.post(f"/datasets/{ds}/view", json=body, headers=H).json()
    vals = [r[1] for r in d["rows"]]
    assert vals[:4] == ["150.0", "120.0", "90.0", "30.0"] and vals[-1] is None      # 按数值，不按字符串；空值最后
    assert d["matched_rows"] == 5 and d["total_rows"] == 5
    assert d["row_numbers"][0] == 2                                            # 原表行号
    body = {"table": "df", "sort_col": 1, "sort_dir": "asc", "filters": {"0": ["上海"]}, "rows": 10}
    d = c.post(f"/datasets/{ds}/view", json=body, headers=H).json()
    assert d["matched_rows"] == 2 and [r[1] for r in d["rows"]] == ["30.0", "150.0"]
    d = c.post(f"/datasets/{ds}/view", json={"table": "df", "filters": {"2": [None]}}, headers=H).json()
    assert d["matched_rows"] == 1 and d["rows"][0][0] == "上海"               # 按「空」筛选


def test_long_cells_with_same_prefix_stay_distinct(tmp_path):
    """U7-2（#202）反例：两个前 200 字相同的 300 字单元格，/values 是两项、显示文本相同；按其一筛选只回一行。"""
    a, b = "长" * 250 + "甲" * 50, "长" * 250 + "乙" * 50
    p = tmp_path / "long.csv"
    p.write_text(f"文本,序\n{a},1\n{b},2\n短\u202e值,3\n,4\n", encoding="utf-8")
    c = TestClient(create_app(str(tmp_path / "home"), TOKEN))
    ds = upload(c, str(p))["id"]
    d = c.get(f"/datasets/{ds}/values", params={"table": "df", "col": 0}, headers=H).json()
    assert d["distinct"] == 4
    longs = [v for v in d["values"] if v["value"] and v["value"].startswith("长")]
    assert len(longs) == 2 and all(v["count"] == 1 for v in longs)
    assert {v["label"] for v in longs} == {"长" * 200 + "…"}           # 显示仍按预览截断
    assert len({v["value"] for v in longs}) == 2
    # 短值、方向控制符、空值：键和显示文本与以前一致
    assert {(v["value"], v["label"]) for v in d["values"] if v not in longs} == {("短值", "短值"), (None, None)}
    for v in longs:
        r = c.post(f"/datasets/{ds}/view", json={"table": "df", "filters": {"0": [v["value"]]}}, headers=H).json()
        assert r["matched_rows"] == 1
    got = {c.post(f"/datasets/{ds}/view", json={"table": "df", "filters": {"0": [v["value"]]}}, headers=H).json()["rows"][0][1]
           for v in longs}
    assert got == {"1", "2"}


def test_view_offset_pages_through_matched_rows(tmp_path):
    """U7-3（#208）：/view 带 offset 翻页；row_numbers 是原表行号；越过末尾返回空页；offset 不能为负。"""
    p = tmp_path / "many.csv"
    p.write_text("组,序\n" + "".join(f"{'A' if i % 13 else 'B'},{i}\n" for i in range(1, 131)), encoding="utf-8")
    c = TestClient(create_app(str(tmp_path / "home"), TOKEN))
    ds = upload(c, str(p))["id"]
    body = {"table": "df", "filters": {"0": ["A"]}, "sort_col": 1, "sort_dir": "desc", "rows": 50}
    first = c.post(f"/datasets/{ds}/view", json=body, headers=H).json()
    second = c.post(f"/datasets/{ds}/view", json={**body, "offset": 50}, headers=H).json()
    last = c.post(f"/datasets/{ds}/view", json={**body, "offset": 100}, headers=H).json()
    assert first["matched_rows"] == 120 and first["offset"] == 0 and len(first["rows"]) == 50
    assert [r[1] for r in second["rows"]][:2] == ["75", "74"] and second["offset"] == 50
    assert second["row_numbers"][:2] == [75, 74]
    assert len(last["rows"]) == 20
    seen = [r[1] for d in (first, second, last) for r in d["rows"]]
    assert len(seen) == len(set(seen)) == 120                                  # 三页不重不漏
    assert c.post(f"/datasets/{ds}/view", json={**body, "offset": 500}, headers=H).json()["rows"] == []
    assert c.post(f"/datasets/{ds}/view", json={**body, "offset": -1}, headers=H).status_code == 422


def test_view_rejects_bad_input(tmp_path):
    c, ds = setup(tmp_path)
    assert c.post(f"/datasets/{ds}/view", json={"table": "df", "filters": {"x": ["a"]}}, headers=H).status_code == 422
    assert c.post(f"/datasets/{ds}/view", json={"table": "df", "rows": 1000}, headers=H).status_code == 422


def test_view_cache_invalidates_when_file_changes(tmp_path):
    c, ds = setup(tmp_path)
    q = {"table": "df", "col": 0}
    assert c.get(f"/datasets/{ds}/values", params=q, headers=H).json()["rows"] == 5
    path = os.path.join(str(tmp_path / "home"), "datasets", ds, "t.csv")
    with open(path, "a", encoding="utf-8") as f:
        f.write("深圳,1,e\n")
    assert c.get(f"/datasets/{ds}/values", params=q, headers=H).json()["rows"] == 6


def _counting_reads(monkeypatch):
    import app.tools.csv_io as csv_io
    real, calls = csv_io.read_csv_with_encoding, []

    def wrapped(path, *a, **k):
        calls.append(os.path.basename(path))
        return real(path, *a, **k)
    monkeypatch.setattr(csv_io, "read_csv_with_encoding", wrapped)
    return calls


def _two_datasets(tmp_path):
    c = TestClient(create_app(str(tmp_path / "home"), TOKEN))
    ids = []
    for n in ("a", "b"):
        p = tmp_path / f"{n}.csv"
        p.write_text(CSV, encoding="utf-8")
        ids.append(upload(c, str(p))["id"])
    return c, ids


def test_view_cache_evicts_oldest_over_byte_cap(tmp_path, monkeypatch):
    """U7-4（#204）：两张表加起来超过字节上限时淘汰最旧的一张，刚读的留下。"""
    import app.server.app as srv
    c, (a, b) = _two_datasets(tmp_path)
    calls = _counting_reads(monkeypatch)
    q = {"table": "df", "col": 0}
    c.get(f"/datasets/{a}/values", params=q, headers=H)
    import pandas as pd
    one = int(pd.read_csv(tmp_path / "a.csv").memory_usage(deep=True).sum())
    monkeypatch.setattr(srv, "VIEW_CACHE_MAX_BYTES", int(one * 1.5))     # 放得下一张，放不下两张
    c.get(f"/datasets/{b}/values", params=q, headers=H)
    c.get(f"/datasets/{b}/values", params=q, headers=H)                  # b 命中
    c.get(f"/datasets/{a}/values", params=q, headers=H)                  # a 已被淘汰，重读
    assert calls == ["a.csv", "b.csv", "a.csv"]


def test_view_cache_keeps_single_table_over_cap(tmp_path, monkeypatch):
    """U7-4（#204）：单张表自己就超上限也留在缓存里，连续请求只读一次文件；张数上限照旧。"""
    import app.server.app as srv
    c, (a, _b) = _two_datasets(tmp_path)
    calls = _counting_reads(monkeypatch)
    monkeypatch.setattr(srv, "VIEW_CACHE_MAX_BYTES", 1)
    q = {"table": "df", "col": 0}
    for _ in range(3):
        c.get(f"/datasets/{a}/values", params=q, headers=H)
    c.post(f"/datasets/{a}/view", json={"table": "df", "sort_col": 1}, headers=H)
    assert calls == ["a.csv"]


def test_export_html_escapes_and_validates_png(tmp_path):
    c, ds = setup(tmp_path)
    s = c.post("/sessions", json={"dataset_id": ds}, headers=H).json()
    r = c.post(f"/sessions/{s['id']}/export", params={"download": 1}, json={}, headers=H)
    assert r.status_code == 200 and r.headers["content-type"].startswith("text/html")
    assert "<script" not in r.text.lower()
    bad = {"charts": {"m": {"0": "data:image/png;base64," + base64.b64encode(b"notpng").decode()}}}
    assert c.post(f"/sessions/{s['id']}/export", params={"download": 1}, json=bad, headers=H).status_code == 400
    ok = {"charts": {"m": {"0": PNG}}}
    assert c.post(f"/sessions/{s['id']}/export", params={"download": 1}, json=ok, headers=H).status_code == 200
    assert c.post("/sessions/nope/export", params={"download": 1}, json={}, headers=H).status_code == 404


# ---------- U7-5：字段编辑图并列进会话导出 ----------

from app.server.session_export import (  # noqa: E402
    EDITED_NOTE, MAX_CLIENT_PNG_BYTES, SessionExportError, build_html, decode_export_images,
)

RAW = b"\x89PNG\r\n\x1a\n" + b"0" * 16


def _turn(**kw):
    t = {"question": "q", "answer": "a", "answer_status": "done", "charts": [RAW, RAW], "result_text": ""}
    t.update(kw)
    return t


def test_build_html_puts_edited_right_after_its_chart():
    page = build_html(title="t", dataset="d", exported_at="2026-12-02T03:00:00Z",
                      turns=[_turn(edited={0: (RAW, "利润（平均） · 按渠道")})])
    i0 = page.index('alt="第 1 轮图表 1"')
    ie = page.index('alt="第 1 轮图表 1 的字段编辑图"')
    i1 = page.index('alt="第 1 轮图表 2"')
    assert i0 < ie < i1                                   # 并列：紧跟原图，原图不被替换
    assert page.count(EDITED_NOTE) == 1 and "利润（平均） · 按渠道" in page
    assert page.count("<img") == 3


def test_build_html_without_edited_is_unchanged():
    a = build_html(title="t", dataset="d", exported_at="2026-12-02T03:00:00Z", turns=[_turn()])
    b = build_html(title="t", dataset="d", exported_at="2026-12-02T03:00:00Z", turns=[_turn(edited={})])
    assert a == b and EDITED_NOTE not in a


def test_edited_caption_is_escaped():
    payload = '<img src=x onerror=alert(1)>"\'&'
    page = build_html(title="t", dataset="d", exported_at="2026-12-02T03:00:00Z",
                      turns=[_turn(edited={1: (RAW, payload)})])
    assert "onerror=alert(1)>" not in page and "<img src=x" not in page
    assert "&lt;img src=x onerror=alert(1)&gt;" in page


def test_decode_edited_validates_and_shares_budget():
    charts, edited = decode_export_images({"m": {"0": PNG}}, {"m": {"1": {"png": PNG, "caption": "c" * 500}}})
    assert charts == {"m": {0: RAW}} and edited["m"][1][0] == RAW and len(edited["m"][1][1]) == 200
    bad = "data:image/png;base64," + base64.b64encode(b"notpng").decode()
    for e in ({"m": {"0": {"png": bad}}}, {"m": {"0": PNG}}, {"m": ["x"]}, {"m": {"x": {"png": PNG}}},
              {"m": {"0": {"png": PNG, "caption": 3}}}):
        try:
            decode_export_images(None, e)
        except SessionExportError:
            continue
        raise AssertionError(f"应拒绝：{e!r}")
    half = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\n" + b"0" * (MAX_CLIENT_PNG_BYTES // 2 + 8)).decode()
    decode_export_images({"m": {"0": half}})                     # 单独一张不超
    try:
        decode_export_images({"m": {"0": half}}, {"m": {"0": {"png": half}}})
    except SessionExportError as e:
        assert "48 MB" in str(e)
    else:
        raise AssertionError("charts + edited 合计应超 48 MB")


def test_export_endpoint_edited(tmp_path):
    c, ds = setup(tmp_path)
    s = c.post("/sessions", json={"dataset_id": ds}, headers=H).json()
    url = f"/sessions/{s['id']}/export"
    bad = {"edited": {"m": {"0": {"png": "data:image/png;base64," + base64.b64encode(b"notpng").decode()}}}}
    assert c.post(url, params={"download": 1}, json=bad, headers=H).status_code == 400
    r = c.post(url, params={"download": 1}, json={"edited": {"nope": {"0": {"png": PNG, "caption": "x"}}}}, headers=H)
    assert r.status_code == 200 and EDITED_NOTE not in r.text          # 对不上的 message_id 直接忽略


def test_export_endpoint_edited_with_real_chart(tmp_path):
    """真实会话：一条带 1 张 ECharts 图的回答；编辑图序号 0 进导出并列在原图后，序号 5 越界被忽略。"""
    import json

    from app.server.db import Message, make_sessionmaker
    c, ds = setup(tmp_path)
    s = c.post("/sessions", json={"dataset_id": ds}, headers=H).json()
    S = make_sessionmaker(os.path.join(str(tmp_path / "home"), "datachat.db"))
    with S() as db:
        db.add(Message(session_id=s["id"], role="user", status="done", content="各城市销量"))
        m = Message(session_id=s["id"], role="assistant", status="done", content="见图",
                    result_json=json.dumps({"charts": [{"png": None, "option": {"type": "bar"}}]}))
        db.add(m)
        db.commit()
        mid = m.id
    body = {"charts": {mid: {"0": PNG}},
            "edited": {mid: {"0": {"png": PNG, "caption": "销量（合计） · 按城市"}, "5": {"png": PNG, "caption": "越界"}}}}
    r = c.post(f"/sessions/{s['id']}/export", params={"download": 1}, json=body, headers=H)
    assert r.status_code == 200, r.text
    assert r.text.count(EDITED_NOTE) == 1 and "销量（合计） · 按城市" in r.text and "越界" not in r.text
    assert r.text.index('alt="第 1 轮图表 1"') < r.text.index('alt="第 1 轮图表 1 的字段编辑图"')
