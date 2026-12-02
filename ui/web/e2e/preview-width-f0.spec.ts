import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "../playwright.config";

// U7-1（#206）：表头的「列操作」按钮不占列宽。9 列短值的表在 1024 视口不出横向滚动，1280（右侧有面板，卡片窄）
// 时总宽从 1183 降到 ≤ 860；按钮悬停 / 键盘聚焦时出现，仍能打开列菜单。
const cols = ["城市", "年份", "季度", "销量", "单价", "金额", "渠道", "等级", "库存"];
const CSV = cols.join(",") + "\n"
  + Array.from({ length: 6 }, (_, i) => `北京,2024,Q${(i % 4) + 1},${120 + i},9.5,${1140 + i},线上,A,${30 + i}`).join("\n") + "\n";

async function open(page: import("@playwright/test").Page, w: number) {
  await page.setViewportSize({ width: w, height: 800 });
  await page.goto(`/#token=${E2E_TOKEN}`);
  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: `w${w}.csv`, mimeType: "text/csv", buffer: Buffer.from(CSV, "utf-8") }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  const sc = page.getByTestId("dataset-view").locator(".table-scroll");
  await expect(sc.locator("tbody tr")).toHaveCount(6);
  return sc;
}

const widths = (sc: import("@playwright/test").Locator) =>
  sc.evaluate((e) => ({ sw: e.scrollWidth, cw: e.clientWidth }));

test("U7-1：1024 视口 9 列不出横向滚动", async ({ page }) => {
  const sc = await open(page, 1024);
  const { sw, cw } = await widths(sc);
  expect(sw).toBeLessThanOrEqual(cw);
});

test("U7-1：1280 视口表头不再被按钮撑宽；悬停、聚焦时按钮出现并能打开菜单", async ({ page }) => {
  const sc = await open(page, 1280);
  expect((await widths(sc)).sw).toBeLessThanOrEqual(860);
  const btn = page.getByRole("button", { name: "销量 列操作" });
  await expect(btn).toHaveCSS("opacity", "0");
  await page.locator("thead th", { hasText: "销量" }).hover();
  await expect(btn).toHaveCSS("opacity", "1");
  await page.mouse.move(0, 0);
  await btn.focus();
  await expect(btn).toHaveCSS("opacity", "1");
  await btn.press("Enter");
  await expect(page.getByText(/6 行 · \d+ 个不同值/)).toBeVisible();
  await expect(btn).toHaveAttribute("aria-expanded", "true");
});
