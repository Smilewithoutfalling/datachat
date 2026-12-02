// U7-7：exportSession 给每张主图传 storedUi(spec, "<message_id>:<序号>")，不再是 DEFAULT_UI；后端已有 PNG 的图不重画。
import fixtures from "../generated/chart_fixtures.json";
import type { Client } from "../client";
import { setEdit } from "../charts/layer1";
import { storedUi } from "../charts/storedUi";
import { exportSession } from "./Shell";

const { calls } = vi.hoisted(() => ({ calls: [] as unknown[][] }));
vi.mock("../charts/exportPng", async (orig) => ({
  ...(await orig<typeof import("../charts/exportPng")>()),
  exportPng: vi.fn((...a: unknown[]) => (calls.push(a), "data:image/png;base64,AAAA")),
}));

const bar = fixtures.fixtures.find((f) => f.id === "bar")!.spec;
const pie = fixtures.fixtures.find((f) => f.id === "pie")!.spec;

test("exportSession：每张主图的 ui = storedUi(spec, editKey)，含这张图设过的标题", async () => {
  setEdit("m1:1", { title: "我改的标题" });
  const sent: unknown[] = [];
  const c = {
    session: async () => ({ id: "s", title: "t", messages: [
      { id: "m1", role: "assistant", result: { charts: [{ png: "x.png", option: bar }, { png: null, option: bar }, { png: null, option: pie }] } },
    ] }),
    exportSessionFile: async (_id: string, charts: unknown, edited: unknown) => (sent.push(charts, edited), new Blob(["<html></html>"])),
  } as unknown as Client;
  URL.createObjectURL = vi.fn(() => "blob:x");
  URL.revokeObjectURL = vi.fn();
  expect(await exportSession(c, "s")).toBe("已导出为 HTML");
  expect(calls).toHaveLength(2); // 第 0 张后端已有 PNG，不重画
  expect(calls[0][1]).toEqual(storedUi(bar as never, "m1:1"));
  expect((calls[0][1] as { edit: { title: string } }).edit.title).toBe("我改的标题");
  expect(calls[1][1]).toEqual(storedUi(pie as never, "m1:2"));
  expect(Object.keys((sent[0] as Record<string, object>).m1)).toEqual(["1", "2"]);
  setEdit("m1:1", {});
});
