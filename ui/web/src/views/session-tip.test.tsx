// 原型 Genie 外壳（phase5 已定第 2 条）：悬停对话行 450 ms 弹信息卡；视口窄于 720 px 不弹。
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionRow } from "./Shell";

const s = { id: "s1", title: "销量分析", dataset_id: "d1", created_at: "2026-11-30T00:00:00Z", updated_at: "2026-11-30T00:00:00Z" };
const noop = () => {};
const row = () => render(<ul><SessionRow s={s as never} active={false} dsName="stores.csv" onOpen={noop} onRename={noop} onDelete={noop} onExport={noop} /></ul>);

beforeEach(() => vi.useFakeTimers());
afterEach(() => (cleanup(), vi.useRealTimers()));

describe("对话行悬停信息卡", () => {
  it("宽屏：449 ms 还没有，450 ms 出现；移开就消失", () => {
    Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
    row();
    const target = screen.getByText("销量分析").closest("button")!;
    fireEvent.mouseEnter(target);
    act(() => vi.advanceTimersByTime(449));
    expect(screen.queryByRole("tooltip")).toBeNull();
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByRole("tooltip").textContent).toContain("stores.csv");
    fireEvent.mouseLeave(target);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
  it("窄屏（719 px）不弹", () => {
    Object.defineProperty(window, "innerWidth", { value: 719, configurable: true });
    row();
    fireEvent.mouseEnter(screen.getByText("销量分析").closest("button")!);
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});
