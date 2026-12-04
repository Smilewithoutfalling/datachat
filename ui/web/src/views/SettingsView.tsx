import { type KeyboardEvent, useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type Appearance, getAppearance, setAppearance } from "../appearance";
import { getChartTheme, setChartTheme, subscribeChartTheme, THEME_NAMES, THEMES } from "../charts/themes";
import { type Client, errText } from "../client";
import type { Catalog, Connection, ConnectionTest, KeyStatus, MemoryMode, Settings, SettingSource } from "../types";
import { AboutSection } from "./AboutSection";
import { ConnectionForm } from "./ConnectionForm";
import { ConfirmButton } from "./ConfirmButton";
import { IconCheck, IconPlus, IconWarn } from "./icons";
import { TestResult } from "./TestResult";
import { Topbar } from "./ui";

// #227 设置页整页重排（S 2026-12-04 确认示意图）：
// - 左侧竖向分区导航（tablist，上下方向键切换），右侧只显示选中的一区；有未保存改动的分区带蓝点。
// - 模型连接：左列表（状态点、名称、模型、使用中）+ 右详情（原卡片的全部操作：设为生效、测试、编辑、删除；编辑 / 新建表单也在这里）。
//   默认选中生效的连接。首次引导（没有可用 Key）照旧直接打开新建表单（阶段 6.5 D2）。
// - 请求与执行、会话记忆：不再各自一个保存按钮，改成有改动时出现的保存条（改动数、恢复默认值、放弃、保存），只发改了的字段，一次 PUT /settings。
//   字段越界在输入框下直接提示，有错时保存不可用。切分区不丢改动；有改动时点「返回」先确认。
// - 外观：界面颜色 + 图表主题（与图表工具栏同一个全局设置），改了立即生效，不进保存条。
// - 关于与诊断：见 AboutSection。
// 测试连接沿用阶段 6.5：两步（连接 + 工具调用），测的是已保存的配置。API Key 只写不读。
const SOURCE_TEXT: Record<SettingSource, string> = { settings: "来自本页设置", env: "来自环境变量", default: "是默认值", connection: "来自连接" };

export type SectionId = "conn" | "req" | "mem" | "look" | "about";
export const SECTIONS: { id: SectionId; label: string; sub: string }[] = [
  { id: "conn", label: "模型连接", sub: "同一时间只有一个连接生效。" },
  { id: "req", label: "请求与执行", sub: "对所有连接生效。" },
  { id: "mem", label: "会话记忆（实验）", sub: "追问时带上多少上下文。" },
  { id: "look", label: "外观", sub: "改了立即生效，只存在这台电脑上。" },
  { id: "about", label: "关于与诊断", sub: "出问题时，把诊断信息复制给开发者。" },
];

const DEFAULTS = { timeout: "60", exec: "20", memory: "state" as MemoryMode, rewrite: false };
const MEMORY_OPTIONS: { v: MemoryMode; label: string; desc: string }[] = [
  { v: "off", label: "关闭", desc: "只带最近几轮问答" },
  { v: "state", label: "开启（默认）", desc: "再带上分析前提和失败的轮次" },
  { v: "full", label: "开启（完整）", desc: "再压缩较长的历史，并参考你点过赞的写法" },
];
const LOOK_OPTIONS: { v: Appearance; label: string }[] = [
  { v: "system", label: "跟随系统" },
  { v: "light", label: "浅色" },
  { v: "dark", label: "深色" },
];

type Edit = { kind: "new" } | { kind: "edit"; id: string } | null;
type TestState = { id: string; state: "running" } | { id: string; state: "done"; r: ConnectionTest; stamp: string } | { id: string; state: "error"; text: string };

export function timeoutError(v: string): string {
  const t = Number(v);
  return v.trim() !== "" && Number.isFinite(t) && t >= 5 && t <= 600 ? "" : "要在 5–600 秒之间";
}
export function execError(v: string): string {
  const x = Number(v);
  return v.trim() !== "" && Number.isInteger(x) && x >= 10 && x <= 120 ? "" : "要是 10–120 之间的整数秒";
}

export function SettingsView({ c, onKeyChange, onBack }: { c: Client; onKeyChange: (k: KeyStatus) => void; onBack?: () => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [items, setItems] = useState<Connection[] | null>(null);
  const [settings, setSettings] = useState<Settings | null>(null);
  const [section, setSection] = useState<SectionId>("conn");
  const [sel, setSel] = useState<string | null>(null);
  const [timeout, setTimeoutText] = useState("");
  const [execTimeout, setExecTimeout] = useState(DEFAULTS.exec);   // N8（#210）
  const [memory, setMemory] = useState<MemoryMode>(DEFAULTS.memory);   // 兜底跟后端默认档一致（C-021）
  const [rewrite, setRewrite] = useState(false); // 批 4b：改写开关（设置页存的值，不是生效值）
  const [look, setLook] = useState<Appearance>(getAppearance); // 深色模式（[259]）：本机设置，不走后端
  const chartTheme = useSyncExternalStore(subscribeChartTheme, getChartTheme);
  const [edit, setEdit] = useState<Edit>(null);
  const [test, setTest] = useState<TestState | null>(null);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const tabs = useRef<Record<string, HTMLButtonElement | null>>({});

  const applyList = useCallback((list: Connection[]) => {
    setItems(list);
    const act = list.find((x) => x.active);
    // Shell 用它决定提问前拦不拦：生效连接需要 Key 而没填 → 未配置
    if (act) onKeyChange({ configured: !act.key.needed || act.key.configured, source: act.key.source ?? (act.key.configured ? "keyring" : null) });
    // 选中的连接没了（删了）→ 选生效的那个
    setSel((cur) => (cur && list.some((x) => x.id === cur) ? cur : act?.id ?? list[0]?.id ?? null));
    return act;
  }, [onKeyChange]);

  const loadForm = (s: Settings) => {
    setTimeoutText(String(s.timeout));
    setExecTimeout(String(s.exec_timeout ?? 20));
    setMemory(s.memory?.setting ?? DEFAULTS.memory);
    setRewrite(s.memory?.rewrite_setting ?? s.memory?.rewrite ?? false);
  };

  const refresh = useCallback(
    () => Promise.all([c.connections(), c.settings()]).then(([l, s]) => (applyList(l.items), setSettings(s), l.items)),
    [c, applyList],
  );

  useEffect(() => {
    Promise.all([c.providers(), c.connections(), c.settings()])
      .then(([cat, l, s]) => {
        setCatalog(cat);
        const act = applyList(l.items);
        setSettings(s);
        loadForm(s);
        // D2：没有任何能用的连接（只有环境变量且没 Key）→ 直接新建第一个连接
        if (act?.readonly && !act.key.configured) setEdit({ kind: "new" });
      })
      .catch((e) => setError(errText(e)));
  }, [c, applyList]);

  const done = useCallback((text: string) => (setMsg(text), setError("")), []);
  const fail = (e: unknown) => setError(errText(e));
  const failText = useCallback((t: string) => setError(t), []);

  // ---- 统一保存条：只比较「这里存的值」，环境变量覆盖不算改动
  const saved = settings
    ? { timeout: String(settings.timeout), exec: String(settings.exec_timeout ?? 20), memory: settings.memory?.setting ?? DEFAULTS.memory,
      rewrite: settings.memory?.rewrite_setting ?? settings.memory?.rewrite ?? false }
    : null;
  const changed = saved
    ? { timeout: timeout !== saved.timeout, exec: execTimeout !== saved.exec, memory: memory !== saved.memory, rewrite: rewrite !== saved.rewrite }
    : { timeout: false, exec: false, memory: false, rewrite: false };
  const dirtyCount = Object.values(changed).filter(Boolean).length;
  const dirty: Partial<Record<SectionId, boolean>> = { req: changed.timeout || changed.exec, mem: changed.memory || changed.rewrite };
  const tErr = timeoutError(timeout);
  const xErr = execError(execTimeout);

  const save = () => {
    if (tErr || xErr || !dirtyCount) return;
    const body: Partial<Settings> = {};
    if (changed.timeout) body.timeout = Number(timeout);
    if (changed.exec) body.exec_timeout = Number(execTimeout);
    if (changed.memory || changed.rewrite) {
      body.memory_mode = memory;
      body.memory_rewrite = rewrite;
    }
    setSaving(true);
    c.saveSettings(body)
      .then((s) => (setSettings(s), loadForm(s), done("设置已保存。")), fail)
      .finally(() => setSaving(false));
  };
  const discard = () => settings && loadForm(settings);
  const resetDefaults = () => {
    setTimeoutText(DEFAULTS.timeout);
    setExecTimeout(DEFAULTS.exec);
    setMemory(DEFAULTS.memory);
    setRewrite(DEFAULTS.rewrite);
  };
  const back = onBack
    ? () => {
      if (dirtyCount && !window.confirm(`有 ${dirtyCount} 项设置还没保存，确定离开？`)) return;
      onBack();
    }
    : undefined;

  const runTest = (id: string) => {
    setTest({ id, state: "running" });
    c.testConnection(id).then(
      (r) => {
        setTest({ id, state: "done", r, stamp: stampOf(items, id) });
        refresh().catch(fail); // probe 更新到列表和详情上
      },
      (er) => setTest({ id, state: "error", text: errText(er) }),
    );
  };

  const onTabKey = (e: KeyboardEvent<HTMLButtonElement>) => {
    const i = SECTIONS.findIndex((s) => s.id === section);
    const to = e.key === "ArrowDown" || e.key === "ArrowRight" ? (i + 1) % SECTIONS.length
      : e.key === "ArrowUp" || e.key === "ArrowLeft" ? (i - 1 + SECTIONS.length) % SECTIONS.length
        : e.key === "Home" ? 0 : e.key === "End" ? SECTIONS.length - 1 : -1;
    if (to < 0) return;
    e.preventDefault();
    const id = SECTIONS[to].id;
    setSection(id);
    tabs.current[id]?.focus();
  };

  // 读屏：role=status 常驻（空的），保存 / 复制后填字——插入时就带字的 live region NVDA 常常不念（#227 NVDA CI 验）。顶栏徽标只给眼睛看。
  const badge = msg ? <span className="badge success" aria-hidden="true"><IconCheck size={10} />{msg}</span> : null;
  const live = <p className="sr-only" role="status" data-testid="settings-live">{msg}</p>;
  const top = <Topbar title="设置" sub="模型连接、请求、记忆、外观、诊断" actions={badge} onBack={back} />;
  if (!catalog || !items || !settings) return <>{top}{live}<div className="main" aria-busy={!error}>{error || "加载中…"}</div></>;

  const providerOf = (id: string) => catalog.providers.find((p) => p.id === id);
  const providerName = (x: Connection) => (x.readonly ? "环境变量 DEEPSEEK_*" : providerOf(x.provider)?.name ?? x.provider);
  const active = items.find((x) => x.active);
  const onboarding = !!active?.readonly && !active.key.configured;
  const current = items.find((x) => x.id === sel) ?? active ?? items[0];
  // 测试结果只对测的那一份配置有效（V2c §1）：连接改过（updated_at / model / key 变了）结果就不再显示
  const testFor = (x: Connection) => (test && test.id === x.id && (test.state !== "done" || test.stamp === stamp(x)) ? test : null);
  const meta = SECTIONS.find((s) => s.id === section)!;
  // 保存后：新建的连接自动选中（列表里多出来的那个），编辑的留在原处
  const savedNew = (text: string, warn?: string) => {
    const before = new Set(items.map((x) => x.id));
    return refresh().then((list) => {
      const added = list.find((x) => !before.has(x.id));
      if (added) setSel(added.id);
      setEdit(null);
      done(text);
      if (warn) setError(warn);
    }, fail);
  };

  return (
    <>
      {top}
      {live}
      <div className="main">
        <section className="settings settings-split" data-testid="settings-view">
          <h2 className="sr-only">设置</h2>
          <nav className="set-nav" aria-label="设置分区">
            <div role="tablist" aria-orientation="vertical" aria-label="设置分区">
              {SECTIONS.map((s) => (
                <button key={s.id} type="button" role="tab" id={`set-tab-${s.id}`} aria-controls="set-panel"
                  aria-selected={section === s.id} tabIndex={section === s.id ? 0 : -1}
                  ref={(el) => { tabs.current[s.id] = el; }}
                  className={section === s.id ? "on" : undefined} data-testid={`set-tab-${s.id}`}
                  onClick={() => setSection(s.id)} onKeyDown={onTabKey}>
                  <span>{s.label}</span>
                  {s.id === "conn" ? <span className="cnt" aria-label={`${items.length} 个连接`}>{items.length}</span> : null}
                  {dirty[s.id] ? <><span className="nav-dot" aria-hidden="true" /><span className="sr-only" data-testid={`dirty-${s.id}`}>（有未保存的改动）</span></> : null}
                </button>
              ))}
            </div>
          </nav>

          <div className="set-pane" role="tabpanel" id="set-panel" aria-labelledby={`set-tab-${section}`}>
            {error && <p className="banner danger" role="alert">{error}</p>}
            <div className="sec-head set-head">
              <div>
                <h2>{meta.label}</h2>
                <p className="hint">{meta.sub}</p>
              </div>
              {section === "conn" ? (
                <button type="button" className="pill-outline" onClick={() => setEdit({ kind: "new" })} disabled={edit?.kind === "new"}>
                  <IconPlus size={12} />新建连接
                </button>
              ) : null}
            </div>

            {section === "conn" ? (
              <>
                {onboarding ? (
                  <p className="banner" style={{ margin: 0 }} data-testid="onboarding">
                    <IconWarn size={13} />还没有模型连接。新建一个连接：选服务商，先填 API Key 并保存，再上传 CSV。没有 Key 时提问会被拦下。
                  </p>
                ) : null}
                <div className="conn-split">
                  <ul className="conn-list" data-testid="conn-list" aria-label="连接">
                    {items.map((x) => {
                      const st = probeText(x);
                      const on = edit?.kind !== "new" && current?.id === x.id;
                      return (
                        <li key={x.id}>
                          <button type="button" className={`conn-item${on ? " on" : ""}`} data-testid="conn-item" aria-current={on ? "true" : undefined}
                            onClick={() => (setSel(x.id), setEdit((e) => (e?.kind === "edit" && e.id === x.id ? e : null)))}>
                            <span className={`conn-dot ${st.ok === true ? "ok" : st.ok === false ? "bad" : "unk"}`} aria-hidden="true" />
                            <span className="conn-item-text">
                              <span className="conn-name">{x.name}</span>
                              <span className="conn-sub"><span className="mono">{x.model || "（未填模型）"}</span> · {st.short}</span>
                            </span>
                            {x.active ? <span className="tag">使用中</span> : null}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                  <div className="conn-detail">
                    {edit?.kind === "new" ? (
                      <div className="conn-card editing" data-testid="conn-new">
                        <ConnectionForm c={c} catalog={catalog} first={onboarding} onCancel={() => setEdit(null)} onSaved={savedNew} onError={fail} />
                      </div>
                    ) : current && edit?.kind === "edit" && edit.id === current.id ? (
                      <div className="conn-card editing">
                        <ConnectionForm c={c} catalog={catalog} conn={current} onCancel={() => setEdit(null)}
                          test={{ run: () => runTest(current.id), running: testFor(current)?.state === "running", busy: test?.state === "running",
                            result: <TestOutput test={testFor(current)} /> }}
                          onSaved={savedNew} onError={fail} />
                      </div>
                    ) : current ? (
                      <ConnCard x={current} providerName={providerName(current)}
                        test={testFor(current)} busy={test?.state === "running"}
                        onTest={() => runTest(current.id)}
                        onActivate={() => c.activateConnection(current.id).then((l) => (applyList(l.items), c.settings().then(setSettings), done(`已切换到「${current.name}」。`)), fail)}
                        onEdit={() => setEdit({ kind: "edit", id: current.id })}
                        onDelete={() => c.deleteConnection(current.id).then((l) => (setSel(null), applyList(l.items), c.settings().then(setSettings), setEdit(null), done("连接已删除。")), fail)} />
                    ) : null}
                  </div>
                </div>
              </>
            ) : null}

            {section === "req" ? (
              <div className="set-box" data-testid="req-form">
                <Field label="单次请求超时（秒）" id="f-timeout" value={timeout} onChange={setTimeoutText} err={tErr} hint="5–600 秒，对所有连接生效" />
                <Field label="单次代码执行超时（秒）" id="f-exec" value={execTimeout} onChange={setExecTimeout} err={xErr}
                  hint="10–120 秒，默认 20；电脑较慢、常见「代码执行超时」时可调大" />
                {settings.sources ? <p className="hint" data-testid="settings-sources">{sourcesText(settings)}</p> : null}
              </div>
            ) : null}

            {section === "mem" ? (
              <div className="set-box" data-testid="memory-form">
                <div className="inline">
                  <span id="mem-label">追问时带上的上下文</span>
                  <div className="seg" role="radiogroup" aria-label="会话记忆" aria-describedby="memory-hint">
                    {MEMORY_OPTIONS.map((o) => (
                      <label key={o.v} className={memory === o.v ? "on" : undefined} title={o.desc}>
                        <input type="radio" name="memory" value={o.v} checked={memory === o.v} onChange={() => setMemory(o.v)} />
                        {o.label}
                      </label>
                    ))}
                  </div>
                </div>
                <p className="hint" id="memory-hint" data-testid="memory-hint">
                  {MEMORY_OPTIONS.find((o) => o.v === memory)?.desc}。开启后，追问时会附上此前各轮的问题、结论摘要、分组和筛选条件，被停止或失败的轮次也会带上；数据集页里写的「口径与规则」也会生效。
                  {settings.memory?.env ? `当前被环境变量 DATACHAT_MEMORY=${settings.memory.env} 覆盖，这里的选择暂不生效。` : ""}
                </p>
                <label className="check">
                  <input type="checkbox" aria-label="追问前先改写问题" checked={rewrite} onChange={(e) => setRewrite(e.target.checked)} />
                  追问前先把"刚才那个 / 上个月"改写成完整问题（多一次模型调用）
                </label>
                <p className="hint" data-testid="rewrite-hint">
                  {memory === "off" ? "会话记忆关闭时不改写。" : "改写失败或拿不准时，按你的原话分析。"}
                  {settings.memory?.rewrite_env != null
                    ? `当前被环境变量 DATACHAT_REWRITE=${settings.memory.rewrite_env ? "1" : "0"} 覆盖，这里的选择暂不生效。`
                    : ""}
                </p>
              </div>
            ) : null}

            {section === "look" ? (
              <div className="set-box" data-testid="appearance-form">
                <div className="inline">
                  <span>界面颜色</span>
                  <div className="seg" role="radiogroup" aria-label="界面颜色">
                    {LOOK_OPTIONS.map((o) => (
                      <label key={o.v} className={look === o.v ? "on" : undefined}>
                        <input type="radio" name="look" value={o.v} checked={look === o.v} onChange={() => (setLook(o.v), setAppearance(o.v))} />
                        {o.label}
                      </label>
                    ))}
                  </div>
                </div>
                <label className="inline">
                  图表主题
                  <span className="ctl">
                    <select aria-label="图表主题" value={chartTheme} onChange={(e) => setChartTheme(e.target.value)}>
                      {THEME_NAMES.map((n) => <option key={n} value={n}>{THEMES[n].label}</option>)}
                    </select>
                    <span className="swatches" aria-hidden="true" data-testid="theme-swatches">
                      {THEMES[chartTheme].theme.color.slice(0, 6).map((col) => <i key={col} style={{ background: col }} />)}
                    </span>
                  </span>
                </label>
                <p className="hint">图表主题和每张图工具栏里的「主题」是同一个设置；深色界面下可以选「暗色画布」。</p>
              </div>
            ) : null}

            {section === "about" ? <AboutSection c={c} onDone={done} onError={failText} /> : null}
          </div>

          {dirtyCount ? (
            <div className="save-bar" role="region" aria-label="未保存的设置" data-testid="save-bar">
              <span data-testid="dirty-count">有 {dirtyCount} 项未保存</span>
              <button type="button" onClick={resetDefaults}>恢复默认值</button>
              <button type="button" onClick={discard}>放弃改动</button>
              <button type="button" className="primary" onClick={save} disabled={saving || !!tErr || !!xErr}>
                {saving ? "保存中…" : "保存设置"}
              </button>
            </div>
          ) : null}
        </section>
      </div>
    </>
  );
}

function Field({ label, id, value, onChange, err, hint }: { label: string; id: string; value: string; onChange: (v: string) => void; err: string; hint: string }) {
  return (
    <div className="inline">
      <label htmlFor={id}>{label}</label>
      <span className="ctl ctl-col">
        <span className="ctl">
          <input id={id} aria-label={label} className={`short${err ? " invalid" : ""}`} type="number" inputMode="numeric" value={value}
            aria-invalid={err ? true : undefined} aria-describedby={`${id}-msg`} onChange={(e) => onChange(e.target.value)} />
          {!err ? <span className="hint" id={`${id}-msg`}>{hint}</span> : null}
        </span>
        {err ? <span className="field-err" id={`${id}-msg`} data-testid={`${id}-err`}>{err}</span> : null}
      </span>
    </div>
  );
}

function sourcesText(s: Settings): string {
  const src = s.sources!;
  const who = s.connection ? `连接「${s.connection.name}」，模型 ${s.model}` : `模型 ${s.model}`;
  const head = `当前生效：${who}，超时${SOURCE_TEXT[src.timeout]}。`;
  if (s.connection && s.connection.id !== "env") return head;
  return head + `模型名${SOURCE_TEXT[src.model]}，Base URL ${SOURCE_TEXT[src.base_url]}。桌面版不读取仓库里的 .env 文件，要用自己的网关请新建一个连接。`;
}

function stamp(x: Connection) {
  return `${x.updated_at}|${x.model}|${x.key.configured}`;
}
function stampOf(items: Connection[] | null, id: string) {
  const x = items?.find((i) => i.id === id);
  return x ? stamp(x) : "";
}

/** 测试状态：probe 只在 model 对得上时才有（后端已按模型过滤）。short 给列表，text 给详情。 */
function probeText(x: Connection): { text: string; short: string; ok: boolean | null } {
  const p = x.probe;
  if (!p) return { text: "未测试", short: "未测试", ok: null };
  if (!p.connect) return { text: "✗ 连接失败", short: "连接失败", ok: false };
  if (p.tools === false) return { text: "✓ 连接 · ✗ 工具调用", short: "工具调用不支持", ok: false };
  if (p.tools === null) return { text: "✓ 连接 · 工具调用未测出", short: "已连通", ok: null };
  return { text: "✓ 连接 · ✓ 工具调用", short: "已连通", ok: true };
}

function ConnCard({ x, providerName, test, busy, onTest, onActivate, onEdit, onDelete }: {
  x: Connection; providerName: string; test: TestState | null; busy: boolean;
  onTest: () => void; onActivate: () => void; onEdit: () => void; onDelete: () => void;
}) {
  const st = probeText(x);
  const needKey = x.key.needed && !x.key.configured;
  return (
    <div className={`conn-card${x.active ? " active" : ""}`} data-testid="conn-card" aria-current={x.active ? "true" : undefined}>
      <div className="conn-head">
        <span className="conn-avatar" aria-hidden="true">{providerName.slice(0, 1)}</span>
        <span className="conn-title">
          <h3 className="conn-name">{x.name}</h3>
          <span className="conn-sub">{providerName} · <span className="mono">{x.model || "（未填模型）"}</span></span>
        </span>
        {x.active ? <span className="badge success" data-testid="conn-active"><IconCheck size={10} />生效中</span> : null}
        <span className={`conn-probe${st.ok === true ? " ok" : st.ok === false ? " bad" : ""}`} data-testid="conn-probe">{st.text}</span>
      </div>
      {x.readonly ? (
        <p className="hint">
          <span data-testid="key-status">
            {x.key.configured ? <span className="key-ok"><IconCheck size={11} />已设置（来源：{x.key.source === "env" ? "环境变量 DEEPSEEK_API_KEY" : "系统凭据"}）</span> : <span className="key-unset">未设置</span>}
          </span>
          <span> 只读：由环境变量管理，没有任何连接时才生效。要改用别的服务商或网关，新建一个连接。</span>
        </p>
      ) : needKey ? (
        <p className="hint key-unset" data-testid="key-status">未填 API Key</p>
      ) : null}
      <div className="form-actions">
        {!x.active && !x.readonly ? <button type="button" className="primary" onClick={onActivate}>设为生效</button> : null}
        <button type="button" disabled={busy} onClick={onTest}>{test?.state === "running" ? "测试中…" : "测试连接"}</button>
        {!x.readonly ? <button type="button" onClick={onEdit}>编辑</button> : null}
        {!x.readonly ? <ConfirmButton label="删除" confirmLabel="确认删除（Key 一并删除）" onConfirm={onDelete} /> : null}
      </div>
      <TestOutput test={test} />
    </div>
  );
}

/** 测试结果：详情和编辑态表单共用。 */
function TestOutput({ test }: { test: TestState | null }) {
  if (test?.state === "done") return <TestResult r={test.r} />;
  if (test?.state === "error") return <p className="banner danger test-fail" role="alert">{test.text}</p>;
  return null;
}
