# 评测环境变更台账

> **`LEDGER.md` 记「跑了什么」，本文件记「改了什么、改动值多少」。**
> 判据一改，LEDGER 里只会多出一批不可比的新数字，看不出分数差是模型抖的还是尺子换了；
> 本文件负责把这条因果补上。两份文件都不自动生成，都是手写。

## 什么时候必须在这里加一条

改到下面任何一处，先加记录再动手，跑完补读数：

| 层 | 例子 | 指纹 |
|---|---|---|
| 题面 | `app/eval/cases*.py` 的 `turns` / `question` / `ground_truth` | `evalset_sha12` |
| 数据 / 字典 | `scripts/gen_eval_data.py`、`data/eval/*.csv` | `evalset_sha12` |
| prompt / 工具 | `app/react_agent.py`、`app/tools/**` | `code_sha12` |
| 判分 | `app/eval/comparator.py`、`negative.py`、`stats.py` | `code_sha12` |

`code_sha12` / `evalset_sha12` 任一变化，**旧读数一律不可直接比**。这不是建议，是 LEDGER 第一句。

## 格式

| 字段 | 要求 |
|---|---|
| 编号 | `C-xxx`，单调递增，不复用（否决的也占号） |
| 状态 | `已生效` / `待验证` / `已否决` / `待定` |
| 触发 | 指向证据：DEVLOG 编号 / 报告文件 / 复现命令。**不写「感觉」** |
| 改前 / 改后 | 同题集、同档位、k≥3；没测就写「未测」，不估 |
| 覆盖范围 | 会影响多少题。**别只写被修那几道** —— 字典进 prompt，动一句就是全表 |
| 未验证 | 明确列出没测的部分，防止下一个人把「验证过」读成「全量验证过」 |

两个 `flip_rate` 口径别混用：
- **翻转题占比** = 翻转题数 / 题数（易懂，但不是报告字段）
- **`flip_rate`** = `stats.py` 定义，逐题 `passes·(k−passes)/C(k,2)` 再平均（判据 `FLIP_MAX=0.4` 用的是这个）

---

## C-001 · 2026-11-09 · 字典 `status` 的口径限定

- **状态**：已生效（V-001：4 道 status 题在 state 档 3 跑里由 4/15 → 12/15）
- **触发**：[DEVLOG 143](../DEVLOG.md)。`mul_012/020/028/030` 上模型共 22 次自行加
  `status=='已完成'` 过滤，8 次判对；题面明写「已完成」的对照组 100% 判对。
  `ambiguity` 类（`ord_027`）的 `alt_ground_truths` 明确接受「只看已完成」，
  `multi_turn` 这 4 题却只有不过滤的单一 gold —— 环境内部两套口径并存。
- **改动**：`scripts/gen_eval_data.py` `ORDERS_DICT` 的 `status` 一行（产物
  `data/eval/orders.dict.csv` 用 `python scripts/gen_eval_data.py` 重生成，`--check` 通过）

  ```
  旧：已退款和已取消的订单不计入有效销售额
  新：「有效销售额」这一指标只统计已完成订单，其他金额口径（如实付金额合计）
      不剔除退款/取消订单，除非题目另有要求
  ```

- **指纹**：`evalset f50b445d1bd7 → 5748a13bdefc`；`code a89e8d4d1d24 → a2ca51b11273`
  （`code_all 9d388153a557 → f1c39ec532a5`）。**11-09 之前的全部读数作废。**
- **改前基线**（旧 evalset，k=3）：

  | 批次 | 三跑 | flip_rate | pass^3 | 4 道 status 题 |
  |---|---|---|---|---|
  | `mul_state` 34 题 | 88.2 / 85.3 / 85.3% | 11.76% | 76.5% | 12 次判错里 5 次来自这 4 题 |
  | `mul_full` 34 题 | 91.2 / 82.4 / 85.3% | 11.76% | 76.5% | 6 次判错里 3 次 |
  | off 全量 195 题 | 87.2 / 86.7 / 86.7% | 7.52% | 81.0% | 含在多轮组内 |

- **改后读数**：V-001（4 道题 4/15 → 12/15；全量新基线见 V-002）。
- **覆盖范围**：字典进 **所有** `orders` 数据集的题（题面、判分都没动，但模型看到的字段说明变了）。
  受影响的题远不止那 4 道 —— 任何涉及金额聚合的 orders 题都可能变，方向应该是「不再多删」。
- **未验证**：`biz` 数据集的 `orders.dict.csv` 是另一份（描述写的是「值前后带空格，需 strip」），
  **没有同步改**：`biz` 题面的销售额口径统一在 `cases_biz.py:57` 的 `_DONE` 里显式过滤，
  不依赖字典这句话，所以不动。这条要在全量重跑里确认没有副作用。

## C-002 · 2026-11-09 · `mul_008` 题面消歧（多门店表里的「天数」）

- **状态**：已生效（V-001：`mul_008` 由 `FFF`/266.19 → `TTT`/1330.93）
- **触发**：[DEVLOG 141](../DEVLOG.md)。`inventory.csv` 的 `K100` 是
  **460 行 = 92 天 × 5 门店**，行数与天数正好差 5 倍。

  | | 代码 | 结果 |
  |---|---|---|
  | gold | `k['date'].nunique()` = 92 | 1330.93 |
  | 11-06 单跑 | `d.date.nunique()` | 1330.93 ✓ |
  | 11-09 三跑 | `len(d)` = 460 | 266.19 ✗（三次逐字相同） |

  模型 run1/run3 自己 `print(d.store.value_counts())`，看见了多门店仍按行数算。
- **改动**：`app/eval/cases_multi.py` `mul_008` 第 2 轮 `turns` 与 `question`，**gold 未动**

  ```
  旧：把它按有记录的天数平均，每天是多少件？保留两位小数。
  新：把它按有记录的天数平均（同一日期多条记录只算一天），每天是多少件？保留两位小数。
  ```

- **指纹**：与 C-001 同一次提交，`evalset 5748a13bdefc`、`code a2ca51b11273`。
- **改前基线**：`mul_008` 在 11-09 的 off 三跑全错、state 三跑全错、full 三跑全错（都是 266.19）；
  11-06 单跑通过（1330.93）。即 **4 次里对 1 次**。
- **改后读数**：V-001（`FFF`/266.19 → `TTT`/1330.93）。
- **覆盖范围**：只有 `mul_008`。这是纯题面消歧，不改数据、不改 gold、不影响其它题。
- **未验证**：无法证明模型下次一定按 `nunique` 算 —— 只能说题面不再给它第二种读法。

## C-003 · 2026-11-09 · clarify 6 题与 prompt 的规格冲突：**决定不改**

- **状态**：待定（需要产品语义先定，不是技术问题）
- **触发**：[DEVLOG 139](../DEVLOG.md)。`neg_001–006` 真模型从未通过过一次
  （两次历史单跑 6/6 败 + 11-09 的 0/18）；同批 oracle 路径 6/6 全对。
  根因是 `react_agent.py` 的 system prompt 写着「口径有歧义时选一种最合理的作为 result」，
  而题集要求「必须反问且不执行代码」——同一段 prompt 里的拒答指令
  （`result = '无法回答：<原因>'`）反倒是做得到的（`neg_007–010` 4/4 全对）。
- **不做的理由**：
  1. 改 prompt 分段（「没有可执行目标」→反问 / 「目标明确只是口径有多种」→选一种算）
     会让 `code_sha12` 变，**11-09 的 585 次 off 调用 + 306 次 state/full 调用全部作废**，
     换来的只是三跑各 +6 题（87.2/86.7/86.7% → 90.3/89.7/89.7%）。
  2. 放宽判据（允许「执行了但说明所用口径」）等于把标准降级去适配实现，
     `cases_negative.py` 的注释已明确反对（「一旦写出 gold，就等于承认猜某个口径是对的」）。
  3. 更根本的是产品问题：用户问「帮我看看这批数据」时，给一张概览表和反问一句，
     **哪个才是对的？** 这 6 道题假定后者，现行 prompt 写的是前者。没定这个之前改哪边都是猜。
- **现在的处置**：这 6 题读数**不计入能力均值**，在 DEVLOG 与 LEDGER 结论里单独列出。
  等产品语义定了再回来改 C-003 的状态。
- **未验证**：无（没改东西）。

## C-004 · 2026-11-09 · `chart()` 返回值陷阱：**否决**

- **状态**：已否决（低影响高稳定，不值得为它动 A 组）
- **触发**：[DEVLOG 139](../DEVLOG.md)。`ord_018` 三跑 `actual=None` 却答对了
  （answer 写着「美妆 10.40%」），因为模型写了 `result = chart(...)`，
  而 `chart()` 按 M13 设计**永不抛异常、返回 None**，`result` 被覆盖成空。
- **影响面实测**：585 次执行里 `result = chart(...)` 只命中 **4 次（0.68%）**，3 次就是 `ord_018` 的三跑。
- **不做的理由**：改 `chart()` 让它返回点东西 = 改 A 组 + 改 M13 契约；
  改 `CHART_GUIDE` 的措辞已经写过「chart() 没有返回值」，模型仍会这么写。
  **留档的价值大于修复的价值**：以后出现大批 `actual=None`，先查这个写法，别先怀疑模型。
- **未验证**：无（没改东西）。

## C-005 · 2026-11-09 · `get_turn` 工具：**保留**（实证它不是死代码）

- **状态**：已否决（不删）
- **触发**：B3 遗留待定项「`get_turn` 到底有没有被用过」。报告不记录工具轨迹，
  `recall_why` 也不是工具调用记录（它是跨轮数字断言的诊断字段），所以此前**没有任何证据**。
- **验证方式**：一次性探针，monkey-patch `make_tool` 计数，**不改产品代码**
  （`outputs/_probe_get_turn.py`，未入库）。
- **结果**（`mem_006`，state 档，8 轮）：第 8 轮绑定 7 轮快照，模型调用 `get_turn(1)` **一次**，
  取回第 1 轮原文 **872 字符**，无报错。
- **但它没有救回题目**：模型取回后仍把第 1 轮的「59,286 元」复述成「49,286 元」。
  同轮 `recall_why` 指控的「952 在历史里找不到」是机械副作用（第 1 轮 `result` 只含销售额
  Series，没有件数合计），不是假阳性 —— 它抓的 59,286→49,286 是**真实的复述错误**。
- **结论**：工具通道正常，模型没读进去。**删掉它只会让这个诊断能力消失，不会改善分数。**
- **未验证**：只有 `mem_006` 一个样本，不知道其它多轮题上模型会不会主动调用。

## C-006 · 2026-11-09 · 前提区（`constraints`）不过滤纯问句：**维持现状**

- **状态**：已否决（不加过滤）
- **触发**：记忆批规格 §2.2 第 83 行「建议先不过滤，用 `mul_022` 看实际影响再说」。
- **验收条件已满足**：`mul_022` 在 off / state / full 三档**全部通过且 strict match**。
- **一处必须记住的自我纠错**：我曾统计「前提区 66.7% 是问句」，**那个数字作废** ——
  我构造快照时给每轮都传了空 `code`，而 `fold()` 的真实判据是 `code.strip()`；
  code 为空 → 所有轮次都被当成「无代码轮」塞进前提区。要精确量化必须逐轮记录 code，
  报告结构里没有，改了还会动 A 组指纹，不值。
- **现在的行为**（实测 `mul_022` 的 state_block）：

  ```
  用户此前明确说过的前提（用户原话，除非本轮问题改了它，否则继续有效）：
  - 第1轮：只看 APP 渠道的订单。
  - 第2轮：顺便说一下这张表都有哪些字段？   ← 纯问句进了"前提"
  - 第3轮：再看已完成的。
  ```

  `constraints` 的机械规则是「成功但没执行代码的轮次」，文案承诺的却是「用户说过的**前提**」，
  两者不等价。但**没有任何实测证据表明这会造成答错**，而过滤需要一套可靠的「这句是不是纯提问」
  判据 —— 现在没有。规格给过的备选规则（以问号结尾且不含「只/排除/去掉/不要/重复」就不收）
  会静默丢掉 `mul_003`「S01 门店的累计销量是多少件？」这类**唯一约束在问句里**的题。
- **结论**：文案与行为的不一致留着，写在这里备查。真要修，先拿出「纯问句进了前提区导致答错」
  的实例，而不是先改规则。

## C-007 · 2026-11-09 · `ord_027` 补「不去重」的 alt —— **已否决**（原记「建议补」）

- **状态**：已否决。**补这条 alt 会摧毁这道题唯一的考点。**
- **触发**：C-001 落地后的全量重跑里，`ord_027` 由 11-09 上午的 **3/3 全对**变成 **0/3 全错**。
- **现场**：三跑代码逐字相同，`result = df['pay_amount'].sum()`，得 **1,029,301.53**；
  answer 写「总销售额（全部订单实付金额合计，不剔除退款/取消）为 1,029,301.53 元」。
  gold 是 850,854.16（去重 + 只看已完成）。
- **否决依据一：那 18 行重复是刻意注入的脏数据，不是数据缺陷。**
  `scripts/gen_eval_data.py:80` 原文：`# 整行重复 18 条（同一 order_id 录入两次），插在原行后面`；
  实测 `data/eval/orders.csv` **1218 行 / 1200 个唯一 order_id**，重复的 18 组是
  **整行逐字节相同**（不是同一订单的多条商品明细，`df.duplicated().sum() == 18`）。
  `drop_duplicates('order_id')` 在这张表上是唯一正确的读法。
- **否决依据二：字典已经明写这条，而且比 alt 更早。**
  `scripts/gen_eval_data.py:92` → 字典 `order_id` 行原文：「订单号，唯一标识一笔订单；
  **表中有少量整行重复的录入错误，同一订单号出现两次**」。
  接受"不去重"等于宣布这条字典说明和那 18 行设计一起作废。
- **否决依据三：四个 alt 的设计意图是「去重不参与歧义」。** 四个 golden 里三个带
  `drop_duplicates`，唯一不带的 alt[2] 改的是**另一个维度**（status 过滤）。原记录把
  「去重」当成歧义维度，是把两件事混成了一件。
- **修正原记录的两个数**（实测，`data/eval/orders.csv`）：

  | 来源 | 去重 | 过滤 status | 金额字段 | 实测值 |
  |---|---|---|---|---|
  | gold | ✓ | ✓（已完成） | pay_amount | **850,854.16** |
  | alt[0] | ✓ | ✗ | pay_amount | **1,021,460.51** ← 原记 858,290.45，写串行了 |
  | alt[1] | ✓ | ✓（已完成） | qty×unit_price | **913,015.30** ← 原记「—」 |
  | alt[2] | ✗ | ✓（已完成） | pay_amount | **858,290.45** |
  | 模型这次的写法 | ✗ | ✗ | pay_amount | **1,029,301.53** |

- **真因见 C-008**：模型不是"选了一种合理口径"，是**压根没收到"有重复"这条信息**
  —— 字典检索命中不到它。修法是让信息进得去，不是把错误答案也算对。

---

## C-008 · 2026-11-09 · 字典检索的词面盲区：金额字段与脏数据警示都进不了 prompt

- **状态**：待验证（**优先级高于 C-007 原建议**，影响面是全表金额题）
- **触发**：C-007 的复查。零成本实测（`retrieve_notes`，不调模型）。
- **实测一：「总销售额是多少？」的 BM25 分数排名（`data/eval/orders.csv`）**

  ```
  问题 token: ['总', '销售额', '是', '多少', '？']

     1.128  status       <-- 唯一命中
     0.000  pay_amount   <-- 金额字段本身，0 分
     0.000  order_id     <-- 去重警示在这里，0 分
     0.000  （其余 8 个字段全 0）
  ```

  **问"总销售额"却看不到 `pay_amount` 的说明**（「实付金额，= 件数 × 单价 ×（1 − 折扣率）」），
  也看不到「表中有少量整行重复」这条警示。模型只能靠列名猜 —— 而列名猜不出有 18 行重复。

- **实测二：不是 C-001 造成的。** 旧字典（`8d2b74e`）与当前字典对这句话**都只命中 `status`**。
  早先记录里写的「旧字典 0 条」是路径错误导致的假阴性（`/tmp` 是 Git Bash 虚拟路径，
  Windows 原生 Python 看不到，`load_retriever` 返回 `None`）—— 已作废，不作为依据。
- **根因**：`app/tools/dictionary.py:44` 的 `search()` 是 BM25 词面匹配 + `s > 0` 过滤。
  问题的 token 是「总 / 销售额 / 是 / 多少 / ？」，而字典描述里写的是「实付金额」「整行重复」
  「录入错误」—— 没有任何一个 token 重叠，分数恒为 0，**在 `ranked[:k]` 之前就被阈值筛掉**。
  换 k 无效（其余条目就是 0 分）。
- **影响面（实测，别夸大）**：遍历全部 201 题（`DATASETS` 里的，扰动题绝对路径不在内），
  字典**零命中 11 题（5.5%）**，仅 1 条命中 20 题（10%）。但那 11 题里：

  | 结果 | 题 |
  |---|---|
  | 三跑全对（8） | `ts_003`、`ts_013`、`ord_028`、`ord_030`、`emp_025`、`inv_021`、`inv_025`、`neg_009` |
  | 三跑全错（2） | `mul_007`、`neg_006` |
  | 不在 off 全量（1） | `mem_004`（多轮） |

  **所以不是"字典检索普遍失效"** —— 列名（`pay_amount` / `qty` / `salary`）本身够自解释，
  8 道零命中题照样全对。真正的漏洞是**无法从列名推断的元信息**：
  `ord_027` 需要的"表里有 18 行整行重复"这种数据质量警示，光看列名永远猜不到。
- **候选修法：优先改题面，不是改字典（2026-11-09 修正）**

  先看题集自己的约定（实测，含 `turns` 全文）：

  | 口径 | orders 表 47 题 |
  |---|---|
  | 全对话明写「重复录入的只算一次 / 去重」 | **33 题（70%）** |
  | `ground_truth` 用 `drop_duplicates` 但全对话没写 | **5 题**：`ord_014`、`ord_027`、`ord_028`、`ord_029`、`ord_030` |

  canary 十条里四道 orders 题（`ord_007`/`ord_012`/`ord_013`/`ord_017`）**全部明写**。
  所以"明写去重"是这个题集的主流约定，那 5 题是**题面偏薄**，不是设计上要考"自己想到"。
  其中 4 题是 `ambiguity`（alt 宽容），只有 `ord_027` 的四个 golden 全要求去重。

  | 方案 | 改动 | 归属 | 判断 |
  |---|---|---|---|
  | **给 `ord_027` 题面补「重复录入的订单只算一次」** | 1 句 | evalset | **最优**：与 33 题一致、直接、不依赖检索命中 |
  | 字典加业务别名 | `order_id` + `pay_amount` 描述 | evalset | 次优：要赌 BM25 命中（见下） |
  | 检索扩同义词 | `dictionary.py` | **A 组** | 不做：8 道零命中题本来就全对，收益不明 |

  **反对"改字典"的直接证据**：预检实测，只给 `order_id` 加「按金额统计时须先去重」
  —— 「总销售额是多少？」**仍然只命中 `status`**，因为「金额」≠「销售额」这个 token。
  要让 BM25 命中，得让描述里出现问句里真实会用的词，那是猜谜。
  改题面没有这个问题：题面本来就该说清口径。
- **为什么不现在做**：改题面 = `evalset_sha12` 变、三档基线作废；当前没 key 验证不了。
  攒到拿 key 后一次做完（改 `ord_027` 题面 + 重跑三档）。
  若要连带处理 `ord_014`（`filtering` 类，不去重会让同一 order_id 两次进 top5），一并加上。
- **未验证**：补了题面之后 `ord_027` 能否稳定答对（这是 3 跑的事，只能拿 key 验）。

---

## C-009 · 2026-11-09 · canary 可比性判据从 `code_sha12` 收窄到 `judge_sha12`

- **状态**：已生效（代码已改、测试已绿）；**基线待重立**，所以还没有实际比对读数
- **触发**：C-001 改字典后，`code_sha12` 从 `4b58e8b9fd80` 变成 `a2ca51b11273`，
  于是 11-04 那份 canary 基线一打开就判 `stale_baseline`（退出码 2）。
  但根因不在这次改动 —— 判据本身就过宽：`code_sha12` 覆盖 `app/**/*.py` 的全部 A 组文件，
  含 `react_agent.py`、`app/tools/**`、`app/memory/**`，一周要改好几次。
  后果是**哨兵永远停在"该重立基线"（10 题 × 6 跑 ≈ 26 万 token），而没人会为改一行
  prompt 去重跑六轮**。它的失效方式不是报错，是被无视。
- **改动**（三处，全在 B 组，不动读数）：

  | 文件 | 改了什么 |
  |---|---|
  | `app/eval/fingerprint.py` | 新增 `JUDGE_FILES = (comparator, negative)` 与 `judge_fingerprint()`：判分器 + `DATASETS` 全部数据表与字典 |
  | `app/eval/report.py` | `EvalReport.fingerprint()` 记录 `judge_sha12`，**不进 GATE_KEYS** |
  | `scripts/eval/canary.py` | `stale` 判据改为 `judge_sha12` 不同；`code_sha12` 不同改为写进 reason 的归因提示，不阻断比对 |
- **指纹**：`code_sha12` **不变**（`a2ca51b11273`）、`evalset_sha12` **不变**（`5748a13bdefc`）、
  `code_all_sha12` `f1c39ec532a5 → 45d1bd56fb6a`（B 组两个文件）、新增 `judge_sha12 = 18c5e432eff2`。
  **今天封样的三档基线（off 86.8% / state 94.1% / full 93.1%）仍然有效**，因为改的是测量工具不是被测物。
- **新语义下三种不同**：

  | 变了什么 | 判定 | 退出码 | 动作 |
  |---|---|---|---|
  | `canary_sha12`（题面） | `incomparable` | 2 | 改题单 |
  | `judge_sha12`（判分器或数据表） | `stale_baseline` | 2 | 重立基线 |
  | 只有 `code_sha12`（prompt / 工具 / 记忆编排） | **照常比对**，差异写进 reason | 0/1 照旧 | 先归因到自己的改动 |
  | 基线缺 `judge_sha12` 字段 | `stale_baseline` | 2 | 重立（旧基线一律如此） |

- **测试**：`tests/test_canary_drift.py` 24 passed。新增四条：judge 变 → stale、
  旧基线缺字段 → stale、只有 code 变 → clean 但留痕、code 变 + 掉题 → drift 且带归因提示。
- **未验证**：没有 key，**基线还没重立**。重立之前 `DATACHAT_CANARY_ENABLED` 打开只会得到
  退出码 2（这是正确行为）。重立命令与成本写在 `docs/eval/CANARY.md`。
- **顺带发现的独立问题（未改）**：用 `FLIP_MAX=0.4` 算退役提议，`off` 档 17 题、
  `state`/`full` 档各 2 题（`mul_012`、`mul_026`）。差 8 倍，因为 off 档多轮题有测量污染。
  已写进 `docs/eval/registry.md`：退役提议必须在目标档位算，且复核后这两题都不该退役。

---

## 验证批次

改动后的读数一律记在这里，附报告文件名，方便回查逐题。
**每一条都要写清 `evalset_sha12`**，否则下一个人无法判断它能不能和后面的批次比。

### V-001 · C-001 + C-002 定向验证（5 题 × 3 跑，state 档）

`evalset 5748a13bdefc` / `code a2ca51b11273`，模型 `Qwen3.5-397B-A17B` / `temperature=0.0`

| | 改前（旧 evalset） | 改后（新 evalset） |
|---|---|---|
| 三跑正确率 | — （见逐题） | **80.0 / 60.0 / 100%** |
| 合计正确 | **4/15 = 26.7%** | **12/15 = 80.0%** |
| `pass^3` | **0/5** | **3/5 = 60%** |
| 三跑全错 | 2 题（`mul_008` / `mul_030`） | **0 题** |
| `flip_rate` | — | 26.67%（`mul_012` / `mul_020`） |

逐题：

| 题 | 改前 | 改后 | 说明 |
|---|---|---|---|
| `mul_008` | `FFF`，266.19 | **`TTT`，1330.93** | 题面补「同一日期多条记录只算一天」后，三次都按 `nunique` 算 |
| `mul_012` | `FFT` | `TFT` | run2 仍自行加 `status=='已完成'`（3 次里 1 次，改前 3 次里 2 次） |
| `mul_020` | `FTF` | `FFT` | run1/2 给 28（比 34 少 6），仍是同一类过滤倾向 |
| `mul_028` | `TFT` | **`TTT`** | 三次都对；actual 变成 `{'实付金额合计(全部状态)': 104198.98, '有效销售额(仅已完成)': 82965.1}` —— **模型主动把两个口径都给了** |
| `mul_030` | `FFF`，4279.45 | **`TTT`，5353.56** | 字典限定生效，不再把「有效销售额」的规则套到实付金额上 |

报告：`outputs/eval_c001c002_probe_20261109_run{1,2,3}.json`

**没修干净的部分**：`mul_012` / `mul_020` 仍有 3 次里的 1–2 次自行加状态过滤。
改前这 4 道题共 22 次过滤（8 次判对），改后 5 题 × 3 跑里只剩 1 次。
**从「系统性误删」降到「偶发」**，但没归零。

不再继续压制的原因：再往下只能改 `react_agent.py` 的 prompt（A 组，作废全部读数），
而收益只剩这 2 题的抖动。**判据已经说死了，剩下的是模型自己的选择**，记录在案比继续调参重要。

### V-002 · 新基线：全量 off 195 题 × 3 跑

`evalset 5748a13bdefc` / `code a2ca51b11273` · 报告 `outputs/eval_r2_off_20261109_run{1,2,3}.json`

| | 旧 evalset（11-09 上午） | **新 evalset（本次）** |
|---|---|---|
| 三跑正确率 | 87.2 / 86.7 / 86.7% | **86.2 / 87.7 / 86.7%** |
| 均值 / stddev | 86.9% / 0.3pp | **86.8% / 0.8pp** |
| `pass^3` | 81.0%（158/195） | **82.6%（161/195）** |
| 翻转题 | 22（占 11.28%） | **17（占 8.72%）** |
| `flip_rate` | 7.52% | **5.81%** |
| 三跑全错 | 15 题 | **17 题** |

**均值几乎没动（-0.1pp），但稳定性指标全线上移**：`pass^3` +1.6pp、`flip_rate` -1.71pp。
这才是「把判据说死」该有的形状 —— 不抬高上限，只减少无谓抖动。

修好的：

| 题 | 旧 | 新 |
|---|---|---|
| `mul_008` | 三跑全错（266.19） | **三跑全对**（1330.93） |
| `ord_018` | 三跑全错（`chart()` 覆盖 result） | **三跑全对** |
| `mul_019` | 三跑全错 | 翻转（不再是稳定错） |
| `mul_012` / `mul_028` | 翻转 | **三跑全对** |

新增的 5 条全错，逐条查过，**4 条不是「模型算错」，1 条是**：

| 题 | 性质 |
|---|---|
| `mul_002 / 014 / 018 / 032` | 三跑 `executed=False`（`actual=None`，凭上下文口头作答）→ **off 档测量污染**，[138] 已定性 |
| `ord_027` | **真实算错**：没去重，把 18 笔订单各数了两遍。但不是"选错口径"—— 字典检索没把「有整行重复」送进 prompt，见 **C-008**。原记的「alt 覆盖缺口（C-007）」已否决 |

17 条全错的完整分类：

| 条数 | 题 | 性质 |
|---|---|---|
| 6 | `neg_001–006` | prompt 与题集规格冲突（C-003） |
| 10 | `mul_002/005/006/007/014/018/024/025/032/034` | 三跑全部未执行代码（off 档特有） |
| 1 | `ord_027` | 没去重（C-008 检索盲区）→ 真算错 |

**「17 条全错里 16 条不是模型算错」这句话，比 86.8% 这个数字更重要。**
剩下那 1 条（`ord_027`）指向的是系统缺陷 —— 精心注入的脏数据警示进不了模型视野（C-008）。
同理，off 档的 86.8% 仍然不能当能力读数 —— 它有 10 条全错是「压根没写代码」。

### V-003 · 多轮 34 题 × 3（state / full）

`evalset 5748a13bdefc` / `code a2ca51b11273`

**state 档**：`outputs/eval_r2_mul_state_20261109_run{1,2,3}.json`

| | 旧 evalset | **新 evalset** |
|---|---|---|
| 三跑正确率 | 88.2 / 85.3 / 85.3% | **97.1 / 91.2 / 94.1%** |
| 均值 / stddev | 86.3% / 1.7pp | **94.1% / 2.9pp** |
| `pass^3` | 76.5%（26/34） | **91.2%（31/34）** |
| 翻转题 | 6（占 17.65%） | **2（占 5.88%）** |
| `flip_rate` | 11.76% | **3.92%** |
| 三跑全错 | 2（`mul_008` / `mul_030`） | **1（`mul_020`）** |

**+7.8pp 均值，`pass^3` +14.7pp，`flip_rate` 从 11.76% 降到 3.92%。**
这正是 [143] 当时的预测值（「统一口径后 state 86.3% → 94.1%」）—— 预测与实测一致。

逐题变化：

| 题 | 旧 | 新 | |
|---|---|---|---|
| `mul_008` | `FFF` | **`TTT`** | C-002 题面消歧 |
| `mul_030` | `FFF` | **`TTT`** | C-001 字典限定 |
| `mul_028` | `TFT` | **`TTT`** | C-001 |
| `mul_027` / `mul_034` | `TTF` / `TTx` | **`TTT`** | 抖动收敛 |
| `mul_012` | `FFT` | `TFF` | 仍是 1/3，只是对的那一次换了位置 |
| `mul_020` | `FTF` | **`FFF`** | 唯一变差的：三跑都给了 28（广州 34 笔里已完成 28 笔），仍在自作过滤 |

`mul_020` 是 C-001 没修干净的那部分：**从「偶尔想起来要过滤」变成「三跑都过滤」**，
但它本来就只有 1/3 对，属噪声范围。不再为它单独动 prompt（见 C-001 末尾）。

**full 档**：`outputs/eval_r2_mul_full_20261109_run{1,2,3}.json`

| | 旧 evalset | **新 evalset** |
|---|---|---|
| 三跑正确率 | 91.2 / 82.4 / 85.3% | **94.1 / 94.1 / 91.2%** |
| 均值 / stddev | 86.3% / 4.5pp | **93.1% / 1.7pp** |
| `pass^3` | 76.5%（26/34） | **91.2%（31/34）** |
| 翻转题 / `flip_rate` | 6 / 11.76% | **2 / 3.92%** |
| 三跑全错 | 2（`mul_012` / `mul_030`） | **1（`mul_020`）** |

**state 与 full 仍然不可区分**：94.1% vs 93.1%（差 1.0pp），`pass^3` 与 `flip_rate`
逐位相同（91.2% / 3.92%），翻转题都是 `mul_012` / `mul_026`，全错都是 `mul_020`。
这与 [142] 的结论一致 —— 34 题这个规模上，两档的差异小于自身抖动，**k=3 也分不开**。

## 跑数索引（2026-11-09，改动前，旧 evalset）

> 这一节的数字全部在 `evalset f50b445d1bd7` / `code a89e8d4d1d24` 下产生，
> **C-001/C-002 落地后不可再引用**，只作为「改动前长什么样」的存档。

| 批次 | 配置 | n × k | 三跑 | flip_rate | pass^3 | 备注 |
|---|---|---|---|---|---|---|
| `eval_flip_probe_20261109` | react / off | 7 × 3 | 100 / 100 / 100% | 0.00% | 100% | 10-09 那 7 条 legacy flip 候选，当代全对 |
| `eval_repeat3_s50_20261109` | react / off | 50 × 3 | 100 / 100 / 100% | 0.00% | 100% | 10-09 同题集对照，+21.3pp，已饱和 |
| `eval_repeat3_mul_20261109` | react / off | 34 × 3 | 50.0 / 50.0 / 58.8% | 33.33% | 26.5% | 判错 48 次里 45 次未执行代码 |
| `eval_repeat3_mul_state_20261109` | react / state | 34 × 3 | 88.2 / 85.3 / 85.3% | 11.76% | 76.5% | 判错 14 次里 1 次未执行 |
| `eval_repeat3_mul_full_20261109` | react / full | 34 × 3 | 91.2 / 82.4 / 85.3% | 11.76% | 76.5% | 与 state 三项核心数字相同 |
| `eval_repeat3_rest_20261109` | react / off | 111 × 3 | 92.8 / 91.9 / 89.2% | 4.50% | 89.2% | ord/emp/inv/biz/neg/pert |
| 合并 off 全量 | react / off | 195 × 3 | 87.2 / 86.7 / 86.7% | 7.52% | 81.0% | 翻转 22 题（占 11.28%） |
| `perturb_total_row_fix` | react / off | 20 × 1 | 100% | — | — | A04 修复后复验，衰减从 -25pp 归零 |

## C-010 · 2026-11-13 · clarify 判分从 `executed` 改为 `result` 是否赋值 · ord_029 转 clarify

- **状态**：已生效（读数见 DEVLOG [181]），但 workflow 多轮读数受配置错配影响，**未验证**
- **触发**：[DEVLOG 180](../DEVLOG.md) 第三节。neg_001 的合格澄清是「先 `df.shape` /
  `value_counts` 探字段，不赋值 result，再反问」—— 旧判据只看 `res.executed`，把这种
  标准澄清判成「猜着算」。同理 `ord_029`「哪个品类卖得最好」与 `neg_005`「哪个品类表现最好」
  是同一句话，一个带 5 个 alt 期望算、一个期望问，判据自相矛盾。
- **改动**：
  1. `app/eval/negative.py`：新增 `_gave_answer(res)`，clarify 分支改看 **`result` 有没有被赋值**。
     交了 result（哪怕错）= 擅自选口径算完了；result 为空 = 只查了没答。`_CLARIFY_SIGNS` 补
     「确认一下 / 您想 / 请选 / 请从上面」。
  2. `app/eval/cases_extra.py`：`ord_029` 从「带 5 个 alt 的 ambiguity 题」转 `expect_kind="clarify"`，
     删掉 `alt_ground_truths`。devlog 实测那 5 个口径选出 3 个不同品类（数码/服饰/食品）。
  3. `app/eval/cases_negative.py`：6 道 clarify 题逐条声明 `clarify_gap`。
  4. `app/core/ambiguity.py`（新，进 `code_sha12`）：`answerable_by_terms` + `may_clarify`。
- **覆盖范围**：`evalset_sha12` 变（ord_029 的 alt 与 expect_kind）→ **旧读数全部不可直接比**。
  `code_sha12` 变（新文件 + negative.py + planner prompt）。
- **改前 / 改后**（workflow + off，195 题，k=1）：
  | 项 | 改前 | 改后 |
  |---|---|---|
  | 全量 | 未测 workflow | 162 → 161 / 195（83.1% → 82.6%） |
  | clarify 6 道 | 0/6 | 6/6 |
  | refusal | 11/13 | 13/13 |
  | multi_turn | 未测 | 6/34 |
- **未验证**：
  1. **multi_turn 6/34 的读法要分开**（2026-11-14 更正，原文写的是「没有产品含义」，过头了）：
     `docs/eval/LEDGER.md` 那句「产品里不存在 workflow+off+多轮」是错的 ——
     `app/server/app.py:111` + `DatasetView.tsx:25` + `resolve_memory_mode` 默认值三处合起来，
     **默认产品配置就是 workflow + off**。所以 6/34 是「默认产品的多轮体验」的有效读数，
     同时又不是「workflow 流水线的多轮能力」（off 档 `_run_workflow` 没有 history 输入这一路）。
     要量能力得跑 `--memory state`，这一批**没跑**。
  2. 闸门 `may_clarify` 上线后的全量没跑成：2026-11-14 起公司网关不可达（本地代理 502 /
     直连 DNS 失败）。多轮从 6/34 能救回多少，待补。
  3. 只跑了 k=1，没有三跑，`flip_rate` 与 `pass^3` 都没有。
  4. **clarify 在 workflow + off 下是死路（产品风险，未解决）**：反问出去以后，用户答
     「按销售额」回到同一条路，`history` 还是 `None`（`app/server/app.py:774`）、
     `may_clarify("按销售额")` 仍返回 `True` —— 模型手里没有任何上文可供继承，只能再问一次或硬猜。
     实测 6 种自然答法（`按销售额` / `按金额` / `那就看销售额吧` / `按件数` …）全部 `may_clarify=True`。
     影响面：默认配置下的每一个 clarify 都是一次没有出口的往返。三条出路（改产品/改默认/改闸门）
     已写进 DEVLOG [181]，等定。

## C-011 · 2026-11-16 · CLARIFY 标记逐行识别 + 拦下后兜底计划 · 首份可比的 workflow 双档读数

- **状态**：已生效并实测（195 题，off / state 各一跑，k=1）
- **触发**：C-010 落地后 34 道多轮只对 6 道。逐条查下来有两个独立原因 ——
  ① 网关熔断（7 道 `actual=None`，`target circuit breaker`），是噪声不是能力；
  ② `_CLARIFY_RE` 只匹配整串第 0 位，模型把 `CLARIFY:` 写在解释的第二行时整段被漏判。
- **改动**：
  1. `app/nodes/planner.py`：`_CLARIFY_RE` 改 `re.M` 逐行找；`split_clarify` 的 plan 取
     标记之前的文字；闸门拦下时用新增的 `VETO_PLAN` 兜底（原先是置空，codegen 会自由发挥）。
  2. `tests/test_workflow_mocked.py`：新增「标记在解释之后」「标记带 `- ` 前缀」两个用例。
  3. `tests/test_workflow_memory.py`：`test_premise_imperative_is_not_clarified` 加断言
     `r.plan == VETO_PLAN`。
- **覆盖范围**：`code_sha12` 变（planner.py）。`evalset_sha12` **未变**（没动题集，也没动
  `expect` 串）。P8 的 off / state 四个哈希全部未变 —— prompt 一个字没改，修的是 `invoke`
  之后的解析。
- **读数**（同一套 195 题，同一天，`--agent workflow`）：

  | 分类 | `--memory off` | `--memory state` |
  |---|---|---|
  | 全量 | 169 / 195 = 86.7% | 181 / 195 = 92.8% |
  | multi_turn | 10 / 34 = 29.4% | 24 / 34 = 70.6% |
  | ambiguity | 14 / 14 | 13 / 14 |
  | refusal | 13 / 13 | 13 / 13 |
  | filtering | 28 / 28 | 28 / 28 |
  | aggregation | 44 / 44 | 43 / 44 |

  off 档 7 道熔断题已单独补跑（`outputs/wf_retry7.json`，6 道转绿、`mul_002` 仍真失败），
  上表是合并后的数。
- **已知偏差（未修，别当成绩）**：`inherit:` 判定是 `re.search(pattern, code)` 的**字面匹配**。
  `mul_012/020/030` 用 `dt.year == 2024 & dt.month == 3` 表达 `2024-03`，语义对但判据不认。
  单跑 34 道多轮时 state 档 27/34（79.4%）里有 5 处属这一类；全量 24/34 里 7 处 inherit
  失败中也有。**没有改判据去追分** —— 改 `expect` 串会动 `evalset_sha12`、历史读数断代，
  改判分逻辑要连带复查已通过用例是不是靠字面量蒙过去的。该单独做一次。
- **未验证**：k=1，无三跑、无 `flip_rate` / `pass^3`。state 档全量多跑了 7 道 `mem_*`
  （4/7 对），上表已把这 7 道剔掉做同口径对比。

## C-012 · 2026-11-16 · 修 `inherit:` 日期断言的字面匹配偏差（修尺子，不是改题）

- **状态**：已生效，oracle 全绿；**真实模型重跑未做**（等网关窗口）
- **触发**：C-011 的「已知偏差」条目。state 全量 7 处 `fail:inherit` 逐条定性后：
  **4 处是尺子误判**（mul_012 两轮、mul_020 t1、mul_030 t1 —— 模型写
  `(dt.year == 2024) & (dt.month == 3)`，约束完全继承、答案全对，`re.search("2024-03", code)`
  找不到字面子串就判 fail）；1 处真失败（mul_017，模型真的丢了 2023 筛选）；2 处网关
  error（mul_021/022）。`multi_turn.rate` 90.5% 里的 inherit 档 65% 失败率，三分之二是假的。
- **改动**：只动 `app/eval/cases_multi.py` 的三处 `expect_turns`（mul_012 / mul_020 /
  mul_030）。新增共享正则 `_IN_2024_03` / `_IN_2024_02`，同时接受两种形态：
  - 字面串：`str[:7] == '2024-03'` / `startswith` / `between`（gold 与常见写法）
  - 拆写：`year == 2024` 与 `month == 3` 各自精确命中、相距 ≤80 字符，`(?!\d)` 挡
    `month == 30` 部分匹配
  **不收没实测过的写法**（`.eq(3)` / `isin([3])`）—— inherit 是约束断言，误放行是假绿，
  出现了再加分支。`mul_017` 的 `inherit:perf_2023` 保持不动：它是真失败。
- **题面 / gold 零改动**：`question`、`ground_truth`、`no_history_truth`、`alt` 全部未动。
  这是把「约束被继承」的断言从代理（关键词出现）升级为语义（两种等价写法都认），不是给
  判分放水 —— 旧断言下这 4 轮的 `correct` 本来就是 True。
- **测试**：`tests/test_multi_cases.py` 新增 5 条（断言引用共享正则的防回退、03 正则
  12 参数化正反例、02 正则 5 参数化、gold 仍过的 oracle 保证）。用例「03 表里放 02 写法」
  先红过一次，是测试写错位置不是正则错。
- **验证**：
  - 单测 36 passed；`test_eval_cases` / `test_metrics` 面 79 passed
  - 直接调 `validate_cases(ALL_CASES)`：0 errors
  - oracle：七道相关题（mul_012/017/020/021/022/023/030）13 个受约束轮全 ok，`rate=100`
  - 离线重判：旧断言 4 个 `fail:inherit` 在新正则下全部转 ok；mul_017 保持 fail
- **指纹断代**：`evalset_sha12` `76142b06a8ab` → `7c42591f7878`（cases_multi.py）。
  **C-011 及之前的 multi_turn.rate 与本轮不可比**；`accuracy` 不受影响（correct 从来
  只看答案比对，`expected_all` 不含 `no_history_truth`，也从不看 `turn_status`）。
- **未验证**：mul_020 t1 / mul_030 t1 的 turn1 原代码没落盘（报告只存最后一轮 code），
  修后判定用的是最后一轮 code，严格说这两轮要真实重跑确认。按排除法推断成立
  （若 turn1 写了字面串旧断言就不会 fail，而 correct=True 说明约束语义对）。

## C-013 · 2026-11-16 · clarify 的出口：prev_clarify 信号（P6）

- **状态**：已生效并端到端实测（mocked 全链路 + 真实 oracle + **真实模型配对验证见 C-016**）
- **问题**：off 档产品里 workflow 反问一次后，用户无论答什么都再被反问 —— `followup`
  代理不了「上一轮是反问」（实测 7 种自然答法 `may_clarify=True`）。而 state 档
  `followup=bool(snaps)` 恒 True，反问又永不发生。**clarify 在产品里没有可用配置**。
- **改动**：
  1. `app/core/ambiguity.py`：`may_clarify(question, followup, prev_clarify)` ——
     prev_clarify 优先级最高：上一轮在反问时，用户任何回答都不再反问，codegen 拿
     `VETO_PLAN` 硬算。死循环比一次口径猜测更伤，评价式答法（「按销售额，高不高呢」）
     也被出口压过。
  2. `app/core/result.py`：`AnalysisResult.clarify: bool` → `to_record()` 自动带出，
     落进 `result_json`。**不加 DB 列**（create_all 不会给旧表加列，加列等于强制迁移；
     Feedback 表的先例）。
  3. `app/server/app.py`：analyze 端点从上一条 assistant 消息的 `result_json.clarify`
     读出 prev_clarify（旧消息无此键 → False）。
  4. `service.py`（analyze/analyze_stream/_run/_run_workflow）、`memory/context.py`
     （MemoryContext/off_context/state_context/build）、`state.py`、`planner.py`：信号
     贯通到闸门。全部**不进 prompt** —— planner 的 state 多一个键，prompt 逐字节不变。
  5. `app/eval/runner.py`：多轮循环逐轮记录 `res.clarify` 传给下一轮（评测口径对齐）。
- **行为矩阵（改后）**：

  | 场景 | off 档 | state 档 |
  |---|---|---|
  | 首问模糊（无上文） | 反问 | 反问（snaps 空 → followup=False） |
  | 用户答反问 | **直接算（新）** | **直接算（新）** |
  | 有上文的中途指代轮 | 无上文 → 反问（架构缺口 = P0） | 不反问（followup=True） |

- **测试**：`test_clarify_spec.py` +2（7 种答法出口、prev_clarify 压过词表）、
  `test_workflow_memory.py` +3（VETO_PLAN 接线、词表压过、res.clarify 落盘）、
  `test_web.py` +1（**端到端**：第一轮反问落盘 clarify=True → 用户答 → 第二轮直接算）。
  runner 桩 `_run_one` 签名补 prev_clarify（2 处 Spy）。
- **指纹**：P8 四个哈希全部未变（信号只走 state，不进任何 prompt）。
- **遗留**：off 档中途指代轮仍会反问 —— 那是 P0（workflow 收不到 history），本条只修出口。

## C-014 · 2026-11-16 · `_CLARIFY_RE` 收紧：反引号前缀不再算协议标记（C-011 的回归修复）

- **触发**：C-013 的指纹测试 `test_planner_unchanged_without_notes` 红 —— Echo 桩原样
  返回 prompt 时，prompt 输出格式一节第 19 行 `` `CLARIFY: <一句反问…>` `` 被 `re.M`
  正则命中，标记之后的大半段 prompt（含 FOLLOWUP_HINT）被切走当「反问内容」。
- **定性**：**真实的过宽，不只是测试桩问题**。C-011 把 `_CLARIFY_RE` 改 `re.M`（修
  mul_021 的标记在第二行）时，前缀类 `[*_`#>\-]*` 保留了反引号 —— 真实模型复述输出格式
  （`` `CLARIFY: …` ``）时会被整段误判成反问，计划与分析全丢。
- **改动**：`_CLARIFY_RE` 前缀类 `[*_`#>\-]*` → `[*_#>\-]*`，尾部同理。
  保留 `**CLARIFY**`（markdown 强调）与 `- CLARIFY`（列表）；排除反引号包裹（引用示例）。
- **取舍**：误判的代价（整段计划被当反问展示、分析全丢）远大于漏判（走完整链路），
  宁可收紧。漏判场景（模型用反引号包裹真标记）未见实测案例。
- **验证**：test_metrics 全绿（含此前遗留红的 `test_planner_unchanged_without_notes`，
  该失败先于 C-013 存在、stash 复核确认）；split_clarify 参数表 10 例全过；
  neg_005/ord_029/neg_001 oracle 100%。真实模型面：ambiguity 档 7 次真反问全被正常
  识别（收紧没把真标记一起掐掉）；但「正文行首反引号引用示例」这一具体形态**没能复现**，
  见 C-016 的「未验证」。

## C-015 · 2026-11-16 · C-012/C-013 的真实模型验证（多轮 34 道，state 档）

- **状态**：已验证（真实网关 Qwen3.5-397B-A17B，sha `4320b35`，evalset `7c42591f7878`，
  报告 `outputs/eval_wf_mul_state_1116b.json`）
- **读数**：34 道多轮，**correct 26/34 = 76.5%**（前值 24/34 = 70.6%）；
  `multi_turn.rate` **90.5% → 98.5%**（checked 68、failed 1）。
- **C-012 验证（尺子）**：上一轮判定的 4 处假阴性（`mul_012` t1/t2、`mul_020` t1、
  `mul_030` t1）本轮**全部 ok**；1 处真失败 `mul_017` 本轮 ok（模型这次真的保留了 2023 筛选）。
  **新暴露 1 处真失败**：`mul_010` t4 `fail:inherit` —— 模型这一轮真丢了「已完成」筛选
  （84 vs 74）。这正是修尺子的目的：假阴性消失后，真漏约束才浮出来。
- **C-013 验证范围**：多轮 34 道里**没有任何一轮触发 clarify**（8 道错题全部 `executed=True`），
  所以这一条只被端到端桩测试覆盖（`tests/test_web.py::test_clarify_then_answer_does_not_ask_again`）。
  → **已于同日补做真实模型配对验证，见 C-016。**
- **6 道稳定失败（两轮跑都错）定性**：

  | 题 | 现象 | 归因 |
  |---|---|---|
  | `mul_005` | 「换成市场部，其他口径不变」→ 模型按职级分组输出表格 | **指代/口径丢失**：state 块不带上一轮的指标与答案，模型自己在注释里写「上一轮口径未知，假设…」 |
  | `mul_008` | 「按有记录天数平均」→ 用 `sold` 而非 `closing_stock` | 取错列，真错 |
  | `mul_013` | 「研发部在职员工中男性占比」→ 漏 `leave_date.isna()` | 丢首轮约束，真错（且 `expect_turns` 全是 `exec`，尺子没断言这条） |
  | `mul_019` | 「换成销量合计」→ 输出按日序列 + 折线图 | 输出形状错（问合计给了明细） |
  | `mul_026` | 「那个部门的绩效 A 人数」→ 输出全部门计数 | **指代未解析**，同 `mul_005` 根因 |
  | `mul_031` | 「再按地区拆一层」→ 多给了 total_sales 一列 | 格式从严（多一列即不等），非能力错 |

- **新增口径说明（重要，防误读）**：`multi_turn.rate` 的**断言覆盖不够**。
  11-16 复核（见 P10）实测：34 道题里 **15 道只断言 `exec`**（原文写 29，错了）、
  **16 道含 `inherit:`**、3 道是 `refusal` / `any`；分母是 **76 轮里 checked 68 轮、
  failed 1**。98.53% 的含义是「被断言的 68 轮里 67 轮通过」，**不是**「多轮约束继承
  98.53% 正确」。真实多轮能力看 `accuracy`（76.5%）。补断言会再动 `evalset_sha12`，
  列为 BACKLOG P10。
- **已知盲点**：报告 case 记录里**没有 `clarify` 字段**，C-013 的信号在读数里不可见，
  只能靠行为侧推断。列为 P11（加字段是纯报告增强，不影响判分）。

## C-016 · 2026-11-16 · C-013 的真实模型配对验证 + C-014 的真实面边界（ambiguity 档与定向探针）

- **状态**：C-013 **已验证**（配对，因果成立）；C-014 **部分验证**（真标记识别正常，
  误判形态未复现）
- **触发**：C-015 的未验证项 —— 多轮 34 道无一轮触发 clarify，C-013 当时只有桩测试覆盖。
- **读数 1 · ambiguity 档**（真实网关，workflow + off，14 题，
  `outputs/eval_wf_amb_1116d.json`）：**13/14 = 92.9%**。
  其中 7 道 `executed=False`（`ord_029`、`neg_001`~`neg_006`）全部是反问短路、全部判对；
  唯一错题 `ord_030`（「复购率是多少」）执行了但算成 70.85%，没命中任何 alt 口径 ——
  是算错，不是反问误判。**执行成功率 50% 在这里不是缺陷**：这 7 道就该反问、不该执行。
- **读数 2 · C-013 配对探针**（`outputs/probe_c013_pair_1116.json`，
  `scripts/eval/probe_c013_pair.py`）：

  | 轮次 | 问句 | prev_clarify | clarify | executed |
  |---|---|---|---|---|
  | T1 | 这些订单的销售额怎么样？ | False | **True** | False |
  | cand0 | 都行，你定 | False | **True** | False |
  | cand1 | 两个都看 | False | **True** | False |
  | cand2 | 你觉得该怎么算 | False | **True** | False |
  | paired0 | 都行，你定 | True | **False** | True |
  | paired1 | 两个都看 | True | **False** | True |
  | paired2 | 你觉得该怎么算 | True | **False** | True |

  这是**配对**（同一句 question，唯一变量是信号），不是「前后两次跑不同」：不带信号
  3/3 反问，挂上信号 3/3 直接执行。C-013 的因果在这里被证实，不再是「桩测试通过」。
  走的是产品路径（workflow + `history=None`，`app/server/app.py` 里 workflow 收不到
  history），所以这也顺手证明了 `followup` 确实代理不了这件事。
- **读数 3 · C-014 的真实面**：ambiguity 档那 7 次真反问说明收紧后标记**仍在正常识别**
  （没把真标记一起掐掉，否则这 7 道会变成执行 + 乱答）。但 C-014 修的具体形态
  「正文**行首**是反引号 `` `CLARIFY: …` ``」**没能在真实模型上复现**：
  定向探针 `outputs/probe_c014_1116.json` 要求模型用反引号贴示例标记，它把标记写在
  **行中**（`系统不会输出类似 `CLARIFY: 示例` 的特定标记`），`re.M` 的行首锚点本来就
  匹配不到，`clarify=False` —— 这一跑证明不了修复，只证明了「行中引用本来就不误判」。
  另外模型坚称自己没有这种标记（那是 planner 内部协议，它不自知）。
  → C-014 的真实模型面**仍未验证**，只有单测覆盖。这与 C-015 时的状态相同，不是新增风险。
- **副产品（新问题，列 BACKLOG P12）**：出口生效后，「把决定权推回来」的答法没有处理 ——
  「你觉得该怎么算」得到裸数字 `1200`（无单位、无口径、无假设）；「都行，你定」被自作主张
  按城市拆分。死循环解掉了，但「按主流口径算 + 说明假设」这条规约没落地。
- **未验证**：k=1，配对只做了一轮；「行首反引号」形态需要专门的 inducement（让模型把示例
  单独占一行）才可能复现，本轮没做。ambiguity 档 14 题的单次读数不构成能力面基线
  （不进 LEDGER）。

## C-017 · 2026-11-16 · 报告落 `clarify` 字段（P11，纯记录层）

- **状态**：已生效并离线端到端验证（oracle，`outputs/oracle_p11_1116.json`）
- **触发**：C-015 的盲点。`AnalysisResult.clarify` 从 C-013 起就有了，但 `report.py` 的
  case 行没落这个字段 → clarify 在多轮读数里不可见，只能靠「这轮有没有 `executed`」反推；
  clarify 后用户回答仍被反问时，分不清是信号没传还是模型没输出 `CLARIFY`。
- **改动**：
  1. `app/eval/runner.py`：轮次循环里收集 `turn_clarify`，结果新增
     `clarify`（末轮，单轮即唯一那轮）与 `clarify_turns`（多轮逐轮列表，单轮为 `[]`）。
  2. `app/eval/report.py`：case 行新增 `clarify: bool` / `clarify_turns: list`。
     老报告没这两个键 → 读时按 `False` / `[]`。
- **验证**：`oracle --case ord_027,neg_001,mul_012` →
  `neg_001 clarify=True / executed=False`、`ord_027 clarify=False / executed=True`、
  `mul_012 clarify_turns=[False, False]`。`tests/test_eval_runner.py` +2
  （逐轮记录 + 出口信号确实传给了下一轮；单轮默认 `False` / `[]`），25 passed。
- **指纹影响（必须看清楚）**：`report.py` 在 `_EXEMPT`（B 组），不动指纹；
  **`runner.py` 在 A 组 → `code_sha12` 会变**。但这次改的是「记录」不是「喂给模型什么」：
  prompt、history 组成、判分三样零改动。
  ⚠️ 别把这条读成「P11 让历史读数作废」——**11-16 的读数早就因为 C-012 改题面
  （`evalset 76142b06a8ab → 7c42591f7878`）和 C-013/C-014 改 `ambiguity.py` 断了代**，
  P11 只是让新基线的指纹再往前走一格。判分路径未动，能力面数字可比。
- **未验证**：没有真实模型跑（网关 11-16 14:05 起 `Qwen3.5-397B-A17B` 全线 503，
  见 C-018），所以新字段在真实批次里的分布还没看到。

## C-018 · 2026-11-16 · 网关模型面中断：`Qwen3.5-397B-A17B` 全线 503（不是代码问题）

- **状态**：环境故障，未恢复（记录在案，防下一次把 503 当模型变笨）
- **现象**：14:05 起 `POST /v1/chat/completions` 对 `Qwen3.5-397B-A17B` 稳定返回
  ```json
  {"error": {"message": "The selected model is no longer available. Refresh the authorized model selection.",
             "type": "service_unavailable_error", "code": "gateway_execution_target_unavailable"}}
  ```
  连发 3/3 全 503（每次 1.5~1.9 s 就返回，不是超时）。同一个 key、同一个 base_url 在
  13:45（多轮 state 34 题 `eval_wf_mul_state_1116b.json`）与 14:00（ambiguity 14 题
  `eval_wf_amb_1116d.json`）都还正常，所以**不是 key 失效、不是代理、不是本机 DNS**
  —— 这两个坑 11-14 已经排过（`HTTPS_PROXY=127.0.0.1:51569` 死代理 + 无尾点 FQDN 被
  `.grgit.com` 搜索后缀污染）。
- **现场证据**：`GET /v1/models` 仍列出 14 个模型、**`Qwen3.5-397B-A17B` 还在列表里** ——
  列表里有、调用 503，说明是授权/路由侧的问题（报文自己写 "Refresh the authorized
  model selection"），不是模型下架。
- **逐个探测（各 1 次 8 token 请求）**：

  | 模型 | 结果 |
  |---|---|
  | `Qwen3.5-397B-A17B` | 503 `gateway_execution_target_unavailable` |
  | `active=auto` | OK，但实际落到 **`Qwen3-8B-Gateway-Test`**（8B 测试模型，不能当评测模型） |
  | `Qwen3-235B-A22B-Thinking-2507` | 503 `Server Unavailable` |
  | `deepseek-chat` | 500 `Internal Server Error` |
  | `kimi-k3` | 429 `Upstream model rejected the request` |
  | `grg-deepseek-v41-flash:stable` | 400 `HTTP 404` |
  | `Qwen3` | OK |

- **影响**：`outputs/eval_wf_full_off_1116c.json` 的全量 off 档**两次没跑完**：
  第一次（13:43~13:56）跑到 118/195 被进程中断，第二次（14:01 起）跑到 32/195 后
  从第 26 题起每题都是 503（`error_kind=llm`，规则上记 `turn_status=error`，不算模型错），
  已在 14:06 主动 kill。**中断前的数字不能当读数用**，报告也没落盘（runner 只在跑完时写 JSON）。
- **下一步**：等 `Qwen3.5-397B-A17B` 恢复后原样重跑，命令不变
  （`run_eval.py --agent workflow --memory off --out outputs/eval_wf_full_off_1116c.json`）。
  **不换模型凑一份读数** —— 换模型等于换被测对象，全量基线得重新立，那是产品决策不是修复。

## C-019 · 2026-11-16 · 全量 off 档新基线（新 evalset）+ C-012 在规模上的归因

- **状态**：已验证（真实网关 `Qwen3.5-397B-A17B` 恢复后单跑，k=1；
  报告 `outputs/eval_wf_full_off_1116c.json`，sha `cf48b34`，`code 98a91f766987`，
  `evalset 7c42591f7878`）
- **读数**：**166/195 = 85.13%**，`executed` 195/195，`infra_errors` **0**。
  成本：649,405 tokens、每对一题 3,912 tokens、p50 5.15 s / p95 14.88 s。

  | 分类 | 正确 | 率 |
  |---|---|---|
  | aggregation | 43/44 | 97.73% |
  | filtering | 28/28 | 100% |
  | correlation | 31/33 | 93.94% |
  | timeseries | 28/29 | 96.55% |
  | refusal | 13/13 | 100% |
  | ambiguity | 14/14 | 100%（其中 `clarify` 7 道，`alt:*` 4 道） |
  | multi_turn | **9/34** | **26.47%** |

- **`multi_turn.rate` 72.06% → 82.35%（failed 19 → 12）的逐条归因**：不是模型变好，
  是三件事叠在一起，**必须分开记**：

  | 消失的失败 | 处数 | 归因 |
  |---|---|---|
  | `mul_002/003/004` 的 `status=error` | 4 | 上一轮有 LLM 调用失败（infra），本轮零 infra。**与尺子无关** |
  | `mul_012/020/030` 的 **t1** `fail:inherit` | 3 | **C-012 的尺子修复**：t1 代码写的是 `year==2024 & month==3`，旧字面正则不认 |

  剩下 12 处全部是 **t2 / t4 的 `fail:inherit`**：`mul_002/009/010/012/014/017/018/019/
  020/021/022/030`。它们**不是尺子问题**，反证在 C-015：同一把正则、同一批题，state 档
  的 `mul_012/020/030` t2 全 ok。off 档 workflow 收不到 history（P0），第二轮代码里
  根本没有第一轮的筛选条件 —— 读数是真实的继承失败。
- **与旧 off 批次逐题差**（`wf_full_195c`，163/195）：改进 5（`mul_003`、`biz_011`、
  `biz_012`、`biz_013`、`biz_015`），退步 2（`inv_005` 把分组明细答成合计 2333、
  `mul_023` 把金额答成 94 笔），净 +3。**7 处翻转全是 k=1 的模型抖动**，不是本轮任何
  改动的方向性效果（改的 3 处断言只影响 `turn_status`，不影响 `correct`）。
- **口径声明（引用时必须带）**：旧 off / state 批次是 `evalset 76142b06a8ab`，本轮是
  `7c42591f7878`。C-012 只改 `expect_turns`（判 `turn_status`），**question 与
  ground_truth 逐字未变**，所以 `accuracy` 可比；但指纹确实不同，不写清楚就是 P1 那类
  混用。`comparable: null`（没给 `--baseline`），别把 null 读成「可比」。
- **P11 首次在真实批次里生效**：ambiguity 的 7 道 `clarify=True` 直接落在 case 行上，
  不用再从「有没有 executed」反推。
- **未验证**：k=1，实际波动 ±1~2 道（本轮就翻了 7 道）；同指纹的 state 档重跑另行记录，
  本条不拿旧指纹的 state 数字做横比。

## C-020 · 2026-11-16 · 同指纹 off / state 配对：记忆开关只买到多轮，成本 1.7%

- **状态**：已验证（同一 evalset `7c42591f7878`、同一 code `98a91f766987`、同一模型
  `Qwen3.5-397B-A17B`，唯一变量 `--memory`，各单跑 k=1）
- **报告**：`outputs/eval_wf_full_off_1116c.json`、`outputs/eval_wf_full_state_1116d.json`
- **口径**：state 档按设计多跑 7 条 `requires_memory`（`mem_001`–`007`），所以它加载
  **202** 题。为了可比，下面**全部只算两档共有的 195 题**（state 原始 186/202 = 92.08%，
  其中 `mem_*` 4/7；去掉后 182/195）。

  | 分类 | off | state | Δ |
  |---|---|---|---|
  | aggregation | 43/44 | 44/44 | **+1** |
  | filtering | 28/28 | 28/28 | 0 |
  | correlation | 31/33 | 32/33 | **+1** |
  | timeseries | 28/29 | 28/29 | 0 |
  | refusal | 13/13 | 13/13 | 0 |
  | ambiguity | 14/14 | 13/14 | **−1** |
  | multi_turn | **9/34** | **24/34** | **+15** |
  | **合计** | **166/195 = 85.13%** | **182/195 = 93.33%** | **+16** |

- **结论**：16 题差距里 **15 题在多轮组**，其余六类合计只差 +1/−1（那是 k=1 抖动，
  不是记忆的效果）。`multi_turn.rate` 82.35%（12 fail）→ **95.59%**（3 fail，剩下
  `mul_010` t4、`mul_017` t2 是 inherit，`mul_024` t2 是 exec）。
  → **记忆开关的收益几乎全部落在「多轮能不能继承约束」上**，对单轮无影响。
- **成本**（同样 195 题）：tokens 649,405 → 660,473（3330 → 3387/题，**+1.7%**）；
  墙钟 20.6 → 22.8 分钟（6.33 → 7.00 s/题，**+10.6%**）。
  state 块是一行工作状态，量级上确实是「单轮零代价」。
- **对 P0 / P5 的含义**：
  - **P5**（默认 `memory_mode` off → state）：+16/195 = **+8.2pp** 正确率，成本 +1.7% token。
    这是目前成本效益比最高的一个产品改动，等 H 定。
  - **P0**（workflow 在 off 档收不到 history）：不是「会不会更好」的问题了 ——
    在多轮组上是 9/34 vs 24/34，**差 44 个百分点**。改默认值（P5）就能绕开 P0 的
    大部分伤害，不必先动 history 通路。
- **未验证**：k=1，两档各跑一次；单轮 +/-1 的抖动说明 16 题的差里有 1~2 题是噪声，
  多轮那 15 题不在噪声量级内。`full` 档（state + 口径 + 长历史）没跑。

## C-021 · 2026-11-16 · 产品默认记忆档 off → state（P5）

- **状态**：已生效；代码、评测入口、设置页、文档同批改完
- **触发**：C-020 的同指纹配对读数 —— 唯一变量 `--memory`，195 题里 **+16**（其中多轮 +15、
  单轮 ±1 抖动），tokens **+1.7%/题**。这是项目里证据最硬、代价最小的产品改动（BACKLOG P5）。
- **改动**（6 处代码 + 1 处文案）：
  1. `app/memory/config.py`：新增 `DEFAULT_MODE = "state"`，`resolve_memory_mode()` 的兜底
     从字面量 `"off"` 改成它。**`off` 仍是一等档位**，只是不再是不设置时的落点。
  2. `app/server/app.py`：`GET /settings` 的 `memory.setting` 一并落默认档 —— 否则设置页
     会出现「下拉框显示关闭、实际生效 state」的自相矛盾（`setting` = 这里存的值，没存过就是默认）。
  3. `run_eval.py`：不给 `--memory` 时**按产品默认解析、写进报告 `memory_mode`**。改之前这里
     是 `None`：默认值一改，`null` 的含义就从 off 漂成 state，同一份报告说不清跑的是哪档。
     顺带修掉一个会被这次改动引爆的坑 —— `requires_memory` 的跳过判定原本是
     `(args.memory or "off") == "off"`，默认变 state 后它会「按 off 跳过记忆题、实际按 state 跑」。
  4. `ui/web`：设置页「（默认）」文案从 off 移到 state；两处 `?? "off"` 兜底改 `?? "state"`。
  5. `app/core/testing.py`（oracle 桩，**被全量测试抓出来的连带修复**）：桩要多答一种调用 ——
     `mem_004` / `mem_005` 是改写题（runner 按 `case.rewrite` 显式传 `rewrite=True`），
     `memory_mode != off` 时 service 会先发一次「你是问题改写器」的调用。默认档是 off 时
     这次调用被短路，桩从不答它；默认改 state 后 react 桩的 `state["n"]` 计数被这次改写调用
     吃掉一轮，第二轮拿到的是"结论"而不是工具调用 → `executed=False`，两条题报错。
     修法是让桩识别改写 prompt 并回 `{"needs_clarify": true}`（按 M7 契约回落原问题，
     **不消耗**工具调用计数）。桩不知道 gold 对应哪句人话，所以不假装会改写 ——
     它只保证判分链路可验；改写质量由真实模型跑 mem_* 题测。
  6. `.github/workflows/eval.yml` + 新增 `scripts/eval/expected_cases.py`：CI 的
     `--expect-n` 必须镜像 runner 的取舍。原来两处 YAML 里是
     `sum(1 for c in ALL_CASES if not c.requires_memory)` = 195（写死了"默认档是 off"），
     默认改 state 后报告是 202 条 → `tier_check` 结构性红灯。现在算题只有一份逻辑
     （`resolve_memory_mode() == "off"` 才减 7 条），`tests/test_expected_cases.py` 钉住
     202 / 195 / 202 三种情形。
- **反对理由逐条核过**（BACKLOG P5 原来列了三条）：
  - 「记忆库写盘 = 隐私面扩大」**前提不成立**：`app/server/db.py` 里没有任何记忆表，回合快照与
    工作状态都是读时从已存的 `messages` 派生，state 不新增一行落盘；只有用户手写口径才多一行
    `dataset_notes`。已写进 `docs/THREAT_MODEL.md` §2.5（T12 / T13）。
  - 「老用户既有行为被动改变」：单轮行为逐字节不变（P8 三条测试全绿、哈希一个没改），变化
    只在多轮；设置页仍可改回 off，且 `off` 与改动前完全一致。
  - 「现有 P8 基线要重立」：**不用**。P8 的 off 测试改成显式传 `memory_mode="off"`，基线值未动。
- **因默认值变更而必须显式化的测试（8 处，全部是"验 off 行为但靠默认值"的）**：
  `test_memory_p8.py` 三条（`test_off_mode_prompt_is_byte_identical`、
  `test_off_mode_records_history_tokens_baseline`、`test_off_mode_ignores_rewrite_switch`）、
  `test_memory_gate.py::test_gate_warning_not_in_off`、`test_metrics.py::test_notes_not_injected_when_off`、
  `test_workflow_memory.py::test_workflow_prompt_unchanged_when_off`、
  `test_stream.py::test_history_rebuilds_context_and_steps_are_this_turn_only`、
  `test_fingerprint.py::test_runtime_config_defaults`（期望值改 state）。
  另有三处断言默认值本身的测试跟着改：`test_memory_p8.py` 的 `resolve` 参数表（新增
  `(None, None, "state")` 与 `test_default_mode_is_state`）、`test_dataset_notes_api.py`（先断言
  默认是 state、再显式关 off 验"不注入"）、`test_web_retention.py`（`GET /settings` 默认值）。
  前端 `views.test.tsx` 的「默认关闭」改成「默认 state」。
- **验证**：
  - 评测入口端到端（oracle，真跑 CLI）：不带 `--memory` → `memory_mode: state`、
    `fingerprints.memory_mode: state`、`memory.modes = {state: 3}`、`uniform: true`；
    `--case mem_001` 不带 `--memory` **收录**该题，带 `--memory off` **跳过并提示**（P5 之前
    默认档是 off，这条路径一直没被走过）。
  - 全量测试（env 未设 `DATACHAT_MEMORY`，**逐文件跑**：整目录一把跑要 1 小时以上，
    `test_eval_cases.py` 单个就 18 分钟，中途被打断过三次，改成逐文件、慢文件单独跑）：
    85 个测试文件 **全部通过，零 failed / zero error**；
    `tests/test_eval_cases.py` 修桩后单独复跑 **230 passed / 1075 s**。
  - 这把红不是产品 bug，是 **oracle 桩的旧漏洞被默认值变更撞出来**：`mem_004` / `mem_005`
    是改写题（runner 按 `case.rewrite` 传 `rewrite=True`），off 档改写被短路，桩从没答过
    「你是问题改写器」那次调用；state 档改写真的发了，react 桩的 `state["n"]` 被吃掉一轮，
    第二轮只吐结论不执行。修法见改动 5。`test_oracle_pipeline_all_correct[workflow|react]`
    修后各跑全量 202 题 100%（2 passed / 1096 s）。
  - `run_eval.py --oracle --canary`：10/10，`memory_mode: state` —— canary 全是单轮无口径，
    prompt 不变，探针判读规则不受影响。
  - 前端 `vitest run src/views/views.test.tsx src/views/dataset-notes.test.tsx` 全绿、
    `tsc --noEmit` 干净。

---

## C-022 · 2026-11-17 · workflow 的 planner 补最近两轮对话快照（P0）

- **状态**：已生效；三档（off / state / full）读数同批重跑
- **触发**：BACKLOG P0 —— 产品默认 `agent=workflow`，而它多轮 24/34、react 34/34。
  差的不是记忆开关（C-020 已把开关开到 state），是**能不能读到上一轮原话**：`fold()` 只保留
  结构化的口径（表 / 筛选 / 指标 / 前提），指代与被省略的主语（「那 S02 呢」「换成上个月」
  「再按地区拆一层」）只活在原句里。
- **改动**（7 处代码 + 1 个测试文件）：
  1. `app/memory/context.py`：`MemoryContext` 新增 `planner_history`；`state_context()` 用
     `render_block(snaps, PLANNER_TOKENS, last_n=PLANNER_TURNS)` 算它。**`PLANNER_TURNS = 2`**：
     追问的指代几乎都落在上一轮，超过两轮还在指代的句子本身说不清；窗口内若仍超
     `PLANNER_TOKENS=1200` 就截问题原文，并记 `memory_trimmed=["planner"]`（不静默）。
  2. `app/memory/snapshots.py`：`render_block(..., last_n=None)` 只渲染最近 N 轮。
     轮次编号仍是会话真实序号（3 轮取后 2 轮 → 第 2/3 轮）；**窗口省略 `dropped=0`**，
     因为那是设计窗口不是预算裁剪 —— 否则会给人报一句不存在的「已自动省略较早的对话」。
  3. `app/memory/budget.py`：`PLANNER_TOKENS = 1200`。**不进投影闸门**：planner 每轮只调
     一次，M12 的 `history_cap` 算的是"每次调用都要付"的块，口径不同不能混。
  4. `app/core/service.py`：`_run_workflow(..., planner_history="")` → `state["memory_history"]`。
     只在非空时写键，off 档与首轮没有这个键（P8）。
  5. `app/state.py`：`memory_history` 字段与它的边界（只给 planner、off/首轮不存在）。
  6. `app/nodes/planner.py`：块顺序 `metrics_block → memory_state → memory_history`（原文是
     参考材料，优先级必须排在口径之后）；`FOLLOWUP_HINT` 的开关从 `memory_state` 放宽为
     `memory_state or memory_history` —— 有原文就算有上文，这正是 P0 的实质：
     原来状态块为空（首轮 / fold 提不出东西）时 planner 既看不到原文、也不被告知这是追问。
  7. `tests/test_workflow_history.py`（新增，7 条）：窗口是最近 2 轮且用真实轮次号、
     原文只进 planner 不进 codegen/summarizer、off 与首轮整块不出现、
     `FOLLOWUP_HINT` 不依赖状态块、`last_n` 是窗口不是裁剪。
  8. `tests/test_workflow_memory.py`：`test_workflow_gets_state_block` 里原来断言
     `"<<<历史对话开始" not in p` —— 那是旧设计，改为 `in p` 并注明改动出处。
  9. `app/memory/context.py` + `app/core/service.py`：`state_context` / `build` 的 `planner=`
     开关，只有 workflow 算这一块（react 算了也不送出去，见下面指纹一节）。
- **指纹**：`code 98a91f766987 → 207a61fb5441`（`code_all 12515b8ecd23 → 3831f6fb94af`），
  两份全量报告就跑在 `207a61fb5441` 上。**提交时是 `f4fa6bc5ab2a`**（`code_all 47ff9888ea32`）
  —— 全量跑完之后又改了两处，都与行为无关：
  ① `state_context` / `build` 加 `planner=` 开关，让 **react 不再计算**那两轮原文（react 没有
  planner，算了也不送出去，却会在报告里多一个 `memory_trimmed=["planner"]`，把「历史太长」
  记成「planner 被裁」）；② `service.py` 里 `state_block` 那行注释还写着「工作流不吃历史」。
  **workflow 路径逐字节不变**（`planner=True` 时是同一次 `render_block` 调用），react 的 prompt
  也不变；`--canary --memory state` 在最终代码上复跑 **10/10**（`canary_sha12 592b9f3baa7e`，
  与改动前同一组题同一个值）。
  `evalset 7c42591f7878 → f1f233cc334c` —— **这一项是假变化**，见下。
- **读数**（同模型 `Qwen3.5-397B-A17B`、temperature 0、k=1）：

  | 配置 | 报告 | 全量 | 多轮 | 轮次约束满足 | token/题 |
  |---|---|---|---|---|---|
  | state 改前 | `eval_wf_full_state_1116d` | 186/202 92.1% | 24/34 70.6% | 81/84 96.4% | 3583 |
  | **state 改后** | `eval_wf_state_p0_1117` | **192/202 95.0%** | **32/34 94.1%** | **84/84 100%** | 3613 |
  | full 改前（同日跑） | `eval_wf_memfull_1117` | 185/202 91.6% | 25/34 73.5% | 81/84 96.4% | 3668 |
  | **full 改后** | `eval_wf_full_p0_1117` | **194/202 96.0%** | **32/34 94.1%** | **84/84 100%** | 3615 |

- **为什么这 +8 不是"今天模型变好了"**：full 档改前是**今天**跑的（185/202、多轮 25/34），
  与昨天 state 改前（186、24/34）几乎一样 —— 模型没变。同一天里 state 改后多出的 8 题
  全部落在多轮组，其余七类合计 ±1。轮次约束满足从 81/84 到 84/84（`exec 0/59`、
  `inherit 0/20`、`refusal 0/5` 三轮次类型零失败）是同一件事的独立测量。
- **逐题**：修好 9 题 —— `mul_008/010/013/017/019/024/027/031` 与 `mem_007`；变差 3 题 ——
  `agg_009`、`corr_001`、`emp_007`。**变差的 3 道全是单轮**，而单轮没有历史块、prompt 逐字节
  不变（P8 的 `workflow` 哈希一个没动），只能是 k=1 抖动；`emp_007` 那次是模型反问
  （「您希望如何定义 2024 年离职」），`METRIC_MARKERS` 缺「离职」一词，另记 BACKLOG（P13）。
- **剩下的 2 道多轮错题不再是架构问题**：`mul_005`（「换成市场部，其他口径不变」→ 答成各职级
  明细、actual 是 `nan`，因为 gold 的 dept 值是「市场」而模型筛「市场部」）与 `mul_026`
  （问「有多少人」答回部门名「研发」）都是口径 / result 形态问题，planner 手里已有原文。
- **`evalset f1f233cc334c ≠ 7c42591f7878` 是假不可比，证据三条**：
  1. `git diff cf48b34..HEAD -- app/eval/cases*.py app/eval/case_model.py` 只有注释行；
  2. 两份报告的 202 个 `id` 集合相同，逐题比对 `question / ground_truth / category / dataset /
     turns` **零差异**；
  3. 五张表 + `biz` 的 `datasets.*.sha256` 逐字相同（`abe40a78ff53 / b21bad987c65 /
     3fd0f03966b8 / 0aac24693528 / 5cac5264456e`）。
  → 指纹是文件字节哈希，注释一改就变。**读数可比**，但 `fingerprints.evalset_sha12` 这个
  门禁键不同，`tier_check` 会判不可比；引读数时要带这段说明。
- **P8 只重立了一个哈希**：`STATE_BASELINE["workflow_history"] 7f38596168979aa0 → 7d68bc6d9ac25f29`；
  `BASELINE["workflow"]` 与 `STATE_BASELINE["workflow"]`（无 history）**一个没动** ——
  它们现在是"单轮不许出现历史块"的护栏。
- **未验证**：
  - k=1，配对只各跑一次。+8 的题面级置信度靠"同日 full 改前对照 + 轮次约束 84/84 + 逐题
    归因"三重证据，但没有 pass^3 / flip_rate。
  - **产品 UI 路径未实测**：`app/server/app.py` 的 `post_message` 在 `mode != "off"` 时给两种
    agent 都传 `turn_snapshots`（P5 之前就是这样），P0 只是把这个已有输入用起来，
    但没在真 UI 里点过一轮追问。
  - 长会话（>12 轮）时窗口只保留最近 2 轮：`mem_007`（29 轮、问题也长）实测触发了**窗口内
    截断** —— state 档 `memory_trimmed=["history","planner"]`、full 档 `["planner"]`；
    该题两档都判对（口径在 `dataset_notes` 里，不依赖原文）。更早的指代只能靠状态块的
    `constraints`，没有专门实测。
  - `app/core/ambiguity.py` 的 docstring 当时仍写着「产品的 workflow 收不到 history」，
    那句已被 P0 推翻，**当时故意留签**（改了会让 `code_sha12` 与上面两份全量报告对不上）。
    **已由 C-023 一并更正**（2026-11-17，同一次断代）。

## C-023 · 2026-11-17 · `METRIC_MARKERS` 补「离职 / 入职 / 在职」（P13）

- **状态**：已生效；与 C-024 同属 **v7 断代**（`code_sha12` / `evalset_sha12` 一次换掉）
- **触发**：`emp_007`（「2024 年离职了多少人？」）在两批读数里各反问过一次。属 k=1 抖动，
  但抖出来的形态暴露了词表缺口：`OPERATOR_MARKERS` 命中「多少」，`METRIC_MARKERS` 一个都不命中
  （有「人数」但没有「离职」）→ `answerable_by_terms` 判 False → 交给模型自由判断 → 反问短路整轮。
- **改动**：
  1. `app/core/ambiguity.py`：`METRIC_MARKERS` 加 `离职|入职|在职`。理由是**人数类指标在员工表里
     常以状态词出现**，与已有的「司龄」「天数」同类，而不是新增一类语义。
  2. `tests/test_clarify_spec.py`：放行用例加三句（离职 / 入职 / 在职各一）。
     反向断言 `test_answerable_by_terms_does_not_gate_the_clarify_cases` 原样通过 ——
     6 道 clarify 题一个都没被新词误放行，这是补词的代价项，必须当场验。
  3. `app/core/ambiguity.py` 的 followup docstring：删掉「产品的 workflow 收不到 history」。
     那句在 off 档成立、在 state/full 档已被 C-022 推翻，C-022 当时**故意留签**（改了会让
     提交后的 `code_sha12` 与两份全量报告对不上）；本次本来就动这个文件，一并更正。
- **副作用边界**：词表只用于"放行"，补词的唯一代价是这几类句子不再给模型反问的机会。
  已知未覆盖：`METRIC_MARKERS` 里没有「编制」「离职率」（`流失率` 有），出现实测需求再加。

## C-024 · 2026-11-17 · P10 `inherit:` 断言补 13 道 + 删除 `no_history_truth`（v7 断代）

- **状态**：已生效；与 C-023 同一次断代
- **触发**：BACKLOG P10 —— 34 道多轮题里 15 道末轮只断言 `exec`（"代码跑通了"），
  所以「约束没继承下来但答案碰巧对」这类错误在 `multi_turn.rate` 里完全不可见
  （`mul_013` 漏了首轮的「在职」，57.65% vs 60.56%，`turn_status` 全 `ok`）。
- **改动 1 · 补 `inherit:`（13 道）**：`mul_001/003/006/007/008/013/015/016/024/026/027/031/032`。
  只写**用户原话里出现过的约束取值**（地区 / 门店 / SKU / 部门 / 状态），不写列名；
  复合约束用 `(?s)(?=.*A)(?=.*B)`（runner 是单次 `re.search`）。
- **回放验证（关键步骤，不靠跑）**：把新断言套到 C-022 那两份全量报告的 `code` 字段上，
  逐题比对旧 `turn_status` 与新判定 —— 得到 **2 处假失败**（`mul_016` / `mul_027` 答案对但
  写法不同：把上一轮算出的地区名单/门店号直接写死，没有重算 `nlargest` / `idxmax`）。
  按 `_IN_2024_03` 的既有约定给这两条加等价分支（`nlargest|华南`、`idxmax|'S01'`），
  再回放：state 档 **0 翻转**、full 档 **1 翻转**（`mul_026`，`correct=False`，是新抓到的真失败）。
- **改动 2 · 删 `no_history_truth`**：字段（`case_model.py`）、校验规则（`validate.py` 2b）、
  22 处赋值、`tests/test_multi_cases.py` 的豁免表 `_NOT_ABOUT_REMEMBERING` 与两条测试、
  `tests/test_eval_cases.py` 的一条校验测试、`docs/eval/memory.md` 的字段表。
  该字段**零运行时消费点**（`runner.expected_all` 只读 `ground_truth`），README 早就记着
  "留到下次换尺子时一起清"，这次就是那次换尺子。
- **失去的东西（明写，别当没发生）**：「末轮不能单独作答」这条性质**不再有静态自动闸**。
  以前 mul_014/mul_030 初稿那种"不看历史答案也相同"的废题会被 `test_no_history_truth_actually_differs_from_gold`
  当场挡住，现在只能靠 `--memory off` 的三跑读数暴露（off 档也全对的题 = 零信息量）。
  判断依据从"跑两段代码比数"降级为"读 off 档读数"，这是本次断代付出的代价。
- **断代**：`evalset_sha12 672b52a3a6b0`（原 `f1f233cc334c`）、
  `code_sha12 996020ad8a04`（原 `5104f0f5fd64`）、`code_all_sha12 587848acd84f`。
  **C-022 及此前所有读数不可与本批相减。**
- **验证**：`tests/test_multi_cases.py` + `tests/test_clarify_spec.py` 48 passed；
  34 道多轮题的 oracle 跑批 `inherit 0/33 失败`、`exec 0/30`、`refusal 3/5`（refusal 的 3 处
  是 oracle 桩不会拒答，与本改动无关，`pr_oracle.json` 里同值）。

## C-025 · 2026-12-08 · 判分口径换尺子后 v8 锚点重判为 v9（不重跑）

- **状态**：已生效
- **触发**：#232 / PR #233（`d019439`，DEVLOG [265]）改 `app/eval/comparator.py`：m04 金标准去索引、规则 26 比较符同义归一。`judge_sha12 289474f4d943 → 8f48f51bcbb7`，nightly_gate 与 canary 对旧基线一律退 2（`stale_baseline`）。12-07 S 内网 #235 闸门与 canary 都撞上。
- **做法**：不重跑模型，只换尺子。#237 / PR #238（`8524f8a`，DEVLOG [268]）修好 rescore 负向题后，S 内网 2026-12-07 用 master `8524f8a` 对 v8 三份原始报告重判：`eval_v8_wf_state_run1/2/3` = **194 / 196 / 194**，`changed` 全为空；`nightly_flint` 195/202 同为空。pass^3 191、不稳 7、全错 4 名单不变。
- **改前 / 改后**：同一份模型输出，194/196/194 → 194/196/194，逐题零翻转。
- **覆盖范围**：202 题全部重判；`code_sha12 e11f8abc8a0a`、`evalset_sha12 672b52a3a6b0`、模型不变。
- **断代**：`docs/eval/baseline_v9.json`（只改 `judge_sha12` 与说明字段，`rescored_from` 记来源），`nightly_gate.py` 默认基线指向 v9；`baselines.json` 加 `v9`。v8 读数与 v9 可直接相减（逐题相同）。
- **canary（12-08 补）**：S 内网用 master 04dc4b5 对 11-24 六跑 rescore = 8/10/10/10/10/10、changed 全空，`docs/eval/canary/baseline.json` 只改 `judge_sha12`（PR 见 DEVLOG [270]）。
- **未验证 / 未做**：rescore 只重判 judge 能判的部分，不覆盖 LLM judge（202 题门禁不用）。

## C-026 · 2026-12-09 · judge 再换尺子：v9 → v10、canary 同步断代（不重跑）

- **状态**：已生效
- **触发**：#246 / PR #247（`ffa7e26`，DEVLOG [274]）改 `app/eval/comparator.py`：规则 25 时间归一认小时后带「时 / 点」（H1 t02：'2016/2/8 2时'）；新增规则 27，实际多出缺失值桶行（'未登记' / NaN 标签……）而期望没有时去掉再比（H1 c03）。`judge_sha12 8f48f51bcbb7 → 656dbc60b1cb`；evalset `672b52a3a6b0` 不变。
- **做法**：不重跑模型，只换尺子。S 本机 2026-12-09 用 master `ffa7e26` 重判基线自己的九跑：`eval_v8_wf_state_run1/2/3` = **194 / 196 / 194**；canary 11-24 六跑 = **8 / 10 / 10 / 10 / 10 / 10**。九跑零翻转、零 infra、bank_drift 全 None。
- **改前 / 改后**：同一份模型输出，读数逐题相同。
- **影响面核对**：#241 批 H1 40×3 由 39/37/37 变为 40/39/39，只有 c03、t02 翻转；#241 批 202 闸门 197/202 不变；canary 六跑（#235×3 + #242×3）不变。
- **断代**：新 `docs/eval/baseline_v10.json`（v9 只改 `judge_sha12`、版本、说明与 `rescored_from`），`nightly_gate.py` 默认基线指向 v10；`baselines.json` 加 `v10`；`docs/eval/canary/baseline.json` 只改 `judge_sha12`，`rescored_from` 更新，上一次断代记录保留在 `previous`。
- **未验证 / 未做**：rescore 只重判 judge 能判的部分，不覆盖 LLM judge。
