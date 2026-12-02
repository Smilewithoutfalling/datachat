import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "../playwright.config";

// U7-3（#208）：全表排序 / 筛选后超过 50 行可以翻页。130 行，按「序」降序：第 1 页 130…81，第 2 页 80…31，第 3 页 30…1。
const CSV = "组,序\n" + Array.from({ length: 130 }, (_, i) => `${i % 2 ? "甲" : "乙"},${i + 1}`).join("\n") + "\n";

test("U7-3：排序后超过 50 行能翻到第 2、3 页，再筛选回到第 1 页", async ({ page }) => {
  await page.goto(`/#token=${E2E_TOKEN}`);
  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: "paging.csv", mimeType: "text/csv", buffer: Buffer.from(CSV, "utf-8") }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  const view = page.getByTestId("dataset-view");
  await expect(view.locator("tbody tr").first()).toBeVisible();
  await expect(view.getByTestId("table-pager")).toHaveCount(0);           // 没排序筛选时不翻页

  await view.getByRole("button", { name: "序 列操作" }).click();
  await page.getByRole("button", { name: "↓ 降序排序" }).click();
  const pager = view.getByTestId("table-pager");
  await expect(pager).toContainText("第 1 / 3 页");
  await expect(view.locator("tbody tr").first().locator("td").nth(2)).toHaveText("130");
  await expect(pager.getByRole("button", { name: "上一页" })).toBeDisabled();

  await pager.getByRole("button", { name: "下一页" }).click();
  await expect(pager).toContainText("第 2 / 3 页");
  await expect(view.locator("tbody tr").first().locator("td").nth(2)).toHaveText("80");
  await expect(view.locator("tbody tr").first().locator("td").first()).toHaveText("80");    // 原表行号
  await expect(view.locator(".table-foot")).toContainText("显示第 51–100 行");

  await pager.getByRole("button", { name: "下一页" }).click();
  await expect(pager).toContainText("第 3 / 3 页");
  await expect(view.locator("tbody tr")).toHaveCount(30);
  await expect(pager.getByRole("button", { name: "下一页" })).toBeDisabled();

  // 改筛选：只留「甲」（65 行）→ 回到第 1 页
  await view.getByRole("button", { name: "组 列操作" }).click();
  const menu = page.getByRole("dialog", { name: "组 列操作" });
  await menu.getByText("乙", { exact: true }).click();
  await menu.getByRole("button", { name: "应用" }).click();
  await expect(pager).toContainText("第 1 / 2 页");
  await expect(view.locator("tbody tr").first().locator("td").nth(2)).toHaveText("130");
});
