import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "../playwright.config";
import inject from "../src/generated/inject.json" with { type: "json" };

// 字段编辑（Flint，试验开关）注入实测：审查 H1 的浏览器回归（THREAT_MODEL §2.3a）。
// Flint 原生的 tooltip / 轴标签 formatter 会把列名、类目值拼成 HTML；buildOption 先 JSON 往返去函数，再走 prepare 的 cleanup。
// 这里走真实产品路径：上传 inject.csv（列名和类目值都是 P1–P7），fake 后端 inject-bar / inject-pie 出图（带 table），
// 打开每张图的字段编辑（反向对照：把 buildOption 改回直接用 Flint 原始 option，本用例实测抓到 962 条 img@onerror / svg@onload，2026-11-30）
// 打开每张图的字段编辑，7 种图型 × 两轮（重置后的默认 / 标记全开 + 载荷标题，U7-6）逐个悬停，断言：不执行、不新增危险元素或属性、
// 无弹窗、无 CSP 违规。数值标签从 U7-6 起在字段编辑图的标记卡里（Flint 面板原来的复选框已删）。
const auth = { Authorization: `Bearer ${E2E_TOKEN}` };
const TYPES = ["Bar Chart", "Grouped Bar Chart", "Stacked Bar Chart", "Line Chart", "Area Chart", "Pie Chart", "Scatter Plot"];
type Win = { __pwned?: unknown; __bad: string[]; __csp: string[]; __armed: boolean };

const SWITCHES_ON = ["数值标签", "平滑", "渐变", "圆角", "平均线和极值", "缩放"];

test("字段编辑注入：7 种图型 × 标记默认 / 全开，悬停 tooltip，不执行、不成元素", async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1600, height: 1000 });
  const dialogs: string[] = [];
  page.on("dialog", (d) => (dialogs.push(d.message()), void d.dismiss()));
  await page.addInitScript(() => {
    localStorage.setItem("datachat.flint", "1");
    const w = window as unknown as Win;
    w.__bad = [];
    w.__csp = [];
    w.__armed = false;
    document.addEventListener("securitypolicyviolation", (e) => w.__csp.push(`${e.violatedDirective} ${e.blockedURI}`));
    const attrBad = (el: Element) => {
      for (const a of [...el.attributes])
        if (/^on/i.test(a.name) || (/^(href|src|xlink:href|action|formaction)$/i.test(a.name) && /^\s*javascript:/i.test(a.value)))
          w.__bad.push(`${el.tagName}@${a.name}`);
    };
    new MutationObserver((recs) => {
      for (const r of recs) {
        if (r.type === "attributes" && r.target instanceof Element) attrBad(r.target);
        r.addedNodes.forEach((n) => {
          if (!(n instanceof Element)) return;
          for (const el of [n, ...n.querySelectorAll("*")]) {
            attrBad(el);
            const tag = el.tagName.toLowerCase();
            // 产品自己的内联图标是带 data-icon 的静态 SVG；其余 img / svg / script / iframe / object 一律记
            if (w.__armed && ["img", "script", "iframe", "object", "embed"].includes(tag)) w.__bad.push(tag);
            if (w.__armed && tag === "svg" && !el.closest("svg[data-icon]") && !el.hasAttribute("data-icon")) w.__bad.push(tag);
          }
        });
      }
    }).observe(document, { childList: true, subtree: true, attributes: true });
  });

  await page.goto(`/#token=${E2E_TOKEN}`);
  await page.getByTestId("ready").waitFor();
  await page.evaluate(() => ((window as unknown as Win).__armed = true));
  await page.getByLabel("选择 CSV 文件").setInputFiles([{ name: "inject.csv", mimeType: "text/csv", buffer: Buffer.from(inject.csv) }]);
  await page.getByRole("button", { name: "上传", exact: true }).click();
  await page.getByTestId("dataset-view").getByRole("button", { name: "新建会话" }).click();
  const sv = page.getByTestId("session-view");
  for (const [i, model] of ["inject-bar", "inject-pie"].entries()) {
    const r = await page.request.put("/settings", { headers: auth, data: { model } });
    expect((await r.json()).model).toBe(model);
    await sv.getByLabel("提问").fill(`注入 ${model}`);
    await sv.getByRole("button", { name: "发送" }).click();
    await expect(sv.getByTestId("assistant-msg").nth(i)).toContainText("（fake）结论", { timeout: 60_000 });
  }
  const charts = sv.getByTestId("echart");
  await expect(charts).toHaveCount(3);
  const buttons = sv.getByRole("button", { name: "字段编辑（试验）" });
  await expect(buttons).toHaveCount(3);

  let hovered = 0;
  for (let c = 0; c < 3; c++) {
    await buttons.nth(c).click();
    const ed = sv.getByTestId("flint-editor");
    await expect(ed).toHaveCount(1);
    // 字段区按文本显示载荷列名（React 文本节点，不解析）：至少要看到一个 HTML 载荷，证明这一轮真的把载荷喂进了 Flint
    await expect(ed).toContainText(/onerror=|onload=|javascript:/);
    const canvas = ed.getByTestId("flint-canvas");
    for (const t of TYPES) {
      await ed.getByLabel("Flint 图型").selectOption(t);
      for (const on of [false, true]) {
        await ed.getByTestId("flint-marks-toggle").click();
        const card = ed.getByTestId("marks-card");
        await expect(card).toHaveCount(1);
        if (!on) {
          const reset = card.getByRole("button", { name: "重置" });
          if (await reset.isEnabled()) await reset.click();
        } else {
          for (const g of ["标签", "形状", "轴", "文字"]) {
            const head = card.locator(".marks-ghead").filter({ hasText: g });
            if ((await head.getAttribute("aria-disabled")) !== "true" && (await head.getAttribute("aria-pressed")) !== "true") await head.click();
          }
          for (const name of SWITCHES_ON) {
            const sw = card.getByRole("switch", { name, exact: true });
            if (await sw.count()) await sw.setChecked(true);
          }
          await card.getByRole("textbox", { name: "标题", exact: true }).fill(Object.values(inject.payloads)[2]);
        }
        await card.getByRole("button", { name: "完成" }).click();
        await expect(card).toHaveCount(0);
        await page.waitForTimeout(250);
        await canvas.scrollIntoViewIfNeeded();
        const b = (await canvas.boundingBox())!;
        for (const fx of [0.2, 0.35, 0.5, 0.65, 0.8])
          for (const fy of [0.45, 0.7]) {
            await page.mouse.move(b.x + b.width * fx, b.y + b.height * fy);
            await page.waitForTimeout(60);
            hovered++;
          }
      }
    }
    await buttons.nth(c).click(); // 收起
    await expect(sv.getByTestId("flint-editor")).toHaveCount(0);
  }
  expect(hovered).toBe(3 * TYPES.length * 2 * 10);

  const w = await page.evaluate(() => {
    const x = window as unknown as Win;
    return { pwned: x.__pwned ?? null, bad: x.__bad, csp: x.__csp };
  });
  expect(w.pwned).toBeNull();
  expect(w.bad).toEqual([]);
  expect(w.csp).toEqual([]);
  expect(dialogs).toEqual([]);
});
