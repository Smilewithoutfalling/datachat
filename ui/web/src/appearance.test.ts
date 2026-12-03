// 深色模式（DEVLOG [259]）：外观本机存储、跟随系统、写到 <html data-theme>。
import { afterEach, expect, test, vi } from "vitest";
import { getAppearance, resolved, setAppearance, startAppearance } from "./appearance";

function mockMedia(dark: boolean) {
  const ls: Array<() => void> = [];
  const m = { matches: dark, addEventListener: (_: string, f: () => void) => ls.push(f) };
  vi.stubGlobal("matchMedia", () => m);
  window.matchMedia = (() => m) as never;
  return { m, fire: () => ls.forEach((f) => f()) };
}
afterEach(() => { localStorage.clear(); vi.unstubAllGlobals(); delete document.documentElement.dataset.theme; });

test("默认跟随系统：系统深色 → dark，系统切回浅色时跟着变", () => {
  const { m, fire } = mockMedia(true);
  expect(getAppearance()).toBe("system");
  startAppearance();
  expect(document.documentElement.dataset.theme).toBe("dark");
  m.matches = false;
  fire();
  expect(document.documentElement.dataset.theme).toBe("light");
});

test("手动选深色 / 浅色：立即生效并存本机；选回跟随系统时清掉存储", () => {
  mockMedia(false);
  setAppearance("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  expect(localStorage.getItem("datachat.appearance")).toBe("dark");
  expect(resolved()).toBe("dark");
  setAppearance("system");
  expect(localStorage.getItem("datachat.appearance")).toBeNull();
  expect(document.documentElement.dataset.theme).toBe("light");
  localStorage.setItem("datachat.appearance", "bogus");
  expect(getAppearance()).toBe("system");
});
