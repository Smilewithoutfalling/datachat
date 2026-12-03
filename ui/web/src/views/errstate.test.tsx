// 报错态补测（DEVLOG [258]）：fetch 本身失败时给中文说法；提问没发出去时问题放回输入框。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { Api, NETWORK_MSG } from "../api";
import { client } from "../client";
import { fakeBackend } from "../fakeBackend";
import { SessionView } from "./SessionView";

afterEach(cleanup);
const SESSION = { id: "s1", dataset_id: "d1", agent: "workflow", title: "t", created_at: "t", updated_at: "t" };

test("fetch 失败（本地服务没在跑）：抛中文说法，不是 Failed to fetch；AbortError 照旧", async () => {
  const down = (async () => { throw new TypeError("Failed to fetch"); }) as unknown as typeof fetch;
  await expect(new Api("t", down).json("/sessions")).rejects.toThrow(NETWORK_MSG);
  const abort = (async () => { throw new DOMException("x", "AbortError"); }) as unknown as typeof fetch;
  await expect(new Api("t", abort).json("/sessions")).rejects.toMatchObject({ name: "AbortError" });
});

test("提问发不出去：显示中文报错，问题放回输入框", async () => {
  const be = fakeBackend({ "GET /sessions/s1": { ...SESSION, messages: [] } });
  const f = (async (i: RequestInfo | URL, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "POST") throw new TypeError("Failed to fetch");
    return be.fetchImpl(i, init);
  }) as typeof fetch;
  render(<SessionView c={client(new Api("t", f))} id="s1" datasetName="销量" onChanged={() => {}} onDeleted={() => {}} />);
  const box = (await screen.findByLabelText("提问")) as HTMLTextAreaElement;
  fireEvent.change(box, { target: { value: "各城市销量" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("连不上 datachat 本地服务"));
  expect(box.value).toBe("各城市销量");
  expect(screen.queryByText(/Failed to fetch/)).toBeNull();
});

test("读屏播报：发出后播报「正在分析」，结束按库里的 status 播报", async () => {
  const { sseStream } = await import("../fakeBackend");
  const sse = sseStream("a1");
  let messages: unknown[] = [];
  const be = fakeBackend({
    "GET /sessions/s1": () => ({ ...SESSION, messages }),
    "POST /sessions/s1/messages": () => sse.response(),
  });
  render(<SessionView c={client(new Api("t", be.fetchImpl))} id="s1" datasetName="销量" onChanged={() => {}} onDeleted={() => {}} />);
  const box = await screen.findByLabelText("提问");
  fireEvent.change(box, { target: { value: "各城市销量" } });
  fireEvent.keyDown(box, { key: "Enter" });
  await waitFor(() => expect(screen.getByTestId("sr-announce").textContent).toBe("正在分析"));
  messages = [
    { id: "u1", role: "user", content: "各城市销量", status: "ok", created_at: "t" },
    { id: "a1", role: "assistant", content: "", status: "error", created_at: "t", result: null },
  ];
  sse.end();
  await waitFor(() => expect(screen.getByTestId("sr-announce").textContent).toBe("分析失败"));
});
