"""统一的分析服务函数 analyze()（B16）。

所有入口（run.py / run_react.py / run_eval.py / app/server 的 FastAPI 后端）
都只调这一个函数，不再各自装配 schema、字典检索、图和模型。

约定：
- 分析过程中的失败（读不了数据、LLM 超时、代码执行失败、ReAct 超步数）不抛异常，
  而是写进结果的 error / error_kind；只有调用参数错误（如未知 agent）才抛 ValueError。
- 数据表只读一次，执行时用副本；question 保持原样，字典说明作为独立的 field_notes（B04）。

阶段 4（M09）：真正的实现是生成器 analyze_stream()，边跑边产出事件（app/core/events.py）；
analyze() 只是把它跑完、取 done 事件里的结果。两者走同一条代码路径，评测数字不受影响。
"""
from __future__ import annotations

import logging
import os
import time
import uuid
from collections import defaultdict
from functools import lru_cache

from app.core.llm import (api_error_text, BudgetExceeded, LLMClient, LLMConfig, LLMError,
                          UsageCallbackHandler, UsageTracker, build_chat_model, classify_error, is_truncated, message_text,
                          token_budget)
from app.core.errors import NO_EXEC_MESSAGE, NO_KEY_MESSAGE, user_error
from app.core.events import CANCELLED_MESSAGE, Emitter, Event
from app.core.result import (AnalysisResult, Step, chart_items, chart_warnings, format_result, last_png,
                             refusal_from_answer)

AGENTS = ("workflow", "react")
EVENT_TEXT_CHARS = 2000        # 事件里结果/输出文本的截断长度（完整结果在 done 事件里）
# V2d：预算收尾与结论截断的 warning（界面原样显示）
BUDGET_WARNING = "本轮 token 用量达到上限（{budget}），已根据已有执行结果收尾"
ANSWER_TRUNCATED_WARNING = "结论可能不完整（模型输出达到长度上限）"

logger = logging.getLogger("datachat.analyze")


@lru_cache(maxsize=1)
def _workflow_graph():
    from app.graph import build_graph
    return build_graph()


def analyze(
    dataset,
    question: str,
    *,
    agent: str = "workflow",
    llm_config: LLMConfig | None = None,
    chat_model=None,
    max_attempts: int = 3,
    exec_timeout: int = 20,
    recursion_limit: int = 25,
    use_dictionary: bool = True,
    memory=None,
    thread_id: str | None = None,
    history=None,
    encoding: str | None = None,
    log: bool = False,
    trace_id: str | None = None,
    memory_mode: str | None = None,
    rewrite=None,
    today=None,
    dataset_notes=None,
    accepted_pairs=None,
    run_suffix: str | None = None,
    prev_clarify: bool = False,
    snapshot_dir: str | None = None,
    case_id: str | None = None,
) -> AnalysisResult:
    """对一个 CSV 数据集回答一个自然语言问题。

    dataset：CSV 路径（同目录下的同名 .dict.csv 会自动作为数据字典）；
             或目录 / CSV 路径列表 = 多表数据集（代码里用 dfs['表名']，见 app/tools/dataset.py）。
    agent："workflow"（固定状态图，带 reviewer 纠错）或 "react"（模型自主调用工具）。
    llm_config：模型、Key、超时、重试配置；None 时从环境变量读取。
    chat_model：直接注入 LangChain ChatModel（测试/离线评测用），此时不需要 API Key。
    max_attempts：工作流版 reviewer 最多修复几次。
    exec_timeout：单次代码执行超时（秒）。
    recursion_limit：ReAct 版最多走多少步（每次模型调用或工具调用算一步）。
    use_dictionary：是否启用数据字典检索（评测时可关掉，单独衡量 RAG 增益）。
    memory / thread_id：ReAct 多轮对话的 checkpointer（如 MemorySaver）与会话 id。
    history：ReAct 多轮对话的另一种方式：之前各轮的 [(问题, 结论), ...]，按时间顺序（阶段 4，后端从
             messages 表重建，重启不丢）。只带问答，不带中间的工具调用与输出；只取最近 MAX_HISTORY_TURNS 轮。
             与 memory 互斥。工作流版忽略。
    encoding：显式指定 CSV 编码；None 时自动检测（失败会报错，不会静默乱码）。
    log：是否把本次记录追加到 outputs/runs.jsonl。
    trace_id：本次分析的追踪 id（以后由 API 传入消息 id）；None 时生成一个。
    memory_mode：设置页的记忆模式（阶段 6.6，app/memory/config.py）。环境变量 DATACHAT_MEMORY 优先；都没有时 off。
             off 时 prompt 与阶段 6.6 之前逐字节一致；state 时 history 可以是 (问题, 结论[, 代码]) 元组或
             app.memory.snapshots.TurnSnapshot（含失败轮），渲染成数据块进 system，不再以消息回灌。
             full（批 4a）：同 state，历史超上限时先遮罩（M4）再丢轮。
    rewrite：设置页的改写开关（M7，settings memory_rewrite）；环境变量 DATACHAT_REWRITE 优先，都没有时关。
             只在记忆模式不是 off、有 Key、本轮之前有轮次时生效；改写后的问题用于字典检索、ReAct / workflow，
             res.question 仍是原话，改写记录在 res.rewrite。
    today：改写时「今天」的日期（datetime.date），只给测试和评测固定日期用；None 时取本地日期。
    dataset_notes：数据集的口径（M2，批 4b）：[{kind, name, body, unit, synonyms, sha}, ...]，只放在用的行
             （后端从 dataset_notes 表读；评测可直接传）。记忆模式不是 off 时生效：指标按检索取前 5 条、规则全部注入，
             上限 2000 token；进了 prompt 的记在 res.memory_notes（[{name, sha}]）。body 只是文本，永不执行。
    accepted_pairs：用户 👍 过的参考写法（M9，批 4b）：[{question, code}, ...]，后端每轮从库里现算。
    run_suffix：追加在 system prompt 最末尾的无语义文本（E3：评测 --repeat 传 "\\n\\nrun-id: <k>" 破缓存）。
             只透传给 react（workflow 无单一 system prompt，忽略）；指纹渲染不传它，不影响可比性判定。
             None/空串时 prompt 与之前逐字节一致。
             只在 full 档、只给 ReAct；检索取前 3 条，只给问题和代码。
    prev_clarify：上一轮是反问（workflow 多轮的 clarify 出口，2026-11-16）。产品从上一条 assistant
             消息的 result_json.clarify 取，评测里 runner 逐轮记录。只给 planner 的 may_clarify，
             不进任何 prompt —— 用户这轮答的就是上一轮要的口径，不该再问。
    snapshot_dir：阶段 7.5 第 1 步的节点快照目录（app/assess/snapshot.py）；None 时看环境变量
             DATACHAT_SNAPSHOT_DIR，都没有时不记快照，行为与输出逐字节不变。只观测，不改任何 prompt 与流程；
             目前只有 workflow 记节点（react 只记 run / end 两行）。
    case_id：评测侧的用例 id（7.5b B2）。只进快照 run 行（app/assess/runner.py 的 case_key 靠它把快照
              归到题，多轮题一轮一个快照文件也归得拢），不进任何 prompt、不进日志。None 时快照 run 行里
              不出现这个键，快照字节与之前完全一致。
    """
    res = None
    for ev in analyze_stream(dataset, question, agent=agent, llm_config=llm_config, chat_model=chat_model,
                             max_attempts=max_attempts, exec_timeout=exec_timeout,
                             recursion_limit=recursion_limit, use_dictionary=use_dictionary,
                             memory=memory, thread_id=thread_id, history=history, encoding=encoding, log=log,
                             trace_id=trace_id, memory_mode=memory_mode, rewrite=rewrite, today=today,
                             dataset_notes=dataset_notes, accepted_pairs=accepted_pairs,
                             run_suffix=run_suffix, prev_clarify=prev_clarify, snapshot_dir=snapshot_dir,
                             case_id=case_id):
        if ev.type == "done":
            res = ev.result
    return res


def analyze_stream(
    dataset,
    question: str,
    *,
    agent: str = "workflow",
    llm_config: LLMConfig | None = None,
    chat_model=None,
    max_attempts: int = 3,
    exec_timeout: int = 20,
    recursion_limit: int = 25,
    use_dictionary: bool = True,
    memory=None,
    thread_id: str | None = None,
    history=None,
    encoding: str | None = None,
    log: bool = False,
    trace_id: str | None = None,
    cancel=None,
    memory_mode: str | None = None,
    rewrite=None,
    today=None,
    dataset_notes=None,
    accepted_pairs=None,
    run_suffix: str | None = None,
    prev_clarify: bool = False,
    snapshot_dir: str | None = None,
    case_id: str | None = None,
):
    """analyze() 的流式版本：一个生成器，按发生顺序产出 Event（类型见 app/core/events.py）。

    参数与 analyze() 相同。最后一个事件一定是 done（携带完整 AnalysisResult，见 Event.result）；
    分析失败时 done 之前有一个 fatal=True 的 error 事件。调用方中途停止迭代（如 SSE 客户端断开）
    会关闭生成器，正在进行的图执行随之停止，此时没有 done 事件、也不写 runs.jsonl。

    cancel：可选的 threading.Event（阶段 5 F2，停止按钮）。每产出一个事件前（含 done 之前）检查一次，
    置位就关掉内部生成器提前收尾：error_kind="cancelled"，照常产出 fatal error + done。粒度与断开连接相同——
    正在进行的那次 LLM 调用或代码执行会跑完，下一个事件之前才停。
    """
    if agent not in AGENTS:
        raise ValueError(f"未知 agent: {agent!r}，可选 {AGENTS}")
    if memory is not None and history:
        raise ValueError("memory 与 history 只能二选一")

    trace_id = trace_id or uuid.uuid4().hex
    em = Emitter(trace_id)
    t0 = time.perf_counter()
    from app.tools.dataset import dataset_label
    if not isinstance(dataset, (list, tuple)):
        dataset = os.fspath(dataset)
    res = AnalysisResult(agent=agent, dataset=dataset_label(dataset), question=question, trace_id=trace_id)
    tracker = UsageTracker(budget=token_budget())
    from app.assess import snapshot as _snapshot
    snapshot = _snapshot.start(snapshot_dir, trace_id, today)   # 阶段 7.5：默认 None，下面的快照分支都不走
    from app.memory.config import resolve_memory_mode
    # 测试专用的 checkpointer 多轮（memory）不走记忆模块：它自己带着全部消息
    res.memory_mode = "off" if memory is not None else resolve_memory_mode(memory_mode)
    logger.info("analyze start trace=%s agent=%s dataset=%s", trace_id, agent, res.dataset)

    def cancelled():
        if cancel is None or not cancel.is_set() or res.error_kind == "cancelled":
            return False
        res.error, res.error_kind = CANCELLED_MESSAGE, "cancelled"
        res.steps.append(Step("cancel", error=res.error))
        return True

    inner = _run(em, res, tracker, dataset, question, agent=agent, llm_config=llm_config,
                 chat_model=chat_model, max_attempts=max_attempts, exec_timeout=exec_timeout,
                 recursion_limit=recursion_limit, use_dictionary=use_dictionary,
                 memory=memory, thread_id=thread_id, history=history, encoding=encoding,
                 rewrite=rewrite, today=today, dataset_notes=dataset_notes, accepted_pairs=accepted_pairs,
                 run_suffix=run_suffix, prev_clarify=prev_clarify, snapshot=snapshot, case_id=case_id)
    try:
        for ev in inner:
            if cancelled():
                break
            yield ev
        else:
            cancelled()            # 内部跑完、done 之前再查一次：停止已落库为 cancelled，结果不能报成功
    finally:
        inner.close()              # 提前收尾或外层被关闭（客户端断开）时，停掉正在进行的图执行
        res.timings["total"] = round(time.perf_counter() - t0, 4)
        res.usage = tracker.snapshot()
        if res.executed and res.result is not None:
            from app.memory.snapshots import digest
            res.result_digest = digest(res.result)
        if res.error_kind != "llm":   # 停止可能盖掉先前的 llm 错误：llm_kind 只跟随最终的 error_kind
            res.llm_kind = None
        if snapshot is not None:
            snapshot.end(res)
    if log:
        from app.tools.persist import log_run
        log_run({**res.to_record(), "df_path": res.dataset})
    if res.error is not None:
        logger.warning("analyze failed trace=%s kind=%s: %s", trace_id, res.error_kind, res.error[:300])
        yield em.error(res.error, res.error_kind, fatal=True, llm_kind=res.llm_kind)
    logger.info("analyze done trace=%s ok=%s total=%.2fs", trace_id, res.ok, res.timings["total"])
    yield em.done(res)


def _run(em, res, tracker, dataset, question, *, agent, llm_config, chat_model, max_attempts,
         exec_timeout, recursion_limit, use_dictionary, memory, thread_id, history, encoding,
         rewrite=None, today=None, dataset_notes=None, accepted_pairs=None, run_suffix=None,
         prev_clarify=False, snapshot=None, case_id=None):
    from app.tools.dataset import describe_data, load_data
    from app.tools.dictionary import format_notes, load_retriever, retrieve_notes

    # 1. 数据：只读一次
    t = time.perf_counter()
    try:
        df, load_desc = load_data(dataset, encoding)   # 单表 DataFrame 或多表 {表名: DataFrame}
    except Exception as e:  # noqa: BLE001  文件不存在 / 编码无法识别 / CSV 解析失败
        res.error, res.error_kind = user_error("dataset", e, trace_id=res.trace_id), "dataset"
        res.steps.append(Step("load", error=res.error))
        return
    schema = describe_data(df)
    cfg = llm_config or LLMConfig.from_env()
    # 批 4a M7：改写在字典检索之前；之后的检索、ReAct / workflow 都用改写后的问题（res.question 仍是原话）
    question = _maybe_rewrite(res, cfg, chat_model, question, history, rewrite, today)
    if res.memory_mode != "off":
        from app.memory import gate
        if gate.detect(res.question):      # 批 4b M6：只追加 warning，不写库、不改 prompt（判断用用户原话）
            res.warnings.append(gate.WARNING)
    notes = []
    if use_dictionary:
        try:
            notes = retrieve_notes(question, load_retriever(dataset))
        except Exception as e:  # noqa: BLE001  字典坏了不影响主流程，但要留痕
            res.steps.append(Step("dictionary", error=user_error("dictionary", e, trace_id=res.trace_id)))
            yield em.error(res.steps[-1].error, "dataset", fatal=False)
    res.field_notes = notes
    res.timings["load"] = round(time.perf_counter() - t, 4)
    res.steps.append(Step("load", content=f"{load_desc}；字典命中 {len(notes)} 条",
                          duration_s=res.timings["load"]))

    # 2. 模型
    if chat_model is None and not cfg.api_key:
        res.error, res.error_kind = user_error("text", NO_KEY_MESSAGE, trace_id=res.trace_id), "llm"
        res.llm_kind = "no_key"
        return

    notes_text = format_notes(notes) if notes else ""
    # 阶段 7 A3：问题里的词在数据里的实际写法。没有命中时是空串，prompt 不变
    from app.tools.value_hints import value_hints
    hints = value_hints(question, df, schema)
    if hints:
        res.value_hints = hints
        notes_text = f"{notes_text}\n{hints}" if notes_text else hints
    from app.memory import context as memctx
    mc = memctx.build(res.memory_mode, history, token_budget=tracker.usage.budget,
                      history_messages=history_messages, prev_clarify=prev_clarify,
                      planner=(agent == "workflow"))
    res.history_tokens, res.memory_trimmed = mc.history_tokens, list(mc.trimmed)
    res.warnings += mc.warnings
    metrics_block, pairs_block = _memory_blocks(res, agent, question, dataset_notes, accepted_pairs)
    if snapshot is not None:
        snapshot.begin(original_question=res.question, question=question, dataset=dataset, encoding=encoding,
                       df=df, agent=agent, memory_mode=res.memory_mode, rewrite=res.rewrite,
                       max_attempts=max_attempts, exec_timeout=exec_timeout, tracker=tracker,
                       case_id=case_id)
    # #241：缺外部参考值 / 时段覆盖不足，进模型之前确定性拒答；没命中时什么都不做
    from app.core import coverage_guard
    guard = coverage_guard.check(question, df, notes_text, today=today)
    if guard.hits:
        res.coverage_guard = list(guard.hits)
    if guard.refusal:
        res.answer = res.result = res.result_text = guard.refusal
        res.executed = True
        res.steps.append(Step("guard", content=guard.refusal))
        yield em.answer(guard.refusal)
        return
    if agent == "workflow":
        yield from _run_workflow(em, res, tracker, cfg, chat_model, df, schema, notes_text, question,
                      dataset, max_attempts, exec_timeout, mc.state_block, metrics_block, mc.followup,
                      mc.prev_clarify, planner_history=mc.planner_history, snapshot=snapshot)
    else:
        yield from _run_react(em, res, tracker, cfg, chat_model, df, notes_text, question, dataset,
                   recursion_limit, exec_timeout, memory, thread_id, history, mc, metrics_block, pairs_block,
                   run_suffix=run_suffix)
    if guard.disclose and res.answer and res.executed and refusal_from_answer(res.answer) is None:
        res.answer = f"{res.answer.rstrip()}\n\n{guard.disclose}"


def _memory_blocks(res, agent, question, dataset_notes, accepted_pairs):
    """批 4b：口径块（M2，memory_mode != off）与参考写法块（M9，只在 full、只给 ReAct）。
    question 是改写后的问题（检索用）。都没有时返回 ("", "")，prompt 不变（P8 / state 哈希）。"""
    if res.memory_mode == "off":
        return "", ""
    from app.memory import metrics, pairs
    metrics_block, used, omitted = metrics.build_block(question, dataset_notes)
    res.memory_notes = used
    if omitted:
        res.memory_trimmed.append("notes")
    pairs_block = pairs.build_block(question, accepted_pairs) if res.memory_mode == "full" and agent == "react" else ""
    return metrics_block, pairs_block


def _maybe_rewrite(res, cfg, chat_model, question, history, setting, today):
    """M7 改写（docs/roadmap/memory-batch4.md §3.1）。不满足条件时原样返回 question、res.rewrite 保持 None：
    记忆 off（含测试用的 checkpointer 多轮）、开关关、没有 Key 也没注入模型、本轮之前没有轮次。
    改写调用用独立的 LLMClient（自带 tracker，不进本轮 usage），失败一律回落原问题。"""
    from app.memory.config import resolve_rewrite
    if res.memory_mode == "off" or not resolve_rewrite(setting):
        return question
    if chat_model is None and not cfg.api_key:
        return question                    # 分析本身会以 NO_KEY 失败，不先发一次必然失败的请求
    from app.memory.snapshots import coerce
    snaps = coerce(history)
    if not snaps:
        return question
    import datetime as _dt
    from app.memory import rewrite as rw
    rcfg = cfg.with_(temperature=0.0, timeout=min(cfg.timeout, rw.TIMEOUT_S), max_retries=0)
    model = chat_model if chat_model is not None else build_chat_model(rcfg, sdk_retries=0, max_tokens=rw.MAX_TOKENS)
    client = LLMClient(rcfg, model=model)          # tracker=None：LLMClient 自建一个，与本轮 tracker 无关
    r, tokens, ms = rw.rewrite(question, snaps, today or _dt.date.today(), client)
    res.rewrite = rw.record(question, r, tokens, ms)
    return r.rewritten if r.changed else question


def _evidence_with_original(res, question, evidence):
    """改写后的问题已经在证据里；原话里有、改写里没有的数字也算有出处。没改写时原样返回（不改变旧路径）。"""
    return evidence + [res.question] if res.question != question else evidence


# ------------------------------------------------------------------ 工作流版
def _run_workflow(em, res, tracker, cfg, chat_model, df, schema, notes_text, question, dataset,
                  max_attempts, exec_timeout, state_block="", metrics_block="", followup=False,
                  prev_clarify=False, planner_history="", snapshot=None):
    client = LLMClient(cfg, model=chat_model if chat_model is not None
                       else build_chat_model(cfg, sdk_retries=0), tracker=tracker)
    if snapshot is not None:
        snapshot.attach(client)     # 阶段 7.5：记下每次模型调用的 prompt 哈希与原始响应（供 --recorded 回放）
    from app.tools.dataset import access_rule, dataset_label, review_access_rule
    state = {
        "question": question, "df_path": dataset_label(dataset), "schema": schema,
        "data_access": access_rule(df), "data_access_review": review_access_rule(df),
        "field_notes": notes_text, "attempts": 0, "max_attempts": max_attempts,
        "exec_timeout": exec_timeout,
        # 本轮之前有没有轮次。只给 planner 决定「要不要反问」，不进 prompt：
        # off 档下没有 memory_state，光靠状态块放行不了追问，这一位是那条路的替代。
        "followup": bool(followup),
        # 上一轮是反问 → 这轮用户答的就是上一轮要的口径，clarify 的出口（2026-11-16）。
        # 同样只给 may_clarify，不进 prompt。
        "prev_clarify": bool(prev_clarify),
    }
    if state_block:            # 阶段 6.6 M1：折叠出来的工作状态块（planner 的另一半输入见下面 memory_history）
        state["memory_state"] = state_block
    if planner_history:        # P0：折叠后的状态块丢了指代与被省略的主语，planner 另补最近几轮原文
        state["memory_history"] = planner_history
    if metrics_block:          # 批 4b M2：口径块只给 planner（同一句拒答补句在 planner 里）
        state["metrics_block"] = metrics_block
    config = {
        "configurable": {"llm": client, "df": df},
        # 每轮 reviewer→executor 占 2 步，留足余量，避免 max_attempts 调大后撞上默认上限 25
        "recursion_limit": 2 * max_attempts + 10,
    }
    node_time = defaultdict(float)
    last = time.perf_counter()
    try:
        for chunk in _workflow_graph().stream(state, config, stream_mode="updates"):
            for node, upd in chunk.items():
                now = time.perf_counter()
                dt, last = now - last, now
                upd = upd or {}
                node_input = dict(state) if snapshot is not None else None   # 该节点的输入 = 合并本次 updates 之前的 state
                state.update(upd)
                node_time[node] += dt
                res.steps.append(_workflow_step(node, upd, dt))
                if node == "executor":
                    res.executed = not upd.get("error")
                    if upd.get("sanity_issue") and not res.sanity_issue:
                        res.sanity_issue = upd["sanity_issue"]
                    _tally_charts(res, upd)
                    if res.executed:   # 工作流只在失败时重试，最后一次成功的执行就是展示图的那次
                        res.chart_errors_shown = list(upd.get("chart_errors") or [])
                if snapshot is not None:
                    t_snap = time.perf_counter()
                    snapshot.node(node, node_input, upd, dt, tracker)
                    last += time.perf_counter() - t_snap   # 写快照的时间不算进下一个节点的耗时
                ev = _workflow_event(em, node, upd, dt, state)
                if ev is not None:
                    yield ev
    except LLMError as e:
        res.error, res.error_kind = user_error("llm", e, trace_id=res.trace_id, question=question), "llm"
        res.llm_kind = e.kind
    except Exception as e:  # noqa: BLE001
        res.error, res.error_kind = user_error("agent", e, trace_id=res.trace_id), "agent"

    res.timings.update({k: round(v, 4) for k, v in node_time.items()})
    res.plan = state.get("plan", "")
    res.clarify = bool(state.get("clarify"))
    res.code = state.get("code", "")
    res.attempts = state.get("attempts", 0)
    res.initial_error = state.get("initial_error") or None
    res.answer = state.get("answer", "")
    if res.executed:
        res.result = state.get("result")
        res.result_text = state.get("result_text", "")
        res.chart_path = state.get("chart_path") or None
        res.charts = chart_items(res.chart_path, state.get("chart_options") or [])
    from app.core.chart_check import chart_check
    res.chart_check_codes = chart_check(res)
    res.warnings += chart_warnings(res, (state.get("chart_warnings") or []) if res.executed else [])
    if tracker.snapshot().budget_hit:
        res.warnings.append(BUDGET_WARNING.format(budget=tracker.usage.budget))
    if state.get("answer_truncated") and res.answer:
        res.warnings.append(ANSWER_TRUNCATED_WARNING)
    if res.error is None and state.get("error"):
        res.error, res.error_kind = state["error"], "execution"
    if res.answer and res.executed and refusal_from_answer(res.answer) is None:
        from app.core.grounding import unverified_numbers
        res.unverified_numbers = unverified_numbers(res.answer, _evidence_with_original(
            res, question, [question, res.result_text] + ([metrics_block] if metrics_block else [])))


def _tally_charts(res, e: dict):
    """把一次执行的 chart() 统计累加进结果（工作流 executor 的 update 或 ReAct 的 exec 记录，字段名相同）。"""
    res.chart_calls += e.get("chart_calls") or 0
    res.chart_errors += e.get("chart_errors") or []
    res.charts_discarded += e.get("charts_discarded") or 0
    internal = e.get("chart_internal_errors") or []
    if internal:
        res.chart_internal_errors += internal
        logger.error("chart() 内部错误（必须清零）trace=%s %s", res.trace_id, internal)


def _event_spec(spec):
    """exec 事件里的图不带 table：table 已在 done 的 result.charts 里存一份，事件再存一份只是加倍落库和推流
    （审查 M1「落库两份」；S 11-30：整张表保留，但省内存）。字段编辑只读 result 里的 spec。"""
    if isinstance(spec, dict) and "table" in spec:
        return {k: v for k, v in spec.items() if k != "table"}
    return spec


def _chart_event_fields(e: dict) -> dict:
    return {"options": [_event_spec(o) for o in (e.get("chart_options") or [])], "chart_errors": e.get("chart_errors") or [],
            "charts_discarded": e.get("charts_discarded") or 0}


def _workflow_step(node, upd, dt) -> Step:
    s = Step(node, duration_s=round(dt, 4))
    if node == "planner":
        # 口径不明时 planner 产出的是反问，plan 为空（CLARIFY: 是给图的协议，不该出现在计划里）。
        # 这一步在报告里就展示反问本身 —— 否则会留一个空白的 planner 步骤，
        # 看报告的人会以为模型什么都没想。
        s.content = upd.get("clarify") or upd.get("plan", "")
    elif node in ("codegen", "reviewer"):
        s.code = upd.get("code", "")
    elif node == "executor":
        s.error = upd.get("error") or None
        s.content = upd.get("result_text", "")
    elif node == "summarizer":
        s.content = upd.get("answer", "")
    return s


def _workflow_event(em, node, upd, dt, state) -> Event | None:
    if node == "planner":
        # 澄清时不发 plan 事件：plan 为空，发出去就是前端一个空块。
        # 用户会在下一步直接收到那句反问（summarizer 原样返回）。
        if upd.get("clarify"):
            return None
        return em.plan(upd.get("plan", ""))
    if node in ("codegen", "reviewer"):
        return em.code(upd.get("code", ""), source=node, attempt=state.get("attempts", 0))
    if node == "executor":
        err = upd.get("error") or None
        return em.exec(ok=err is None, result_text=(upd.get("result_text") or "")[:EVENT_TEXT_CHARS],
                       error=err, duration_s=round(dt, 4), chart=None if err else (upd.get("chart_path") or None),
                       **_chart_event_fields(upd))
    if node == "summarizer":
        return em.answer(upd.get("answer", ""))
    return None


# ------------------------------------------------------------------ ReAct 版
REACT_GATEWAY_RETRIES = 2      # 网关以错误内容充当回复时，整轮重跑的次数（B62；带多轮记忆时不重跑）

FINALIZE_PROMPT = (
    "你是一个数据分析智能体。工具调用次数已经用完，不能再执行代码。"
    "请只根据下面已经拿到的执行结果，用中文给出最终结论；结论里的数字必须来自这些结果，不要估算或编造。"
    "如果这些结果不足以回答，或者数据里本来就没有所需的信息，结论第一行必须以'无法回答：'开头并说明原因。"
)


MAX_HISTORY_TURNS = 10
MAX_HISTORY_ANSWER_CHARS = 2000


def _head(text: str, n: int) -> str:
    return text if len(text) <= n else text[: n - 1] + "…"


def history_messages(history) -> list:
    """[(问题, 结论), ...] → 交替的 user / assistant 消息，只留最近 MAX_HISTORY_TURNS 轮，结论截断。"""
    out = []
    for h in list(history or [])[-MAX_HISTORY_TURNS:]:
        q, a = h[0], h[1]            # 阶段 6.6：也接受 (问题, 结论, 代码)，代码只给 state 模式的工作状态用
        out += [("user", str(q)), ("assistant", _head(str(a), MAX_HISTORY_ANSWER_CHARS))]
    return out


def _react_invoke(graph, question, config, em, sink, attempt, out, history=None):
    """流式执行，保留最后一个状态：撞上 GraphRecursionError 时也拿得到已有的消息（B61）。
    边跑边把本轮新增的工具调用 / 执行结果作为 code / exec 事件产出；结论在收尾判定后才产出
    （它可能被判为网关错误或步数占位而作废）。结果写进 out["messages"] / out["err"]。"""
    from langchain_core.messages import AIMessage, HumanMessage, ToolMessage
    from langgraph.errors import GraphRecursionError
    messages, err, seen, n_tool = [], None, 0, 0
    try:
        for state in graph.stream({"messages": history_messages(history) + [("user", question)]}, config,
                                  stream_mode="values"):
            messages = state.get("messages", messages)
            start = 0
            for i, m in enumerate(messages):
                if isinstance(m, HumanMessage):
                    start = i + 1
            for m in messages[max(start, seen):]:
                if isinstance(m, AIMessage) and m.tool_calls:
                    for tc in m.tool_calls:
                        if not _is_exec_tool(tc.get("name")):     # B3 get_turn：只读取原文，不是执行代码，不发 code 事件
                            continue
                        yield em.code((tc.get("args") or {}).get("code", ""), source="tool_call",
                                      attempt=attempt, thought=message_text(m))
                elif isinstance(m, ToolMessage):
                    if not _is_exec_tool(m.name):
                        continue
                    execs = sink.get("execs", [])
                    e = execs[n_tool] if n_tool < len(execs) else {}
                    n_tool += 1
                    yield em.exec(ok=not e.get("error"), result_text=str(m.content)[:EVENT_TEXT_CHARS],
                                  error=e.get("error"), duration_s=e.get("duration_s"),
                                  chart=e.get("chart"), stdout=(e.get("stdout") or "")[:EVENT_TEXT_CHARS],
                                  attempt=attempt, **_chart_event_fields(e))
            seen = len(messages)
    except (GraphRecursionError, BudgetExceeded) as e:   # V2d §2c：超预算与步数到顶走同一个收尾通道
        err = e
    out["messages"], out["err"] = messages, err


def _is_exec_tool(name) -> bool:
    """这条工具调用 / 工具消息是不是执行代码（对应 sink["execs"] 里的一条）。
    记忆的只读工具（批 3 B3 get_turn）不写 execs：按下标对齐 execs 时必须跳过它，否则后面每一条都错位。
    name 为空的旧消息按执行代码算（之前只有这一个工具）。"""
    return not name or name == "run_python_on_data"


def _final_text(messages):
    from langchain_core.messages import AIMessage
    for m in reversed(messages):
        if isinstance(m, AIMessage) and not m.tool_calls:
            return message_text(m)
        if isinstance(m, AIMessage):
            return ""
    return ""


def _run_react(em, res, tracker, cfg, chat_model, df, notes_text, question, dataset,
               recursion_limit, exec_timeout, memory, thread_id, history=None, mc=None,
               metrics_block="", pairs_block="", run_suffix=None):
    from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
    from langgraph.errors import GraphRecursionError

    from app.core.grounding import unverified_numbers
    from app.react_agent import build_react_agent

    # 重试由 ReAct 循环自己做并计数（B21），SDK 不再重试
    model = chat_model if chat_model is not None else build_chat_model(cfg, sdk_retries=0)
    config = {"recursion_limit": recursion_limit, "callbacks": [UsageCallbackHandler(tracker)]}
    if memory is not None:
        config["configurable"] = {"thread_id": thread_id or "default"}

    retries = 0 if memory is not None else REACT_GATEWAY_RETRIES
    if mc is None:
        from app.memory.context import off_context
        mc = off_context(history, history_messages)
    # followup：本轮之前有轮次（§1.4 第 1 条：有历史时追问可以只凭上下文作答，B69/B70 不按异常处理）。
    # off 时就是 bool(history)；state 时历史在 system 的数据块里，消息里不再回灌（prompt_history=None）
    followup = mc.followup
    for attempt in range(retries + 1):
        sink = {"execs": [], "charts": []}
        graph = build_react_agent(dataset, checkpointer=memory, sink=sink, model=model, df=df,
                                  field_notes=notes_text, exec_timeout=exec_timeout,
                                  llm_config=cfg, tracker=tracker,
                                  nudge_no_exec=memory is None and not followup,
                                  **({"memory_block": mc.system_block} if mc.system_block else {}),
                                  **({"extra_tools": extra} if (extra := mc.tools()) else {}),
                                  **({"metrics_block": metrics_block} if metrics_block else {}),
                                  **({"pairs_block": pairs_block} if pairs_block else {}),
                                  **({"run_suffix": run_suffix} if run_suffix else {}))
        messages, rec_err = [], None
        res.error = res.error_kind = res.llm_kind = None
        out = {}
        try:
            yield from _react_invoke(graph, question, config, em, sink, attempt, out, mc.prompt_history)
            messages, rec_err = out["messages"], out["err"]
        except Exception as e:  # noqa: BLE001
            kind, _ = classify_error(e)
            if kind != "unknown":
                res.error, res.error_kind = user_error("llm", e, trace_id=res.trace_id, question=question), "llm"
                res.llm_kind = kind
            else:
                res.error, res.error_kind = user_error("agent", e, trace_id=res.trace_id), "agent"
        if sink.get("nudges"):
            res.steps.append(Step("nudge", content="模型没执行代码也没按契约拒答就要结束，已提醒一次（B70）"))
        # B62：网关以错误 JSON 充当回复（可能被截断）→ 整轮重跑
        # B69：一次代码都没执行、也没按契约拒答就收尾（回归 m09 只回了一个 'B'）→ 同样整轮重跑
        final = _final_text(messages)
        why = None   # T11：重跑原因进界面，经 user_error；模型答案原文只进日志
        if rec_err is None and res.error is None:
            if api_error_text(final) is not None:
                why = ("llm", user_error("upstream", api_error_text(final), trace_id=res.trace_id,
                                         question=question, prefix="重跑本轮：接口返回错误内容："))   # 非致命，界面不加种类前缀
            # 带 history 时追问可以只凭上下文作答（"解释一下上面的结果"），不按 B69 判为异常
            elif not followup and not sink["execs"] and refusal_from_answer(final) is None \
                    and not final.strip().startswith("Sorry, need more steps"):
                logger.warning("react no-exec trace=%s answer=%r", res.trace_id, final[:500])
                why = ("agent", user_error("text", f"重跑本轮：{NO_EXEC_MESSAGE}", trace_id=res.trace_id))
        if why and attempt < retries:
            tracker.add_retry()
            res.steps.append(Step("retry", error=why[1]))
            yield em.error(res.steps[-1].error, why[0], fatal=False,
                           llm_kind="gateway_error" if why[0] == "llm" else None)
            time.sleep(min(cfg.backoff_base * 2 ** attempt, cfg.backoff_max))
            continue
        break

    # 只看本轮：多轮记忆时 messages 包含历史，取最后一条用户消息之后的部分
    start = 0
    for i, m in enumerate(messages):
        if isinstance(m, HumanMessage):
            start = i + 1
    execs = sink["execs"]
    obs_i = 0
    answer_truncated = False
    evidence = [question]
    for m in messages[start:]:
        if isinstance(m, AIMessage) and m.tool_calls:
            for tc in m.tool_calls:
                if not _is_exec_tool(tc.get("name")):
                    continue
                res.steps.append(Step("tool_call", content=message_text(m),
                                      code=(tc.get("args") or {}).get("code", "")))
        elif isinstance(m, ToolMessage) and not _is_exec_tool(m.name):
            # B3 get_turn 取回的此前轮次原文：算作证据（复述上一轮的数字可核实），不占 execs 下标
            evidence.append(str(m.content))
        elif isinstance(m, ToolMessage):
            e = execs[obs_i] if obs_i < len(execs) else {}
            obs_i += 1
            evidence.append(str(m.content))
            evidence.append(e.get("stdout") or "")
            res.steps.append(Step("observation", content=str(m.content)[:2000],
                                  error=e.get("error"), duration_s=e.get("duration_s")))
        elif isinstance(m, AIMessage):
            res.steps.append(Step("answer", content=message_text(m)))
            res.answer = message_text(m)
            answer_truncated = is_truncated(m)
    bad = api_error_text(res.answer)
    if bad is not None:
        # 网关以错误 JSON 充当回复（B45 / B62）：不是答案，按 LLM 基础设施失败记
        res.answer = ""
        if res.error is None:
            res.error = user_error("upstream", bad, trace_id=res.trace_id, question=question,
                                   prefix="接口返回错误内容：")
            res.error_kind, res.llm_kind = "llm", "gateway_error"

    # B61：步数用完（GraphRecursionError，或 langgraph 塞进来的英文占位答复 B39）→ 不再只给一句报错，
    # 用已有的执行结果强制收尾一次；收尾也失败才按 agent 错误记
    out_of_steps = rec_err is not None or res.answer.strip().startswith("Sorry, need more steps")
    if out_of_steps:
        res.answer = ""
        forced, forced_truncated = None, False
        if res.error is None:
            obs = [t for t in evidence[1:] if t][-8:]
            try:
                msg = model.invoke(
                    [SystemMessage(FINALIZE_PROMPT),
                     HumanMessage(f"问题：{question}\n\n已经拿到的执行结果（按时间顺序，可能为空）：\n"
                                  + ("\n\n---\n\n".join(obs) if obs else "（无）"))],
                    config={"callbacks": [UsageCallbackHandler(tracker)]})
                forced = str(getattr(msg, "content", "") or "")
                forced_truncated = is_truncated(msg)
                if api_error_text(forced) is not None or not forced.strip():
                    forced = None
            except Exception:  # noqa: BLE001
                forced = None
        over_budget = isinstance(rec_err, BudgetExceeded)
        if forced:
            res.answer = forced
            res.steps.append(Step("forced_answer", content=forced))
            res.warnings.append(BUDGET_WARNING.format(budget=rec_err.budget) if over_budget else
                                f"ReAct 达到步数上限（recursion_limit={recursion_limit}），已根据已有执行结果强制收尾")
            if forced_truncated:
                res.warnings.append(ANSWER_TRUNCATED_WARNING)
        elif res.error is None:
            res.error = user_error("text", f"本轮 token 用量达到上限（{rec_err.budget}）仍未给出结论" if over_budget
                                   else f"ReAct 超过步数上限（recursion_limit={recursion_limit}）仍未给出结论",
                                   trace_id=res.trace_id)
            res.error_kind = "agent"

    ok = [e for e in execs if not e["error"]]
    res.attempts = sum(1 for e in execs if e["error"])
    res.initial_error = execs[0]["error"] if execs and execs[0]["error"] else None
    res.charts = list(sink["charts"])
    for e in execs:
        _tally_charts(res, e)
        if not e["error"]:   # ReAct 展示所有成功执行的图（react_agent 成功时 extend sink["charts"]），错误也按这些执行收
            res.chart_errors_shown += e.get("chart_errors") or []
    res.timings["execution"] = round(sum(e["duration_s"] for e in execs), 4)
    refusal = refusal_from_answer(res.answer)
    if out_of_steps and refusal is not None and res.error is None:
        # 强制收尾判定为拒答：以拒答为准，不拿探索中途的 result（如 m09 的占位 'ok'）冒充答案
        res.result = res.result_text = refusal
        res.executed = True
    elif ok:
        last = ok[-1]
        res.executed = True
        res.code = last["code"]
        res.result = last["result"]
        res.result_text = format_result(last["result"])
        res.chart_path = last["chart"] or last_png(res.charts)
        from app.core.chart_check import chart_check
        res.chart_check_codes = chart_check(res)
    elif refusal is not None:
        # 模型没调用工具、直接在结论里按契约拒答（B40）
        res.result = res.result_text = refusal
        res.executed = True
    elif execs:
        res.code = execs[-1]["code"]
        if res.error is None:
            res.error, res.error_kind = execs[-1]["error"], "execution"
    elif res.error is None and memory is None and not followup:
        # B69：单轮分析里没有执行结果、也不是拒答，不能算成功（多轮追问可以只用文字回答，不在此列）
        logger.warning("react no-exec trace=%s answer=%r", res.trace_id, res.answer[:500])
        res.error = user_error("text", NO_EXEC_MESSAGE, trace_id=res.trace_id)
        res.error_kind = "agent"

    res.warnings += chart_warnings(res, [w for e in ok for w in e.get("chart_warnings") or []])
    if answer_truncated and res.answer and not out_of_steps:
        res.warnings.append(ANSWER_TRUNCATED_WARNING)
    if res.answer and refusal is None:
        res.unverified_numbers = unverified_numbers(res.answer, _evidence_with_original(
            res, question, evidence + ([metrics_block] if metrics_block else [])))
    if res.answer:
        yield em.answer(res.answer, forced=bool(out_of_steps and res.answer))
