"""#241：codegen 前的确定性拒答（缺外部参考值、时段覆盖不足）。

示例刻意不用 holdout m12 与盲测题的原话。
"""
import pandas as pd
import pytest
from datetime import date

from app.core import coverage_guard as G


def _daily(start, end, col="日期"):
    days = pd.date_range(start, end, freq="D")
    return pd.DataFrame({col: days.strftime("%Y-%m-%d"), "销量": range(len(days))})


# ---------------------------------------------------------------- 时段覆盖
def test_named_year_with_partial_data_is_refused():
    df = _daily("2023-01-01", "2023-03-31")
    v = G.check("2023 年全年的日均销量是多少？", df)
    assert v.refusal and v.refusal.startswith("无法回答：")
    assert "2023-01-01" in v.refusal and "2023-03-31" in v.refusal
    assert v.hits[0]["kind"] == "time" and v.hits[0]["coverage"] < G.COVERAGE_MIN


def test_named_month_truncated_is_refused():
    df = _daily("2023-01-01", "2023-05-08")
    v = G.check("2023 年 5 月的销量合计是多少？", df)
    assert v.refusal and "2023 年 5 月" in v.refusal


def test_named_quarter_and_half_year():
    df = _daily("2023-01-01", "2023-07-20")
    assert G.check("2023 年第三季度销量合计？", df).refusal
    assert G.check("2023 年下半年销量合计？", df).refusal
    assert G.check("2023 年上半年销量合计？", df).refusal is None


def test_full_coverage_passes_silently():
    df = _daily("2023-01-01", "2023-12-31")
    v = G.check("2023 年 6 月的销量合计是多少？", df)
    assert v.refusal is None and v.disclose is None


def test_mostly_covered_named_period_is_answered_with_disclosure():
    df = _daily("2023-01-01", "2023-11-15")      # 2023 年覆盖约 87%：撑得起，但要写明
    v = G.check("2023 年销量合计是多少？", df)
    assert v.refusal is None and v.disclose and "2023-11-15" in v.disclose


def test_rolling_year_window_needs_a_year_of_data():
    df = _daily("2023-10-01", "2023-11-29")      # 只有 60 天
    assert G.check("过去一年的日均销量是多少？", df).refusal


def test_rolling_short_window_is_never_refused_only_disclosed():
    df = _daily("2023-11-01", "2023-11-29")      # 不到一个月
    v = G.check("最近三个月的销量趋势怎么样？", df)
    assert v.refusal is None and v.disclose


def test_rolling_window_anchors_at_latest_record_not_today():
    df = _daily("2020-01-01", "2021-06-30")      # 数据早于今天很多年也照样能算「近一年」
    assert G.check("近一年的销量合计是多少？", df).refusal is None


def test_open_ended_years_and_custom_ranges_are_not_judged():
    df = _daily("2023-03-01", "2023-04-30")
    assert G.check("2023 年以来的销量合计？", df).hits == []
    assert G.check("2023 年 3 月 1 日至 4 月 30 日的销量合计？", df).hits == []


def test_bare_number_is_not_a_year():
    df = _daily("2023-01-01", "2023-01-31")
    assert G.check("销量超过 2023 的天数有几天？", df).hits == []


def test_multi_table_passes_if_any_axis_covers():
    t1 = _daily("2023-01-01", "2023-02-28", col="下单日期")
    t2 = _daily("2023-01-01", "2023-12-31", col="发货日期")
    assert G.check("2023 年全年销量合计？", {"订单": t1, "发货": t2}).refusal is None


def test_multi_table_named_table_is_the_only_axis():
    t1 = _daily("2023-01-01", "2023-02-28", col="下单日期")
    t2 = _daily("2023-01-01", "2023-12-31", col="发货日期")
    assert G.check("订单表 2023 年全年的单量？", {"订单": t1, "发货": t2}).refusal


def test_no_date_column_no_judgement():
    df = pd.DataFrame({"城市": ["甲", "乙"], "销量": [1, 2]})
    assert G.check("2023 年全年销量合计？", df).hits == []


# ---------------------------------------------------------------- 外部参考值
@pytest.fixture
def food():
    return pd.DataFrame({"食物": ["甲", "乙"], "钙_毫克": [120.0, 30.0]})


def test_missing_reference_value_is_refused(food):
    v = G.check("每 100 克甲能满足成年人每日钙推荐摄入量的百分之几？", food)
    # 题面有「100 克」这个非年份数字 → 视为给了数值，不拦（宁漏不误）
    assert v.refusal is None
    v = G.check("甲的钙含量占推荐摄入量的比例是多少？", food)
    assert v.refusal and "推荐摄入量" in v.refusal and v.hits[0]["kind"] == "reference"


def test_reference_given_in_question_passes(food):
    assert G.check("钙推荐摄入量按 800 毫克算，甲占多少比例？", food).refusal is None


def test_reference_documented_in_dictionary_passes(food):
    notes = "钙_毫克：每 100 克含量；国标推荐摄入量见字段说明 800 毫克"
    assert G.check("甲的钙含量占推荐摄入量的比例是多少？", food, notes).refusal is None


def test_reference_term_without_relation_is_ignored(food):
    assert G.check("推荐摄入量是什么意思？", food).hits == []


def test_threshold_and_currency(food):
    assert G.check("钙含量超过阈值的食物有几种？", food).refusal
    assert G.check("把钙含量折合成美元是多少？", food).refusal


def test_currency_column_present_passes():
    df = pd.DataFrame({"金额_元": [1.0], "美元汇率": [7.1]})
    assert G.check("金额折合成美元是多少？", df).refusal is None


def test_standard_deviation_is_not_a_standard(food):
    assert G.check("钙含量的标准差是多少？", food).hits == []


def test_empty_question():
    assert G.check("", pd.DataFrame()).hits == []


# ---------------------------------------------------------------- #243 加固
def _hourly(start_day, days):
    rows = [f"{d.year}/{d.month}/{d.day} {h}" for d in pd.date_range(start_day, periods=days) for h in range(24)]
    return pd.DataFrame({"监测时间": rows, "PM2.5": [1.0] * len(rows)})


def test_hour_only_timestamps_form_a_time_axis():
    df = _hourly("2015-01-01", 40)
    v = G.check("2015 年全年的 PM2.5 均值是多少？", df)
    assert v.refusal and "监测时间" in v.refusal
    assert G.check("2015 年 1 月的 PM2.5 均值是多少？", df).refusal is None


def test_pollutant_names_and_counts_are_not_reference_values():
    df = _hourly("2015-01-01", 3)
    assert G.check("8 个站点里 PM2.5 超过限值的小时占比是多少？", df).refusal
    assert G.check("SO2 浓度达标线以下的小时占比？", df).refusal
    # 真给了数值仍照用
    assert G.check("PM2.5 超过 75 的小时数占比是多少？（按 75 作为限值）", df).refusal is None


# ------------------------------------------- #241 验收 1：未命中 / 只披露时模型输入不变
import inspect  # noqa: E402

from app.core import service  # noqa: E402


def _capture_inputs(monkeypatch, tmp_path, question, agent, guard_off):
    seen = []

    def fake(*args, **kwargs):
        res = args[1]
        names = list(inspect.signature(real[agent]).parameters)
        bound = dict(zip(names, args)) | kwargs
        seen.append({k: (v.to_csv() if isinstance(v, pd.DataFrame) else repr(v))
                     for k, v in bound.items()
                     if k not in ("em", "res", "tracker", "cfg", "chat_model", "memory")})
        res.answer, res.executed = "答案", True
        yield from ()

    real = {"workflow": service._run_workflow, "react": service._run_react}
    monkeypatch.setattr(service, "_run_workflow" if agent == "workflow" else "_run_react", fake)
    if guard_off:
        monkeypatch.setattr(G, "check", lambda *a, **k: G.Verdict())
    p = tmp_path / "orders.csv"
    pd.DataFrame({"下单日期": pd.date_range("2024-01-01", "2024-12-31").strftime("%Y-%m-%d"),
                  "金额": 1.0}).to_csv(p, index=False)
    r = service.analyze(str(p), question, agent=agent, chat_model=object(), memory_mode="off", rewrite=False)
    return seen, r


@pytest.mark.parametrize("agent", ["workflow", "react"])
@pytest.mark.parametrize("question", ["2024 年的总金额是多少？", "最近 500 天的金额趋势如何？"])
def test_guard_miss_or_disclose_leaves_model_inputs_identical(monkeypatch, tmp_path, agent, question):
    with monkeypatch.context() as m:
        on, r_on = _capture_inputs(m, tmp_path, question, agent, guard_off=False)
    with monkeypatch.context() as m:
        off, _ = _capture_inputs(m, tmp_path, question, agent, guard_off=True)
    assert on and on == off
    assert r_on.answer.startswith("答案")
    assert ("500 天" in question) == (r_on.answer != "答案")   # 只披露：模型输入不变，结论末尾补覆盖说明


# ------------------------------------------- #241 验收 1：未来日历
def _calendar(start, days):
    return pd.DataFrame({"日期": pd.date_range(start, periods=days).strftime("%Y-%m-%d"), "可订": True})


def test_past_question_on_all_future_calendar_is_refused():
    df = _calendar("2027-01-01", 365)
    v = G.check("过去一年实际的平均入住率是多少？", df, today=date(2026, 12, 9))
    assert v.refusal and "今天" in v.refusal and v.hits[0]["kind"] == "future"


def test_future_calendar_without_past_wording_or_with_past_axis_passes():
    fut = _calendar("2027-01-01", 365)
    assert G.check("未来一个月可订天数是多少？", fut, today=date(2026, 12, 9)).refusal is None
    both = {"日历": fut, "订单": _calendar("2025-12-01", 365)}
    assert G.check("过去一年的订单量是多少？", both, today=date(2026, 12, 9)).refusal is None
