// 原型（proto/flint-edit）：用 Microsoft Flint（flint-chart，MIT）做「拖字段改图」。
// 后端只给聚合后的 ECharts option，没有结果表，所以这里先把 option 还原成一张长表（类目 × 系列 × 数值），
// 再让用户把字段拖到 X / Y / 颜色，交给 Flint 的 assembleECharts 编译成 ECharts option。
// 这个组件只在点开「字段编辑」时按需加载（React.lazy），不进首屏包。
import { assembleECharts } from "flint-chart/echarts";
import { BarChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GridComponent, LegendComponent, TitleComponent, TooltipComponent } from "echarts/components";
import { init, use as installEcharts } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChartSpec } from "./EChart";
import { download } from "./exportPng";
import { safeFilename } from "./filename";
import { getPngSaver } from "./pngSaver";
import "./flint.css";
import { THEMES } from "./themes";
import { cleanup, type Option } from "./prepare";

installEcharts([BarChart, LineChart, PieChart, ScatterChart, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer]);

type Row = Record<string, string | number | null>;
type Field = { name: string; type: "Category" | "Quantity" | "DateTime" };
export type Table = { rows: Row[]; fields: Field[]; truncated?: boolean; source: "table" | "option" };
type Shelf = "x" | "y" | "color";

export const FLINT_TYPES: { id: string; label: string }[] = [
  { id: "Bar Chart", label: "柱状图" },
  { id: "Grouped Bar Chart", label: "分组柱状图" },
  { id: "Stacked Bar Chart", label: "堆叠柱状图" },
  { id: "Line Chart", label: "折线图" },
  { id: "Area Chart", label: "面积图" },
  { id: "Pie Chart", label: "饼图" },
  { id: "Scatter Plot", label: "散点图" },
];
const SHELF_LABEL: Record<Shelf, string> = { x: "X 轴", y: "Y 轴", color: "颜色" };

const num = (v: unknown): number | null => {
  const x = Array.isArray(v) ? v[v.length - 1] : v && typeof v === "object" && "value" in v ? (v as { value: unknown }).value : v;
  return typeof x === "number" && Number.isFinite(x) ? x : null;
};
const nameOf = (a: unknown, fallback: string) => {
  const ax = (Array.isArray(a) ? a[0] : a) as { name?: unknown } | undefined;
  return typeof ax?.name === "string" && ax.name.trim() ? ax.name.trim() : fallback;
};

/** 优先用后端随图带的 table（出图用的那张 df）；老消息没有 table 时才从 option 还原。 */
export function tableFromSpec(spec: ChartSpec): Table | null {
  const t = spec.table;
  if (t && Array.isArray(t.columns) && t.columns.length && Array.isArray(t.rows)) {
    const rows = t.rows.map((r) => Object.fromEntries(t.columns.map((c, i) => [c.name, r[i] ?? null])));
    return { rows, fields: t.columns.map((c) => ({ name: c.name, type: c.type })), truncated: t.truncated, source: "table" };
  }
  return tableFromOption(spec);
}

/** 把后端的 ECharts option 还原成长表。只认现有四种结构：类目轴 + 若干系列、饼图、散点。 */
export function tableFromOption(spec: ChartSpec): Table | null {
  const o = spec.option as Record<string, unknown>;
  const series = (Array.isArray(o.series) ? o.series : []) as { name?: string; type?: string; data?: unknown[] }[];
  if (!series.length) return null;
  const SERIES = "系列";
  if (series[0].type === "pie") {
    const s = series[0];
    const v = s.name || "数值";
    const rows = (s.data ?? []).map((d) => ({ 类别: String((d as { name?: unknown })?.name ?? ""), [v]: num(d) ?? 0 }));
    return { rows, fields: [{ name: "类别", type: "Category" }, { name: v, type: "Quantity" }], source: "option" };
  }
  if (series[0].type === "scatter") {
    const xn = nameOf(o.xAxis, "X"), yn = nameOf(o.yAxis, "Y");
    const multi = series.length > 1;
    const rows: Row[] = [];
    series.forEach((s, i) => (s.data ?? []).forEach((d) => {
      const p = (Array.isArray(d) ? d : (d as { value?: unknown })?.value) as unknown[];
      if (!Array.isArray(p) || typeof p[0] !== "number" || typeof p[1] !== "number") return;
      rows.push({ [xn]: p[0], [yn]: p[1], ...(multi ? { [SERIES]: s.name || `系列 ${i + 1}` } : {}) });
    }));
    const fields: Field[] = [{ name: xn, type: "Quantity" }, { name: yn, type: "Quantity" }];
    if (multi) fields.push({ name: SERIES, type: "Category" });
    return { rows, fields, source: "option" };
  }
  const cats = ((Array.isArray(o.xAxis) ? o.xAxis[0] : o.xAxis) as { data?: unknown[] } | undefined)?.data;
  if (!Array.isArray(cats)) return null;
  const xn = nameOf(o.xAxis, "类目");
  const multi = series.length > 1;
  const yn = multi ? nameOf(o.yAxis, "数值") : series[0].name || nameOf(o.yAxis, "数值");
  const rows: Row[] = [];
  series.forEach((s, i) => (s.data ?? []).forEach((d, j) => {
    const v = num(d);
    if (v === null || j >= cats.length) return;
    rows.push({ [xn]: String(cats[j]), [yn]: v, ...(multi ? { [SERIES]: s.name || `系列 ${i + 1}` } : {}) });
  }));
  const fields: Field[] = [{ name: xn, type: "Category" }, { name: yn, type: "Quantity" }];
  if (multi) fields.push({ name: SERIES, type: "Category" });
  return { rows, fields, source: "option" };
}

/** 初始编码：按后端图型猜。 */
export function initialEncoding(spec: ChartSpec, t: Table): { chartType: string; enc: Partial<Record<Shelf, string>> } {
  const cat = t.fields.filter((f) => f.type !== "Quantity").map((f) => f.name);
  const q = t.fields.filter((f) => f.type === "Quantity").map((f) => f.name);
  if (spec.kind === "pie") return { chartType: "Pie Chart", enc: { color: cat[0], y: q[0] } };
  if (spec.kind === "scatter") return { chartType: "Scatter Plot", enc: { x: q[0], y: q[1], color: cat[0] } };
  const o = spec.option as { xAxis?: { name?: string }; series?: { name?: string }[] };
  const xName = t.fields.find((f) => f.name === o.xAxis?.name)?.name ?? cat[0];
  const yAxisName = (o as { yAxis?: { name?: string } }).yAxis?.name;
  const yName = t.fields.find((f) => f.type === "Quantity" && (f.name === o.series?.[0]?.name || f.name === yAxisName))?.name ?? q[0];
  // 后端图有多个系列时，颜色取「值集合包含全部系列名」的那一列（table 来源）；option 还原时就是「系列」列。
  const names = (o.series ?? []).map((x) => x.name).filter((n): n is string => typeof n === "string");
  const color = t.source === "option" ? cat.find((c) => c !== xName)
    : names.length > 1 ? cat.find((c) => c !== xName && names.every((n) => t.rows.some((r) => r[c] === n))) : undefined;
  const chartType = spec.kind === "line" ? "Line Chart" : spec.kind === "area" ? "Area Chart" : color ? "Grouped Bar Chart" : "Bar Chart";
  return { chartType, enc: { x: xName, y: yName, color } };
}

/** Flint 的 ECharts 输出不走主题（README：主题只作用于 Vega-Lite / Plotly），系列颜色按它自己的默认色板写死。
 *  这里把它色板里的第 i 个颜色换成我们主题色板的第 i 个。只换键名为 color 的值（审查 L：原来按值全树替换，
 *  会改到恰好等于色值的数据）。顶层 color 由 cleanup 删掉，配色归主题。 */
export function recolor(o: unknown, flintPalette: readonly unknown[], palette: readonly string[]): unknown {
  if (!palette.length) return o;
  const map = new Map(flintPalette.map((c, i) => [String(c).toLowerCase(), palette[i % palette.length]]));
  const walk = (v: unknown, key: string): unknown => {
    if (typeof v === "string") return key === "color" ? map.get(v.toLowerCase()) ?? v : v;
    if (Array.isArray(v)) return v.map((x) => walk(x, key));
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return walk(o, "");
}

/** 去掉 Flint 的内部字段（_width、_pivot 等）和所有函数值（tooltip / 轴标签的 formatter 函数会把列名、类目值拼成 HTML，
 *  审查 H1）。走 JSON 往返：函数和 undefined 直接丢掉，剩下的是纯数据。 */
export function toPlainJson(o: Record<string, unknown>): Option {
  const out = JSON.parse(JSON.stringify(o)) as Option;
  for (const k of Object.keys(out)) if (k.startsWith("_")) delete out[k];
  return out;
}

/** 数值标签：柱 / 线 / 面积 / 散点放在顶部，饼图放在外侧，堆叠柱放在柱内。
 *  这里不加 formatter；Flint 自己给饼图写的 `{b}: {d}%` 模板由 cleanup 和其他 formatter 一起删掉（审查 L1）。 */
export function withLabels(o: Option, on: boolean, chartType: string): Option {
  if (!on || !Array.isArray(o.series)) return o;
  const inside = chartType === "Stacked Bar Chart";
  return {
    ...o,
    series: (o.series as Option[]).map((s) => ({
      ...s,
      label: { ...(s.label as Option), show: true, position: s.type === "pie" ? "outside" : inside ? "inside" : "top" },
      // 折线 / 面积不画数据点时 ECharts 不画标签（Flint 默认 showSymbol: false、symbol: "none"），开标签时把点打开
      ...(s.type === "line" ? { showSymbol: true, symbol: "circle", symbolSize: 5 } : {}),
    })),
  };
}

export type Agg = "sum" | "mean";
export const AGG_LABEL: Record<Agg, string> = { sum: "求和", mean: "平均" };

/** 先按「X + 颜色」（饼图只按颜色）分组汇总 Y，再交给 Flint。
 *  原因：表里同一个 X 有多行时，Flint 的柱 / 饼会求和，折线 / 面积却只取第一行（实测北京 30+18 画成 30），
 *  所以汇总由我们做，方式可选。散点不汇总（每行就是一个点）。null 不参与；全是 null 的组结果为 null。 */
export function aggregate(rows: Row[], chartType: string, enc: Partial<Record<Shelf, string>>, how: Agg): { rows: Row[]; merged: number } {
  const y = enc.y;
  if (chartType === "Scatter Plot" || !y) return { rows, merged: 0 };
  const keys = (chartType === "Pie Chart" ? [enc.color] : [enc.x, enc.color]).filter((k): k is string => !!k && k !== y);
  const groups = new Map<string, { row: Row; sum: number; n: number }>();
  for (const r of rows) {
    const id = JSON.stringify(keys.map((k) => r[k] ?? null));
    let g = groups.get(id);
    if (!g) groups.set(id, (g = { row: Object.fromEntries(keys.map((k) => [k, r[k] ?? null])), sum: 0, n: 0 }));
    const v = r[y];
    if (typeof v === "number" && Number.isFinite(v)) {
      g.sum += v;
      g.n += 1;
    }
  }
  const out = [...groups.values()].map((g) => ({ ...g.row, [y]: g.n ? (how === "sum" ? g.sum : g.sum / g.n) : null }));
  return { rows: out, merged: rows.length - out.length };
}

/** 导出图的标题：字段没改过就用后端标题；改过就按字段生成，避免标题和图对不上。 */
export function exportTitle(backend: unknown, changed: boolean, enc: Partial<Record<Shelf, string>>, how: Agg, chartType: string): string {
  if (!changed && typeof backend === "string" && backend.trim()) return backend.trim();
  const y = enc.y ? (chartType === "Scatter Plot" ? enc.y : `${enc.y}（${AGG_LABEL[how]}）`) : "";
  const by = [chartType === "Pie Chart" ? undefined : enc.x, enc.color].filter(Boolean).join("、");
  return [y, by && `按${by}`].filter(Boolean).join(" · ") || "字段编辑图";
}

/** 交给 Flint 编译。饼图在 Flint 里用 color（类别）+ size/theta（数值）——这里统一映射成它的通道名。 */
export function compile(t: Table, chartType: string, enc: Partial<Record<Shelf, string>>, size: { width: number; height: number }, how: Agg = "sum") {
  const agg = aggregate(t.rows, chartType, enc, how);
  const encodings: Record<string, { field: string }> = {};
  if (chartType === "Pie Chart") {
    if (enc.color) encodings.color = { field: enc.color };
    if (enc.y) encodings.size = { field: enc.y };
  } else {
    (["x", "y", "color"] as Shelf[]).forEach((k) => enc[k] && (encodings[k] = { field: enc[k]! }));
  }
  if (chartType === "Grouped Bar Chart" && enc.color) encodings.group = { field: enc.color };
  const sem: Record<string, string> = Object.fromEntries(t.fields.map((f) => [f.name, f.type]));
  const option = assembleECharts({
    data: { values: agg.rows },
    semantic_types: sem,
    chart_spec: { chartType, encodings, canvasSize: size },
  } as Parameters<typeof assembleECharts>[0]) as Record<string, unknown>;
  return { option, merged: agg.merged };
}

/** Flint 编译 → 去函数和内部字段 → 换主题色 → 数值标签 → cleanup（和 prepare 同一个收尾：删 BANNED_KEYS 里的
 *  formatter / rich / graphic 等、删顶层 color、tooltip 强制 richText）。屏幕和导出都只用这个结果。 */
export function buildOption(t: Table, chartType: string, enc: Partial<Record<Shelf, string>>, size: { width: number; height: number },
  how: Agg, theme: string, labels: boolean): { option: Option; merged: number } {
  const { option, merged } = compile(t, chartType, enc, size, how);
  const plain = toPlainJson(option);
  const flintPalette = Array.isArray(plain.color) ? plain.color : [];
  const th = THEMES[theme as keyof typeof THEMES]?.theme;
  const themed = recolor(plain, flintPalette, th?.color ?? []) as Option;
  return { option: cleanup(withLabels(themed, labels, chartType)), merged };
}

/** 在图上方补一行标题（画布图像不含标题：Flint 的 ECharts 输出没有 title）。2 倍像素。标题文字用 fillText 画，不走富文本。 */
async function withTitle(src: string, title: string, bg: string, color: string): Promise<string> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const band = 64;
  const c = document.createElement("canvas");
  c.width = img.width;
  c.height = img.height + band;
  const g = c.getContext("2d")!;
  g.fillStyle = bg;
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = color;
  g.font = '600 30px -apple-system, "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
  g.textAlign = "center";
  g.textBaseline = "middle";
  g.fillText(title, c.width / 2, band / 2 + 8, c.width - 48);
  g.drawImage(img, 0, band);
  return c.toDataURL("image/png");
}

export default function FlintEditor({ spec, theme }: { spec: ChartSpec; theme: string }) {
  const table = useMemo(() => tableFromSpec(spec), [spec]);
  const init0 = useMemo(() => (table ? initialEncoding(spec, table) : null), [spec, table]);
  const [chartType, setChartType] = useState(init0?.chartType ?? "Bar Chart");
  const [enc, setEnc] = useState<Partial<Record<Shelf, string>>>(init0?.enc ?? {});
  const [labels, setLabels] = useState(false);
  const [how, setHow] = useState<Agg>("sum");
  const [saved, setSaved] = useState("");
  const [failed, setFailed] = useState(false);
  const status = useRef<HTMLDivElement>(null); // 编译耗时 / 失败原因直接写进 DOM，不进 state（避免 effect 里 setState）
  const el = useRef<HTMLDivElement>(null);
  const chart = useRef<ReturnType<typeof init> | null>(null);

  useEffect(() => {
    if (!el.current) return;
    chart.current = init(el.current, theme, { renderer: "canvas" });
    return () => chart.current?.dispose();
  }, [theme]);

  useEffect(() => {
    if (!table || !chart.current || !el.current) return;
    const t0 = performance.now();
    let err = "";
    let note = "";
    try {
      const { option: opt, merged } = buildOption(table, chartType, enc, { width: el.current.clientWidth || 640, height: 300 }, how, theme, labels);
      note = merged > 0 ? ` · 同一分组有多行，已${AGG_LABEL[how]}合并 ${merged} 行` : "";
      chart.current.setOption(opt, { notMerge: true });
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    if (status.current) status.current.textContent =
      `由 Flint 编译 · ${table.rows.length} 行 · 编译加渲染 ${Math.round(performance.now() - t0)} ms${note}${err ? ` · 失败：${err}` : ""}`;
  }, [table, chartType, enc, theme, labels, how]);

  // 导出 PNG：屏幕上就是 Flint 编出来的那张，直接取画布（2 倍像素，背景用主题底色），文件名同主图规则。
  const onExport = async () => {
    setSaved("");
    setFailed(false);
    try {
      const th = THEMES[theme as keyof typeof THEMES]?.theme;
      const backendTitle = (spec.option as { title?: { text?: unknown } }).title?.text;
      const changed = chartType !== init0?.chartType || JSON.stringify(enc) !== JSON.stringify(init0?.enc) || how !== "sum";
      const title = exportTitle(backendTitle, changed, enc, how, chartType);
      const url = await withTitle(chart.current!.getDataURL({ type: "png", pixelRatio: 2, backgroundColor: th?.backgroundColor }),
        title, th?.backgroundColor ?? "#fff", th?.title.textStyle.color ?? "#1d1d1f");
      const name = safeFilename(title, "字段编辑图");
      const saver = getPngSaver();
      if (saver) saver(url, name).then(setSaved, () => setFailed(true));
      else download(url, name);
    } catch {
      setFailed(true);
    }
  };

  if (!table) return <div className="flint-ed hint small">这张图的结构还原不出字段，暂不支持字段编辑。</div>;

  const drop = (shelf: Shelf) => (e: React.DragEvent) => {
    e.preventDefault();
    const f = e.dataTransfer.getData("text/x-field");
    if (f) setEnc((p) => ({ ...p, [shelf]: f }));
  };
  return (
    <div className="flint-ed" data-testid="flint-editor">
      <div className="flint-row">
        <span className="flint-k">字段</span>
        {table.fields.map((f) => (
          <span key={f.name} className={`flint-chip ${f.type === "Quantity" ? "q" : "c"}`} draggable
            onDragStart={(e) => e.dataTransfer.setData("text/x-field", f.name)} title={f.type === "Quantity" ? "数值" : "类别"}>
            {f.type === "Quantity" ? "#" : "Aa"} {f.name}
          </span>
        ))}
        <label className="flint-opt">
          <input type="checkbox" checked={labels} onChange={(e) => setLabels(e.target.checked)} />数值标签
        </label>
        <button type="button" className="flint-export" onClick={onExport}>导出 PNG</button>
        {failed && <span className="warn small" role="alert">导出失败</span>}
        {saved && <span className="hint small" role="status" title={saved}>已保存到 {saved}</span>}
        {chartType !== "Scatter Plot" && (
          <label className="flint-type">
            汇总
            <select aria-label="汇总方式" value={how} onChange={(e) => setHow(e.target.value as Agg)}>
              {(Object.keys(AGG_LABEL) as Agg[]).map((a) => <option key={a} value={a}>{AGG_LABEL[a]}</option>)}
            </select>
          </label>
        )}
        <label className="flint-type">
          图型
          <select aria-label="Flint 图型" value={chartType} onChange={(e) => setChartType(e.target.value)}>
            {FLINT_TYPES.map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
        </label>
      </div>
      <div className="flint-row">
        {(["x", "y", "color"] as Shelf[]).map((s) => (
          <label key={s} className={`flint-shelf${enc[s] ? " on" : ""}`} onDragOver={(e) => e.preventDefault()} onDrop={drop(s)}>
            <span className="flint-k">{SHELF_LABEL[s]}</span>
            <select aria-label={`${SHELF_LABEL[s]}字段`} value={enc[s] ?? ""}
              onChange={(e) => setEnc((p) => ({ ...p, [s]: e.target.value || undefined }))}>
              <option value="">拖字段到这里</option>
              {table.fields.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
            </select>
          </label>
        ))}
      </div>
      <div ref={el} className="flint-canvas" data-testid="flint-canvas" />
      <div className="hint small" ref={status} data-testid="flint-status" />
      {table.source === "option" && <div className="hint small">这条是旧消息，只能从图上还原出类目、系列和数值三列；新出的图带完整的表。</div>}
      {table.truncated && <div className="hint small">表太大，只带了前 {table.rows.length} 行、最多 20 列。</div>}
    </div>
  );
}
