"""ReAct 版本：把工具选择权交给模型（自主智能体）。

与 graph.py 的"固定工作流"不同，这里模型自己决定：
要不要先看数据、调用几次代码工具、报错后怎么改、何时收尾给结论。
控制流由模型的工具调用驱动，而不是预先写死的图。

阶段 1 起由 app/core/service.py 的 analyze() 装配调用：模型、数据表、字段说明都由调用方传入。

B20（阶段 4 收尾）：不再用已弃用的 langgraph.prebuilt.create_react_agent，改为自己用 StateGraph 搭
"模型 → 工具 → 模型"的循环（build_loop）。行为与原来一致：系统提示在调用时放在最前、不进状态；
状态是 messages（add_messages 合并），可接 checkpointer；步数上限仍由 recursion_limit 控制，
用完抛 GraphRecursionError，由 service 强制收尾（B61）。不同点：模型调用的重试在这里做
（只重试超时 / 限流 / 连接 / 5xx，指数退避），每次重试记进 tracker，ReAct 的重试次数不再是 None（B21）。
"""
import os
import time
from typing import Annotated, TypedDict

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from langchain_core.tools import tool
from langgraph.graph import END, START, StateGraph
from langgraph.graph.message import add_messages

from app.config import ensure_dirs
from app.core.result import REFUSAL_COVERAGE_RULE, chart_items, chart_note, format_result
from app.memory.metrics import REACT_REFUSAL_LINE
from app.tools.dataset import access_rule, copy_data, is_multi, load_data, describe_data
from app.tools.persist import new_chart_path
from app.tools.plotting import CHART_GUIDE
from app.tools.sandbox import run_code


PRINT_CHARS = 2000          # 回给模型的 print 输出上限（字符）

# B70：单轮分析里模型没调工具、也没按契约拒答就收尾时，在同一会话里提醒一次（只提醒一次）。
# B69 的整轮重跑是同样的输入（temperature 0 下常复现同样的输出，见 [28] m09），提醒改变了输入。
NUDGE_NO_EXEC = (
    "你还没有调用 run_python_on_data 执行任何代码就结束了，这不符合约定。"
    "请调用 run_python_on_data 执行代码来回答问题；如果数据回答不了，"
    "就调用一次 run_python_on_data，代码为 result = '无法回答：<一句话原因>'，"
    "最终结论第一行原样以 '无法回答：' 开头。"
)


def _clip(text: str, n: int) -> str:
    text = (text or "").rstrip()
    if len(text) <= n:
        return text
    return text[: n // 2] + f"\n…（省略 {len(text) - n} 字符）…\n" + text[-n // 2:]


class AgentState(TypedDict):
    messages: Annotated[list, add_messages]


def _invoke_with_retry(model, messages, config, llm_config, tracker, sleep):
    """调一次模型；超时 / 限流 / 连接 / 5xx 按 llm_config 重试（指数退避），其他错误直接抛。"""
    from app.core.llm import classify_error
    max_retries = llm_config.max_retries if llm_config is not None else 0
    attempts = 0
    while True:
        attempts += 1
        try:
            return model.invoke(messages, config)
        except Exception as e:  # noqa: BLE001
            _, retryable = classify_error(e)
            if not retryable or attempts > max_retries:
                raise
            if tracker is not None:
                tracker.add_retry()
            sleep(min(llm_config.backoff_max, llm_config.backoff_base * 2 ** (attempts - 1)))


def _needs_nudge(messages, nudge: str) -> bool:
    """最后一条是不带工具调用的结论，本轮（最后一条真实用户消息之后）没执行过工具、没提醒过，
    结论也不是契约拒答 / 网关错误内容 / 步数占位（这几种另有处理：B40、B62、B39）。"""
    from app.core.llm import api_error_text, message_text
    from app.core.result import refusal_from_answer
    if not messages or not isinstance(messages[-1], AIMessage) or messages[-1].tool_calls:
        return False
    start = 0
    for i, m in enumerate(messages):
        if isinstance(m, HumanMessage) and m.content != nudge:
            start = i + 1
    turn = messages[start:]
    if any(isinstance(m, ToolMessage) for m in turn):
        return False
    if any(isinstance(m, HumanMessage) and m.content == nudge for m in turn):
        return False
    final = message_text(messages[-1])
    if refusal_from_answer(final) is not None or api_error_text(final) is not None:
        return False
    return not final.strip().startswith("Sorry, need more steps")


def build_loop(model, tools, system: str, checkpointer=None, *, llm_config=None, tracker=None,
               sleep=time.sleep, nudge: str | None = None, on_nudge=None):
    """ReAct 主循环：agent 节点调模型；有工具调用就进 tools 节点逐个执行，再回 agent；没有就结束。
    nudge 非空时（只用于单轮分析，B70）：没执行代码也没按契约拒答就要结束 → 把 nudge 作为用户消息补上、
    回 agent 再来一次（只一次）；on_nudge() 用来记录发生过提醒。"""
    bound = model.bind_tools(tools)
    by_name = {t.name: t for t in tools}

    def agent(state: AgentState, config):
        if tracker is not None:
            tracker.check_budget()   # V2d §2b：调用之前判定（含收尾预留），超限抛 BudgetExceeded 由 service 收尾
        msg = _invoke_with_retry(bound, [SystemMessage(system)] + list(state["messages"]), config,
                                 llm_config, tracker, sleep)
        return {"messages": [msg]}

    def run_tools(state: AgentState, config):
        last = state["messages"][-1]
        out = []
        for tc in last.tool_calls:
            t = by_name.get(tc.get("name"))
            if t is None:
                content = f"错误：没有名为 {tc.get('name')!r} 的工具，可用的只有 {sorted(by_name)}。"
            else:
                try:
                    content = str(t.invoke(tc.get("args") or {}, config))
                except Exception as e:  # noqa: BLE001  参数不对等：把错误回给模型让它改，和原 ToolNode 一样
                    content = f"错误：{type(e).__name__}: {e}\n请修正后重试。"
            out.append(ToolMessage(content=content, tool_call_id=tc.get("id") or "", name=tc.get("name") or ""))
        return {"messages": out}

    def remind(state: AgentState):
        if on_nudge is not None:
            on_nudge()
        return {"messages": [HumanMessage(nudge)]}

    def route(state: AgentState):
        last = state["messages"][-1]
        if isinstance(last, AIMessage) and last.tool_calls:
            return "tools"
        if nudge and _needs_nudge(state["messages"], nudge):
            return "nudge"
        return END

    g = StateGraph(AgentState)
    g.add_node("agent", agent)
    g.add_node("tools", run_tools)
    g.add_node("nudge", remind)
    g.add_edge(START, "agent")
    g.add_conditional_edges("agent", route, ["tools", "nudge", END])
    g.add_edge("tools", "agent")
    g.add_edge("nudge", "agent")
    return g.compile(checkpointer=checkpointer)


def build_react_agent(df_path: str, checkpointer=None, sink=None, *, model=None,
                      df=None, field_notes: str = "", exec_timeout: int = 20,
                      llm_config=None, tracker=None, sleep=time.sleep, nudge_no_exec: bool = False,
                      out_system: dict | None = None,
                      memory_block: str = "", extra_tools: list | None = None,
                      metrics_block: str = "", pairs_block: str = "",
                      run_suffix: str = ""):
    """构建一个绑定到指定数据文件的 ReAct 智能体。

    checkpointer: 传入 MemorySaver 可开启多轮记忆（配合 thread_id）。
    sink: 可选 dict。每次工具执行都把记录追加到 sink["execs"]
          （code / result 原始对象 / chart / error / duration_s / stdout，以及 chart() 的 chart_options 等字段），
          成功执行产出的图表以 {"png", "option"} 条目追加到 sink["charts"]（[26]）；
          analyze() 据此取最终结果，不必重新执行代码（B07）。
    model: 已配置好超时/重试的 ChatModel；None 时按环境变量构建（旧用法）。
    df: 已读好的 DataFrame 或 {表名: DataFrame}（多表，阶段 3.5）；每次执行用副本；None 时读 df_path。
    field_notes: 本轮问题检索到的字段说明（已格式化），放进系统提示而不是拼进用户问题（B04）。
    llm_config / tracker: 模型调用的重试参数与重试计数（B21）；llm_config 为 None 时不重试。
    nudge_no_exec: 单轮分析时为 True：没执行代码也没按契约拒答就要结束时提醒一次（B70），
          提醒次数记进 sink["nudges"]。多轮追问可以只凭上下文作答，不开。
    out_system: 可选 dict。构造完成后把最终的 system prompt 原串写进 out_system["system"]，
          供评测算渲染指纹（app/eval/fingerprint.py）。指纹必须拿真实字符串，不能复刻拼接逻辑。
    memory_block: 阶段 6.6 记忆（app/memory/context.py）：工作状态块 + 历史块，已带数据标记；插在表结构之后、
          字段说明之前。为空时 system 与阶段 6.6 之前逐字节一致（P8，tests/test_memory_p8.py 钉住）。
    extra_tools: 记忆追加的只读工具（批 3 B3 的 get_turn，MemoryContext.tools()）；为空时工具表只有
          run_python_on_data，与之前一致。这些工具不写 sink["execs"]，不算执行代码。
    metrics_block: 记忆 M2 的口径块（app/memory/metrics.py，已带数据标记）：插在表结构 / 取数约定之后、记忆块之前
          （优先级：表结构 > 口径 > 字段说明）；非空时拒答规则后面另补一句「口径里的字段必须真实存在，否则照旧拒答」。
          为空时 system 一个字都不变。
    pairs_block: 记忆 M9 的参考写法块（app/memory/pairs.py，只在 full 档、有 👍 样本时非空）：插在 CHART_GUIDE 之前。
    run_suffix: 追加在 system prompt 最末尾的一行无语义文本（E3：评测 --repeat 时传
          "\\n\\nrun-id: <k>"，打破网关在 temperature 0 下的响应缓存）。渲染指纹
          （app/eval/fingerprint.py 的 render_system）不传这个参数，所以 run-id 不进指纹——
          k 次重复的报告仍然可比。为空时 system 与之前逐字节一致。
    """
    if df is None:
        df = load_data(df_path)[0]
    schema = describe_data(df)
    multi = is_multi(df)
    ensure_dirs()
    if model is None:
        from app.llm import get_llm
        model = get_llm()

    @tool
    def run_python_on_data(code: str) -> str:
        """在已加载的数据表 df（pandas DataFrame）上执行 Python/pandas 代码并返回结果。

        约定：
        - df 已就绪，不要重新读文件；pd、np、plt、chart 已就绪，无需 import。
        - 把答案赋值给变量 result。
        - print() 的输出也会返回给你（过长会截断），可以用来查看中间结果。
        - 需要图表时优先用 chart(kind, df, x=, y=, series=, title=) 出图；五种图型以外才用 plt 并 plt.savefig(chart_path)。
        返回执行结果文本或报错信息（报错时请据此修正代码后重试）。
        """
        chart_path = new_chart_path()
        t0 = time.perf_counter()
        cap = {}
        result, chart, error = run_code(code, copy_data(df), chart_path, timeout=exec_timeout, capture=cap)
        printed = cap.get("stdout") or ""
        options = cap.get("charts") or []
        chart_errs = cap.get("chart_errors") or []
        if sink is not None:
            sink.setdefault("execs", []).append({
                "code": code, "result": None if error else result, "chart": chart,
                "error": error, "duration_s": time.perf_counter() - t0, "stdout": printed,
                "chart_options": options, "chart_calls": cap.get("chart_calls", 0), "chart_errors": chart_errs,
                "chart_internal_errors": cap.get("chart_internal_errors") or [],
                "charts_discarded": cap.get("charts_discarded", 0), "chart_warnings": cap.get("chart_warnings") or [],
            })
        shown = _clip(printed, PRINT_CHARS)
        if error:
            return f"执行出错：\n{error}" + (f"\n\n出错前的 print 输出：\n{shown}" if shown else "")
        if sink is not None:
            sink.setdefault("charts", []).extend(chart_items(chart, options))
        msg = f"执行成功。result = {format_result(result, max_chars=1500)}"
        if shown:
            msg += f"\n\nprint 输出：\n{shown}"
        if chart:
            msg += f"\n（已生成图表并保存到 {os.path.basename(chart)}）"
        if options:
            msg += "\n" + chart_note(None, options)
        if chart_errs:
            msg += "\nchart() 未出图：" + "；".join(chart_errs[:4])
        return msg

    if multi:
        # 多表：工具说明里的 df 换成 dfs（单表时工具说明与阶段 3 逐字一致）
        run_python_on_data.description = run_python_on_data.description.replace(
            "在已加载的数据表 df（pandas DataFrame）上", "在已加载的多张数据表 dfs（dict：表名 → DataFrame）上"
        ).replace("- df 已就绪，", "- dfs 已就绪（没有 df），")
    system = (
        "你是一个数据分析智能体，可以调用工具在真实数据上执行 pandas 代码。\n\n"
        f"数据表结构：\n{schema}\n\n"
        + (f"取数约定：{access_rule(df)}\n\n" if multi else "")
        + (f"{metrics_block}\n\n" if metrics_block else "")
        + (f"{memory_block}\n\n" if memory_block else "") +
        f"与本轮问题相关的字段说明（来自数据字典）：\n{field_notes or '（无）'}\n\n"
        "工作方式：先想清分析思路，再用 run_python_on_data 执行代码来验证；"
        "若报错，读取错误信息、修正代码后重试，直到拿到正确结果。"
        "你最后一次成功执行的代码里的 result 会被当作最终答案保存和展示，所以最后一次执行时 result 必须直接回答问题："
        "问\"哪个\"时 result 只放标签本身（如 '华中'，不要拼接说明文字或数值），问\"多少\"给数值，"
        "问\"各…/每…\"给以分组键为索引的 Series 或表，问\"哪些/哪条记录\"给筛选出的行（DataFrame），"
        "问题含多个小问时 result 用 dict 把每个小问都答上；数值、说明放在最终中文结论里。"
        "只有一个问题时不要把答案装进 dict，也不要在 result 里附带样本数、计数、明细、中间统计或其他口径的结果"
        "（这些写进最终结论）；口径有歧义时选一种最合理的作为 result，其他口径在结论里说明。"
        "不要用中间表或整张排序表收尾。"
        "result 里的数值答案（含 Series / 表里的数值列）保持数值类型，不要用 f'{x:.2%}'、拼接 '%' 等方式把数值变成字符串："
        "题目说「百分比/百分数」时用 ×100 后的数值（写 22.30，不写 0.2230）；只说「占比/比例/增长率」时用 0–1 的小数或 ×100 后的数值均可；"
        "题目要求保留几位小数时对数值 round；百分号、千分位等格式化写进最终中文结论。"
        "如果数据回答不了（表里没有所需的字段或信息），不要编造或用别的字段凑："
        "问题里的指标（如利润、毛利、成本、年龄、性别）在表里没有对应字段、也不能按通行定义由现有字段算出时，"
        "就属于回答不了，不要自己给指标另下定义（例如把'售价−运费'当作利润），也不要用代理变量估算；"
        "仍然调用一次 run_python_on_data，代码为 result = '无法回答：<一句话原因>'（原因说明缺什么，"
        "写明具体缺的是哪个字段，如 '无法回答：数据中没有 <缺的字段名> 字段'），最终结论的第一行也必须原样以 '无法回答：' 开头"
        "（不要写成'无法直接回答''无法计算'等其他说法）。"
        + REFUSAL_COVERAGE_RULE
        + (REACT_REFUSAL_LINE if metrics_block else "") +
        "如果问题需要图表，请务必出图。\n\n"
        + (f"{pairs_block}\n\n" if pairs_block else "") +
        f"{CHART_GUIDE}\n\n"
        "最终用中文给出简洁、直接的结论；结论里的数字必须来自工具返回的 result 或 print 输出，不要估算或编造；"
        "若已生成图表，说明图表展示了什么。"
        + run_suffix
    )

    if out_system is not None:
        out_system["system"] = system

    def _count_nudge():
        if sink is not None:
            sink["nudges"] = sink.get("nudges", 0) + 1

    return build_loop(model, [run_python_on_data, *(extra_tools or [])], system, checkpointer,
                      llm_config=llm_config, tracker=tracker, sleep=sleep,
                      nudge=NUDGE_NO_EXEC if nudge_no_exec else None, on_nudge=_count_nudge)
