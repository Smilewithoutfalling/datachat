import { expect, type Page, test } from "@playwright/test";
import { E2E_TOKEN } from "../playwright.config";
import inject from "../src/generated/inject.json" with { type: "json" };

// U7-5（phase5「U7-5：会话导出带上字段编辑图」）：走真实产品路径——上传 inject.csv（列名、类目值都是 P1–P7 载荷），
// fake 后端 inject-bar 出图，打开字段编辑并换图型，再从侧栏「更多操作 → 导出」拿到真下载的 HTML，断言：
// ① 编辑后导出：原图仍在，紧跟一张字段编辑图和固定说明；② 关掉面板再导出：只有原图；
// ③ 载荷：HTML 里所有 <img 都是我们自己的 data:image/png，不出现 <svg / <script / <iframe 这类原样标签（说明文字里的列名被转义）。
const auth = { Authorization: `Bearer ${E2E_TOKEN}` };
const NOTE = "字段编辑图（未保存，仅本次导出）";

async function exportHtml(page: Page): Promise<string> {
  await page.getByRole("navigation", { name: "会话" }).getByRole("button", { name: "更多操作" }).first().click();
  const [dl] = await Promise.all([page.waitForEvent("download"), page.getByRole("menuitem", { name: "导出" }).click()]);
  expect(dl.suggestedFilename()).toMatch(/\.html$/);
  const fs = await import("node:fs/promises");
  return fs.readFile(await dl.path(), "utf-8");
}

function checkSafe(html: string) {
  const imgs = html.match(/<img\b[^>]*>/g) ?? [];
  for (const t of imgs) expect(t).toMatch(/^<img alt="[^"<>]*" src="data:image\/png;base64,[A-Za-z0-9+/=]+">$/);
  expect(html).not.toMatch(/<(svg|script|iframe|object|embed)\b/i);
  return imgs.length;
}

test("会话导出带上字段编辑图：编辑后并列、关面板后只有原图、载荷被转义", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  await page.addInitScript(() => localStorage.setItem("datachat.flint", "1"));
  await page.goto(`/#token=${E2E_TOKEN}`);
  await page.getByTestId("ready").waitFor();
  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: "inject.csv", mimeType: "text/csv", buffer: Buffer.from(inject.csv) }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page.getByTestId("dataset-view").getByRole("button", { name: "新建会话" }).click();
  const sv = page.getByTestId("session-view");
  const r = await page.request.put("/settings", { headers: auth, data: { model: "inject-bar" } });
  expect((await r.json()).model).toBe("inject-bar");
  await sv.getByLabel("提问").fill("注入导出 U7-5");
  await sv.getByRole("button", { name: "发送" }).click();
  await expect(sv.getByTestId("assistant-msg").first()).toContainText("（fake）结论", { timeout: 60_000 });
  const n = await sv.getByTestId("echart").count();
  expect(n).toBeGreaterThan(0);

  // 基线：没打开字段编辑
  const base = await exportHtml(page);
  expect(checkSafe(base)).toBe(n);
  expect(base).not.toContain(NOTE);

  // 打开但没改：仍只有原图（第 1 条：改过才进）
  await sv.getByRole("button", { name: "字段编辑（试验）" }).first().click();
  const ed = sv.getByTestId("flint-editor");
  await expect(ed).toHaveCount(1);
  const opened = await exportHtml(page);
  expect(checkSafe(opened)).toBe(n);
  expect(opened).not.toContain(NOTE);

  // ① 改图型后导出：多一张，紧跟第 1 张原图
  await ed.getByLabel("Flint 图型").selectOption("Line Chart");
  const edited = await exportHtml(page);
  expect(checkSafe(edited)).toBe(n + 1);
  expect(edited.split(NOTE).length - 1).toBe(1);
  const i0 = edited.indexOf('alt="第 1 轮图表 1"'), ie = edited.indexOf('alt="第 1 轮图表 1 的字段编辑图"');
  expect(i0).toBeGreaterThan(-1);
  expect(ie).toBeGreaterThan(i0);
  if (n > 1) expect(edited.indexOf('alt="第 1 轮图表 2"')).toBeGreaterThan(ie);
  // ③ 说明行带的是按字段生成的标题（含载荷列名），必须是转义后的文本
  const cap = edited.slice(edited.indexOf(NOTE), edited.indexOf("<img", edited.indexOf(NOTE)));
  expect(cap).toMatch(/&lt;|&amp;|&quot;|&#x27;/);

  // ② 关掉面板再导出：回到只有原图
  await sv.getByRole("button", { name: "字段编辑（试验）" }).first().click();
  await expect(ed).toHaveCount(0);
  const closed = await exportHtml(page);
  expect(checkSafe(closed)).toBe(n);
  expect(closed).not.toContain(NOTE);
});
