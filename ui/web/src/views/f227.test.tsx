import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Api } from "../api";
import { getChartTheme, reloadChartThemeForTest } from "../charts/themes";
import { client } from "../client";
import { fakeBackend } from "../fakeBackend";
import type { Connection, Diagnostics } from "../types";
import { diagnosticsText } from "./AboutSection";
import { conn, connRoutes } from "./connFixtures";
import { SettingsView } from "./SettingsView";

// #227 设置页整页重排：分区导航、统一保存条、字段内校验、外观、关于与诊断。连接列表 + 详情见 connections.test.tsx。

const DIAG: Diagnostics = {
  home: "C:\\Users\\S\\AppData\\Local\\datachat", log_file: true, mode: "desktop", python: "3.12.7", platform: "Windows 11", frozen: true,
  connection: { name: "甲", provider: "deepseek", model: "deepseek-flash", host: "api.deepseek.com" },
  recent_errors: [{ time: "2026-12-04 10:00:06", code: "6aaaaaaa", kind: "llm" }],
};

function view(items: Connection[] = [conn({ id: "c1", name: "甲" })], extra: Record<string, unknown> = {}, onBack?: () => void) {
  const { routes } = connRoutes(items);
  const be = fakeBackend({
    ...routes,
    "GET /diagnostics": DIAG,
    "GET /diagnostics/log?lines=200": { lines: ["2026-12-04 10:00:00,000 INFO x 启动", "2026-12-04 10:00:01,000 INFO x token=***"], exists: true, limit: 200 },
    "GET /desktop/update": { available: null },
    ...extra,
  });
  render(<SettingsView c={client(new Api("t", be.fetchImpl))} onKeyChange={() => {}} onBack={onBack} />);
  return be;
}
const tab = (name: string) => screen.getByRole("tab", { name: new RegExp(`^${name}`) });
const open = async (name: string) => {
  await screen.findByTestId("conn-list");
  fireEvent.click(tab(name));
};

describe("分区导航", () => {
  test("五个分区，右侧只显示选中的一区；tablist 竖向、选中的 aria-selected、只有它可 Tab 到", async () => {
    view();
    await screen.findByTestId("conn-list");
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent!.replace(/\d+$/, ""))).toEqual(["模型连接", "请求与执行", "会话记忆（实验）", "外观", "关于与诊断"]);
    expect(screen.getByRole("tablist").getAttribute("aria-orientation")).toBe("vertical");
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs.map((t) => t.tabIndex)).toEqual([0, -1, -1, -1, -1]);
    expect(screen.getByRole("tabpanel").getAttribute("aria-labelledby")).toBe("set-tab-conn");
    expect(screen.queryByLabelText("单次请求超时（秒）")).toBeNull();
    fireEvent.click(tab("请求与执行"));
    expect(screen.getByLabelText("单次请求超时（秒）")).toBeTruthy();
    expect(screen.queryByTestId("conn-list")).toBeNull();
    expect(screen.getByRole("heading", { level: 2, name: "请求与执行" })).toBeTruthy();
  });

  test("方向键切换并移焦点：下、上（循环）、Home、End", async () => {
    view();
    await screen.findByTestId("conn-list");
    tab("模型连接").focus();
    fireEvent.keyDown(tab("模型连接"), { key: "ArrowDown" });
    expect(tab("请求与执行").getAttribute("aria-selected")).toBe("true");
    expect(document.activeElement).toBe(tab("请求与执行"));
    fireEvent.keyDown(tab("请求与执行"), { key: "ArrowUp" });
    fireEvent.keyDown(tab("模型连接"), { key: "ArrowUp" });
    expect(document.activeElement).toBe(tab("关于与诊断"));
    fireEvent.keyDown(tab("关于与诊断"), { key: "Home" });
    expect(tab("模型连接").getAttribute("aria-selected")).toBe("true");
    fireEvent.keyDown(tab("模型连接"), { key: "End" });
    expect(tab("关于与诊断").getAttribute("aria-selected")).toBe("true");
    await screen.findByTestId("about-box");
  });

  test("连接数显示在导航上", async () => {
    view([conn({ id: "c1", name: "甲" }), conn({ id: "c2", name: "乙", active: false })]);
    await screen.findByTestId("conn-list");
    expect(within(tab("模型连接")).getByLabelText("2 个连接").textContent).toBe("2");
  });
});

describe("统一保存条", () => {
  test("没改动时不出现；改了出现「有 N 项未保存」，导航上带蓝点（读屏念「有未保存的改动」）", async () => {
    view();
    await open("请求与执行");
    expect(screen.queryByTestId("save-bar")).toBeNull();
    fireEvent.change(screen.getByLabelText("单次请求超时（秒）"), { target: { value: "90" } });
    expect(screen.getByTestId("dirty-count").textContent).toBe("有 1 项未保存");
    expect(within(tab("请求与执行")).getByTestId("dirty-req").textContent).toBe("（有未保存的改动）");
    fireEvent.change(screen.getByLabelText("单次代码执行超时（秒）"), { target: { value: "30" } });
    expect(screen.getByTestId("dirty-count").textContent).toBe("有 2 项未保存");
    // 改回原值 → 不算改动
    fireEvent.change(screen.getByLabelText("单次请求超时（秒）"), { target: { value: "60" } });
    fireEvent.change(screen.getByLabelText("单次代码执行超时（秒）"), { target: { value: "20" } });
    expect(screen.queryByTestId("save-bar")).toBeNull();
    expect(within(tab("请求与执行")).queryByTestId("dirty-req")).toBeNull();
  });

  test("切分区不丢改动；两个分区的改动一次保存，只发改了的字段", async () => {
    const be = view();
    await open("请求与执行");
    fireEvent.change(screen.getByLabelText("单次请求超时（秒）"), { target: { value: "90" } });
    fireEvent.click(tab("会话记忆"));
    fireEvent.click(screen.getByLabelText("追问前先改写问题"));
    fireEvent.click(tab("外观"));
    expect(screen.getByTestId("dirty-count").textContent).toBe("有 2 项未保存");
    expect(within(tab("请求与执行")).getByTestId("dirty-req")).toBeTruthy();
    expect(within(tab("会话记忆")).getByTestId("dirty-mem")).toBeTruthy();
    fireEvent.click(tab("请求与执行"));
    expect((screen.getByLabelText("单次请求超时（秒）") as HTMLInputElement).value).toBe("90");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "保存设置" })));
    const puts = be.calls.filter((x) => x.method === "PUT" && x.path === "/settings");
    expect(puts.map((x) => x.body)).toEqual([{ timeout: 90, memory_mode: "state", memory_rewrite: true }]);
    expect(screen.getByRole("status").textContent).toBe("设置已保存。");
  });

  test("放弃改动回到已保存的值；恢复默认值把四项填成默认（仍要保存）", async () => {
    const { routes } = connRoutes([conn()], { settingsTimeout: 120 });
    const be = view([conn()], { "GET /settings": () => ({ ...(routes["GET /settings"] as () => object)(), exec_timeout: 40,
      memory: { mode: "full", setting: "full", env: null, rewrite: true, rewrite_setting: true, rewrite_env: null } }) });
    await open("请求与执行");
    const t = screen.getByLabelText("单次请求超时（秒）") as HTMLInputElement;
    expect(t.value).toBe("120");
    fireEvent.change(t, { target: { value: "300" } });
    fireEvent.click(screen.getByRole("button", { name: "放弃改动" }));
    expect(t.value).toBe("120");
    expect(screen.queryByTestId("save-bar")).toBeNull();
    fireEvent.change(t, { target: { value: "300" } });
    fireEvent.click(screen.getByRole("button", { name: "恢复默认值" }));
    expect(t.value).toBe("60");
    expect((screen.getByLabelText("单次代码执行超时（秒）") as HTMLInputElement).value).toBe("20");
    expect(screen.getByTestId("dirty-count").textContent).toBe("有 4 项未保存");
    fireEvent.click(tab("会话记忆"));
    expect((screen.getByRole("radio", { name: "开启（默认）" }) as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("追问前先改写问题") as HTMLInputElement).checked).toBe(false);
    expect(be.calls.some((x) => x.method === "PUT")).toBe(false);
  });

  test("有改动时点「返回」先确认：取消留在本页，确定才离开；没改动直接离开", async () => {
    let left = 0;
    view(undefined, {}, () => left++);
    await open("请求与执行");
    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.change(screen.getByLabelText("单次请求超时（秒）"), { target: { value: "90" } });
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(confirm).toHaveBeenCalledWith("有 1 项设置还没保存，确定离开？");
    expect(left).toBe(0);
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(left).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "放弃改动" }));
    fireEvent.click(screen.getByRole("button", { name: "返回" }));
    expect(left).toBe(2);
    expect(confirm).toHaveBeenCalledTimes(2);
    confirm.mockRestore();
  });
});

describe("连接：新建后自动选中", () => {
  test("已有连接时再新建一个：保存后详情就是新的那个（不是原来选中的）", async () => {
    view();
    await screen.findByTestId("conn-list");
    fireEvent.click(screen.getByRole("button", { name: "新建连接" }));
    const f = screen.getByTestId("conn-form");
    fireEvent.change(within(f).getByLabelText("服务商"), { target: { value: "ollama" } });
    fireEvent.change(within(f).getByLabelText("连接名称"), { target: { value: "本机" } });
    fireEvent.change(within(f).getByLabelText("模型"), { target: { value: "qwen3:8b" } });
    await act(async () => fireEvent.click(within(f).getByRole("button", { name: "新建并保存" })));
    expect(screen.getAllByTestId("conn-item")).toHaveLength(2);
    expect(within(screen.getByTestId("conn-card")).getByText("本机")).toBeTruthy();
    expect(screen.getAllByTestId("conn-item")[1].getAttribute("aria-current")).toBe("true");
  });
});

describe("外观", () => {
  test("界面颜色是单选组，改了立即生效、不进保存条；图表主题与工具栏是同一个全局设置，带色块", async () => {
    view();
    await open("外观");
    const group = screen.getByRole("radiogroup", { name: "界面颜色" });
    fireEvent.click(within(group).getByRole("radio", { name: "深色" }));
    expect(document.documentElement.dataset.theme).toBe("dark");
    expect(screen.queryByTestId("save-bar")).toBeNull();
    fireEvent.click(within(group).getByRole("radio", { name: "跟随系统" }));
    const sel = screen.getByLabelText("图表主题") as HTMLSelectElement;
    fireEvent.change(sel, { target: { value: "business" } });
    expect(getChartTheme()).toBe("business");
    expect(localStorage.getItem("datachat.chartTheme")).toBe("business");
    expect(screen.getByTestId("theme-swatches").querySelectorAll("i")).toHaveLength(6);
    expect((screen.getByTestId("theme-swatches").firstChild as HTMLElement).style.background).toBe("rgb(29, 63, 114)"); // 商务蓝第一色 #1D3F72
    localStorage.removeItem("datachat.chartTheme");
    reloadChartThemeForTest();
  });
});

describe("关于与诊断", () => {
  test("版本、运行方式、数据文件夹、更新状态、最近日志", async () => {
    view();
    await open("关于与诊断");
    expect(screen.getByTestId("about-version").textContent).toBe(`DataChat ${__APP_VERSION__}`);
    expect(__APP_VERSION__).toMatch(/^\d+\.\d+\.\d+$/);
    expect((await screen.findByTestId("about-home")).textContent).toBe(DIAG.home);
    await waitFor(() => expect(screen.getByTestId("about-update").textContent).toBe("没有发现新版本（启动 10 秒后自动检查）"));
    const log = await screen.findByTestId("log-view");
    await waitFor(() => expect(log.textContent).toContain("启动"));
    expect(log.getAttribute("aria-label")).toBe("最近日志");
  });

  test("桌面版查到新版本时写出版本号；浏览器模式写不检查", async () => {
    view(undefined, { "GET /desktop/update": { available: { version: "0.1.4", notes: "" } } });
    await open("关于与诊断");
    await waitFor(() => expect(screen.getByTestId("about-update").textContent).toContain("有新版本 0.1.4"));
  });

  test("浏览器模式不检查更新；没有日志文件时写明", async () => {
    view(undefined, { "GET /diagnostics": { ...DIAG, mode: "browser" },
      "GET /diagnostics/log?lines=200": { lines: [], exists: false, limit: 200 } });
    await open("关于与诊断");
    await waitFor(() => expect(screen.getByTestId("about-update").textContent).toBe("浏览器模式不检查更新"));
    expect((await screen.findByTestId("log-empty")).textContent).toBe("还没有日志文件。");
  });

  test("刷新日志重新请求；复制诊断信息写剪贴板，内容不含 Key 和令牌", async () => {
    const be = view();
    const writes: string[] = [];
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async (t: string) => void writes.push(t) }, configurable: true });
    await open("关于与诊断");
    await screen.findByTestId("about-home");
    await waitFor(() => expect((screen.getByRole("button", { name: "刷新" }) as HTMLButtonElement).disabled).toBe(false));
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "刷新" })));
    expect(be.calls.filter((x) => x.path === "/diagnostics/log?lines=200")).toHaveLength(2);
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "复制诊断信息" })));
    expect(writes[0]).toBe(diagnosticsText(DIAG, __APP_VERSION__));
    expect(writes[0]).toContain("生效连接：甲 · deepseek · deepseek-flash · api.deepseek.com");
    expect(writes[0]).toContain("编号 6aaaaaaa（llm）");
    expect(writes[0]).not.toMatch(/sk-|api_key|token/i);
    expect(screen.getByRole("status").textContent).toBe("诊断信息已复制。");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "复制路径" })));
    expect(writes[1]).toBe(DIAG.home);
  });

  test("剪贴板不可用时报错，不假装成功", async () => {
    view();
    Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
    await open("关于与诊断");
    await screen.findByTestId("about-home");
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "复制诊断信息" })));
    expect(screen.getByRole("alert").textContent).toContain("复制失败");
    expect(screen.getByRole("status").textContent).toBe("");
  });
});
