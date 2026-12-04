import { EventEmitter } from "node:events";
import { mkdirSync, writeFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { nvdaTest as test } from "@guidepup/playwright";
import { SR_TOKEN } from "../playwright.sr.config";

// #223：真实 NVDA 试听。#219 给会话页加了看不见的 role=status（开始「正在分析」，结束「分析完成 / 分析失败 / …」），
// 当时只用可访问树验过「读得到」，这里用 NVDA 的实际朗读记录（spokenPhraseLog）验「真的念出来了」。
const CSV = "城市,销量\n北京,3\n上海,5\n";
const auth = { Authorization: `Bearer ${SR_TOKEN}` };

async function useScenario(page: Page, model: string) {
  const r = await page.request.put("/settings", { headers: auth, data: { model } });
  expect((await r.json()).model).toBe(model);
}

async function openSession(page: Page) {
  await page.goto(`/#token=${SR_TOKEN}`, { waitUntil: "load" });
  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: "sales.csv", mimeType: "text/csv", buffer: Buffer.from(CSV) }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page.getByTestId("dataset-view").getByRole("button", { name: "新建会话" }).click();
  return page.getByTestId("session-view");
}

// NVDA 的朗读是异步的：轮询它的朗读记录，直到出现 want（或超时）
async function heard(nvda: { spokenPhraseLog(): Promise<string[]> }, want: string, ms = 60_000) {
  const end = Date.now() + ms;
  let log: string[] = [];
  while (Date.now() < end) {
    log = [...speech];
    if (log.some((p) => p.includes(want))) return log;
    const said = await nvda.spokenPhraseLog();
    if (said.some((p) => p.includes(want))) return [...log, "—— spokenPhraseLog ——", ...said]; // #227：命中的是命令窗口里的朗读，也落盘
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`NVDA 没念出「${want}」。实际朗读记录：\n${log.join("\n")}`);
}

// 朗读记录落盘（工件 screenreader-results/sr-log），作验收读数
function keep(name: string, log: string[]) {
  mkdirSync("sr-log", { recursive: true });
  writeFileSync(`sr-log/nvda-${name}.txt`, log.join("\n") + "\n", "utf8");
  console.log(`NVDA 朗读记录（${name}）：\n${log.join("\n")}`);
}

// Guidepup 的 spokenPhraseLog 只记「命令窗口」里的朗读（发键 → 停 1 s 无新朗读为止）；live region 是页面自己触发的，
// 分析结束那句来得晚，落在任何命令窗口之外，前两轮 CI 只记到页面标题。Guidepup 的 NVDA 客户端（EventEmitter）对 NVDA
// 插件推来的每一句都 emit("speak", 文本)，这里在 emit 上挂个旁听，拿到 NVDA 实际念出的全部句子。只在本测试进程里生效。
const speech: string[] = [];
const emit = EventEmitter.prototype.emit;
EventEmitter.prototype.emit = function (this: EventEmitter, name: string | symbol, ...args: unknown[]) {
  if (name === "speak" && typeof args[0] === "string") speech.push(args[0]);
  return emit.call(this, name, ...args);
} as typeof emit;
test.beforeEach(() => void (speech.length = 0));

test.describe("NVDA", () => {
  test("提问后念出「正在分析」，结束念出「分析完成」", async ({ page, nvda }) => {
    await useScenario(page, "slow-3s");
    const sv = await openSession(page);
    await nvda.navigateToWebContent();
    await sv.getByLabel("提问").fill("各城市销量是多少");
    await sv.getByRole("button", { name: "发送" }).click();
    await heard(nvda, "正在分析");
    const log = await heard(nvda, "分析完成", 90_000);
    keep("ok", log);
    await useScenario(page, "ok");
  });

  test("模型报错时念出「分析失败」", async ({ page, nvda }) => {
    await useScenario(page, "fail-500");
    const sv = await openSession(page);
    await nvda.navigateToWebContent();
    await sv.getByLabel("提问").fill("各城市销量是多少");
    await sv.getByRole("button", { name: "发送" }).click();
    const log = await heard(nvda, "分析失败", 90_000);
    keep("fail", log);
    await useScenario(page, "ok");
  });

  // #227：设置页分区导航与保存条。焦点移到分区标签上念出分区名；保存后常驻的 role=status 填字，念出「设置已保存」。
  test("设置页：切到「关于与诊断」念出分区名；保存后念出「设置已保存」", async ({ page, nvda }) => {
    await page.goto(`/#token=${SR_TOKEN}`, { waitUntil: "load" });
    await page.getByRole("button", { name: "设置" }).click();
    const view = page.getByTestId("settings-view");
    await view.getByTestId("conn-list").waitFor();
    await nvda.navigateToWebContent();
    await view.getByRole("tab", { name: /^模型连接/ }).focus();
    await page.keyboard.press("End");
    await expect(view.getByRole("tab", { name: /^关于与诊断/ })).toHaveAttribute("aria-selected", "true");
    const tabs = await heard(nvda, "关于与诊断");
    keep("settings-tab", tabs);
    await view.getByRole("tab", { name: /^请求与执行/ }).click();
    const t = view.getByLabel("单次请求超时（秒）");
    const old = await t.inputValue();
    await t.fill(old === "61" ? "62" : "61");
    await view.getByRole("button", { name: "保存设置" }).click();
    const saved = await heard(nvda, "设置已保存");
    keep("settings-saved", saved);
    await t.fill(old);
    await view.getByRole("button", { name: "保存设置" }).click();
  });
});
