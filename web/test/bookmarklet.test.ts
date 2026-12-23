// 书签和学旅页面之间的交接（bookmarklet.src.js 的 sjConnect / sjRun）：
// 从学旅打开的教务标签 → 交回原来的学旅标签并关掉自己；自己打开的教务页面 → 新开学旅导入页。
// 用假的 window / document 跑真正的书签源码；浏览器里的跨标签行为（opener 能否跨过统一身份认证保留、关标签后回到哪）只能真机验证。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BOOKMARK_VERSION } from "../src/import/bookmarklet";
import raw from "../src/import/bookmarklet.src.js?raw";

const ORIGIN = "https://study.example";
const source = raw.replaceAll("__STUDY_JOURNEY_ORIGIN__", ORIGIN);

interface Sent { data: { type: string; bv?: number; message?: string; payload?: unknown }; origin: string }

/** 一个假的学旅窗口：记下收到的消息；answer 时对 sj-hello 回 sj-ready */
function studyWindow(env: Env, answer: boolean) {
  const win = {
    sent: [] as Sent[],
    closed: false,
    focus: vi.fn(),
    postMessage(data: Sent["data"], origin: string) {
      win.sent.push({ data, origin });
      if (answer && data.type === "sj-hello") setTimeout(() => env.receive(win, { type: "sj-ready" }), 10);
    },
  };
  return win;
}

type StudyWindow = ReturnType<typeof studyWindow>;

interface Env {
  receive(source: unknown, data: unknown, origin?: string): void;
  tip(): string;
  tipButtons(): { textContent: string; onclick(): void }[];
  window: { opener: StudyWindow | null; open: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> };
  run(fetchImpl: () => Promise<unknown>): void;
  connect(): Promise<{ win: unknown; back: boolean }>;
}

function makeEnv(): Env {
  const listeners: ((e: unknown) => void)[] = [];
  let box: { children: { textContent: string; onclick(): void }[] } | null = null;
  const element = () => {
    const el = {
      id: "", style: {} as Record<string, string>, textContent: "", type: "", onclick: () => {},
      children: [] as { textContent: string; onclick(): void }[],
      setAttribute() {},
      appendChild(c: { textContent: string; onclick(): void }) { el.children.push(c); },
      remove() { box = null; },
    };
    Object.defineProperty(el, "textContent", {
      get: () => el.children.map((c) => c.textContent).join(""),
      set: (v: string) => { if (v === "") el.children = []; else el.children = [{ textContent: v, onclick() {} }]; },
    });
    return el;
  };
  const document = {
    getElementById: () => box,
    createElement: element,
    querySelector: () => null,
    querySelectorAll: () => [],
    body: { appendChild(b: typeof box) { box = b; } },
  };
  const env = {} as Env;
  const win = { opener: null as StudyWindow | null, open: vi.fn(), close: vi.fn() };
  const fakeDoc = { querySelector: () => null, querySelectorAll: () => [] };
  let fetchImpl: () => Promise<unknown> = () => Promise.reject(new Error("no fetch"));
  const fns = new Function(
    "window", "document", "location", "addEventListener", "removeEventListener", "fetch", "DOMParser", "alert",
    `${source}\nreturn { sjRun, sjConnect };`,
  )(
    win, document, { hostname: "jwxt.zuel.edu.cn" },
    (_: string, fn: (e: unknown) => void) => listeners.push(fn),
    (_: string, fn: (e: unknown) => void) => listeners.splice(listeners.indexOf(fn), 1),
    () => fetchImpl(),
    class { parseFromString() { return fakeDoc; } },
    () => { throw new Error("不应该再用 alert"); },
  ) as { sjRun(): void; sjConnect(origin: string): Promise<{ win: unknown; back: boolean }> };
  Object.assign(env, {
    window: win,
    receive: (source: unknown, data: unknown, origin = ORIGIN) => [...listeners].forEach((fn) => fn({ source, data, origin })),
    tip: () => (box ? box.children[0]?.textContent ?? "" : ""),
    tipButtons: () => (box ? box.children.slice(1) : []),
    run: (f: () => Promise<unknown>) => { fetchImpl = f; fns.sjRun(); },
    connect: () => fns.sjConnect(ORIGIN),
  });
  return env;
}

const okPage = () => Promise.resolve({ ok: true, text: () => Promise.resolve("<html></html>") });

describe("书签找接收数据的学旅页面", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("从学旅打开的教务标签：问 opener，它回应就交回原标签", async () => {
    const env = makeEnv();
    const study = studyWindow(env, true);
    env.window.opener = study;
    const found = env.connect();
    await vi.advanceTimersByTimeAsync(20);
    await expect(found).resolves.toEqual({ win: study, back: true });
    expect(study.sent[0]).toEqual({ data: { type: "sj-hello" }, origin: ORIGIN });
    expect(env.window.open).not.toHaveBeenCalled();
  });

  it("没有 opener：当场新开学旅导入页，等它回应", async () => {
    const env = makeEnv();
    const popup = studyWindow(env, false);
    env.window.open.mockReturnValue(popup);
    const found = env.connect();
    expect(env.window.open).toHaveBeenCalledWith(`${ORIGIN}/import?from=jwxt`, "study-journey-import");
    env.receive(popup, { type: "sj-ready" });
    await expect(found).resolves.toEqual({ win: popup, back: false });
  });

  it("opener 不是学旅（没人回应）：悬浮框里给「打开学旅」按钮，点了才新开", async () => {
    const env = makeEnv();
    env.window.opener = studyWindow(env, false);
    const popup = studyWindow(env, false);
    env.window.open.mockReturnValue(popup);
    const found = env.connect();
    await vi.advanceTimersByTimeAsync(1600);
    expect(env.window.open).not.toHaveBeenCalled();
    expect(env.tip()).toContain("没找到原来的学旅页面");
    env.tipButtons().find((b) => b.textContent === "打开学旅")!.onclick();
    expect(env.window.open).toHaveBeenCalledTimes(1);
    env.receive(popup, { type: "sj-ready" });
    await expect(found).resolves.toEqual({ win: popup, back: false });
  });

  it("别的网站发来的 sj-ready 不算", async () => {
    const env = makeEnv();
    const study = studyWindow(env, false);
    env.window.opener = study;
    let settled = false;
    void env.connect().then(() => { settled = true; });
    env.receive(study, { type: "sj-ready" }, "https://evil.example");
    await vi.advanceTimersByTimeAsync(100);
    expect(settled).toBe(false);
  });
});

describe("书签读完以后", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("交回原标签：先发 sj-start，再发数据，然后关掉教务标签", async () => {
    const env = makeEnv();
    const study = studyWindow(env, true);
    env.window.opener = study;
    env.run(okPage);
    await vi.advanceTimersByTimeAsync(2000);
    expect(study.sent.map((m) => m.data.type)).toEqual(["sj-hello", "sj-start", "sj-jwxt"]);
    expect(study.sent[2]!.data.bv).toBe(BOOKMARK_VERSION);
    expect(study.sent.every((m) => m.origin === ORIGIN)).toBe(true);
    expect(env.window.close).toHaveBeenCalledTimes(1);
  });

  it("没登录（读页面失败）：把错误交给学旅，教务标签不关，悬浮框说明原因", async () => {
    const env = makeEnv();
    const study = studyWindow(env, true);
    env.window.opener = study;
    env.run(() => Promise.reject(new TypeError("Failed to fetch")));
    await vi.advanceTimersByTimeAsync(2000);
    const last = study.sent.at(-1)!.data;
    expect(last.type).toBe("sj-jwxt-error");
    expect(last.message).toContain("登录");
    expect(env.window.close).not.toHaveBeenCalled();
    expect(env.tip()).toContain("登录");
  });

  it("新开的学旅窗口：发完数据不关教务页面", async () => {
    const env = makeEnv();
    const popup = studyWindow(env, false);
    env.window.open.mockReturnValue(popup);
    env.run(okPage);
    env.receive(popup, { type: "sj-ready" });
    await vi.advanceTimersByTimeAsync(2000);
    expect(popup.sent.map((m) => m.data.type)).toEqual(["sj-start", "sj-jwxt"]);
    expect(env.window.close).not.toHaveBeenCalled();
    expect(env.tip()).toContain("请到学旅窗口确认导入");
  });
});

it.each([
  ["2026-2027-2", ["2024-2025-1", "2025-2026-2", "2026-2027-1", "2027-2028-1"]], // 默认显示下学期：本学期在「之前」里读到
  ["2026-2027-1", ["2024-2025-1", "2025-2026-2", "2026-2027-2"]], // 还没切过去：多读后面一个学期，再往后的不读
])("课表页默认显示 %s 时，另外读入学以来的每个学期和后面一个学期", (current, expected) => {
  const options = ["2027-2028-1", "2026-2027-2", "2026-2027-1", "2025-2026-2", "2024-2025-1", "2023-2024-1", ""].map((value) => ({ value }));
  const timetable = { querySelector: () => ({ value: current }), querySelectorAll: () => options };
  const { sjOtherSemesters } = new Function(`${source}\nreturn { sjOtherSemesters };`)() as {
    sjOtherSemesters(doc: unknown, year: number): string[];
  };
  expect(sjOtherSemesters(timetable, 2024)).toEqual(expected);
});
