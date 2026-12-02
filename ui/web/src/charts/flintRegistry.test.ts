// U7-5：会话导出带上字段编辑图——登记表、标记改动判定、离屏取图（phase5「U7-5」第 1、3 条）。
import { flintSnapshots, registerFlint } from "./flintRegistry";

const { fake } = vi.hoisted(() => ({
  fake: {
    initArgs: [] as unknown[][],
    setOption: vi.fn(),
    getDataURL: vi.fn((): string => "data:image/png;base64,AAAA"),
    dispose: vi.fn(),
  },
}));
vi.mock("echarts/core", async (orig) => ({
  ...(await orig<typeof import("echarts/core")>()),
  init: vi.fn((...a: unknown[]) => {
    fake.initArgs.push(a);
    return { setOption: fake.setOption, getDataURL: fake.getDataURL, dispose: fake.dispose };
  }),
}));

const snap = { png: "data:image/png;base64,AAAA", caption: "c" };

describe("字段编辑图登记表（U7-5）", () => {
  it("登记后能取到，注销后取不到；返回 null 的不进导出", () => {
    const off = registerFlint("m1:0", () => snap);
    const off2 = registerFlint("m1:1", () => null);
    expect(flintSnapshots()).toEqual({ m1: { "0": snap } });
    off();
    off2();
    expect(flintSnapshots()).toEqual({});
  });
  it("同键的新登记不会被旧面板的注销误删", () => {
    const offOld = registerFlint("m2:0", () => ({ ...snap, caption: "old" }));
    const offNew = registerFlint("m2:0", () => ({ ...snap, caption: "new" }));
    offOld();
    expect(flintSnapshots().m2["0"].caption).toBe("new");
    offNew();
  });
  it("message id 里带冒号时按最后一个冒号切；序号不是数字或取图抛错的跳过", () => {
    const offs = [
      registerFlint("a:b:2", () => snap),
      registerFlint("m3:x", () => snap),
      registerFlint("m4:0", () => { throw new Error("boom"); }),
    ];
    expect(flintSnapshots()).toEqual({ "a:b": { "2": snap } });
    offs.forEach((f) => f());
  });
});

describe("标记改动判定与离屏取图（U7-5）", async () => {
  const { EMPTY_MARKS, marksDirty, snapshotPng, SNAPSHOT_SIZE } = await import("./FlintEditor");
  const { DEFAULT_STORED } = await import("./switches");
  const t = {
    rows: [{ 城市: "北京", 销量: 30 }, { 城市: "上海", 销量: 42 }],
    fields: [{ name: "城市", type: "Category" as const }, { name: "销量", type: "Quantity" as const }], source: "table" as const,
  };

  it("默认标记不算改过；层 1 有值或开关偏离默认算改过；只剩 colors: undefined 不算", () => {
    expect(marksDirty(EMPTY_MARKS)).toBe(false);
    expect(marksDirty({ sw: DEFAULT_STORED, edit: { colors: undefined } })).toBe(false);
    expect(marksDirty({ sw: DEFAULT_STORED, edit: { title: "x" } })).toBe(true);
    expect(marksDirty({ sw: { ...DEFAULT_STORED, gradient: !DEFAULT_STORED.gradient }, edit: {} })).toBe(true);
  });
  it("离屏 960×540、animation:false、2 倍像素带主题底色，用完 dispose", () => {
    fake.initArgs.length = 0;
    fake.dispose.mockClear();
    const url = snapshotPng(t, "Bar Chart", { x: "城市", y: "销量" }, "sum", "classic", EMPTY_MARKS);
    expect(url).toBe("data:image/png;base64,AAAA");
    expect(fake.initArgs[0][2]).toMatchObject({ renderer: "canvas", ...SNAPSHOT_SIZE });
    const opt = fake.setOption.mock.calls.at(-1)![0] as Record<string, unknown>;
    expect(opt.animation).toBe(false);
    expect(JSON.stringify(opt)).not.toContain("formatter");
    expect(fake.getDataURL).toHaveBeenCalledWith(expect.objectContaining({ type: "png", pixelRatio: 2 }));
    expect(fake.dispose).toHaveBeenCalledTimes(1);
  });
});
