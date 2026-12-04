// 各接口的薄封装。全部经过 Api（统一 Bearer 与 401 处理）。
import type { Api } from "./api";
import { dataUrlBytes } from "./charts/pngSaver";
import { parseSse } from "./sse";
import { decodeTitleHeader } from "./titles";
import type { Ev } from "./turn";
import type { FlintSnapshot } from "./charts/flintRegistry";
import type {
  Agent, Catalog, Connection, ConnectionIn, Connections, ConnectionTest, ConnKey, Dataset, DatasetDetail, DatasetNote, Diagnostics,
  DiagnosticsLog, KeyStatus,
  ModelList, NoteImport, NoteIn, PreviewTableOk, Rating, Session, SessionDetail, Settings, SettingsTest,
} from "./types";

const jsonBody = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

export const PREVIEW_ROWS = 20;

export function client(api: Api) {
  return {
    chartSrc: (path: string) => api.chartSrc(path),
    datasets: () => api.json<Dataset[]>("/datasets"),
    dataset: (id: string, rows = PREVIEW_ROWS) =>
      api.json<DatasetDetail>(`/datasets/${encodeURIComponent(id)}?rows=${rows}`),
    /** 阶段 7.6 U2「剖析」：不带 rows 的详情——读一遍文件，只要概要（profile），不要预览。 */
    datasetProfile: (id: string) => api.json<DatasetDetail>(`/datasets/${encodeURIComponent(id)}`),
    upload: (files: File[], name: string, onProgress?: (p: number) => void) => {
      const fd = new FormData();
      files.forEach((f) => fd.append("files", f, f.name));
      fd.append("name", name);
      return api.upload<DatasetDetail>("/datasets", fd, onProgress);
    },
    deleteDataset: (id: string) => api.json(`/datasets/${encodeURIComponent(id)}`, { method: "DELETE" }),
    // 批 4b：口径与规则。改 = 新版本取代旧版本；停用 = 软遗忘（204）
    notes: (id: string) => api.json<DatasetNote[]>(`/datasets/${encodeURIComponent(id)}/notes`),
    addNote: (id: string, n: NoteIn) => api.json<DatasetNote>(`/datasets/${encodeURIComponent(id)}/notes`, jsonBody("POST", n)),
    updateNote: (id: string, noteId: string, n: NoteIn) =>
      api.json<DatasetNote>(`/datasets/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`, jsonBody("PUT", n)),
    retireNote: async (id: string, noteId: string) => {
      await api.request(`/datasets/${encodeURIComponent(id)}/notes/${encodeURIComponent(noteId)}`, { method: "DELETE" });
    },
    /** 导入：请求体就是文件内容；.json 按 JSON 数组，其余按 CSV（后端探测编码）。整批校验，任何一行不合法 400 且不写入。 */
    importNotes: (id: string, file: File) =>
      api.json<NoteImport>(`/datasets/${encodeURIComponent(id)}/notes/import`, {
        method: "POST",
        headers: { "Content-Type": /\.json$/i.test(file.name) ? "application/json" : "text/csv" },
        body: file,
      }),
    exportNotes: async (id: string, format: "csv" | "json") =>
      (await api.request(`/datasets/${encodeURIComponent(id)}/notes/export?format=${format}`)).text(),

    sessions: () => api.json<Session[]>("/sessions"),
    session: (id: string) => api.json<SessionDetail>(`/sessions/${encodeURIComponent(id)}`),
    createSession: (dataset_id: string, agent: Agent) =>
      api.json<Session>("/sessions", jsonBody("POST", { dataset_id, agent })),
    renameSession: (id: string, title: string) =>
      api.json<Session>(`/sessions/${encodeURIComponent(id)}`, jsonBody("PATCH", { title })),
    deleteSession: (id: string) => api.json(`/sessions/${encodeURIComponent(id)}`, { method: "DELETE" }),

    /** 提问：POST 后读 SSE。messageId 在响应头里，拿到就能点停止。 */
    ask: async (sessionId: string, content: string, signal?: AbortSignal) => {
      const res = await api.request(`/sessions/${encodeURIComponent(sessionId)}/messages`, {
        ...jsonBody("POST", { content }),
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        signal,
      });
      const messageId = res.headers.get("X-Message-Id") ?? "";
      // U5：首问时后端按本地规则生成的会话标题（app/server/titles.py）；不是首问时就是现有标题
      const sessionTitle = decodeTitleHeader(res.headers.get("X-Session-Title"));
      const body = res.body;
      async function* events(): AsyncGenerator<Ev> {
        if (!body) return;
        for await (const m of parseSse(body)) {
          let ev: Ev;
          try {
            ev = { type: m.event, ...JSON.parse(m.data) } as Ev;
          } catch {
            continue; // 坏块跳过；最终以库里的 status 为准
          }
          yield ev;
        }
      }
      return { messageId, sessionTitle, events: events() };
    },
    /** 停止：CAS 落库 cancelled。409 = 已经结束。前端必须等它返回再断开流（否则库里会落 interrupted）。 */
    cancel: (messageId: string) =>
      api.json<{ id: string; status: string }>(`/messages/${encodeURIComponent(messageId)}/cancel`, { method: "POST" }),
    feedback: (messageId: string, rating: Rating, note = "") =>
      api.json<{ message_id: string; rating: Rating; note: string }>(
        `/messages/${encodeURIComponent(messageId)}/feedback`,
        jsonBody("PUT", { rating, note }),
      ),

    // #110（阶段 7.5 第 2 步）：导出这一轮的代码（独立 .py）和结果表（CSV / xlsx）。后端写进下载文件夹，返回完整路径（app/server/app.py）。
    exportCode: (messageId: string) =>
      api.json<ExportedFile>(`/messages/${encodeURIComponent(messageId)}/export/code`, { method: "POST" }),
    exportResult: (messageId: string, format: "csv" | "xlsx") =>
      api.json<ExportedFile & { rows: number; columns: number; matches_original: boolean }>(
        `/messages/${encodeURIComponent(messageId)}/export/result?format=${format}`, { method: "POST" }),

    // 原型：预览表全表排序 / 按值筛选（只读）。值与预览显示的文本一致，null = 空。
    columnValues: (id: string, table: string, col: number) =>
      api.json<{ rows: number; distinct: number; truncated: boolean; values: { value: string | null; label?: string | null; count: number }[] }>(
        `/datasets/${encodeURIComponent(id)}/values?table=${encodeURIComponent(table)}&col=${col}`),
    tableView: (id: string, body: { table: string; sort_col: number | null; sort_dir: "asc" | "desc"; filters: Record<string, (string | null)[]>; rows: number; offset?: number }) =>
      api.json<PreviewTableOk & { matched_rows: number; row_numbers: number[] }>(`/datasets/${encodeURIComponent(id)}/view`, jsonBody("POST", body)),
    // 原型：整段会话导出为 HTML。charts 是前端离屏渲染的 ECharts 图 {message_id: {序号: PNG data URL}}。
    // download=true 直接拿文件（浏览器模式）；否则后端写进下载文件夹，返回路径（桌面模式）。
    // edited（U7-5）：开着且改过的字段编辑图 {message_id: {序号: {png, caption}}}，导出时并列在原图后面。
    exportSessionFile: async (id: string, charts: Record<string, Record<string, string>>, edited: Record<string, Record<string, FlintSnapshot>> = {}) =>
      (await api.request(`/sessions/${encodeURIComponent(id)}/export?download=1`, jsonBody("POST", { charts, edited }))).blob(),
    exportSessionToDisk: (id: string, charts: Record<string, Record<string, string>>, edited: Record<string, Record<string, FlintSnapshot>> = {}) =>
      api.json<ExportedFile>(`/sessions/${encodeURIComponent(id)}/export`, jsonBody("POST", { charts, edited })),

    settings: () => api.json<Settings>("/settings"),
    saveSettings: (s: Partial<Settings>) => api.json<Settings>("/settings", jsonBody("PUT", s)),
    keyStatus: () => api.json<KeyStatus>("/settings/api-key"),
    setKey: (api_key: string) => api.json<KeyStatus>("/settings/api-key", jsonBody("PUT", { api_key })),
    deleteKey: () => api.json<KeyStatus>("/settings/api-key", { method: "DELETE" }),
    /** 测试连接：测的是已保存的配置；同时只许一个，第二个 409。 */
    testSettings: () => api.json<SettingsTest>("/settings/test", { method: "POST" }),
    // 阶段 6.5：模型连接。Key 只写不读（PUT / DELETE），响应里只有 {needed, configured}
    providers: () => api.json<Catalog>("/providers"),
    connections: () => api.json<Connections>("/connections"),
    createConnection: (b: ConnectionIn) => api.json<Connection>("/connections", jsonBody("POST", b)),
    updateConnection: (id: string, b: Partial<ConnectionIn>) =>
      api.json<Connection>(`/connections/${encodeURIComponent(id)}`, jsonBody("PUT", b)),
    deleteConnection: (id: string) => api.json<Connections>(`/connections/${encodeURIComponent(id)}`, { method: "DELETE" }),
    setConnectionKey: (id: string, api_key: string) =>
      api.json<ConnKey>(`/connections/${encodeURIComponent(id)}/api-key`, jsonBody("PUT", { api_key })),
    deleteConnectionKey: (id: string) => api.json<ConnKey>(`/connections/${encodeURIComponent(id)}/api-key`, { method: "DELETE" }),
    activateConnection: (id: string) => api.json<Connections>(`/connections/${encodeURIComponent(id)}/activate`, { method: "POST" }),
    /** 两步测试（连接 + 工具调用），测的是已保存的配置；和 testSettings 共用一把锁，第二个 409。 */
    testConnection: (id: string) => api.json<ConnectionTest>(`/connections/${encodeURIComponent(id)}/test`, { method: "POST" }),
    connectionModels: (id: string) => api.json<ModelList>(`/connections/${encodeURIComponent(id)}/models`),
    /** 桌面壳查到的新版本（#149）；没有时 available 为 null。浏览器模式不调用。 */
    diagnostics: () => api.json<Diagnostics>("/diagnostics"),
    diagnosticsLog: (lines = 200) => api.json<DiagnosticsLog>(`/diagnostics/log?lines=${lines}`),
    desktopUpdate: () => api.json<{ available: { version: string; notes: string } | null }>("/desktop/update"),
    /** 桌面模式导出 PNG（阶段 6 收尾）：后端写进「下载」文件夹，返回完整路径。浏览器模式后端 404，前端也不会调用。 */
    savePng: async (dataUrl: string, filename: string) =>
      (await api.json<{ path: string }>(`/exports/png?filename=${encodeURIComponent(filename)}`, {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: dataUrlBytes(dataUrl) as BodyInit,
      })).path,
  };
}
export type Client = ReturnType<typeof client>;
export type ExportedFile = { path: string; filename: string };

export function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export function formatSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}
