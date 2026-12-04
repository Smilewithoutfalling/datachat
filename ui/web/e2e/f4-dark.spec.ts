import { expect, type Page, test } from "@playwright/test";
import { E2E_TOKEN } from "../playwright.config";

// 深色模式（DEVLOG [259]）：系统深色时整套界面切深色，正文对比度不低于 AA。
// 项目没引 axe（许可证闸门，#150），这里自己算：可见文字元素的前景色 vs 往上第一个不透明背景，
// 普通字 ≥ 4.5、大字（≥ 24px，或 ≥ 18.66px 且加粗）≥ 3；禁用控件、图表画布（canvas）、占位符不算（WCAG 1.4.3 豁免 / 量不到）。
const auth = { Authorization: `Bearer ${E2E_TOKEN}` };
const SALES = "城市,销量,利润\n深圳,412,1.5\n上海,365,2.5\n北京,290,0.5\n广州,217,1.1\n";

async function lowContrast(page: Page) {
  await page.waitForTimeout(400);
  return page.evaluate(() => {
    const rgb = (s: string) => (s.match(/[\d.]+/g) ?? []).map(Number);
    const lum = ([r, g, b]: number[]) => {
      const f = (v: number) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
      return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
    };
    const bgOf = (el: Element | null): number[] => {
      for (; el; el = el.parentElement) {
        const c = rgb(getComputedStyle(el).backgroundColor);
        if (c.length >= 3 && (c[3] === undefined || c[3] > 0.9)) return c.slice(0, 3);
      }
      return rgb(getComputedStyle(document.documentElement).backgroundColor).slice(0, 3);
    };
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>("body *")) {
      if (["SCRIPT", "STYLE", "CANVAS", "svg", "OPTION"].includes(el.tagName)) continue;
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim());
      if (!own || !el.getClientRects().length) continue;
      if (el.closest(":disabled, [aria-disabled=true], canvas")) continue; // #224：标记浮层深色下改不透明，纳入计算
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || Number(cs.opacity) < 0.5) continue;
      const fg = rgb(cs.color);
      const [a, b] = [lum(fg), lum(bgOf(el))].sort((x, y) => y - x);
      const ratio = (a + 0.05) / (b + 0.05);
      const px = parseFloat(cs.fontSize);
      const big = px >= 24 || (px >= 18.66 && Number(cs.fontWeight) >= 700);
      if (ratio < (big ? 3 : 4.5)) out.push(`${el.tagName.toLowerCase()}.${el.className} "${el.textContent!.trim().slice(0, 16)}" ${ratio.toFixed(2)}`);
    }
    return out;
  });
}

test("系统深色：<html data-theme=dark>，首页 / 数据集 / 会话 / 设置的文字对比度都够；设置里切回浅色立即生效", async ({ page }) => {
  test.setTimeout(180_000);
  await page.emulateMedia({ colorScheme: "dark" });
  await page.addInitScript(() => localStorage.setItem("datachat.flint", "1")); // 字段编辑默认关，这里打开它看深色面板
  expect((await page.request.put("/settings", { headers: auth, data: { model: "chart-bar" } })).ok()).toBe(true);
  await page.goto(`/#token=${E2E_TOKEN}`);
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  const bg = await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  expect(bg).toBe("rgb(22, 22, 24)"); // --bg 深色值 #161618
  expect(await lowContrast(page)).toEqual([]);

  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: "dark.csv", mimeType: "text/csv", buffer: Buffer.from(SALES) }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  const dv = page.getByTestId("dataset-view");
  await dv.locator("table").waitFor();
  expect(await lowContrast(page)).toEqual([]);

  await dv.getByRole("button", { name: "新建会话" }).click();
  const sv = page.getByTestId("session-view");
  await sv.getByLabel("提问").fill("画各城市销量柱状图");
  await sv.getByRole("button", { name: "发送" }).click();
  await expect(sv.getByTestId("assistant-msg")).toHaveCount(1, { timeout: 150_000 });
  await expect(sv.locator("canvas").first()).toBeVisible();
  expect(await lowContrast(page)).toEqual([]);
  // #224：标记浮层（压在图上）与字段编辑面板也算
  await sv.getByRole("button", { name: "标记" }).first().click();
  const marks = sv.getByTestId("marks-card");
  await expect(marks).toBeVisible();
  expect(await page.evaluate(() => getComputedStyle(document.querySelector(".marks-card")!).backgroundColor)).toBe("rgb(30, 30, 32)");
  expect(await lowContrast(page)).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("dark-marks.png") });
  await marks.getByRole("button", { name: "完成" }).click();
  await expect(marks).toHaveCount(0);
  await sv.getByRole("button", { name: "字段编辑（试验）" }).first().click();
  await expect(sv.getByTestId("flint-editor")).toBeVisible();
  expect(await lowContrast(page)).toEqual([]);
  await page.screenshot({ path: test.info().outputPath("dark-flint.png") });

  await page.getByRole("button", { name: "设置" }).click();
  await page.getByTestId("settings-view").waitFor();
  // #227：设置页分成五个分区，每个分区都量一遍（关于与诊断里有日志区，等它读完）
  for (const name of ["模型连接", "请求与执行", "会话记忆", "外观", "关于与诊断"]) {
    await page.getByRole("tab", { name: new RegExp(`^${name}`) }).click();
    if (name === "关于与诊断") await expect(page.getByTestId("log-view").or(page.getByTestId("log-empty"))).toBeVisible();
    if (name === "请求与执行") await page.getByLabel("单次请求超时（秒）").fill("1");    // 字段内报错 + 保存条也要量
    expect(await lowContrast(page), name).toEqual([]);
    if (name === "请求与执行") await page.getByRole("button", { name: "放弃改动" }).click();
    await page.screenshot({ path: test.info().outputPath(`dark-settings-${name}.png`) });
  }
  await page.getByRole("tab", { name: /^外观/ }).click();
  await page.getByRole("radiogroup", { name: "界面颜色" }).getByText("浅色", { exact: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  expect(await page.evaluate(() => getComputedStyle(document.documentElement).backgroundColor)).toBe("rgb(255, 255, 255)");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light"); // 存在本机，刷新后仍是浅色
});
