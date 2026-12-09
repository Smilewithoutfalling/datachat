<p align="center">
  <img src="docs/assets/datachat-logo.svg" alt="DataChat" width="120">
</p>

<h1 align="center">DataChat：用一句话分析你的表格</h1>

<p align="center">
  <a href="https://github.com/Smilewithoutfalling/datachat/actions/workflows/tests.yml"><img src="https://github.com/Smilewithoutfalling/datachat/actions/workflows/tests.yml/badge.svg" alt="tests"></a>
  <a href="https://github.com/Smilewithoutfalling/datachat/releases/latest"><img src="https://img.shields.io/github/v/release/Smilewithoutfalling/datachat" alt="release"></a>
  <img src="https://img.shields.io/badge/platform-Windows-0078D6" alt="platform: Windows">
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-Apache_2.0-blue.svg" alt="License: Apache 2.0"></a>
</p>

**DataChat 是一个桌面应用：拖进 CSV 或 Excel，用中文提问，它写 pandas 代码、在本机沙箱里执行，给出结论和可以直接放进汇报的图表。**

数据只在你自己的电脑上处理，API Key 存在 Windows 凭据管理器里，模型由你自己选。

## 为什么用 DataChat

- **结论可溯源**：结论里的每个数字都会和执行结果对一遍，对不上的会标出来。
- **不硬算**：缺外部参考值的题直接拒答；数据只覆盖一部分时段时，题目要求完整数据就拒答，不要求就照算，并说明数据覆盖到哪段时间。
- **图表能直接用**：ECharts 出图，可以改颜色、标签、排序，导出 PNG；结果表可以导出 CSV 或 xlsx。
- **多表与追问**：一次上传多张表也能问；可以追问上一轮的结论（比如「那华北呢？」）。
- **评测把关**：202 道题的回归闸门加 canary，每次改动都和锚点基线比。

## 快速开始

1. 从 [Releases](https://github.com/Smilewithoutfalling/datachat/releases/latest) 下载 `DataChat_<版本>_x64-setup.exe`，双击安装（装在当前用户下，不需要管理员权限）。
   > 安装包还没有代码签名，第一次运行时 SmartScreen 会拦截，点「更多信息 → 仍要运行」。
2. 第一次打开会进入设置页，新建一个「连接」：选服务商，填 API Key 和模型名，然后点「测试」。
3. 拖进一个 CSV 或 xlsx 文件，直接提问：

```text
各地区的销售额是多少？按从高到低画柱状图。
```

```text
2016 年每个月的平均 PM2.5 是多少，哪个月最高？
```

有新版本时，应用顶部会提示，点「更新并重启」就会升级，数据文件夹不变。

<details>
<summary>从源码运行（开发者）</summary>

### 安装

```bash
pip install -r requirements.txt
pip install -r requirements-dev.txt   # 跑测试用
```

### 配置 Key

```bash
python -m app.core.keystore set       # 存进系统钥匙串，不回显
python -m app.core.keystore status    # 查看当前生效的 Key 来自哪里
cp .env.example .env                  # 模型名、base_url 等非机密配置写在这里
```

### 启动

```bash
# 浏览器模式：本地 FastAPI 后端 + React 前端，只监听 127.0.0.1
python -m app.server --open

# 命令行：工作流版和 ReAct 版
python run.py data/sample.csv "各产品的平均单价是多少？画柱状图。"
python run_react.py data/sample.csv "各地区各产品的销量分布，画图说明。"
```

### 在代码里调用

```python
from app.core import analyze, LLMConfig
res = analyze("data/sample.csv", "哪个地区的总销售额最高？", agent="workflow",
              llm_config=LLMConfig.from_env(timeout=30, max_retries=3))
print(res.answer, res.result)
```

### 测试与评测

```bash
python -m pytest -q                   # 不需要 API Key
python run_eval.py --oracle           # 不需要 API Key，用标准答案自检评测流水线
python run_eval.py --repeat 3         # 真模型，同一配置连跑 3 次
```

桌面版和浏览器模式共用同一个数据目录（`DATACHAT_HOME` → 安装时选的数据文件夹 → `%LOCALAPPDATA%\datachat`），两种方式可以切换，但不要同时开。

</details>

## 产品概览

| 层 | 做什么 | 在哪里 |
|---|---|---|
| 分析核心 | 两种 Agent：固定工作流（规划 → 写代码 → 执行 → 纠错 → 总结）和 ReAct（模型自己调工具） | `app/core`、`app/graph.py`、`app/nodes/`、`app/react_agent.py` |
| 可信度 | 数字对账、拒答判断（时段覆盖、外部参考值）、歧义口径说明 | `app/core/grounding.py`、`coverage_guard.py`、`ambiguity.py` |
| 沙箱 | 模型写的代码在子进程里执行，有文件访问守卫和超时 | `app/tools/sandbox.py` |
| 对话记忆 | 多轮上下文压缩、追问改写、已验证问答对 | `app/memory/` |
| 本地后端 | FastAPI + SQLite，SSE 推送进度，Bearer token 鉴权 | `app/server/` |
| 前端 | React 19 + TypeScript，ECharts 出图 | `ui/web/` |
| 桌面外壳 | Tauri 2 + PyInstaller 打包的后端，自动更新 | `desktop/`、`packaging/` |
| 评测 | 202 题闸门、canary、留出集与盲测 | `app/eval/`、`docs/eval/` |

支持 20 个服务商：DeepSeek、阿里云百炼、火山方舟（豆包）、Moonshot（Kimi）、智谱、硅基流动、MiniMax、腾讯混元、OpenAI、Anthropic、Google Gemini、Azure OpenAI、OpenRouter、Groq、Mistral、xAI（Grok）、Ollama、LM Studio、NewAPI / OneAPI，以及任意 OpenAI 兼容网关（「自定义」）。不支持工具调用的模型只能用工作流模式。

## 了解更多

- [交接文档](docs/HANDOVER.md)：项目现状、设计不变量、环境搭建
- [开发日志](docs/DEVLOG.md)：每一步改了什么、为什么
- [威胁模型](docs/THREAT_MODEL.md)：沙箱和数据安全的边界
- [Sidecar 契约](docs/sidecar-contract.md)：桌面外壳和后端怎么对接
- [评测体系](docs/eval/README.md)：闸门、基线和判分口径的变更记录
- [路线图](docs/roadmap/master-plan.md)

## 安全说明

DataChat 用来分析**你自己的数据**：表里的内容会发给你选的模型，不要加载来路不明的文件。详见 [THREAT_MODEL](docs/THREAT_MODEL.md)。

## 参与贡献

欢迎提 issue 或 PR。

## License

[Apache 2.0](LICENSE)
