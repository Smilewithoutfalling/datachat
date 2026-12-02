import { expect, type Locator, type Page, test } from "@playwright/test";
import { E2E_TOKEN } from "../playwright.config";

// U7-7（phase5「U7-7：会话导出的主图用上标记卡改动」）：主图在标记卡里改了标题后，会话导出 HTML 里的那张图跟着变；
// 把标题清空（回到默认）再导出，和改之前逐字节相同。走真实产品路径：fake 后端 chart-bar 出图，侧栏「更多操作 → 导出」拿真下载。
const auth = { Authorization: `Bearer ${E2E_TOKEN}` };
const CSV = "类目,值\n" + Array.from({ length: 6 }, (_, i) => `k${i},${(i * 37) % 101 + 5}`).join("\n") + "\n";

async function exportedImg(page: Page): Promise<string> {
  await page.getByRole("navigation", { name: "会话" }).getByRole("button", { name: "更多操作" }).first().click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "导出" }).click()]);
  const fs = await import("node:fs/promises");
  const html = await fs.readFile(await dl.path(), "utf-8");
  const m = html.match(/<img alt="第 1 轮图表 1" src="(data:image\/png;base64,[A-Za-z0-9+/=]+)">/);
  expect(m, "导出里应有第 1 轮图表 1").not.toBeNull();
  return m![1];
}

async function setTitle(ctl: Locator, value: string) {
  const btn = ctl.getByRole("button", { name: "标记" });
  if ((await btn.getAttribute("aria-expanded")) !== "true") await btn.click();
  const card = ctl.getByTestId("marks-card");
  const g = card.getByRole("button", { name: /^文字/ });
  if ((await g.getAttribute("aria-pressed")) !== "true") await g.click();
  await card.getByRole("textbox", { name: "标题", exact: true }).fill(value);
  await card.getByRole("button", { name: "完成" }).click();
  await expect(card).toHaveCount(0);
}

test("会话导出的主图跟着标记卡的标题走；清空后回到改之前", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.goto(`/#token=${E2E_TOKEN}`);
  await page.getByTestId("ready").waitFor();
  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: "mk.csv", mimeType: "text/csv", buffer: Buffer.from(CSV) }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page.getByTestId("dataset-view").getByRole("button", { name: "新建会话" }).click();
  const sv = page.getByTestId("session-view");
  const r = await page.request.put("/settings", { headers: auth, data: { model: "chart-bar" } });
  expect((await r.json()).model).toBe("chart-bar");
  await sv.getByLabel("提问").fill("标记导出 U7-7");
  await sv.getByRole("button", { name: "发送" }).click();
  await expect(sv.getByTestId("assistant-msg").first()).toContainText("结论", { timeout: 60_000 });
  const ctl = sv.getByTestId("chart-controls").first();

  const before = await exportedImg(page);
  await setTitle(ctl, "U7-7 改过的标题");
  const changed = await exportedImg(page);
  expect(changed).not.toBe(before);
  await setTitle(ctl, "");
  expect(await exportedImg(page)).toBe(before);
});
