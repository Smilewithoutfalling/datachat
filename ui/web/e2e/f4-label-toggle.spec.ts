import { expect, type Locator, type Page, test } from "@playwright/test";
import { E2E_TOKEN } from "../playwright.config";

// U7-8（phase5「U7-8：数值标签每张图可单独开关」，issue #196）：工具栏「数值标签」勾选只管这一张图。
// 同一会话两张柱图：第一张取消勾选，第二张不变；刷新后保持；会话导出跟着变；标记卡里切换后工具栏跟着变、覆盖清掉。
const auth = { Authorization: `Bearer ${E2E_TOKEN}` };
const CSV = "类目,值\n" + Array.from({ length: 6 }, (_, i) => `k${i},${(i * 37) % 101 + 5}`).join("\n") + "\n";

async function exportedImgs(page: Page): Promise<string[]> {
  await page.getByRole("navigation", { name: "会话" }).getByRole("button", { name: "更多操作" }).first().click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "导出" }).click()]);
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(await dl.path(), "utf-8");
  const out: string[] = [];
  for (const n of [1, 2]) {
    const m = html.match(new RegExp(`<img alt="第 ${n} 轮图表 1" src="(data:image/png;base64,[A-Za-z0-9+/=]+)">`));
    expect(m, `导出里应有第 ${n} 轮图表 1`).not.toBeNull();
    out.push(m![1]);
  }
  return out;
}
async function ask(page: Page, q: string, n: number) {
  const sv = page.getByTestId("session-view");
  await sv.getByLabel("提问").fill(q);
  await sv.getByRole("button", { name: "发送" }).click();
  await expect(sv.getByTestId("assistant-msg")).toHaveCount(n, { timeout: 60_000 });
  await expect(sv.getByTestId("assistant-msg").last()).toContainText("结论", { timeout: 60_000 });
}
async function snap(chart: Locator): Promise<string> {
  const read = () => chart.locator("canvas").first().evaluate((c: HTMLCanvasElement) => c.toDataURL());
  let prev = await read();
  for (let i = 0; i < 20; i++) {
    await chart.page().waitForTimeout(150);
    const cur = await read();
    if (cur === prev) return cur;
    prev = cur;
  }
  return prev;
}

test("数值标签：工具栏勾选只管这一张图，刷新保持，会话导出跟着走；标记卡切换后工具栏同步", async ({ page }) => {
  test.setTimeout(150_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/#token=${E2E_TOKEN}`);
  await page.getByTestId("ready").waitFor();
  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: "lt.csv", mimeType: "text/csv", buffer: Buffer.from(CSV) }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page.getByTestId("dataset-view").getByRole("button", { name: "新建会话" }).click();
  const r = await page.request.put("/settings", { headers: auth, data: { model: "chart-bar" } });
  expect((await r.json()).model).toBe("chart-bar");
  await ask(page, "数值标签 U7-8 一", 1);
  await ask(page, "数值标签 U7-8 二", 2);
  const sv = page.getByTestId("session-view");
  const charts = sv.getByTestId("echart");
  const toggles = sv.getByTestId("label-toggle");
  await expect(toggles).toHaveCount(2);
  await expect(toggles.nth(0)).toBeChecked(); // 柱图设计默认开（P2-18）
  await expect(toggles.nth(1)).toBeChecked();

  const [before1, before2] = await exportedImgs(page);
  const s1 = await snap(charts.nth(0));
  const s2 = await snap(charts.nth(1));
  await toggles.nth(0).uncheck();
  expect(await snap(charts.nth(0))).not.toBe(s1);
  expect(await snap(charts.nth(1))).toBe(s2);
  await expect(toggles.nth(1)).toBeChecked();
  expect(await page.evaluate(() => localStorage.getItem("datachat.chartUi:bar"))).toBeNull(); // 图型开关没动

  const [after1, after2] = await exportedImgs(page);
  expect(after1).not.toBe(before1);
  expect(after2).toBe(before2);

  await page.reload();
  await page.getByRole("navigation", { name: "会话" }).getByRole("button", { name: /数值标签 U7-8/ }).first().click();
  await expect(toggles).toHaveCount(2);
  await expect(toggles.nth(0)).not.toBeChecked();
  await expect(toggles.nth(1)).toBeChecked();

  // 标记卡里切数值标签：仍按图型存，同时清掉这张图的覆盖 → 工具栏跟着变，导出回到改之前
  const ctl = sv.getByTestId("chart-controls").first();
  await ctl.getByRole("button", { name: "标记" }).click();
  const card = ctl.getByTestId("marks-card");
  const g = card.getByRole("button", { name: /^标签/ });
  if ((await g.getAttribute("aria-pressed")) !== "true") await g.click();
  const sw = card.getByRole("switch", { name: "数值标签" });
  await expect(sw).not.toBeChecked();
  await sw.check();
  await expect(toggles.nth(0)).toBeChecked();
  await card.getByRole("button", { name: "完成" }).click();
  expect(JSON.parse((await page.evaluate(() => localStorage.getItem("datachat.chartUi:bar")))!).label).toBe(true);
  const [back1] = await exportedImgs(page);
  expect(back1).toBe(before1);
});
