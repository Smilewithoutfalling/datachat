"""#246：用 S 12-09 提供的 c03 / t02 失败轮真实对象回归（holdout40 公开题，非盲测）。

这五轮在 judge 8f48f51bcbb7 下都判 ANSWER_RESULT_MISMATCH；规则 25（小时带「时」）与
规则 27（缺失值桶行）之后应判对。反例：把真实对象改坏一处仍要判错。
"""
import copy
import json
from pathlib import Path

import pytest

from app.eval.comparator import results_equal
from app.eval.report import load_obj

_ROWS = json.loads((Path(__file__).parent / "fixtures" / "issue246_failing_rounds.json")
                   .read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("row", _ROWS, ids=lambda r: f"{r['id']}-{r['run']}")
def test_real_failing_round_now_correct(row):
    assert results_equal(load_obj(row["actual_obj"]), load_obj(row["expected_obj"]))


def test_c03_real_object_named_value_changed_still_wrong():
    row = copy.deepcopy(next(r for r in _ROWS if r["id"] == "c03"))
    row["actual_obj"]["values"][0] += 100
    assert not results_equal(load_obj(row["actual_obj"]), load_obj(row["expected_obj"]))


def test_c03_real_object_extra_named_bucket_still_wrong():
    row = copy.deepcopy(next(r for r in _ROWS if r["id"] == "c03"))
    row["actual_obj"]["index"][-1] = "其他"
    assert not results_equal(load_obj(row["actual_obj"]), load_obj(row["expected_obj"]))


@pytest.mark.parametrize("bad", ["2016/2/8 3时", "2016-02-08 12时", "2016/2/9 2时"])
def test_t02_real_object_wrong_hour_still_wrong(bad):
    row = copy.deepcopy(next(r for r in _ROWS if r["id"] == "t02"))
    row["actual_obj"]["data"][1][1]["data"] = bad
    assert not results_equal(load_obj(row["actual_obj"]), load_obj(row["expected_obj"]))
