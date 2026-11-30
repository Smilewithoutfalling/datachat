// 原型（proto/flint-edit）：用 Microsoft Flint（flint-chart，MIT）做「拖字段改图」。
// 后端只给聚合后的 ECharts option，没有结果表，所以这里先把 option 还原成一张长表（类目 × 系列 × 数值），
// 再让用户把字段拖到 X / Y / 颜色，交给 Flint 的 assembleECharts 编译成 ECharts option。
// 这个组件只在点开「字段编辑」时按需加载（React.lazy），不进首屏包。
import { assembleECharts } from "flint-chart/echarts";
import { BarChart, LineChart, PieChart, ScatterChart } from "echarts/charts";
import { GraphicComponent, GridComponent, LegendComponent, TitleComponent, TooltipComponent } from "echarts/components";
import { init, use as installEcharts } from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ChartSpec } from "./EChart";
import "./flint.css";
import { THEMES } from "./themes";

installEcharts([BarChart, LineChart, PieChart, ScatterChart, GraphicComponent, GridComponent, LegendComponent, TitleComponent, TooltipComponent, CanvasRenderer]);

type Row = Record<string, string | number>;
type Field = { name: string; type: "Category" | "Quantity" };
export type Table = { rows: Row[]; fields: Field[] };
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

/** 把后端的 ECharts option 还原成长表。只认现有四种结构：类目轴 + 若干系列、饼图、散点。 */
export function tableFromSpec(spec: ChartSpec): Table | null {
  const o = spec.option as Record<string, unknown>;
  const series = (Array.isArray(o.series) ? o.series : []) as { name?: string; type?: string; data?: unknown[] }[];
  if (!series.length) return null;
  const SERIES = "系列";
  if (series[0].type === "pie") {
    const s = series[0];
    const v = s.name || "数值";
    const rows = (s.data ?? []).map((d) => ({ 类别: String((d as { name?: unknown })?.name ?? ""), [v]: num(d) ?? 0 }));
    return { rows, fields: [{ name: "类别", type: "Category" }, { name: v, type: "Quantity" }] };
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
    return { rows, fields };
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
  return { rows, fields };
}

/** 初始编码：按后端图型猜。 */
export function initialEncoding(spec: ChartSpec, t: Table): { chartType: string; enc: Partial<Record<Shelf, string>> } {
  const cat = t.fields.filter((f) => f.type === "Category").map((f) => f.name);
  const q = t.fields.filter((f) => f.type === "Quantity").map((f) => f.name);
  if (spec.kind === "pie") return { chartType: "Pie Chart", enc: { color: cat[0], y: q[0] } };
  if (spec.kind === "scatter") return { chartType: "Scatter Plot", enc: { x: q[0], y: q[1], color: cat[0] } };
  const chartType = spec.kind === "line" ? "Line Chart" : spec.kind === "area" ? "Area Chart" : cat.length > 1 ? "Grouped Bar Chart" : "Bar Chart";
  return { chartType, enc: { x: cat[0], y: q[0], color: cat[1] } };
}

/** Flint 的 ECharts 输出不走主题（README：主题只作用于 Vega-Lite / Plotly），系列颜色按它自己的默认色板写死。
 *  这里把它色板里的第 i 个颜色换成我们主题色板的第 i 个（顶层 color 也换），轴、网格等灰色不动。 */
export function recolor(o: unknown, palette: readonly string[], text?: string): unknown {
  const flint = (o as { color?: unknown }).color;
  if (!Array.isArray(flint) || !palette.length) return o;
  const map = new Map(flint.map((c, i) => [String(c).toLowerCase(), palette[i % palette.length]]));
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return map.get(v.toLowerCase()) ?? v;
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out: Record<string, unknown> = { ...(walk(o) as Record<string, unknown>), color: [...palette] };
  // 图例标题是 Flint 用 graphic 画的文字，颜色写死成深灰；暗色主题下看不见，改成主题的图例文字色。
  if (text && Array.isArray(out.graphic)) {
    out.graphic = out.graphic.map((g: { type?: string; style?: Record<string, unknown> }) =>
      g?.type === "text" ? { ...g, style: { ...g.style, fill: text } } : g);
  }
  return out;
}

/** 交给 Flint 编译。饼图在 Flint 里用 color（类别）+ size/theta（数值）——这里统一映射成它的通道名。 */
export function compile(t: Table, chartType: string, enc: Partial<Record<Shelf, string>>, size: { width: number; height: number }) {
  const encodings: Record<string, { field: string }> = {};
  if (chartType === "Pie Chart") {
    if (enc.color) encodings.color = { field: enc.color };
    if (enc.y) encodings.size = { field: enc.y };
  } else {
    (["x", "y", "color"] as Shelf[]).forEach((k) => enc[k] && (encodings[k] = { field: enc[k]! }));
  }
  if (chartType === "Grouped Bar Chart" && enc.color) encodings.group = { field: enc.color };
  return assembleECharts({
    data: { values: t.rows },
    semantic_types: Object.fromEntries(t.fields.map((f) => [f.name, f.type])),
    chart_spec: { chartType, encodings, canvasSize: size },
  } as Parameters<typeof assembleECharts>[0]) as Record<string, unknown>;
}

export default function FlintEditor({ spec, theme }: { spec: ChartSpec; theme: string }) {
  const table = useMemo(() => tableFromSpec(spec), [spec]);
  const init0 = useMemo(() => (table ? initialEncoding(spec, table) : null), [spec, table]);
  const [chartType, setChartType] = useState(init0?.chartType ?? "Bar Chart");
  const [enc, setEnc] = useState<Partial<Record<Shelf, string>>>(init0?.enc ?? {});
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
    try {
      const opt = compile(table, chartType, enc, { width: el.current.clientWidth || 640, height: 300 });
      const th = THEMES[theme as keyof typeof THEMES]?.theme;
      chart.current.setOption(recolor(opt, th?.color ?? [], th?.legend.textStyle.color) as Record<string, unknown>, { notMerge: true });
    } catch (e) {
      err = e instanceof Error ? e.message : String(e);
    }
    if (status.current) status.current.textContent =
      `由 Flint 编译 · ${table.rows.length} 行 · 编译加渲染 ${Math.round(performance.now() - t0)} ms${err ? ` · 失败：${err}` : ""}`;
  }, [table, chartType, enc, theme]);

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
    </div>
  );
}
