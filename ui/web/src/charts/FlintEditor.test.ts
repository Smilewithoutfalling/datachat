import { describe, expect, it } from "vitest";
import { aggregate, exportTitle } from "./FlintEditor";

const rows = [
  { 城市: "北京", 渠道: "线上", 销量: 30 },
  { 城市: "北京", 渠道: "门店", 销量: 18 },
  { 城市: "上海", 渠道: "线上", 销量: 42 },
  { 城市: "上海", 渠道: "门店", 销量: null },
];

describe("Flint 字段编辑：汇总", () => {
  it("同一 X 多行：求和 / 平均，null 不参与", () => {
    expect(aggregate(rows, "Line Chart", { x: "城市", y: "销量" }, "sum")).toEqual({
      rows: [{ 城市: "北京", 销量: 48 }, { 城市: "上海", 销量: 42 }], merged: 2 });
    expect(aggregate(rows, "Line Chart", { x: "城市", y: "销量" }, "mean").rows).toEqual([{ 城市: "北京", 销量: 24 }, { 城市: "上海", 销量: 42 }]);
  });
  it("X + 颜色唯一时不合并", () => {
    expect(aggregate(rows, "Bar Chart", { x: "城市", y: "销量", color: "渠道" }, "sum").merged).toBe(0);
  });
  it("饼图只按颜色分组；散点不汇总", () => {
    expect(aggregate(rows, "Pie Chart", { x: "城市", y: "销量", color: "渠道" }, "sum").rows).toEqual([{ 渠道: "线上", 销量: 72 }, { 渠道: "门店", 销量: 18 }]);
    expect(aggregate(rows, "Scatter Plot", { x: "城市", y: "销量" }, "sum")).toEqual({ rows, merged: 0 });
  });
  it("全是 null 的组结果为 null", () => {
    expect(aggregate([{ a: "x", v: null }], "Bar Chart", { x: "a", y: "v" }, "sum").rows).toEqual([{ a: "x", v: null }]);
  });
});

describe("Flint 字段编辑：导出标题", () => {
  it("没改字段用后端标题，改过按字段生成", () => {
    expect(exportTitle("各城市销量", false, { x: "城市", y: "销量" }, "sum", "Bar Chart")).toBe("各城市销量");
    expect(exportTitle("各城市销量", true, { x: "渠道", y: "利润", color: "城市" }, "mean", "Bar Chart")).toBe("利润（平均） · 按渠道、城市");
    expect(exportTitle(undefined, true, {}, "sum", "Bar Chart")).toBe("字段编辑图");
  });
});

describe("Flint 字段编辑：初始编码", () => {
  it("后端按渠道分系列时，颜色默认放渠道", async () => {
    const { initialEncoding, tableFromSpec } = await import("./FlintEditor");
    const spec = {
      v: 1, kind: "bar", truncated: false, x_kind: "category",
      option: { xAxis: { name: "城市", data: ["北京"] }, yAxis: { name: "销量" }, series: [{ name: "线上", type: "bar", data: [30] }, { name: "门店", type: "bar", data: [18] }] },
      table: { columns: [{ name: "城市", type: "Category" }, { name: "渠道", type: "Category" }, { name: "销量", type: "Quantity" }, { name: "利润", type: "Quantity" }],
        rows: [["北京", "线上", 30, 6.6], ["北京", "门店", 18, 5.6]], truncated: false },
    };
    const t = tableFromSpec(spec as never)!;
    expect(initialEncoding(spec as never, t)).toEqual({ chartType: "Grouped Bar Chart", enc: { x: "城市", y: "销量", color: "渠道" } });
  });
});

describe("Flint 字段编辑：注入（审查 H1）", async () => {
  const { buildOption, FLINT_TYPES } = await import("./FlintEditor");
  const inject = (await import("../generated/inject.json")).default as { payloads: Record<string, string> };
  const P = Object.values(inject.payloads);
  // 列名和类目值都放载荷：P1..P7 各当一次类目，P1 当类别列名，P2 当数值列名
  const cat = P[0], num = P[1];
  const t = {
    rows: P.flatMap((p, i) => [{ [cat]: p, 渠道: P[(i + 1) % P.length], [num]: i + 1 }, { [cat]: p, 渠道: "门店", [num]: 2 }]),
    fields: [{ name: cat, type: "Category" as const }, { name: "渠道", type: "Category" as const }, { name: num, type: "Quantity" as const }],
    source: "table" as const,
  };
  const banned = new Set(["formatter", "rich", "graphic", "renderItem", "extraCssText", "link", "sublink", "target", "dataset", "toolbox", "aria"]);
  const scan = (v: unknown, path: string, bad: string[]) => {
    if (typeof v === "function") bad.push(`${path} 是函数`);
    else if (Array.isArray(v)) v.forEach((x, i) => scan(x, `${path}.${i}`, bad));
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) {
      if (banned.has(k)) bad.push(`${path}.${k}`);
      if (k.startsWith("_")) bad.push(`${path}.${k}（内部字段）`);
      scan(x, `${path}.${k}`, bad);
    }
  };
  const { DEFAULT_STORED } = await import("./switches");
  // U7-6：标记全开（可接的开关全开 + 层 1 全填，标题也放载荷）再扫一遍
  const ALL = {
    sw: { ...DEFAULT_STORED, label: true, smooth: true, gradient: true, radius: true, marks: true, zoom: true, sort: "desc" as const, stack: true, legend: "top" as const },
    edit: { yMin: 0, yMax: 100, colors: { 0: 3, 1: 5 }, font: "l" as const, other: true, colorBy: "data" as const, title: P[2] },
  };
  const VARIANTS = [{ name: "", marks: { sw: { ...DEFAULT_STORED, label: false }, edit: {} } }, { name: " + 数值标签", marks: { sw: { ...DEFAULT_STORED, label: true }, edit: {} } },
    { name: " + 标记全开和标题", marks: ALL }];
  for (const { id } of FLINT_TYPES) for (const { name, marks } of VARIANTS) {
    it(`${id}${name}：无函数、无 formatter / rich / graphic，tooltip 是 richText`, () => {
      const { option } = buildOption(t, id, id === "Scatter Plot" ? { x: num, y: num, color: cat } : { x: cat, y: num, color: "渠道" },
        { width: 600, height: 300 }, "sum", "classic", marks);
      const bad: string[] = [];
      scan(option, "option", bad);
      expect(bad).toEqual([]);
      const tip = option.tooltip as { renderMode?: string };
      expect(tip.renderMode).toBe("richText");
      expect("color" in option).toBe(false);
      // 载荷作为数据原样在（不是被替换成别的），只是不会被当 HTML / 模板
      expect(JSON.stringify(option)).toContain(JSON.stringify(P[0]).slice(1, -1));
    });
  }
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- 断言里按路径读 option，类型无意义
type Any = any;
describe("Flint 字段编辑：标记卡（U7-6）", async () => {
  const { buildOption, EMPTY_MARKS, FLINT_FONT_KEYS } = await import("./FlintEditor");
  const { DEFAULT_STORED } = await import("./switches");
  const { THEMES } = await import("./themes");
  const t = { rows, fields: [{ name: "城市", type: "Category" as const }, { name: "渠道", type: "Category" as const }, { name: "销量", type: "Quantity" as const }], source: "table" as const };
  const size = { width: 600, height: 300 };
  const one = { x: "城市", y: "销量" }, multi = { x: "城市", y: "销量", color: "渠道" };
  const build = (type: string, enc: object, sw: object = {}, edit: object = {}) =>
    buildOption(t, type, enc, size, "sum", "classic", { sw: { ...DEFAULT_STORED, label: false, ...sw }, edit }).option as Record<string, Any>;
  const get = (o: Record<string, Any>, path: string) => path.split(".").reduce((v, k) => v?.[k], o);

  it("改标题后 title.text 是清洗后的标题，整份 option 无 formatter", () => {
    const o = build("Bar Chart", one, {}, { title: "各城市销量" });
    expect(o.title.text).toBe("各城市销量");
    expect(JSON.stringify(o)).not.toContain("formatter");
  });
  it("字号改成大：textStyle 和 Flint 写死的轴标签、轴名、图例字号都是 16", () => {
    const o = build("Bar Chart", multi, {}, { font: "l" });
    expect(o.textStyle.fontSize).toBe(16);
    for (const k of FLINT_FONT_KEYS) expect(get(o, k)).toBe(16);
    const m = build("Bar Chart", multi);
    for (const k of FLINT_FONT_KEYS) expect(get(m, k)).not.toBe(16); // 中 = 不动 Flint 的值（图例在柱图里本来没有 textStyle）
  });
  it("y 轴范围、系列色", () => {
    const o = build("Grouped Bar Chart", multi, {}, { yMin: 0, yMax: 80, colors: { 1: 4 } });
    expect([o.yAxis.min, o.yAxis.max]).toEqual([0, 80]);
    expect(o.series[1].itemStyle.color).toBe(THEMES.classic.theme.color[4]);
  });
  it("渐变、圆角、平均线和极值、缩放、平滑、排序", () => {
    const b = build("Bar Chart", one, { gradient: true, radius: true, marks: true, zoom: true, sort: "desc" });
    expect(b.series[0].itemStyle.color.type).toBe("linear");
    expect(b.series[0].itemStyle.borderRadius).toEqual([4, 4, 0, 0]);
    expect(b.series[0].markLine.data).toEqual([{ type: "average" }]);
    expect(Array.isArray(b.dataZoom)).toBe(true);
    expect(b.series[0].data).toEqual([...b.series[0].data].sort((x: number, y: number) => y - x));
    expect(build("Line Chart", one, { smooth: true }).series[0].smooth).toBe(true);
  });
  it("堆叠和图例位置不生效（置灰）", () => {
    const base = build("Grouped Bar Chart", multi);
    expect(build("Grouped Bar Chart", multi, { stack: true, legend: "top" })).toEqual(base);
  });
  it("堆叠时圆角只画最上一段", () => {
    const o = build("Stacked Bar Chart", multi, { radius: true });
    expect(o.series[0].itemStyle?.borderRadius).toBeUndefined();
    expect(o.series[1].itemStyle.borderRadius).toEqual([4, 4, 0, 0]);
  });
  it("柱状图 + 颜色字段（Flint 自带堆叠）开数值标签：标签在柱内", () => {
    const o = build("Bar Chart", multi, { label: true });
    expect(o.series[0].stack).toBe("total");
    expect(o.series.map((s: Any) => s.label.position)).toEqual(["inside", "inside"]);
    expect(build("Grouped Bar Chart", multi, { label: true }).series[0].label.position).toBe("top");
  });
  it("数值标签按图型的设计默认：柱图默认开，饼图默认关", () => {
    const bar = buildOption(t, "Bar Chart", one, size, "sum", "classic", EMPTY_MARKS);
    expect(bar.sw.label).toBe(true);
    expect(buildOption(t, "Pie Chart", { color: "城市", y: "销量" }, size, "sum", "classic", EMPTY_MARKS).sw.label).toBe(false);
  });
});
