"""M13 第 1 步：build_option（DataFrame → ECharts option）与 validate_spec（白名单）。"""
import copy
import json
import math

import numpy as np
import pandas as pd
import pytest

import app.tools.charts as _ch
from app.tools.charts import (BANNED_KEYS, DISPLAY_UNSAFE, MAX_POINTS, ChartBugError, ChartError, _display_safe,
                              accept_worker_charts, build_option, validate_spec)


def _strict_json(spec):
    json.dumps(spec, allow_nan=False, ensure_ascii=False)


# ---------------------------------------------------------------- 基本图型
def test_bar_from_series_uses_index():
    s = pd.Series([41746, 12852, 11635], index=pd.Index(["SP", "RJ", "MG"], name="customer_state"), name="订单数")
    spec = build_option("bar", s, title="各州订单数")
    o = spec["option"]
    assert spec["kind"] == "bar" and spec["truncated"] is False and spec["v"] == 1
    assert o["xAxis"]["data"] == ["SP", "RJ", "MG"] and o["xAxis"]["name"] == "customer_state"
    assert o["series"] == [{"name": "订单数", "type": "bar", "data": [41746, 12852, 11635]}]
    assert o["title"]["text"] == "各州订单数" and o["legend"]["show"] is False
    assert isinstance(o["series"][0]["data"][0], int)     # numpy.int64 → int
    _strict_json(spec)


def test_wide_multi_series_line():
    df = pd.DataFrame({"月": ["1月", "2月"], "收入": [1.5, 2.0], "成本": [1.0, np.nan]})
    o = build_option("line", df, x="月", y=["收入", "成本"])["option"]
    assert [s["name"] for s in o["series"]] == ["收入", "成本"]
    assert o["series"][1]["data"] == [1.0, None]          # NaN → null
    assert o["legend"]["show"] is True and o["yAxis"]["name"] == ""


def test_long_format_series_pivot_keeps_order():
    df = pd.DataFrame({"年": [2023, 2023, 2024, 2024, 2025], "地区": ["南", "北", "北", "南", "南"],
                       "销量": [1, 2, 3, 4, 5]})
    o = build_option("bar", df, x="年", y="销量", series="地区")["option"]
    assert o["xAxis"]["data"] == ["2023", "2024", "2025"]
    assert [(s["name"], s["data"]) for s in o["series"]] == [("南", [1, 4, 5]), ("北", [2, 3, None])]


def test_area_and_time_axis_iso():
    idx = pd.date_range("2024-01-01", periods=3, freq="D", name="日期")
    o = build_option("area", pd.Series([1, 2, 3], index=idx, name="销售额"))["option"]
    assert o["xAxis"]["data"] == ["2024-01-01", "2024-01-02", "2024-01-03"]
    assert o["series"][0]["areaStyle"] == {} and o["series"][0]["type"] == "line"


def test_pie():
    df = pd.DataFrame({"渠道": ["线上", "线下"], "占比": [0.6, 0.4]})
    o = build_option("pie", df, x="渠道", y="占比")["option"]
    assert o["series"][0]["data"] == [{"name": "线上", "value": 0.6}, {"name": "线下", "value": 0.4}]
    assert o["tooltip"]["trigger"] == "item"


def test_scatter_with_groups_drops_missing_points():
    df = pd.DataFrame({"价格": [1.0, 2.0, 3.0, np.nan], "销量": [10, 20, 30, 40], "类": ["a", "b", "a", "a"]})
    o = build_option("scatter", df, x="价格", y="销量", series="类")["option"]
    assert o["series"][0]["data"] == [[1.0, 10], [3.0, 30]] and o["series"][1]["data"] == [[2.0, 20]]


def test_y_inferred_when_single_numeric_column():
    df = pd.DataFrame({"类": ["a", "b"], "值": [1, 2]})
    assert build_option("bar", df, x="类")["option"]["series"][0]["name"] == "值"


def test_builder_does_not_mutate_input():
    df = pd.DataFrame({"类": ["a", "b"], "值": [1, 2]})
    before = df.copy(deep=True)
    build_option("bar", df, x="类", y="值")
    pd.testing.assert_frame_equal(df, before)


# ---------------------------------------------------------------- 报错（给模型看的中文原因）
@pytest.mark.parametrize("kwargs,frag", [
    (dict(kind="radar"), "不支持的图型"),
    (dict(kind="bar", x="不存在"), "不存在"),
    (dict(kind="bar", x="类", y="类"), "不是数值"),
    (dict(kind="bar", x="类", y=["值", "值2"], series="类"), "二选一"),
    (dict(kind="pie", x="类", y=["值", "值2"]), "饼图"),
    (dict(kind="scatter", x="类", y="值"), "数值列"),
    (dict(kind="bar"), "无法唯一确定"),
])
def test_errors(kwargs, frag):
    df = pd.DataFrame({"类": ["a", "b"], "值": [1, 2], "值2": [3, 4]})
    kind = kwargs.pop("kind")
    with pytest.raises(ChartError, match=frag):
        build_option(kind, df, **kwargs)


def test_long_format_duplicates_rejected():
    df = pd.DataFrame({"x": ["a", "a"], "s": ["u", "u"], "y": [1, 2]})
    with pytest.raises(ChartError, match="groupby"):
        build_option("bar", df, x="x", y="y", series="s")


def test_negative_pie_rejected():
    with pytest.raises(ChartError, match="负"):
        build_option("pie", pd.Series([1, -1], index=["a", "b"]))


def test_empty_rejected():
    with pytest.raises(ChartError, match="空"):
        build_option("bar", pd.DataFrame({"a": [], "b": []}), x="a", y="b")


def test_non_dataframe_rejected():
    with pytest.raises(ChartError, match="DataFrame"):
        build_option("bar", [1, 2, 3])


# ---------------------------------------------------------------- 限量与清洗
def test_truncation_flag_and_cap():
    n = MAX_POINTS + 10
    df = pd.DataFrame({"x": range(n), "a": range(n), "b": range(n)})
    spec = build_option("line", df, x="x", y=["a", "b"])
    assert spec["truncated"] is True
    assert sum(len(s["data"]) for s in spec["option"]["series"]) <= MAX_POINTS


def test_control_chars_and_length_cleaned():
    s = pd.Series([1], index=["a\x00b\u2028c"], name="n" * 500)
    spec = build_option("bar", s, title="t\x07" + "x" * 500)
    o = spec["option"]
    assert o["xAxis"]["data"] == ["a b c"]
    assert len(o["title"]["text"]) <= 100 and "\x07" not in o["title"]["text"]
    assert len(o["series"][0]["name"]) <= 100


def test_builder_passes_html_payload_through_unescaped():
    # 只证明 builder 不转义、不拒绝（转义在渲染边界做，避免双重转义）——这是攻击的前提，不是防御。
    # 防御的断言在第 5 步：对渲染后的 DOM 测 tooltip / 错误消息 / 结论文本三个面（THREAT_MODEL）。
    s = pd.Series([1], index=["<img src=x onerror=alert(1)>"], name="v")
    spec = build_option("bar", s)
    assert spec["option"]["xAxis"]["data"] == ["<img src=x onerror=alert(1)>"]
    assert validate_spec(spec) == []


def test_inf_becomes_null():
    o = build_option("bar", pd.Series([1.0, math.inf, -math.inf], index=list("abc")))["option"]
    assert o["series"][0]["data"] == [1.0, None, None]


# ---------------------------------------------------------------- 白名单
def _ok_spec():
    return build_option("bar", pd.Series([1, 2], index=["a", "b"], name="v"), title="t")


def test_builder_output_passes_validation():
    for kind, data in [("bar", None), ("line", None), ("area", None), ("pie", None)]:
        assert validate_spec(build_option(kind, pd.Series([1, 2], index=["a", "b"]))) == []
    df = pd.DataFrame({"x": [1.0, 2.0], "y": [3, 4]})
    assert validate_spec(build_option("scatter", df, x="x", y="y")) == []


@pytest.mark.parametrize("mutate,frag", [
    (lambda o: o["title"].__setitem__("link", "javascript:alert(1)"), "禁用键"),
    (lambda o: o["title"].__setitem__("sublink", "x"), "禁用键"),
    (lambda o: o.__setitem__("graphic", [{"type": "text"}]), "禁用键"),
    (lambda o: o.__setitem__("dataset", {"source": [[1, 2]]}), "禁用键"),
    (lambda o: o["tooltip"].__setitem__("formatter", "{b}<img>"), "禁用键"),
    (lambda o: o["tooltip"].__setitem__("renderMode", "html"), "禁用键"),
    (lambda o: o.__setitem__("aria", {"enabled": True}), "禁用键"),
    (lambda o: o.__setitem__("toolbox", {"feature": {"dataView": {}}}), "禁用键"),
    (lambda o: o["series"][0].__setitem__("formatter", "{c}"), "禁用键"),
    (lambda o: o["series"][0].__setitem__("label", {"show": True}), "不在白名单"),
    (lambda o: o["series"][0].__setitem__("type", "line"), "不一致"),
    (lambda o: o["series"][0].__setitem__("areaStyle", {}), "不一致"),
    (lambda o: o.__setitem__("visualMap", {"pieces": []}), "不在白名单"),
    (lambda o: o["yAxis"].__setitem__("min", 0), "不在白名单"),
    (lambda o: o["series"][0].__setitem__("data", [1, "2"]), "数值或 null"),
    (lambda o: o["series"][0].__setitem__("data", [1]), "长度"),
    (lambda o: o["series"][0].__setitem__("type", "custom"), "不允许"),
    (lambda o: o.__setitem__("color", ["#1F6FB2"]), "不在白名单"),     # 配色归前端主题（F3 第四步）
    (lambda o: o["title"].__setitem__("text", "a\x00b"), "控制字符"),
    (lambda o: o["legend"].__setitem__("show", "yes"), "类型应为"),
    (lambda o: o["series"][0].__setitem__("data", [float("nan"), 1]), "数值或 null"),
])
def test_validation_rejects(mutate, frag):
    spec = copy.deepcopy(_ok_spec())
    mutate(spec["option"])
    problems = validate_spec(spec)
    assert problems and any(frag in p for p in problems), problems


def test_validation_rejects_callable_and_bad_envelope():
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["title"]["text"] = lambda: 1
    assert validate_spec(spec)
    assert validate_spec({"option": {}}) == ["spec 结构应为 {v, kind, truncated, x_kind, option}"]
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["series"] = []
    assert any("非空" in p for p in validate_spec(spec))


def test_too_many_points_rejected():
    spec = copy.deepcopy(_ok_spec())
    n = MAX_POINTS + 1
    spec["option"]["xAxis"]["data"] = ["c"] * n
    spec["option"]["series"][0]["data"] = [1] * n
    assert any("上限" in p for p in validate_spec(spec))


def test_banned_keys_cover_dom_channels():
    assert {"link", "sublink", "graphic", "formatter", "dataset", "aria", "toolbox", "renderMode"} <= BANNED_KEYS


def test_kind_mismatch_rejected():
    spec = copy.deepcopy(_ok_spec())
    spec["kind"] = "pie"
    assert any("不一致" in p for p in validate_spec(spec))


# ---------------------------------------------------------------- 脏数据（闸门 class 2 的坑回流到单测）
def test_missing_category_shown_as_missing_not_fake_value():
    # pd.NA / NaN / None 类目不得变成 '<NA>' / 'nan' 这种看似真实的取值
    for miss in (pd.NA, np.nan, None):
        o = build_option("bar", pd.Series([1, 2], index=pd.Index(["a", miss], dtype=object)))["option"]
        assert o["xAxis"]["data"] == ["a", "（缺失）"], miss


def test_nullable_dtypes():
    df = pd.DataFrame({"地区": pd.array(["华东", pd.NA, "华北"], dtype="string"),
                       "销量": pd.array([1, pd.NA, 3], dtype="Int64")})
    o = build_option("bar", df, x="地区", y="销量")["option"]
    assert o["xAxis"]["data"] == ["华东", "（缺失）", "华北"] and o["series"][0]["data"] == [1, None, 3]
    o = build_option("pie", df, x="地区", y="销量")["option"]
    assert [d["name"] for d in o["series"][0]["data"]] == ["华东", "华北"]      # 缺失值的扇区不画
    long = pd.DataFrame({"x": ["a", "a"], "s": pd.array(["u", pd.NA], dtype="string"), "y": [1, 2]})
    o = build_option("bar", long, x="x", y="y", series="s")["option"]
    assert [s["name"] for s in o["series"]] == ["u", "（缺失）"]


def test_error_message_keeps_column_names_raw_but_without_control_chars():
    df = pd.DataFrame({"<img src=x onerror=alert(1)>": [1], "a\x00b": [2]})
    with pytest.raises(ChartError) as e:
        build_option("bar", df, x="不存在")
    msg = str(e.value)
    assert "<img src=x onerror=alert(1)>" in msg and "\x00" not in msg   # 转义归渲染边界，见 THREAT_MODEL


def test_chinese_columns_from_gbk_csv(tmp_path):
    from app.tools.csv_io import read_csv
    p = tmp_path / "gbk.csv"
    p.write_bytes("门店,销售额\n南京店,10\n苏州店,20\n".encode("gbk"))
    df = read_csv(str(p))
    o = build_option("bar", df, x="门店", y="销售额", title="各门店销售额")["option"]
    assert o["xAxis"]["data"] == ["南京店", "苏州店"] and o["series"][0]["name"] == "销售额"


def test_merged_header_multiindex_columns_rejected():
    df = pd.DataFrame([[1, 2]], columns=pd.MultiIndex.from_tuples([("销售", "数量"), ("销售", "金额")]))
    with pytest.raises(ChartError, match="多级列名"):
        build_option("bar", df)


def test_total_and_sentinel_rows_pass_through_unchanged():
    # builder 不猜“合计”“未登记”是不是脏行：同名的真实类目也可能存在。清洗归数据层（B65），
    # 这里把现状钉住：原样出图，不静默删行——删不删由上游代码显式决定。
    s = pd.Series([10, 20, 30, 60], index=["南京", "未登记", "苏州", "合计"], name="销量")
    o = build_option("bar", s)["option"]
    assert o["xAxis"]["data"] == ["南京", "未登记", "苏州", "合计"] and o["series"][0]["data"] == [10, 20, 30, 60]


# ---------------------------------------------------------------- F3 第三步：渲染面规范化 + 闸门（THREAT_MODEL §2.3）

_EVIL = "a{b}c\nd|e\tf"


def _strings(node):
    if isinstance(node, str):
        yield node
    elif isinstance(node, dict):
        for k, v in node.items():
            yield k
            yield from _strings(v)
    elif isinstance(node, list):
        for v in node:
            yield from _strings(v)


def test_display_safe_replaces_unsafe_and_keeps_tab_and_pipe():
    assert _display_safe(_EVIL) == "a\uff5bb\uff5dc d|e\tf"
    assert _display_safe({"k": [_EVIL, 1, None, True]}) == {"k": ["a\uff5bb\uff5dc d|e\tf", 1, None, True]}
    assert _display_safe("纯文本 abc") == "纯文本 abc"                   # 反例：没有不安全字符时原样


def test_builder_output_has_no_unsafe_chars_anywhere():
    """每个用户字符串入口（标题、轴名、类目、系列名两种来源、饼图扇区名）都带上全部不安全字符，产物里一个都不剩。"""
    df = pd.DataFrame({_EVIL: [_EVIL + "1", _EVIL + "2"], "s" + _EVIL: [_EVIL, _EVIL + "x"],
                       "n" + _EVIL: [1, 2], "m" + _EVIL: [3, 4]})
    specs = [build_option("bar", df, x=_EVIL, y=["n" + _EVIL, "m" + _EVIL], title=_EVIL),
             build_option("line", df, x=_EVIL, y="n" + _EVIL, series="s" + _EVIL, title=_EVIL),
             build_option("pie", df, x=_EVIL, y="n" + _EVIL, title=_EVIL),
             build_option("scatter", df, x="n" + _EVIL, y="m" + _EVIL, series="s" + _EVIL, title=_EVIL)]
    for spec in specs:
        assert validate_spec(spec) == []
        assert not [s for s in _strings(spec["option"]) if any(c in s for c in DISPLAY_UNSAFE)]
        assert "a\uff5bb\uff5dc d|e\tf" == spec["option"]["title"]["text"]


def test_crlf_in_cells_leaves_no_raw_cr_on_canvas():
    """Windows 导出的 CSV 单元格里是 \r\n：\r 不在 DISPLAY_UNSAFE，靠 _clean_str 的 _CTRL 变成空格（"上  下"，两个空格）。
    钉住"产物里没有裸 \r"，防止以后放宽 _CTRL 时 \r 悄悄回到画布（PR #46 windows CI 暴露）。"""
    df = pd.DataFrame({"c\r\nx": ["上\r\n下", "a\rb"], "n": [1, 2]})
    spec = build_option("bar", df, x="c\r\nx", y="n", title="t\r\nx")
    assert validate_spec(spec) == []
    assert not [s for s in _strings(spec["option"]) if "\r" in s]
    assert spec["option"]["title"]["text"] == "t  x"


def test_message_exits_keep_raw_text():
    """消息出口保持原文：ChartError 的"可用列"、accept_worker_charts 的 _msgs 里 { } \\n 原样。
    这是挡住"把规范化挪进 _clean_str"的唯一测试——模型照抄全角列名会陷入"列不存在"死循环。"""
    df = pd.DataFrame({"{a}": [1], "x\ny": [2]})
    with pytest.raises(ChartError) as e:
        build_option("bar", df, x="不存在", y="{a}")
    assert "{a}" in str(e.value) and "x\ny" in str(e.value) and "\uff5b" not in str(e.value)
    out = accept_worker_charts({"chart_errors": ["列 '{a}' 不存在\n可用列：{b}"], "charts": []})
    assert out["chart_errors"] == ["列 '{a}' 不存在\n可用列：{b}"]


@pytest.mark.parametrize("mutate", [
    lambda o: o["title"].__setitem__("text", "t{x|y}"),
    lambda o: o["title"].__setitem__("text", "上\n下"),
    lambda o: o["xAxis"]["data"].__setitem__(0, "}"),
    lambda o: o["series"][0].__setitem__("name", "{"),
    lambda o: o["grid"].__setitem__("left", "3%{"),
])
def test_gate_rejects_hand_built_unsafe_spec(mutate):
    """拒绝路径：绕过 builder 手工塞不安全字符。对 builder 产物闸门永远不触发，所以必须这样单独测。"""
    spec = copy.deepcopy(_ok_spec())
    mutate(spec["option"])
    problems = validate_spec(spec)
    assert any("渲染不安全字符" in p for p in problems), problems


def test_gate_rejects_unsafe_dict_key():
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["title"]["te{xt"] = "x"
    assert any("键" in p and "渲染不安全字符" in p for p in validate_spec(spec))


def test_gate_covers_fields_not_in_allowed(monkeypatch):
    """遍历覆盖：给 _ALLOWED 临时加一个新字段，闸门照样拦（它不看规则表）。"""
    allowed = copy.deepcopy(_ch._ALLOWED)
    allowed["yAxis"]["nameNew"] = _ch._STR
    monkeypatch.setattr(_ch, "_ALLOWED", allowed)
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["yAxis"]["nameNew"] = "ok"
    assert validate_spec(spec) == []                                   # 对照：新字段本身合法
    spec["option"]["yAxis"]["nameNew"] = "a{b"
    assert any("yAxis.nameNew" in p and "渲染不安全字符" in p for p in validate_spec(spec))


def test_display_safe_and_gate_share_charset(monkeypatch):
    """漂移测试：含全部不安全字符的串经 _display_safe 必过闸门；给 DISPLAY_UNSAFE 加一个字符，两侧同时生效。"""
    every = "".join(DISPLAY_UNSAFE) + "正常"
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["title"]["text"] = _display_safe(every)
    assert validate_spec(spec) == []
    monkeypatch.setitem(_ch.DISPLAY_UNSAFE, "\u200b", "")
    spec["option"]["title"]["text"] = "零\u200b宽"
    assert any("渲染不安全字符" in p for p in validate_spec(spec))    # 闸门侧生效
    assert "\u200b" not in build_option("bar", pd.Series([1], index=["零\u200b宽"]))["option"]["xAxis"]["data"][0]  # 规范化侧生效


def test_builder_slip_becomes_chart_bug_error(monkeypatch):
    """builder 漏规范化（_display_safe 失效）时闸门变红，记 ChartBugError，不放出去。"""
    monkeypatch.setattr(_ch, "_display_safe", lambda o: o)
    with pytest.raises(ChartBugError, match="渲染不安全字符"):
        build_option("bar", pd.Series([1], index=["{a}"]))


def test_grid_uses_outer_bounds_and_contain_label_is_gone():
    # 第四步改判：outerBoundsContain axisLabel → all（轴名也纳入外边界；'axisLabel' 时 x 轴名画出画布），
    # clamp 显式写 25%（官方默认，不靠默认值）
    assert "containLabel" not in _ch._ALLOWED["grid"]
    assert _ch._ENUMS[("grid", "outerBoundsMode")] == {"same"}
    assert _ch._ENUMS[("grid", "outerBoundsContain")] == {"all"}
    want = {"outerBoundsMode": "same", "outerBoundsContain": "all",
            "outerBoundsClampWidth": "25%", "outerBoundsClampHeight": "25%"}
    for kind in ("bar", "line", "area"):
        g = build_option(kind, pd.Series([1, 2], index=["a", "b"]))["option"]["grid"]
        assert want.items() <= g.items() and "containLabel" not in g
    g = build_option("scatter", pd.DataFrame({"x": [1.0], "y": [2.0]}), x="x", y="y")["option"]["grid"]
    assert want.items() <= g.items() and "containLabel" not in g
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["grid"]["containLabel"] = True
    assert any("grid.containLabel 不在白名单" in p for p in validate_spec(spec))
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["grid"]["outerBoundsContain"] = "axisLabel"
    assert any("不允许" in p for p in validate_spec(spec))
    spec = copy.deepcopy(_ok_spec())
    spec["option"]["grid"]["outerBoundsClampWidth"] = "10%"
    assert any("不允许" in p for p in validate_spec(spec))


def test_option_has_no_color_and_palettes_agree():
    """F3 第四步：echarts mergeTheme 在 option.color 存在时整条跳过主题配色，所以 option 不带 color；
    两份 PALETTE（ECharts 主题导出 / matplotlib prop_cycle）测试钉住，只改一边就红。"""
    from app.tools import plotting
    assert _ch.PALETTE == plotting.PALETTE
    assert "color" not in _ch._ALLOWED and not hasattr(_ch, "_HEX")
    for kind, df, kw in [("bar", pd.Series([1, 2], index=["a", "b"]), {}),
                         ("pie", pd.Series([1, 2], index=["a", "b"]), {}),
                         ("scatter", pd.DataFrame({"x": [1.0], "y": [2.0]}), {"x": "x", "y": "y"})]:
        assert "color" not in build_option(kind, df, **kw)["option"]


def test_axis_names_truncate_with_ellipsis():
    """F3 第四步：长轴名靠收缩 grid 包不住，按轴截断；省略号自述被截。"""
    assert _ch._AXIS_NAME_TRUNCATE == {"maxWidth": 120, "ellipsis": "\u2026"}
    o = build_option("bar", pd.Series([1, 2], index=["a", "b"]))["option"]
    sc = build_option("scatter", pd.DataFrame({"x": [1.0], "y": [2.0]}), x="x", y="y")["option"]
    for ax in (o["xAxis"], o["yAxis"], sc["xAxis"], sc["yAxis"]):
        assert ax["nameTruncate"] == {"maxWidth": 120, "ellipsis": "\u2026"}
    # 轴名横向不占宽：x 在轴下方居中，y 左对齐向右伸（320 宽画布上 plot 区 ≥ 50% 由 vitest 断言）
    for x, y in ((o["xAxis"], o["yAxis"]), (sc["xAxis"], sc["yAxis"])):
        assert x["nameLocation"] == "middle" and y["nameTextStyle"] == {"align": "left"}
    assert o["xAxis"] is not sc["xAxis"] and o["yAxis"]["nameTextStyle"] is not sc["yAxis"]["nameTextStyle"]
    assert "nameTruncate" not in build_option("pie", pd.Series([1, 2], index=["a", "b"]))["option"]["series"][0]


# ------------------------------------------------------------------ F3 第五步：x_kind、几何登记表
def test_x_kind_sits_beside_option_and_is_correct():
    """x_kind 在 spec 层和 option 并列（不进 option：option 只放交给 ECharts 的东西）。category / time / value 各一例。"""
    from app.tools.charts import X_KINDS
    cat = build_option("bar", pd.DataFrame({"城": ["a", "b"], "v": [1, 2]}), x="城", y="v")
    tm = build_option("line", pd.DataFrame({"d": pd.date_range("2026-01-01", periods=3), "v": [1, 2, 3]}), x="d", y="v")
    pie_tm = build_option("pie", pd.DataFrame({"d": pd.date_range("2026-01-01", periods=3), "v": [1, 2, 3]}), x="d", y="v")
    sc = build_option("scatter", pd.DataFrame({"a": [1, 2], "b": [3, 4]}), x="a", y="b")
    assert [cat["x_kind"], tm["x_kind"], pie_tm["x_kind"], sc["x_kind"]] == ["category", "time", "time", "value"]
    assert set(X_KINDS) == {"category", "time", "value"}
    for spec in (cat, tm, pie_tm, sc):
        # 原型 proto/flint-edit：spec 末尾多一个可选的 table（出图用的 df），加字段不升版
        assert list(spec) == ["v", "kind", "truncated", "x_kind", "option", "table"] and "x_kind" not in spec["option"]


def test_validate_spec_checks_x_kind():
    spec = build_option("bar", pd.DataFrame({"城": ["a", "b"], "v": [1, 2]}), x="城", y="v")
    assert validate_spec(spec) == []
    assert any("未知 x_kind" in p for p in validate_spec({**spec, "x_kind": "date"}))
    assert any("x_kind 与图型不符" in p for p in validate_spec({**spec, "x_kind": "value"}))
    no_xk = {k: v for k, v in spec.items() if k != "x_kind"}
    assert validate_spec(no_xk) == ["spec 结构应为 {v, kind, truncated, x_kind, option}"]


# 直角坐标里不是"契约归一"对象的键：每张图自己的内容或框架（bottom 随系列数变、name / data 来自数据）。
# 不在这里也不在 GEOMETRY 里的键 = 新加了几何键却没登记，测试红（F3 第五步：normalize 靠 GEOMETRY 归一历史 spec）。
_PER_CHART = {"grid": {"top", "bottom"},
              "xAxis": {"type", "name", "data", "boundaryGap", "scale", "axisLabel"},
              "yAxis": {"type", "name", "scale"}}


def test_geometry_registry_matches_builder_both_ways():
    from app.tools.charts import GEOMETRY
    df = pd.DataFrame({"城": ["a", "b"], "v": [1, 2], "w": [3, 4]})
    t = pd.DataFrame({"d": pd.date_range("2026-01-01", periods=2), "v": [1, 2]})
    specs = [build_option("bar", df, x="城", y="v"), build_option("line", df, x="城", y=["v", "w"]),
             build_option("area", t, x="d", y="v"), build_option("scatter", df, x="v", y="w")]
    for spec in specs:
        o = spec["option"]
        for part, reg in GEOMETRY.items():
            for k, v in reg.items():                       # 登记的每个键都在产物里，值相同
                assert o[part][k] == v, (spec["kind"], part, k)
            unknown = set(o[part]) - set(reg) - _PER_CHART[part]   # 产物里的每个键要么登记了、要么是逐图内容
            assert not unknown, (spec["kind"], part, unknown)


def test_schema_exports_step5_contract():
    import importlib.util, os
    from app.tools.charts import GEOMETRY, MAX_PIE_SLICES, SHOW_SYMBOL_MAX
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    sp = importlib.util.spec_from_file_location("gen_ui_types", os.path.join(root, "scripts", "gen_ui_types.py"))
    mod = importlib.util.module_from_spec(sp)
    sp.loader.exec_module(mod)
    s = mod.chart_schema()
    assert s["geometry"] == GEOMETRY and s["pie_max_slices"] == MAX_PIE_SLICES and s["show_symbol_max"] == SHOW_SYMBOL_MAX
    groups = mod.kind_fixtures()["groups"]
    assert set(groups["single"]) == {"bar", "line", "area", "pie"} and set(groups["holes"]) == {"bar", "line", "area"}
    assert all(validate_spec(sp_) == [] for g in groups.values() for sp_ in g.values())


def test_schema_exports_display_contract():
    """V2b B3：前端 sanitizeTitle 用的渲染面替换表和标题限长，从 chart_schema.json 的 display 读，必须等于 charts.py 常量。"""
    import importlib.util, json, os
    from app.tools.charts import DISPLAY_UNSAFE, TITLE_MAX
    root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    sp = importlib.util.spec_from_file_location("gen_ui_types", os.path.join(root, "scripts", "gen_ui_types.py"))
    mod = importlib.util.module_from_spec(sp)
    sp.loader.exec_module(mod)
    assert mod.chart_schema()["display"] == {"unsafe": DISPLAY_UNSAFE, "title_max": TITLE_MAX}
    with open(os.path.join(root, "ui", "web", "src", "generated", "chart_schema.json"), encoding="utf-8") as f:
        assert json.load(f)["display"] == {"unsafe": DISPLAY_UNSAFE, "title_max": TITLE_MAX}


# ------------------------------------------------------------------ 原型：spec.table（字段编辑用）
def test_table_carries_the_charted_frame():
    from app.tools.charts import validate_spec
    df = pd.DataFrame({"城市": ["北京", "上海"], "月份": pd.to_datetime(["2026-01-01", "2026-02-01"]),
                       "销量": [3, float("nan")], "备注": ["a{b}", None]})
    spec = build_option("bar", df, x="城市", y="销量")
    t = spec["table"]
    # 出图用到的列（x=城市、y=销量）排最前，其余按 df 顺序
    assert [c["name"] for c in t["columns"]] == ["城市", "销量", "月份", "备注"]
    assert [c["type"] for c in t["columns"]] == ["Category", "Quantity", "DateTime", "Category"]
    assert t["rows"] == [["北京", 3, "2026-01-01", "a｛b｝"], ["上海", None, "2026-02-01", None]]
    assert t["truncated"] is False and validate_spec(spec) == []


def test_table_series_index_becomes_first_column():
    s = pd.Series([1, 2], index=pd.Index(["a", "b"], name="城"), name="v")
    t = build_option("bar", s)["table"]
    assert [c["name"] for c in t["columns"]] == ["城", "v"] and t["rows"] == [["a", 1], ["b", 2]]


def test_table_is_capped():
    from app.tools.charts import TABLE_MAX_CELLS, TABLE_MAX_COLS
    df = pd.DataFrame({f"c{i}": range(400) for i in range(25)})
    df["x"] = [f"k{i}" for i in range(400)]
    t = build_option("bar", df.head(400), x="x", y="c0")["table"]
    assert len(t["columns"]) == TABLE_MAX_COLS and len(t["rows"]) * len(t["columns"]) <= TABLE_MAX_CELLS
    assert t["truncated"] is True


def test_validate_rejects_bad_table():
    from app.tools.charts import validate_spec
    spec = build_option("bar", pd.DataFrame({"城": ["a", "b"], "v": [1, 2]}), x="城", y="v")
    for bad in ({"columns": [], "rows": [], "truncated": False},
                {"columns": [{"name": "a", "type": "Bogus"}], "rows": [], "truncated": False},
                {"columns": [{"name": "a", "type": "Category"}], "rows": [["x", "y"]], "truncated": False},
                {"columns": [{"name": "a", "type": "Category"}], "rows": [[{"k": 1}]], "truncated": False},
                {"columns": [{"name": "a", "type": "Category"}], "rows": [["{x}"]], "truncated": False}):
        assert validate_spec({**spec, "table": bad}), bad
    legacy = {k: v for k, v in spec.items() if k != "table"}
    assert validate_spec(legacy) == []


def test_table_keeps_charted_columns_first_when_cut():
    """审查 M2：截列时出图用到的 x / y / series 一定在。"""
    df = pd.DataFrame({f"c{i}": range(3) for i in range(25)})
    df["城市"] = ["a", "b", "c"]
    df["组"] = ["g", "g", "h"]
    t = build_option("bar", df, x="城市", y="c24", series="组")["table"]
    names = [c["name"] for c in t["columns"]]
    assert names[:3] == ["城市", "c24", "组"] and len(names) == 20 and t["truncated"] is True


def test_table_byte_cap():
    """审查 M4：按字节截行。"""
    from app.tools.charts import TABLE_MAX_BYTES
    df = pd.DataFrame({"x": [f"{i:03d}" + "长" * 190 for i in range(2000)], "v": range(2000)})
    t = build_option("bar", df.head(2000).iloc[:, :2], x="x", y="v")
    import json as _j
    assert len(_j.dumps(t["table"]["rows"], ensure_ascii=False).encode()) <= TABLE_MAX_BYTES and t["table"]["truncated"]


def test_gate_table_parity():
    """审查 M3：闸门查控制字符、超长、重名、类型一致、日期格式。"""
    from app.tools.charts import validate_spec
    spec = build_option("bar", pd.DataFrame({"城": ["a", "b"], "v": [1, 2]}), x="城", y="v")
    C = [{"name": "a", "type": "Category"}]
    for bad in ({"columns": C, "rows": [["x\x01"]], "truncated": False},
                {"columns": C, "rows": [["长" * 201]], "truncated": False},
                {"columns": C + [{"name": "a", "type": "Quantity"}], "rows": [], "truncated": False},
                {"columns": [{"name": "q", "type": "Quantity"}], "rows": [["1"]], "truncated": False},
                {"columns": [{"name": "d", "type": "DateTime"}], "rows": [["明天"]], "truncated": False},
                {"columns": [{"name": "a\x02", "type": "Category"}], "rows": [], "truncated": False}):
        assert validate_spec({**spec, "table": bad}), bad


def test_table_period_is_category_and_chart_survives():
    df = pd.DataFrame({"季": pd.period_range("2026Q1", periods=3, freq="Q"), "v": [1, 2, 3]})
    spec = build_option("bar", df, x="季", y="v")
    assert spec["table"]["columns"][0]["type"] == "Category"


def test_table_names_deduped_after_normalizing():
    """审查低危：先规范化再去重。「a{b}」规范化后与「a｛b｝」同名，第二列要加后缀。"""
    from app.tools.charts import validate_spec
    df = pd.DataFrame({"x": ["p", "q"], "a{b}": [1, 2], "a｛b｝": [3, 4]})
    spec = build_option("bar", df, x="x", y="a{b}")
    names = [c["name"] for c in spec["table"]["columns"]]
    assert len(names) == len(set(names)) == 3
    assert names[1:] == ["a｛b｝", "a｛b｝_"]
    assert validate_spec(spec) == []
