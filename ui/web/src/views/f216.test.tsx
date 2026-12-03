// #216：宽表表头 roving tabindex；首页默认数据集选最近动过的；会话输入框 Enter 发送（与首页一致）。
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Api } from "../api";
import { client } from "../client";
import { fakeBackend, sseStream } from "../fakeBackend";
import type { KeyStatus } from "../types";
import { PreviewTable } from "./PreviewTable";
import { SessionView } from "./SessionView";
import { Shell } from "./Shell";

afterEach(cleanup);

test("表头列操作按钮只有一个在 Tab 序列里，左右键 / Home / End 在列间移动", () => {
  const table = { name: "t", filename: "t.csv", encoding: "utf-8", total_rows: 1, total_columns: 3, columns: ["甲", "乙", "丙"],
    dtypes: ["object", "int64", "object"], rows: [["a", 1, "c"]], bidi_stripped: 0, truncated_cells: 0 };
  render(<PreviewTable table={table as never} />);
  const btns = ["甲", "乙", "丙"].map((n) => screen.getByRole("button", { name: `${n} 列操作` }));
  expect(btns.map((b) => b.tabIndex)).toEqual([0, -1, -1]);
  btns[0].focus();
  fireEvent.keyDown(btns[0], { key: "ArrowRight" });
  expect(document.activeElement).toBe(btns[1]);
  expect(btns.map((b) => b.tabIndex)).toEqual([-1, 0, -1]);
  fireEvent.keyDown(btns[1], { key: "End" });
  expect(document.activeElement).toBe(btns[2]);
  fireEvent.keyDown(btns[2], { key: "ArrowRight" });
  expect(document.activeElement).toBe(btns[2]);
  fireEvent.keyDown(btns[2], { key: "Home" });
  expect(document.activeElement).toBe(btns[0]);
});

const KEY = { configured: true, source: "keyring" } as KeyStatus;
const ds = (id: string, name: string, created_at = "2026-12-01T00:00:00Z") => ({ id, name, created_at, files: [{ filename: name, size: 1, sha256: id }] });

function home(sessions: unknown[]) {
  const be = fakeBackend({
    "GET /datasets": [ds("bad", "empty.csv"), ds("ok", "销量.csv"), ds("old", "旧.csv")],
    "GET /sessions": sessions,
    "GET /settings/api-key": KEY,
  });
  render(<Shell c={client(new Api("t", be.fetchImpl))} initialKey={KEY} desktop={false} />);
  return be;
}
const sess = (id: string, dsId: string, updated_at = "2026-12-02T00:00:00Z") => ({ id, dataset_id: dsId, agent: "workflow", title: id, created_at: "t", updated_at });

test("首页默认数据集：最近一次对话比最新上传更晚时选对话用的那份（列表已按更新时间倒序），不为此读任何文件", async () => {
  const be = home([sess("s2", "ok"), sess("s1", "old")]);
  const pick = within(await screen.findByTestId("genie-home")).getByRole("combobox", { name: "数据集" }) as HTMLSelectElement;
  await waitFor(() => expect(pick.value).toBe("ok"));
  expect(be.calls.some((c) => c.path.startsWith("/datasets/"))).toBe(false);
});

test("首页默认数据集：没有对话、或最新上传比最近对话更晚时选最新上传的", async () => {
  home([sess("s1", "ok", "2026-11-30T00:00:00Z")]);
  const pick = within(await screen.findByTestId("genie-home")).getByRole("combobox", { name: "数据集" }) as HTMLSelectElement;
  await waitFor(() => expect(pick.value).toBe("bad"));
});

test("会话输入框：Enter 发送，Shift + Enter 和输入法组字中的 Enter 不发送", async () => {
  const SESSION = { id: "s1", dataset_id: "d1", agent: "workflow", title: "t", created_at: "t", updated_at: "t" };
  const sse = sseStream("a1");
  const be = fakeBackend({ "GET /sessions/s1": { ...SESSION, messages: [] }, "POST /sessions/s1/messages": () => sse.response() });
  render(<SessionView c={client(new Api("t", be.fetchImpl))} id="s1" datasetName="销量" onChanged={() => {}} onDeleted={() => {}} />);
  const box = await screen.findByLabelText("提问");
  fireEvent.change(box, { target: { value: "各城市销量" } });
  fireEvent.keyDown(box, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(box, { key: "Enter", isComposing: true });
  expect(be.calls.some((c) => c.method === "POST")).toBe(false);
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(be.calls.filter((c) => c.method === "POST" && c.path === "/sessions/s1/messages")).toHaveLength(1));
});
