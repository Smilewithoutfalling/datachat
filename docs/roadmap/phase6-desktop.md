# 阶段 6：桌面打包（D1、D2 已完成；D3~D5 推迟到对外分发前）

来源：plan.md 阶段 6 的交付物与验收；M19（签名 / SmartScreen / 干净机器验证）、M22（外壳选型）；sidecar 契约 docs/sidecar-contract.md；阶段 4 spike DEVLOG [18]；phase5 F5 末尾的「阶段 6 前置事项」。

**为什么单独写一份文件，不写进 phase5-frontend.md**：phase5 已经 1300 多行，阶段 6 是新阶段，有自己的步骤和验收。HANDOVER §3 的「方案先行」照旧适用，只是换了文件。

## 范围（S 10-26 定）

S 定：**目前只在自己的电脑上安装使用，不对外分发**，§1 的建议全部采纳。所以：
- **现在做**：D1 壳 + 安装包、D2 首次启动 + (a) 提示。
- **推迟到对外分发之前**：D3 自动更新（自己用的话，重装新的安装包就能升级，数据保留）、D4 许可证审计、D5 代码签名、§1 第 5 条发布渠道和第 6 条许可证。对外分发的前提条件不变：签名、许可证、THREAT_MODEL (a) 重新确认，三者缺一不可。
- **网页端保留**（S 10-26 定）：`python -m app.server --open` 用浏览器打开，这条路径继续支持。e2e 测试照旧跑在浏览器上。壳专属的功能（重启 sidecar、单实例）不能让浏览器模式坏掉：前端用能力探测决定是否显示这类按钮，不用 UA 判断。D2 的首次启动引导和 (a) 提示两种模式都要有。阶段 8 的 Web 服务器版继续复用同一套前后端。
- **S 11-26 22:27 放宽**：先给几个朋友小范围用，不签名（朋友能当面说明 SmartScreen 怎么放行）。D3 自动更新、D4 许可证审计照做（#149、#150），D5 签名（#151）推迟到公开发布前。公开发布仍须三前提齐全。(a) 维持不变。
- 未签名的安装包在 S 本机第一次运行时，SmartScreen 会拦一次（点「更多信息 → 仍要运行」），之后同一个文件不会再拦。

## 0. 已有的地基（不重做）

- sidecar：PyInstaller onedir，在 windows-latest 上打包，冒烟用 `packaging/smoke_sidecar.py` 覆盖自检、后端、重启。zip 85.7 MB（sidecar run 40282390448，去掉 pyarrow 之后）；冷启动约 1.5 s（[18]）。
- 启动契约：壳用 `--port 0` 启动 → 读 stdout 第一行 JSON `{port, token, home}` → 轮询 `/health` → 打开 `http://127.0.0.1:<port>/#token=<token>`（sidecar-contract.md）。
- 前端只通过 HTTP / SSE 和后端通信，不用 Tauri IPC（S 10-12 定，M22 回应）。壳可以换，换壳不用改前端。
- 后端托管 dist 并带 CSP，前端已经能在 Firefox 里完整走一遍（F5 已通过）。

## 1. 要 S 先定的（D0）

| # | 问题 | 我的建议 | 理由 |
|---|---|---|---|
| 1 | 外壳：Tauri 2 还是 Electron | **Tauri 2** | M22 担心的几处成本，在这里都已经卸掉了：前端不碰 IPC；sidecar 自己管进程；Rust 只写大约 200 行的进程管理；构建全在 CI 里，S 不用装 Rust。Electron 会多带一个 Chromium（约 100 MB），而且 Node 和 Python 两套运行时并存 |
| 2 | 安装包格式 | **NSIS，按当前用户安装**（`installMode: currentUser`，不要管理员权限，装到 `%LOCALAPPDATA%\Programs\DataChat`；**#148 起才是这样**，此前 Tauri 默认模板实际装在 `%LOCALAPPDATA%\DataChat`，#147 用 CI 安装包核实） | 不弹 UAC；S 的本机就是普通用户场景。MSI 适合企业批量部署，现在用不上 |
| 3 | WebView2 怎么装 | **downloadBootstrapper**（Tauri 默认）：缺 WebView2 时联网装 | Win11 自带 WebView2，Win10 一般也已经通过系统更新装上了，离线安装包要多出约 127 MB。离线场景另出一个包，放到以后再做 |
| 4 | 卸载时删不删数据 | **默认不删**。数据目录 `%LOCALAPPDATA%\datachat`（会话、数据集、server.log）和钥匙串里的 Key 都保留；卸载页给一个「同时删除我的数据」的勾选框 | 重装或升级后历史都还在；想彻底删的用户也有出口 |
| 5 | 发布渠道 | **GitHub Releases**（仓库是公开的），自动更新读 Release 里的 `latest.json` | 不用另找服务器 |
| 6 | 仓库许可证 | **Apache-2.0**（S 11-26 定，#146；LICENSE 已入库） | 仓库现在**没有 LICENSE**（GitHub API 返回 license=null），默认就是保留所有权利。这一项影响 §6 免费签名能不能申请、第三方声明怎么写，也影响别人能不能合法使用 |

## 2. D1 壳：进程管理与窗口（spike + 实现）

**规则（已定待评审）**
1. sidecar 放在 `bundle.resources`，**不用 `externalBin`**。externalBin 只拷单个 exe，PyInstaller onedir 的 `_internal/` 会丢（Tauri 文档 v2.tauri.app/develop/sidecar；社区里多个项目踩过这个坑，都改成了 resources，比如 openworker、HostWise 的提交）。Rust 用 `std::process::Command` 从 `resource_dir()/sidecar/datachat-sidecar.exe` 启动，不引入 tauri-plugin-shell。
2. 启动：`--port 0 --home %LOCALAPPDATA%\datachat`，`CREATE_NO_WINDOW`（不弹黑框），stdout 用管道接，stderr 丢弃（日志已经写进 server.log）。读第一行 JSON（超时 20 s）→ 轮询 `/health`（每 100 ms 一次，总超时 20 s）→ 主窗口 `navigate` 到 `http://127.0.0.1:<port>/#token=<token>`。等待期间窗口显示本地的「正在启动…」页（打包进壳的静态 html，不经 sidecar）。
3. **sidecar 不能变成孤儿进程**：壳一启动就建一个 Job Object，设 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`，把 sidecar 放进去。壳不管是正常退出、崩溃还是被任务管理器结束，sidecar 都会被系统一起杀掉。正常退出时先 `POST /shutdown`（新接口，要 Bearer），等 3 s 再强杀。理由：Windows 没有「父进程死了子进程跟着死」的默认行为，没有 Job Object 的话，残留的 sidecar 会一直占着 SQLite 和端口。
   - 注意：沙箱 worker 已经在**另一个** Job Object 里（内存上限）。Win8 起 Job 可以嵌套，嵌套是否生效要在 spike 里实测（worker 的内存上限在嵌套后仍然生效、壳被杀后 worker 也会消失）。
   - 实测（DEVLOG [70]）：内存上限由 desktop.yml ①b 的 `--smoke-selftest` 在 CI 验证；「壳被杀后正在运行的 worker 也消失」由 S 本机验收。
4. sidecar 中途退出：窗口切到本地错误页，显示退出码和 server.log 最后 20 行（先打码，复用 T11 的打码函数），并提供「重新启动」按钮。顺带解决 P1-16（「重新打开应用」在浏览器里做不到，到了壳里就能做）。
5. 单实例：`tauri-plugin-single-instance`。第二次打开时聚焦已有窗口，不再起第二个 sidecar（两个 sidecar 写同一个 SQLite 会冲突）。
6. 导航边界：主窗口只允许 `http://127.0.0.1:<本次端口>/` 和本地启动页、错误页。其他地址（结论里的 Markdown 链接、`target=_blank`）一律用系统默认浏览器打开，不在壳里打开（`on_navigation` + `on_new_window`）。capabilities 给远程 URL 的权限为空：127.0.0.1 页面拿不到任何 Tauri API，T9 的防线不因为套了壳而变弱。
7. 下载：导出 PNG 走 WebView2 自带的下载流程，默认存到「下载」文件夹。在 spike 里确认 WebView2 不会弹出意外的对话框；如果会，再用 `on_download` 处理。
8. 代理：S 的机器常配系统代理，[18] 里遇到过 127.0.0.1 被代理转发、返回 404。Chromium 默认对 loopback 绕过代理，WebView2 应该一样。spike 在 runner 上设好系统代理再跑一遍，确认这一点；如果不绕过，就给 WebView2 加 `--proxy-bypass-list=<loopback>`。
9. 窗口：标题 DataChat，最小 1024×640（25 屏就是按 1024 设计的），记住上次的大小和位置。

**验收**
- CI（windows-latest）：`tauri build` 出 NSIS 安装包，作为工件上传。
- CI 自动冒烟：静默安装（`/S`）→ 用 `--smoke` 参数启动已安装的壳（无界面模式：起 sidecar、等 health、请求一次首页、正常退出，退出码 0）→ 检查进程表里没有残留的 sidecar → 再启动一次，`taskkill /F` 结束壳，检查 sidecar 也跟着消失 → 静默卸载，安装目录被删除、数据目录还在。
- S 本机：下载安装包 → 双击安装（未签名，SmartScreen 点「更多信息 → 仍要运行」）→ 从开始菜单打开 → F5 的五条路径里挑 ① 和 ② 再走一遍 → 关闭窗口后，任务管理器里没有 datachat-sidecar。

## 3. D2 首次启动与发布约束

1. 首次启动（钥匙串里没有 Key）：直接进设置页，顶部加一句引导「先填 API Key，再上传 CSV」。复用现有的设置页和测试连接，不另做向导。
2. **THREAT_MODEL §4 (a) 欠的账**：(a) 要求「首次加载 CSV 时提示不要加载来路不明的文件」，现在没有实现（`grep -rn 来路不明 ui/web/src app` 为空）。在上传对话框里加一行常驻提示：「只分析你自己的数据。不要加载来路不明的 CSV：表里的内容会被模型读到。」不做成弹窗，也不做「不再提示」开关。
3. 安装说明（README 加「安装」一节）写明产品定位是「只分析自己的数据」，不写「可安全打开别人给的数据」。

**验收**：vitest 断言首次进入时落在设置页，并且上传对话框里有这行提示；e2e 加一条首次启动的用例（fake 项目，文件名按 f[34]* 的规则）。

## D1/D2 实现与偏离（10-26，DEVLOG [69]）

- §2 第 2 条：导航地址多带一个 `&shell=desktop`，给前端做能力探测（`ui/web/src/desktop.ts`）。`takeToken` 只抹 token，这个标记留在 fragment 里。
- §2 第 4 条：错误页**只显示退出码和 server.log 的路径，不显示日志内容**。T11 的打码函数在 Python 里，壳是 Rust，重写一遍打码规则容易漏，宁可不显示。要看日志就按路径打开。
- §2 第 4 条「重新启动」：不用 IPC。错误页和前端失效页都跳到 `http://restart.datachat.invalid/`，壳的 `on_navigation` 拦下（返回 false）后重启 sidecar。`.invalid` 保证真去解析也解析不到。
- §2 第 6 条：`blob:` / `data:` / `about:` 放行（导出 PNG 的下载链接是 blob:）。外链只放行 http / https / mailto 交给系统浏览器，其他协议直接丢弃。
- §2 第 8 条（代理）：CI 的 `--smoke` 用 Rust 直连 127.0.0.1，测不到 WebView2 的代理行为，没有在 runner 上做。改由 S 本机验收（S 的机器本来就配了系统代理）。
- §3 第 1 条：首次启动落在设置页是现状（Shell.tsx：没 Key 时初始视图就是设置），只改了引导文案。
- §3 验收「e2e 首次启动用例」：放在 f0.spec.ts（nokey 项目），不放 f[34]*。fake 项目已经配了 Key，测不了「没有 Key」。
- 卸载页「删除应用数据」：Tauri 自带的勾选框只删 `%LOCALAPPDATA%\<identifier>`，而数据目录是 `%LOCALAPPDATA%\datachat`（和浏览器模式共用），所以用 `hooks.nsh` 的 POSTUNINSTALL 补删；默认不勾，静默卸载不删。钥匙串里的 Key 不删（README「安装」写了怎么手动删）。
- 图标是临时的（蓝底白柱，PIL 生成），对外分发前再换。
- S 10-27 本机试装后的修改（DEVLOG [70]）：
  - 导出 PNG 在桌面模式下改由后端写进「下载」文件夹：`POST /exports/png`，只在 `--desktop` 时开放。这样 §2 第 6 条放行 `blob:` / `data:` 的规则就不再承担下载。
  - `GET /settings` 新增 `sources`，设置页显示每一项值的来源，并注明桌面版不读取 `.env`。
- **遗留（D3 之前处理；#148 已按 §3b 处理：改安装目录，新装分开，已装的升级沿用原目录）**：安装目录 `%LOCALAPPDATA%\DataChat` 和数据目录 `%LOCALAPPDATA%\datachat` 在 NTFS 上其实是同一个目录。目前不会出错，因为卸载时只删自己装的文件，删目录用的是不递归的 RMDir。但做自动更新之前必须把两者分开，有两种办法：一是改安装目录（NSIS 模板或 productName），二是改数据目录（要迁移数据，还会影响浏览器模式共用同一份数据）。

## 3b. 安装目录与数据文件夹（#148，S 11-27 定；实现 PR #166 = 5757bdd，校验补强见本节末「实现与偏离」）

**起因**：现在的安装目录 `%LOCALAPPDATA%\DataChat` 和数据目录 `%LOCALAPPDATA%\datachat` 在 NTFS 上是同一个目录（见上节「遗留」，#147 用 CI 安装包核实过）。S 11-27 加了一条要求：安装时给一个「数据文件夹」选项，带默认值，也可以自己选。

**已定**
1. **默认安装目录**改为 `%LOCALAPPDATA%\Programs\DataChat`（与 §1 第 2 条一致）。Tauri 2 没有配置项能改这个默认值，所以要自带一份 NSIS 模板（`bundle.windows.nsis.template`），从 Tauri 当前版本的 `installer.nsi` 复制过来，只改必要的几行，并在文件头注明来源版本。以后升级 Tauri 时要重新对比这份模板（写进 HANDOVER）。
2. **数据文件夹页**：放在「选程序位置」页之后。
   - 默认值：设置了 `DATACHAT_HOME` 就用它，否则用 `%LOCALAPPDATA%\datachat`。可以点「浏览」自己选。
   - 校验：
     - 不能与程序目录相同；
     - 不能在程序目录里面，程序目录也不能在它里面；
     - 必须可写。
   - 校验不过就提示原因，留在本页让用户重选。
3. **路径怎么传给程序**：安装器把选定路径写进当前用户注册表（Tauri 记录安装目录的那个键下，值名 `DataDir`）。
   - 解析顺序：`DATACHAT_HOME` 环境变量 → 注册表 `DataDir` → `%LOCALAPPDATA%\datachat`。
   - 壳（`sidecar.rs` 的 `home_dir`）和浏览器模式（`app/server/app.py` 的 `default_home`）用同一个顺序，保证两种模式共用一份数据。
   - `app/server/` 属于 B 组，改它不需要跑内网回归。
4. **升级不搬数据**：遇到以下两种情况之一，就跳过数据文件夹页，不改注册表，也不移动任何文件：
   - 以前装过（注册表里能读到上次的安装目录）；
   - 以静默方式运行（自动更新走 passive / quiet）。
   
   已装用户升级后，程序继续装在原来的目录（模板的 `RestorePreviousInstallLocation`），数据也还在原来的位置。所以**不写迁移逻辑**：只有当年按默认安装的人，两个目录才会继续重叠；新装的人不会重叠。
5. **卸载「删除应用数据」改成只删自家文件**：
   - 现在 `hooks.nsh` 对数据目录做的是 `RMDir /r`。允许自选目录之后，用户如果选了 `D:\` 或「我的文档」，勾选删除就会把整个目录删光。
   - 改为：只删 `datachat.db`（以及 `-wal` / `-shm` 等附属文件）、`datasets\`、`charts\`、`server.log`，然后对数据文件夹做一次不递归的 `RMDir`，里面还有别的东西就保留。
   - 这份清单实现时以 `grep` 到的落盘位置为准，写成常量，并配一条测试。
   - 默认不勾选、静默卸载不删数据，这两点不变。
6. **不做**：安装后在设置页修改数据文件夹（要搬数据），以后真需要再单独开 issue。

**验收**（CI desktop job 加三段，S 本机再验一次）：
- 静默安装：`/S /D=<程序目录>`，数据目录用安装器参数或预置注册表值指定为 `<自选目录>`。启动 `--smoke` 后，数据库落在 `<自选目录>`，程序目录里没有 `datachat.db`。
- 升级：在已装的基础上再装一次新包。程序目录不变，注册表 `DataDir` 不变，旧数据库还在。
- 勾选删除卸载：在 `<自选目录>` 里预先放一个无关文件，卸载后 DataChat 自己的文件已删，无关文件和目录都还在。
- `test_v1_database_gains_feedback_table_without_touching_old_tables` 的做法延伸到「旧数据目录启动」（#148 §9）。
- pytest 定向：`default_home` 按 env → 注册表 → 默认的顺序解析；非 Windows 平台跳过注册表这一步。

**实现与偏离（11-27，DEVLOG [223]、[224]）**
- 第 2 条校验补强（只读审查 B1–B3）：
  - 必须是绝对路径；不能用 `/` 或 `%变量%`；不能是盘符根。
  - 不能含 `.`、`..` 段或中间的连续反斜杠，然后再和安装目录比较。不用 `GetFullPathName`：路径不存在时它返回空，而新装时两个目录都还没建（CI desktop run 45922407138 因此红过一次）。
  - **已存在的文件夹必须是空的，或里面已有 `datachat.db`。**
  - 不加这条的后果：用户选了「我的文档」或 `D:\`，而那里本来就有 `charts` / `datasets` 文件夹时，第 5 条的「只删自家文件」会把它们误当成 DataChat 的删掉。
  - 卸载时也同样只在 `datachat.db` 存在时才动手。
- 第 4 条「静默运行就跳过」：静默**新装**带 `/DATADIR=` 时会写注册表。验收第 1 条本来就要求这样，这里只是把字面写法改成与验收一致。
- 验收第 1 条用 `--smoke-home` 代替 `--smoke`：`--smoke` 用的是临时 home，验不出数据文件夹是否生效。
- 验收第 2 条的升级用的是同版本包（CI 只有一个包）。「#148 之前的旧包 → 新包」这条路径交给 S 本机验收。
- 新增 `/DELETEDATA`：静默卸载时等同勾选删除，只供 CI 使用，默认行为不变。
- 第二轮审查后的收尾（S 11-27 10:35 定「顺手修掉」，DEVLOG [225]）：
  - 没选过数据文件夹的新装（例如 `/S /D=…` 但不带 `/DATADIR=`）也检查与安装目录是否相同、是否嵌套。升级不检查。
  - 数据文件夹里如果出现 `?`、`~`、`$` 或以点 / 空格结尾的段，一律拒绝。原因是 Windows 会把这些写法规范化成别的路径，从而绕过字符串比较。
  - 数据文件夹来自 `DATACHAT_HOME` 时，卸载一律不删，因为安装器从没校验过那个文件夹。
  - 仍未处理的三个低风险问题（DEVLOG [224]）：B10，交互升级时选「先卸载」并勾选删除，DataDir 会回落到默认；B11，可写检测会预先建出空目录，装好后没启动过就勾选删除卸载会留下这个空文件夹；B12，`sidecar\_internal\outputs\charts` 留下空目录。

## 4. D3 自动更新

1. `tauri-plugin-updater`，endpoint 指向 GitHub Releases 的 `latest.json`。启动 10 s 后检查一次：有新版本就在顶栏提示「有新版本 x.y.z」，用户点了才下载、安装、重启，不静默更新。（S 11-27 再次确认：提示后点一下；安装方式用 `installMode: passive`，只显示进度条，不用再点。）
2. 更新包用 Tauri 的更新签名（minisign）校验，**和 Authenticode 代码签名无关**，没有代码签名证书也能做。私钥放进 GitHub Secret `TAURI_SIGNING_PRIVATE_KEY`：密钥对由我在沙箱里生成，私钥由 S 亲手粘贴进 Secrets，私钥本身不进仓库、不进对话。公钥写进 `tauri.conf.json`。
3. 版本号：`tauri.conf.json` 的 version 是唯一来源，打 tag `v0.x.y` 时触发 release 工作流，构建、签名、发 Release，并生成 latest.json。
4. 数据兼容：升级不碰数据目录。SQLite 迁移沿用现有做法（启动时补表，参见 v1 → feedback 表的 `test_v1_database_gains_feedback_table_without_touching_old_tables`）。之后每次改表都要带一条「旧库启动」的测试。

**实现细化与偏离（#149，11-27，DEVLOG [226]）**

- **前端怎么知道有新版本（不用 IPC）**：
  1. 壳在 sidecar 起来 10 秒后查一次更新，查到就 `PUT /desktop/update` 告诉后端。后端只把结果存在内存里，自己不联网。
  2. 前端在桌面模式下每分钟 `GET /desktop/update` 一次。有新版本时，工作区顶部显示「有新版本 x.y.z … 更新并重启」。
  3. 用户点按钮后，前端跳到 `http://update.datachat.invalid/`，壳的 `on_navigation` 拦下这个地址（和「重新启动」同一个模式）。窗口换成 `updating.html`，然后下载、用公钥校验。
  4. 校验通过后，先正常停掉 sidecar（`on_before_exit`），再以 passive 模式运行新安装包。安装包带 `/UPDATE`，所以沿用原来的安装目录和数据文件夹（#148），装完自动重启。
  5. 失败时跳到错误页，页上有「重新启动」。
- **第 2 条偏离：密钥对改由 S 本机生成**。S 本机运行 `python scripts\desktop\gen_update_key.py`（只用 Python 标准库，格式与 `tauri signer generate` 相同，有测试对照）。这样私钥从生成起就不离开 S 的机器，不经过沙箱。S 把私钥和口令粘贴进 Secrets，只把公钥发给我写进 `tauri.conf.json`。公钥为空时整个更新流程跳过。
- **第 3 条偏离：发布改为手动运行 `release.yml`**，不再是推 tag 触发。tag 由工作流按 `tauri.conf.json` 的 version 生成为 `v<version>`；同名 Release 已存在时失败，不会覆盖已发的版本。勾选 prerelease 就是测试发布。PR 构建不生成更新签名，`createUpdaterArtifacts` 只在 release 里开。
- **验收**：
  - `update-e2e.yml`（手动运行，输入旧 tag 和新 tag）：装旧版，运行 `--smoke-update` 检查并安装新版，然后确认四点：版本号变了、安装目录不变、注册表 `DataDir` 不变、新版能用原数据文件夹启动。
  - pre-release 不算 GitHub 的「latest」，所以测试时用 `DATACHAT_UPDATE_ENDPOINT` 指向新版的 latest.json。这个变量只能换地址，换不了包：签名仍由内置公钥校验。
  - **更新通道（S 11-28 定，偏离第 1 条的「Releases 的 latest.json」）**：endpoint 改为固定地址 `releases/download/update-channel/latest.json`，不用 `releases/latest/...`。原因：仓库里别的 Release（`holdout-2026-11-02`）占着 GitHub 的「latest」，旧地址实测 404。release 工作流只在正式发布（不勾 prerelease）时把 latest.json 覆盖到 `update-channel`；`update-channel` 本身标成 pre-release，不抢「latest」。release 工作流只允许从 master 触发。
  - desktop.yml 的 PR 冒烟加一段 `--smoke-update`。
- **#148 留下的 B5（旧版默认安装的用户）**：自动更新会装回原来的 `%LOCALAPPDATA%\DataChat`，两个目录继续重叠。不影响数据：安装器只覆盖程序文件，从不删除数据。只有勾选删除后卸载、再重装，才会真正分开，**但勾选删除会删掉数据库**：卸载器会删掉数据文件夹里的 `datachat.db`（含 -wal/-shm/-journal）、`datasets\`、`charts\`、`server.log`，历史会话和上传的数据集都没了。实测：desktop run 46604052635（job 142492209538）⑤ 段 `deletedata_db_gone=True datasets_gone=True charts_gone=True log_gone=True unrelated_kept=True`（S 12-01 定用实验裁决）。所以想分开又要保留历史，要先把这四项拷出来，卸载重装、在数据文件夹页选好新文件夹后再拷回去；不在乎重叠的话什么都不用做。
- **`requireSignedVersion`（防降级）：已开（S 12-01 定）**。`tauri.conf.json` 的 `plugins.updater.requireSignedVersion = true`（tauri-plugin-updater 2.14.1，2.12.0 起支持）：签名的 trusted comment 里的版本号必须和 latest.json 声明的版本一致，否则拒绝更新，防止有人把旧版的包和签名配上更高的版本号来降级。已核：v0.1.2、v0.1.3 的签名都带 `version:`（tauri-cli 2.12.6 自动写入）。release.yml 在版本检查一步断言这一项为 true。生效范围：装了开启此项那一版之后的客户端；之前已装的版本照旧不校验。

**验收**：CI 发两个版本（v0.1.0 → v0.1.1 的测试 Release，标为 pre-release），在 runner 上装旧版 → 让它检查更新 → 装上新版 → 版本号变了、旧会话还在。S 本机手动验证一次。

## 5. D4 依赖许可证审计

1. 三套依赖各用一个工具：Python 用 `pip-licenses`（只扫 requirements.txt 的运行依赖，不扫 dev），前端用 `license-checker`（只扫 production），Rust 用 `cargo-about`。产出 `THIRD_PARTY_NOTICES.txt`，打进安装包（放在安装目录）。~~在设置页「关于」里能打开~~：S 2026-12-01 14:56 北京决定不做应用内入口（#150 评论 7303469679）。
2. CI 闸门：出现 GPL / AGPL / LGPL / SSPL / 未知许可证就红，例外要逐条写进白名单并说明理由。已知的一条：PyInstaller 本体是 GPL，但带 bootloader 例外，打出来的程序不受 GPL 约束，写进白名单。
3. 我先跑一遍出结果，有问题的依赖在方案评审时一并处理。
4. **实施（#150，DEVLOG [236]）**：
   - 闸门规则和白名单写在 `scripts/licenses/notices.py`：ALLOWED 是许可证白名单；EXCEPTIONS 是逐包例外，每条写明理由。
   - CI 是 `.github/workflows/licenses.yml`，在 windows-latest 上跑，每次先做一遍「注入 GPL 必须红」的自测。
   - S 2026-12-01 同意的放行：
     - MPL-2.0：不改源文件，NOTICES 写明许可证和源码地址。
     - OR 表达式取宽松分支。
     - 宽松但少见的许可证：Unlicense、0BSD、CC0、MIT-0、Zlib、Unicode-3.0、CDLA-Permissive-2.0、MIT-CMU、PSF、CNRI-Python。
     - PyInstaller 进例外（bootloader 例外）。
5. **版本锁（#186，DEVLOG [238]）**：打包和审计（release、desktop、sidecar、licenses）装 Python 依赖时都带 `-c packaging/constraints-win-py311.txt`，所以随包的版本就是 NOTICES 里列的版本。升级流程：改 requirements*.txt 或 constraints → 开 PR → 从 licenses 工件取 out-notices.txt 覆盖 NOTICES → 按 NOTICES「Python 依赖」一节同步 constraints（`test_constraints_match_notices_python_section` 会把两边不一致的地方指出来）。

## 6. D5 代码签名（前置事项，S 或有主体的一方办）

**先更正 phase5 F5 末尾的一句话**：那里写的是「EV 对 SmartScreen 立刻生效」。这个说法 2024 年起就不成立了。微软 2024 年 8 月从 Trusted Root Program 里去掉了 EV 代码签名 OID，现在 OV 和 EV 一样，SmartScreen 信誉都要靠时间和下载量慢慢积累，没有哪种证书能立刻免掉提示（Microsoft Learn「SmartScreen reputation for Windows app developers」和「Code signing options for Windows app developers」，2026）。所以 plan.md 的验收「SmartScreen 不拦」要改写成：**签名后显示已验证的发布者名称，不再显示「未知发布者」；SmartScreen 提示随信誉积累逐渐消失**。

| 路线 | 费用 | 能不能办 | 备注 |
|---|---|---|---|
| Azure Artifact Signing（原 Trusted Signing） | 9.99 美元/月 | **目前不行**：公共信任证书只开放给部分国家的组织和美加的个人，中国不在列表里 | 微软推荐的路线；以后开放了再看 |
| OV 证书（DigiCert、Sectigo 等） | 每年 150~300 美元 | 需要营业执照（组织）；私钥必须放在硬件 token 或云 HSM 里（CA/B 论坛 2023 年 6 月起的要求） | 国内有主体时最现实；云 HSM 版本可以在 CI 里签 |
| 个人代码签名证书（例如 Certum 的个人证书或开源证书） | 每年几十欧元起 | 要以个人身份做实名验证，证书上写个人姓名 | 价格和是否接受中国个人，以 CA 官网为准，申请前再核实 |
| SignPath Foundation（开源项目免费） | 免费 | 前提是 OSI 许可证 + 公开仓库 + 可复现的 CI 构建 | 取决于 §1 第 6 条许可证怎么定 |
| 不签名 | 0 | 可以 | 只适合 S 自己用和小范围内测；每个用户都会看到「未知发布者」 |

**已定待评审**：阶段 6 的 D1~D4 全部按**未签名**做完、验收完，签名不阻塞开发。CI 里预留签名步骤：Secret 存在就签，不存在就跳过并在工件名里标 `unsigned`。对外分发（给 S 以外的人）之前，必须办好签名，并且在 THREAT_MODEL 里重新确认 (a)。

材料（以 OV 为例，具体以 CA 要求为准）：营业执照、对公电话（CA 会回访）、申请人身份证明、域名或邮箱验证；云 HSM 版本还要开 CA 的签名账号。

## 7. 顺序和工作量

| 步 | 内容 | PR | S 要做的 |
|---|---|---|---|
| D0 | 本方案 + §1 的 6 个决定 | 本 PR | 评审 |
| D1 | 壳 spike → 实现 + CI 安装冒烟 | 实现 PR 1 | 本机装一次，走 ①② |
| D2 | 首次启动 + (a) 提示 + README 安装一节 | 并进实现 PR 1 | 同上 |
| D3 | 自动更新 + release 工作流 | 实现 PR 2 | 粘贴 Secret；本机验一次升级 |
| D4 | 许可证审计 + ~~关于页~~（S 12-01 14:56 决定不做，NOTICES 只放安装目录） | 并进实现 PR 2 | 看一眼白名单 |
| D5 | 签名 | 等主体 | 申请证书 |

工作方式的偏离：沙箱是 aarch64 Linux，**Windows 的 Tauri 打包只能在 CI 上跑**，所以每改一次壳都要等一轮 windows-latest 构建，预计 10~15 分钟（Rust 首次编译慢，之后靠 cache）。Rust 部分我本地只能做 `cargo check` 级别的检查。

## 8. 不做

- macOS / Linux 安装包；离线 WebView2 包；静默自动更新；托盘常驻；开机自启。
- 把前端打进壳、绕过 sidecar 托管（会破坏「换壳不改前端」和 CSP 只有一份来源的前提）。
- THREAT_MODEL (b)：OS 级隔离仍然放在阶段 8；选了 (a)，就不对外宣传能打开别人给的数据。
