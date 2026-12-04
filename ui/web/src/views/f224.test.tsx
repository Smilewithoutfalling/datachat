// #224：读坏的数据集记在本机，新开窗口的首页也不把它当默认数据集（DEVLOG [257] 局限）。
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vitest";
import { Api } from "../api";
import { client } from "../client";
import { fakeBackend } from "../fakeBackend";
import type { KeyStatus } from "../types";
import { loadFailed, Shell } from "./Shell";

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const KEY = { configured: true, source: "keyring" } as KeyStatus;
const ds = (id: string, name: string) => ({ id, name, created_at: "Tue 2026-12-01 8:00 AM CST (UTC+08:00)", files: [{ filename: name, size: 1, sha256: id }] });
const late = (id: string, dsId: string) => ({ id, dataset_id: dsId, agent: "workflow", title: id, created_at: "t", updated_at: "Mon 2026-11-30 8:00 AM CST (UTC+08:00)" });

function open(routes: Record<string, unknown>) {
  const be = fakeBackend({ "GET /settings/api-key": KEY, "GET /sessions": [late("s1", "old")], ...routes });
  render(<Shell c={client(new Api("t", be.fetchImpl))} initialKey={KEY} desktop={false} />);
  return be;
}
const picker = async () => within(await screen.findByTestId("genie-home")).getByRole("combobox", { name: "数据集" }) as HTMLSelectElement;

test("新开窗口：最新一份上次读坏过（本机记着），默认选下一份，且不为此读文件", async () => {
  localStorage.setItem("datachat.failedDatasets", JSON.stringify({ bad: "empty.csv：文件是空的" }));
  const be = open({ "GET /datasets": [ds("bad", "empty.csv"), ds("ok", "销量.csv"), ds("old", "旧.csv")] });
  const pick = await picker();
  await waitFor(() => expect(pick.value).toBe("ok"));
  expect([...pick.options].map((o) => o.value)).not.toContain("bad");
  expect(be.calls.some((c) => c.path.startsWith("/datasets/"))).toBe(false);
});

test("全部读坏过：首页不预选，给上传卡", async () => {
  localStorage.setItem("datachat.failedDatasets", JSON.stringify({ bad: "坏", old: "坏" }));
  open({ "GET /datasets": [ds("bad", "empty.csv"), ds("old", "旧.csv")] });
  const home = await screen.findByTestId("genie-home");
  await waitFor(() => expect(within(home).queryByRole("combobox", { name: "数据集" })).toBeNull());
  expect(within(home).getByText("拖入文件到此处")).toBeTruthy();
});

test("上传读坏的文件会记进本机；数据集删掉后从记录里清掉", async () => {
  const up = ds("bad", "empty.csv");
  let list: unknown[] = [];
  open({
    "GET /datasets": () => list,
    "POST /datasets": () => ((list = [up]), { ...up, error: "empty.csv：文件是空的", summary: "", tables: {}, preview: { rows: 20, dicts: [], tables: [{ name: "empty", filename: "empty.csv", error: "文件是空的" }] } }),
    "GET /datasets/bad/notes": [],
    "GET /settings": { model: "m", base_url: "", timeout: 60 },
    "GET /connections": { active: null, items: [] },
  });
  const input = (await screen.findAllByLabelText("选择 CSV 文件"))[0] as HTMLInputElement;
  fireEvent.change(input, { target: { files: [new File([""], "empty.csv", { type: "text/csv" })] } });
  await act(async () => fireEvent.click(await screen.findByRole("button", { name: "上传" })));
  await waitFor(() => expect(loadFailed()).toEqual({ bad: "empty.csv：文件是空的" }));
  cleanup();
  list = [];
  open({ "GET /datasets": () => list });
  await screen.findByTestId("genie-home");
  await waitFor(() => expect(localStorage.getItem("datachat.failedDatasets")).toBeNull());
});

test("本机记录坏了（不是 JSON / 不是对象 / 值不是字符串）一律当没有", () => {
  for (const v of ["{", "[1]", "null", JSON.stringify({ a: 1, b: "x" })]) {
    localStorage.setItem("datachat.failedDatasets", v);
    expect(loadFailed()).toEqual(v.includes("\"b\"") ? { b: "x" } : {});
  }
});
