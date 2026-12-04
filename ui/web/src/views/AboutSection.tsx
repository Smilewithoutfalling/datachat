import { useCallback, useEffect, useState } from "react";
import { type Client, errText } from "../client";
import type { Diagnostics, DiagnosticsLog } from "../types";

// #227 设置页「关于与诊断」：版本、运行方式、数据文件夹、更新状态、复制诊断信息、最近日志。
// 后端 GET /diagnostics 只给服务商 / 模型 / 地址域名，不给 Key；日志 GET /diagnostics/log 已在后端打码（token、Bearer、sk-、api_key）。
// 「检查更新」「打开数据文件夹」要改 Rust 壳，这一版不做：更新仍由壳启动 10 秒后自动查，数据文件夹只给复制。

const MODE_TEXT = { desktop: "桌面版", browser: "浏览器" } as const;

export function diagnosticsText(d: Diagnostics, version: string): string {
  const errs = d.recent_errors.length
    ? d.recent_errors.map((e) => `  ${e.time} 编号 ${e.code}（${e.kind}）`).join("\n")
    : "  无";
  return [
    `DataChat ${version}（${MODE_TEXT[d.mode]}${d.frozen ? "，安装包" : ""}）`,
    `系统：${d.platform} · Python ${d.python}`,
    `生效连接：${d.connection.name} · ${d.connection.provider} · ${d.connection.model}${d.connection.host ? ` · ${d.connection.host}` : ""}`,
    `最近的错误编号：\n${errs}`,
  ].join("\n");
}

async function copy(text: string): Promise<void> {
  if (!navigator.clipboard?.writeText) throw new Error("这个窗口不允许写剪贴板");
  await navigator.clipboard.writeText(text);
}

export function AboutSection({ c, onDone, onError }: { c: Client; onDone: (text: string) => void; onError: (text: string) => void }) {
  const [diag, setDiag] = useState<Diagnostics | null>(null);
  const [log, setLog] = useState<DiagnosticsLog | null>(null);
  const [update, setUpdate] = useState<{ version: string } | null | undefined>(undefined);
  const [loading, setLoading] = useState(true);
  const version = __APP_VERSION__;

  const loadLog = useCallback(() => {
    setLoading(true);
    return c.diagnosticsLog().then(setLog, (e) => onError(errText(e))).finally(() => setLoading(false));
  }, [c, onError]);

  useEffect(() => {
    c.diagnostics().then(setDiag, (e) => onError(errText(e)));
    c.desktopUpdate().then((u) => setUpdate(u.available), () => setUpdate(null));
    c.diagnosticsLog().then(setLog, (e) => onError(errText(e))).finally(() => setLoading(false));
  }, [c, onError]);

  const copyText = (text: string, what: string) =>
    copy(text).then(() => onDone(`${what}已复制。`), (e) => onError(`复制失败：${errText(e)}`));

  const updateText = !diag
    ? "…"
    : diag.mode !== "desktop"
      ? "浏览器模式不检查更新"
      : update
        ? `有新版本 ${update.version}，顶部提示里可以「更新并重启」`
        : "没有发现新版本（启动 10 秒后自动检查）";

  return (
    <>
      <div className="set-box" data-testid="about-box">
        <dl className="about-kv">
          <dt>版本</dt>
          <dd data-testid="about-version">DataChat {version}</dd>
          <dd />
          <dt>运行方式</dt>
          <dd>{diag ? MODE_TEXT[diag.mode] : "…"}</dd>
          <dd />
          <dt>更新</dt>
          <dd data-testid="about-update">{updateText}</dd>
          <dd />
          <dt>数据文件夹</dt>
          <dd className="mono about-path" data-testid="about-home">{diag?.home ?? "…"}</dd>
          <dd>
            <button type="button" disabled={!diag} onClick={() => diag && copyText(diag.home, "数据文件夹路径")}>复制路径</button>
          </dd>
          <dt>诊断信息</dt>
          <dd className="aux">版本、系统、生效连接（不含 Key）、最近 5 个错误编号</dd>
          <dd>
            <button type="button" disabled={!diag} onClick={() => diag && copyText(diagnosticsText(diag, version), "诊断信息")}>复制诊断信息</button>
          </dd>
        </dl>
      </div>
      <div className="set-box">
        <div className="sec-head">
          <h3>最近日志</h3>
          <span className="aside">server.log 最后 {log?.limit ?? 200} 行，Key 和令牌已打码</span>
          <button type="button" className="pill-outline" onClick={loadLog} disabled={loading}>{loading ? "读取中…" : "刷新"}</button>
        </div>
        {log && !log.exists ? (
          <p className="hint" data-testid="log-empty">还没有日志文件。</p>
        ) : (
          <pre className="log-view" data-testid="log-view" tabIndex={0} aria-label="最近日志">
            {log ? log.lines.join("\n") : "读取中…"}
          </pre>
        )}
        {log?.exists ? (
          <div className="form-actions">
            <button type="button" onClick={() => copyText(log.lines.join("\n"), "日志")}>复制日志</button>
          </div>
        ) : null}
      </div>
    </>
  );
}
