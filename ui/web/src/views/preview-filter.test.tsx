// 审查第 2 条（S 11-30 选 a）：列值被截断时，「全选 → 应用」会悄悄排除没列出的值对应的行。
// 反例：501 个不同值，后端只列 500 个 → 全选时「应用」必须禁用并说明；取消一个值后可以应用，筛选只含勾选的 499 个。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PreviewTable } from "./PreviewTable";

afterEach(cleanup);

const table = {
  name: "t", filename: "t.csv", encoding: "utf-8", total_rows: 501, total_columns: 1,
  columns: ["编号"], dtypes: ["object"], rows: [["v0"]], bidi_stripped: 0, truncated_cells: 0,
};

function server(truncated: boolean) {
  const values = Array.from({ length: 500 }, (_, i) => ({ value: `v${i}`, count: 1 }));
  const tableView = vi.fn().mockResolvedValue({ ...table, rows: [["v0"]], matched_rows: 1, row_numbers: [1] });
  const c = { columnValues: vi.fn().mockResolvedValue({ rows: 501, distinct: truncated ? 501 : 500, truncated, values }), tableView };
  return { c: c as never, datasetId: "d", tableView };
}

describe("预览表筛选：值被截断时全选不能应用", () => {
  it("501 个值只列 500 个：全选时「应用」禁用并有说明；取消一个后应用，只发勾选的 499 个", async () => {
    const s = server(true);
    render(<PreviewTable table={table as never} server={s} />);
    fireEvent.click(screen.getByRole("button", { name: "编号 列操作" }));
    await waitFor(() => expect(screen.getByText(/501 个不同值/)).toBeTruthy());
    const apply = screen.getByRole("button", { name: "应用" }) as HTMLButtonElement;
    expect(apply.disabled).toBe(true);
    expect(screen.getByTestId("col-trunc-note").textContent).toContain("全选无法覆盖没列出的值");
    fireEvent.click(screen.getByText("v499").closest("label")!.querySelector("input")!);
    expect(apply.disabled).toBe(false);
    expect(screen.queryByTestId("col-trunc-note")).toBeNull();
    fireEvent.click(apply);
    await waitFor(() => expect(s.tableView).toHaveBeenCalledTimes(1));
    const body = s.tableView.mock.calls[0][1] as { filters: Record<string, string[]> };
    expect(body.filters["0"]).toHaveLength(499);
    expect(body.filters["0"]).not.toContain("v499");
  });

  it("没截断时全选可以应用（等于不筛选）", async () => {
    const s = server(false);
    render(<PreviewTable table={table as never} server={s} />);
    fireEvent.click(screen.getByRole("button", { name: "编号 列操作" }));
    await waitFor(() => expect(screen.getByText(/500 个不同值/)).toBeTruthy());
    expect((screen.getByRole("button", { name: "应用" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByTestId("col-trunc-note")).toBeNull();
  });
});

describe("U7-2（#202）：长文本显示 label、回传比较键", () => {
  it("两个显示相同的长文本：菜单里显示两行截断文本，取消其一后回传的是另一个的键", async () => {
    const shown = "长".repeat(200) + "…";
    const values = [
      { value: shown + "#aaaaaaaaaaaaaaaa", label: shown, count: 1 },
      { value: shown + "#bbbbbbbbbbbbbbbb", label: shown, count: 1 },
      { value: "短", label: "短", count: 1 },
    ];
    const tableView = vi.fn().mockResolvedValue({ ...table, rows: [["x"]], matched_rows: 1, row_numbers: [1] });
    const c = { columnValues: vi.fn().mockResolvedValue({ rows: 3, distinct: 3, truncated: false, values }), tableView };
    render(<PreviewTable table={table as never} server={{ c: c as never, datasetId: "d" }} />);
    fireEvent.click(screen.getByRole("button", { name: "编号 列操作" }));
    await waitFor(() => expect(screen.getAllByText(shown)).toHaveLength(2));
    expect(screen.queryByText(/#aaaa/)).toBeNull();
    fireEvent.click(screen.getAllByText(shown)[0].closest("label")!.querySelector("input")!);
    fireEvent.click(screen.getByRole("button", { name: "应用" }));
    await waitFor(() => expect(tableView).toHaveBeenCalledTimes(1));
    const body = tableView.mock.calls[0][1] as { filters: Record<string, string[]> };
    expect(new Set(body.filters["0"])).toEqual(new Set([shown + "#bbbbbbbbbbbbbbbb", "短"]));
  });
});
