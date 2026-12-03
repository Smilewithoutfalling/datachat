// #215 第 10 条：role=menu 的键盘约定。打开时焦点进第一项，上下键循环，Home/End，Esc 后焦点回到触发按钮。
import { act, fireEvent, render, screen } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { MoreMenu } from "./ui";

function setup() {
  const a = vi.fn();
  render(<MoreMenu label="数据集操作" items={[{ label: "重命名", onClick: a }, { label: "导出", onClick: () => {} }, { label: "删除数据集", onClick: () => {}, danger: true }]} />);
  const btn = screen.getByRole("button", { name: "数据集操作" });
  act(() => btn.focus());
  fireEvent.click(btn);
  return { btn, a, menu: screen.getByRole("menu", { name: "数据集操作" }) };
}

test("打开时焦点在第一项", () => {
  setup();
  expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "重命名" }));
});

test("上下键循环、Home/End 到首尾", () => {
  const { menu } = setup();
  const item = (n: string) => screen.getByRole("menuitem", { name: n });
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(item("导出"));
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  fireEvent.keyDown(menu, { key: "ArrowDown" });
  expect(document.activeElement).toBe(item("重命名"));
  fireEvent.keyDown(menu, { key: "ArrowUp" });
  expect(document.activeElement).toBe(item("删除数据集"));
  fireEvent.keyDown(menu, { key: "Home" });
  expect(document.activeElement).toBe(item("重命名"));
  fireEvent.keyDown(menu, { key: "End" });
  expect(document.activeElement).toBe(item("删除数据集"));
});

test("Esc 关闭后焦点回到触发按钮", () => {
  const { btn } = setup();
  fireEvent.keyDown(document, { key: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(document.activeElement).toBe(btn);
});

test("选完一项也把焦点还给按钮", () => {
  const { btn, a } = setup();
  fireEvent.click(screen.getByRole("menuitem", { name: "重命名" }));
  expect(a).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(btn);
});
