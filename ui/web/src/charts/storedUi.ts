/** U7-7：一张主图「已落盘」的标记状态 → UiState。屏幕（EChart）和会话导出（Shell.exportSession）共用这一处推导，
 *  免得两边漂移（phase5「U7-7」第 1、2 条）。
 *  开关：按图型存的偏好，label 没碰过时走设计默认（P2-18）；层 1：图型默认 ← 这张图自己设过的字段。
 *  U7-8：数值标签另有每张图的覆盖（edit.label），优先于图型开关。 */
import { getEdit, getKindEdit, type Edit, type EditPatch, type KindEdit, resolveEdit } from "./layer1";
import type { ChartInput, Option, UiState } from "./prepare";
import { asKind, categoryCount, type Kind, resolveSwitches, type StoredSwitches, type Switches } from "./switches";
import { getPrefs } from "./uiPrefs";

export function deriveMarks(kind: Kind, cats: number, prefs: StoredSwitches, kindEdit: KindEdit, own: EditPatch): { sw: Switches; edit: Edit } {
  const sw = resolveSwitches(prefs, kind, cats);
  const edit = resolveEdit(kindEdit, own);
  // U7-8：这张图的覆盖 > 图型开关 > 设计默认
  return { sw: edit.label === null ? sw : { ...sw, label: edit.label }, edit };
}

/** 会话导出用：图型取后端图型（换图型不持久化，刷新也回到后端图型），compact 关（导出画布 960×540）。 */
export function storedUi(spec: ChartInput, editKey: string | undefined): UiState {
  const kind = asKind(spec.kind) ?? "bar";
  const cats = categoryCount(spec.option as Option);
  return { kind: null, ...deriveMarks(kind, cats, getPrefs(kind), getKindEdit(kind), getEdit(editKey)), compact: false };
}
