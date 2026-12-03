// 深色模式（DEVLOG [259]）：外观只存本机（localStorage），不进后端设置。
// 「跟随系统」按 prefers-color-scheme，系统切换时跟着变。结果写到 <html data-theme="light|dark">，样式只认这一个属性。
export type Appearance = "system" | "light" | "dark";
const KEY = "datachat.appearance";
const media = () => (typeof window !== "undefined" && window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null);

export function getAppearance(): Appearance {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function resolved(a: Appearance = getAppearance()): "light" | "dark" {
  return a === "system" ? (media()?.matches ? "dark" : "light") : a;
}

function paint() {
  document.documentElement.dataset.theme = resolved();
}

export function setAppearance(a: Appearance) {
  try {
    if (a === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, a);
  } catch {
    // 存不进去（隐私模式等）：本次照样生效
  }
  paint();
}

let started = false;
/** 启动时调用一次（main.tsx，渲染之前，避免先白后黑闪一下）。 */
export function startAppearance() {
  paint();
  if (started) return;
  started = true;
  media()?.addEventListener?.("change", paint);
}
