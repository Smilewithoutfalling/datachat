/** U7-5：会话导出带上字段编辑图。打开着的字段编辑面板按 editKey（<message_id>:<图序号>）登记一个取图函数，
 *  会话导出时逐个调用；没改过的返回 null，不进导出。只在内存里，面板关掉（组件卸载）就注销。 */
export type FlintSnapshot = { png: string; caption: string };
type Snap = () => FlintSnapshot | null;

const reg = new Map<string, Snap>();

/** 登记；返回注销函数（只注销自己登记的那个，避免同键的新面板被旧面板的卸载误删）。 */
export function registerFlint(editKey: string, snap: Snap): () => void {
  reg.set(editKey, snap);
  return () => {
    if (reg.get(editKey) === snap) reg.delete(editKey);
  };
}

/** {message_id: {序号: {png, caption}}}，即会话导出请求体的 edited。单张取图失败就跳过这一张。 */
export function flintSnapshots(): Record<string, Record<string, FlintSnapshot>> {
  const out: Record<string, Record<string, FlintSnapshot>> = {};
  for (const [key, snap] of reg) {
    const i = key.lastIndexOf(":");
    const mid = key.slice(0, i), idx = key.slice(i + 1);
    if (i <= 0 || !/^\d+$/.test(idx)) continue;
    let s: FlintSnapshot | null = null;
    try {
      s = snap();
    } catch { /* 这一张不进导出 */ }
    if (s) (out[mid] ??= {})[idx] = s;
  }
  return out;
}
