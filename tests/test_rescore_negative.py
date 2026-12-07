"""#237：rescore 对负向题（expect_kind）与 runner 同一判据，未执行行的翻转不再静默。

现场：内网 202 题四份报告重判时每份 −7，changed 却为空 —— 7 道 clarify 题（反问、未执行、
无 actual_obj）进不了 B40 拒答通道，又在未执行分支被静默判错。
"""
import json

import app.eval.rescore as R
from app.eval.report import dump_obj


def _rep(tmp_path, rows):
    p = tmp_path / "r.json"
    p.write_text(json.dumps({"agent": "react", "cases": rows}, ensure_ascii=False), encoding="utf-8")
    return str(p)


def _row(cid, cat, *, correct, executed, answer, actual=None, match=None):
    return {"id": cid, "category": cat, "dataset": "sales", "correct": correct, "match": match,
            "executed": executed, "answer": answer,
            "actual_obj": dump_obj(actual) if actual is not None else None}


ASK = "口径没说清：您是指有效销售额，还是实付金额合计？想看趋势还是总量？"


def test_clarify_ask_back_stays_correct_and_not_changed(tmp_path):
    out = R.rescore(_rep(tmp_path, [_row("neg_001", "ambiguity", correct=True, executed=False,
                                         answer=ASK, match="clarify")]))
    assert out["correct"] == 1
    assert out["changed"] == []
    assert out["match_kinds"] == {"clarify": 1}


def test_clarify_probe_then_ask_back_is_still_clarify(tmp_path):
    # 探查字段后 result 为空、只反问：与 runner 的 _gave_answer 判据一致，算澄清
    out = R.rescore(_rep(tmp_path, [_row("neg_002", "ambiguity", correct=True, executed=True,
                                         answer=ASK, match="clarify")]))
    assert out["correct"] == 1 and out["changed"] == []


def test_clarify_with_result_assigned_is_wrong_and_reported(tmp_path):
    out = R.rescore(_rep(tmp_path, [_row("neg_003", "ambiguity", correct=True, executed=True,
                                         answer="按有效销售额算，共 123.4。", actual=123.4, match="clarify")]))
    assert out["correct"] == 0
    assert out["changed"] == [{"id": "neg_003", "before": True, "after": False}]


def test_impossible_needs_missing_object_named(tmp_path):
    rows = [
        _row("neg_007", "refusal", correct=True, executed=False,
             answer="无法回答：数据里没有支付方式字段", match="impossible"),
        _row("neg_008", "refusal", correct=True, executed=False,
             answer="无法回答：数据不够", match="impossible"),
    ]
    out = R.rescore(_rep(tmp_path, rows))
    got = {r["id"]: r["after"] for r in out["changed"]}
    assert got == {"neg_008": False}
    assert out["correct"] == 1


def test_unexecuted_plain_case_flip_is_reported(tmp_path):
    out = R.rescore(_rep(tmp_path, [_row("agg_001", "aggregation", correct=True, executed=False,
                                         answer="", match="strict")]))
    assert out["correct"] == 0
    assert out["changed"] == [{"id": "agg_001", "before": True, "after": False}]
