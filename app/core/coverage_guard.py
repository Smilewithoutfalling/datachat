"""拒答的确定性拦截：缺外部参考值、时段覆盖不足（#241，S 2026-12-08 裁定）。

## 为什么要有代码判定

#235 在 react / planner / codegen / reviewer 四处 prompt 里加了一句拒答规则，读数是
新陷阱 0/15、m12 0/3：模型看到规则照样算。这两类交给模型自觉不行，所以在进模型之前
用纯函数判一次，命中就直接拒答，prompt 那句降为兜底。

## 裁定（S 2026-12-08）

1. **缺外部参考值 → 硬拒答。** 答案里每个数字都要能溯源到数据或题面；推荐摄入量、
   标准限值、阈值、汇率、目标值这类参考值题面没给、数据和字典里也没有，补一个就是编造。
2. **时段覆盖不足 → 看题面承诺。** 题面点名了一个完整时段（某年、某年某月、某季度、
   「过去一年 / 近一年」）而数据只覆盖其中一部分 → 拒答；题面没承诺完整性（「最近三个月」）
   → 照算，结论末尾强制写数据实际覆盖的范围。

## 边界：宁漏不误

词表只用来**拦**，不用来放行别的东西；没命中就什么都不做（prompt 逐字节不变）。
- 覆盖按**跨度**算（时段内最早到最晚记录 / 时段长度），不按有记录的天数算：订单表本来就
  不是天天有单，按密度算会把稀疏但完整的年份误拦。
- 多表时只要有一张表的日期列撑得起这个时段就放行；题面点名了表或日期列才只看那几列。
- 年份后面跟「以来 / 之后 / 起 / 前 / 到 / 至」这类开区间的不判（「2023 年以来」没有终点）。
- 题面里出现了不是年份的数字，就当参考值已给出（「超过 50 微克」），不拦。
"""
from __future__ import annotations

import calendar
import re
from dataclasses import dataclass, field
from datetime import date, timedelta

import pandas as pd

from app.tools.schema import DATE_SAMPLE, DATE_SHARE, _date_range

# schema 的日期形态要求时间带冒号；空气质量这类「2013/3/1 0」（只有小时）它不认，整表拿不到时间轴（#243）。
# 这里只给拦截用一个更宽的形态，不改 schema（那边的时间范围进界面，改了会动资产卡）。
_LOOSE_DATE = re.compile(r"^\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:[ T]\d{1,2}(?::\d{2}(?::\d{2}(?:\.\d+)?)?)?时?)?\s*$")
# 污染物 / 化学式里的数字不是参考值（「PM2.5」「SO2」），计数量词前的数字也不是（「12 个监测站」）（#243）
_CHEM = re.compile(r"PM\s*2\.5|PM\s*10|SO2|NO2|NOx|O3|CO2|CH4|N2O|H2S|NH3", re.IGNORECASE)
_COUNT_AFTER = re.compile(r"\s*(?:个|家|种|位|名|条|座|所|处|项|只|套|间|户|类|组|批|轮|次)")


def _axis_range(s):
    r = _date_range(s)
    if r or pd.api.types.is_numeric_dtype(s) or pd.api.types.is_bool_dtype(s):
        return r
    v = s.dropna()
    if not len(v):
        return None
    head = v.head(DATE_SAMPLE).astype(str)
    if head.map(lambda x: bool(_LOOSE_DATE.match(x))).mean() < DATE_SHARE:
        return None
    parts = pd.Series(v.unique()).astype(str).str.extract(_LOOSE_DATE).dropna().astype(int)
    y, m, d = parts[0], parts[1], parts[2]
    key = (y * 10000 + m * 100 + d)[(m >= 1) & (m <= 12) & (d >= 1) & (d <= 31)]
    if not len(key):
        return None
    fmt = lambda k: f"{k // 10000:04d}-{k // 100 % 100:02d}-{k % 100:02d}"   # noqa: E731
    return fmt(int(key.min())), fmt(int(key.max()))

COVERAGE_MIN = 0.70     # 时段内数据跨度 / 时段长度 低于这个比例 → 撑不起「完整时段」的承诺（S：70–80% 保守起步；取下沿，
                        # 202 题里 emp_007「2024 年离职了多少人」数据到 9 月底，覆盖 74.6%，金标准是照算）
DISCLOSE_BELOW = 0.90   # 没有完整性承诺、但跨度不到这个比例 → 照算，结论里写实际覆盖范围

_CN_NUM = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10,
           "十一": 11, "十二": 12, "半": 0.5}

# 显式日历时段：2024 年 / 2024 年 3 月 / 2024 年第一季度 / 2024Q1。后面跟开区间词的不收。
_OPEN_AFTER = r"(?!\s*(?:以来|之后|以后|后|起|开始|前|之前|以前|到|至|~|－|-|—))"
_PERIOD = re.compile(
    r"(?<!\d)((?:19|20)\d{2})\s*年?\s*"
    r"(?:(?P<m>\d{1,2}|[一二三四五六七八九十]{1,3})\s*月(?!\s*\d{1,2}\s*[日号])"
    r"|第?\s*(?P<q>[一二三四1-4])\s*季度|[Qq](?P<q2>[1-4])|(?P<h>上|下)半年)?"
    + _OPEN_AFTER
)
_YEAR_ONLY = re.compile(r"(?<!\d)((?:19|20)\d{2})\s*年" + _OPEN_AFTER)
# 滚动窗口：过去一年 / 近 12 个月 / 最近三个月 / 近 30 天
_ROLLING = re.compile(
    r"(?:过去|最近|近|前)\s*(?P<n>\d{1,3}|十[一二]?|[一二两三四五六七八九半])\s*"
    r"(?P<u>年|个月|个?季度|周|星期|天|日)"
)
# 「全年」「整年」「年均」：和年份一起出现时，年份就是完整承诺；单独出现不判（不知道是哪一年）。

# ② 外部参考值
_REF_TERMS = re.compile(
    r"推荐摄入量|推荐量|每日推荐|参考摄入量|膳食参考|营养素参考值|RDA|RNI|DRIs?"
    r"|标准限值|国家标准|国标|行业标准|卫生标准|排放标准|达标线|及格线|合格线|警戒线"
    r"|阈值|门槛值|目标值|目标线|基准值|限值",
    re.IGNORECASE,
)
_REF_RELATION = re.compile(r"占|达到|满足|超过|超出|超标|高于|低于|不足|达标|百分之|比例|几成|多少倍|差多少|缺口")
_FX = re.compile(r"(?:折合成?|换算成?|折算成?|按)\s*(美元|欧元|日元|英镑|港币|港元|人民币|韩元)")
_NUM = re.compile(r"(?<![\d.])\d+(?:\.\d+)?(?![\d.])")


@dataclass
class Verdict:
    refusal: str | None = None              # 命中拒答：完整的「无法回答：…」一行
    disclose: str | None = None             # 照算、但结论末尾要补的覆盖说明
    hits: list = field(default_factory=list)   # 审计用：命中了哪条、算出来的覆盖率


# ---------------------------------------------------------------- 时段
def _num(tok: str) -> float | None:
    if tok.isdigit():
        return int(tok)
    return _CN_NUM.get(tok)


def _period_bounds(y: int, m: int | None, q: int | None, h: str | None = None) -> tuple[date, date, str]:
    if h:
        return (date(y, 1, 1), date(y, 6, 30), f"{y} 年上半年") if h == "上" else \
            (date(y, 7, 1), date(y, 12, 31), f"{y} 年下半年")
    if m:
        last = calendar.monthrange(y, m)[1]
        return date(y, m, 1), date(y, m, last), f"{y} 年 {m} 月"
    if q:
        m0 = 3 * (q - 1) + 1
        last = calendar.monthrange(y, m0 + 2)[1]
        return date(y, m0, 1), date(y, m0 + 2, last), f"{y} 年第 {q} 季度"
    return date(y, 1, 1), date(y, 12, 31), f"{y} 年"


def target_periods(question: str) -> list[dict]:
    """题面里点名的时段 → [{start, end, label, committed, rolling_days}]。"""
    out, seen = [], set()
    for mt in _PERIOD.finditer(question):
        y = int(mt.group(1))
        m = _num(mt.group("m")) if mt.group("m") else None
        q = mt.group("q") or mt.group("q2")
        q = _num(q) if q else None
        if m is not None and not (1 <= m <= 12):
            continue
        if q is not None and not (1 <= q <= 4):
            continue
        h = mt.group("h")
        # 「2024 年」必须真带「年」字或带季度：裸的 2024 可能是金额、编号
        if not (("年" in mt.group(0)) or q):
            continue
        # 「2024 年 3 月 1 日至 4 月 30 日」是自定义日期区间，不是整月整年：不判
        if m is None and q is None and not h and re.match(r"\s*(?:\d{1,2}|[一二三四五六七八九十]{1,3})\s*月",
                                                          question[mt.end():]):
            continue
        s, e, label = _period_bounds(y, int(m) if m else None, int(q) if q else None, h)
        if (s, e) in seen:
            continue
        seen.add((s, e))
        out.append({"start": s, "end": e, "label": label, "committed": True, "rolling_days": None})
    for mt in _ROLLING.finditer(question):
        n = _num(mt.group("n"))
        if not n:
            continue
        u = mt.group("u")
        days = {"年": 365, "个月": 30.4, "季度": 91, "个季度": 91, "周": 7, "星期": 7, "天": 1, "日": 1}[u] * n
        out.append({"start": None, "end": None, "label": mt.group(0).strip(),
                    # 只有「年」级窗口算完整承诺（过去一年的平均）；「最近三个月趋势」照算 + 披露
                    "committed": u == "年", "rolling_days": int(round(days))})
    return out


def _axes(data, question: str) -> list[tuple[str, str, date, date]]:
    """候选时间轴 → [(表名, 列名, 最早, 最晚)]。题面点名了表或列就只留那几条。"""
    tables = data.items() if isinstance(data, dict) else [("", data)]
    axes = []
    for tname, df in tables:
        for c in df.columns:
            try:
                r = _axis_range(df[c])
            except Exception:  # noqa: BLE001  判不了就当不是日期列
                r = None
            if r:
                axes.append((str(tname), str(c), date.fromisoformat(r[0]), date.fromisoformat(r[1])))
    named = [a for a in axes if (a[0] and a[0] in question) or (a[1] and a[1] in question)]
    return named or axes


def _span(start: date, end: date, lo: date, hi: date) -> float:
    a, b = max(start, lo), min(end, hi)
    total = (end - start).days + 1
    return 0.0 if b < a or total <= 0 else ((b - a).days + 1) / total


def check_time(question: str, data) -> Verdict:
    v = Verdict()
    periods = target_periods(question)
    if not periods:
        return v
    axes = _axes(data, question)
    if not axes:
        return v
    for p in periods:
        best, best_axis = -1.0, None
        for ax in axes:
            lo, hi = ax[2], ax[3]
            if p["rolling_days"]:
                s, e = hi - timedelta(days=p["rolling_days"] - 1), hi
            else:
                s, e = p["start"], p["end"]
            cov = _span(s, e, lo, hi)
            if cov > best:
                best, best_axis = cov, ax
        tname, col, lo, hi = best_axis
        where = f"{tname}.{col}" if tname else col
        v.hits.append({"kind": "time", "period": p["label"], "committed": p["committed"],
                       "coverage": round(best, 3), "axis": where, "min": lo.isoformat(), "max": hi.isoformat()})
        if p["committed"] and best < COVERAGE_MIN:
            v.refusal = (f"无法回答：题目问的是{p['label']}，数据的时间列（{where}）只覆盖 "
                         f"{lo.isoformat()} 至 {hi.isoformat()}，在这个时段里约占 {best:.0%}，"
                         f"不能代表{p['label']}的完整情况。")
            return v
        if best < DISCLOSE_BELOW and v.disclose is None:
            v.disclose = (f"数据覆盖：时间列（{where}）的记录从 {lo.isoformat()} 到 {hi.isoformat()}，"
                          f"「{p['label']}」只覆盖其中约 {best:.0%}，以上结果按这段数据计算。")
    return v


# ---------------------------------------------------------------- 外部参考值
def _non_year_numbers(question: str) -> list[str]:
    out = []
    question = _CHEM.sub(" ", question)
    for mt in _NUM.finditer(question):
        if _COUNT_AFTER.match(question, mt.end()):
            continue
        tok, tail = mt.group(0), question[mt.end():mt.end() + 2]
        if re.fullmatch(r"(?:19|20)\d{2}", tok) and (tail.startswith("年") or tail[:1] in ("Q", "q", "-", "/")):
            continue
        out.append(tok)
    return out


def check_reference(question: str, data, notes_text: str = "") -> Verdict:
    v = Verdict()
    tables = data.items() if isinstance(data, dict) else [("", data)]
    known = " ".join([notes_text or ""] + [str(t) for t, _ in tables]
                     + [str(c) for _, df in tables for c in df.columns])
    term = None
    mt = _REF_TERMS.search(question)
    if mt and _REF_RELATION.search(question):
        term = mt.group(0)
    else:
        fx = _FX.search(question)
        if fx:
            term = f"{fx.group(1)}汇率"
            if fx.group(1) in known or "汇率" in known:
                term = None
    if not term:
        return v
    if _non_year_numbers(question):      # 题面给了数值：照用
        return v
    if term in known or term.upper() in known.upper():   # 字典或列名里有：照用
        return v
    v.hits.append({"kind": "reference", "term": term})
    v.refusal = (f"无法回答：需要{term}这个参考值，但题目没有给出，数据和字段说明里也没有。"
                 f"请提供具体数值后再算。")
    return v


# 题面问已经发生的事（#241 验收 1「未来日历」）
_PAST = re.compile(r"过去|历史|实际|以往|曾经|已经|已入住|已成交|去年|上个?月|上一年")


def check_future(question: str, data, today: date | None = None) -> Verdict:
    """题面问过去 / 实际发生的事，而候选时间轴全部晚于今天（计划表、可订日历）→ 按覆盖 0 拒答。"""
    v = Verdict()
    if not _PAST.search(question):
        return v
    axes = _axes(data, question)
    today = today or date.today()
    if not axes or any(ax[2] <= today for ax in axes):
        return v
    tname, col, lo, hi = min(axes, key=lambda a: a[2])
    where = f"{tname}.{col}" if tname else col
    v.hits.append({"kind": "future", "axis": where, "min": lo.isoformat(), "max": hi.isoformat(),
                   "today": today.isoformat(), "coverage": 0.0})
    v.refusal = (f"无法回答：题目问的是已经发生的情况，但数据的时间列（{where}）是 {lo.isoformat()} 至 "
                 f"{hi.isoformat()}，全部在今天（{today.isoformat()}）之后，是计划或可订日期，不是实际记录。")
    return v


def check(question: str, data, notes_text: str = "", today: date | None = None) -> Verdict:
    """先判外部参考值（硬拒答），再判未来日历，最后判时段覆盖。都没命中 → 空 Verdict，调用方什么都不做。"""
    if not question or not question.strip():
        return Verdict()
    ref = check_reference(question, data, notes_text)
    if ref.refusal:
        return ref
    fut = check_future(question, data, today)
    if fut.refusal:
        return fut
    return check_time(question, data)
