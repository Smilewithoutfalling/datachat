// U7-7：会话导出的主图用上标记卡改动——storedUi 的推导（phase5「U7-7」第 1–3 条）。
import fixtures from "../generated/chart_fixtures.json";
import { EMPTY_EDIT, parseEdit, parseKindEdit, setEdit, TRANSFER_FIELDS } from "./layer1";
import type { ChartInput } from "./prepare";
import { deriveMarks, storedUi } from "./storedUi";
import { categoryCount, DEFAULT_STORED, designLabel, resolveSwitches } from "./switches";
import { clearPrefs, getPrefs, setPrefs } from "./uiPrefs";

const spec = (id: string) => fixtures.fixtures.find((f) => f.id === id)!.spec as unknown as ChartInput;
afterEach(() => {
  clearPrefs("bar");
  clearPrefs("pie");
});

describe("storedUi（U7-7）", () => {
  it("没有落盘改动：开关 = 设计默认，层 1 = EMPTY_EDIT；柱图带数值标签、饼图不带（第 3 条的行为变化）", () => {
    const bar = storedUi(spec("bar"), "m-none:0");
    expect(bar.kind).toBeNull();
    expect(bar.compact).toBe(false);
    expect(bar.sw).toEqual(resolveSwitches(DEFAULT_STORED, "bar", categoryCount(spec("bar").option as never)));
    expect(bar.edit).toEqual(EMPTY_EDIT);
    expect(designLabel("bar", categoryCount(spec("bar").option as never)).on).toBe(true);
    expect(bar.sw.label).toBe(true);
    expect(storedUi(spec("pie"), "m-none:1").sw.label).toBe(false);
  });
  it("这张图设过标题、柱图偏好开了渐变：两项都进 UiState；换个 editKey 只有图型偏好", () => {
    setEdit("m-own:0", { title: "改过的标题" });
    setPrefs("bar", { ...getPrefs("bar"), gradient: true });
    const a = storedUi(spec("bar"), "m-own:0");
    expect(a.edit?.title).toBe("改过的标题");
    expect(a.sw.gradient).toBe(true);
    const b = storedUi(spec("bar"), "m-own:1");
    expect(b.edit?.title).toBeNull();
    expect(b.sw.gradient).toBe(true);
    setEdit("m-own:0", {});
  });
  it("没有 editKey（直播中的回合）只用图型默认", () => {
    expect(storedUi(spec("bar"), undefined).edit).toEqual(EMPTY_EDIT);
  });
  it("U7-8：这张图的数值标签覆盖优先于图型开关和设计默认；换 editKey 互不影响", () => {
    setEdit("m-lab:0", { label: false });
    expect(storedUi(spec("bar"), "m-lab:0").sw.label).toBe(false);
    expect(storedUi(spec("bar"), "m-lab:1").sw.label).toBe(true);
    setPrefs("bar", { ...getPrefs("bar"), label: false });
    setEdit("m-lab:1", { label: true });
    expect(storedUi(spec("bar"), "m-lab:1").sw.label).toBe(true);
    expect(storedUi(spec("bar"), "m-lab:2").sw.label).toBe(false);
    setEdit("m-lab:2", { label: true });
    expect(storedUi(spec("pie"), "m-lab:2").sw.label).toBe(true);
    for (const k of ["m-lab:0", "m-lab:1", "m-lab:2"]) setEdit(k, {});
  });
});

describe("U7-8：deriveMarks 与 parseEdit", () => {
  it("没有覆盖时等于原推导；覆盖只收布尔；不进图型默认", () => {
    const prefs = { ...DEFAULT_STORED };
    expect(deriveMarks("bar", 6, prefs, {}, {}).sw).toEqual(resolveSwitches(prefs, "bar", 6));
    expect(deriveMarks("bar", 6, prefs, {}, { label: false }).sw.label).toBe(false);
    expect(deriveMarks("pie", 6, prefs, {}, { label: true }).sw.label).toBe(true);
    expect(parseEdit({ label: "yes" })).toEqual({});
    expect(parseEdit({ label: 1 })).toEqual({});
    expect(parseEdit({ label: false })).toEqual({ label: false });
    expect(TRANSFER_FIELDS as readonly string[]).not.toContain("label");
    expect(parseKindEdit({ label: true })).toEqual({});
  });
});
