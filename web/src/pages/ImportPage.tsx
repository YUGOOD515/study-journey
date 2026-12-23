// 导入页（也是还没有数据时的首页）。流程（移植自 Flask 版 import.html + import.js + _import_preview.html）：
//   1. 同学把「导入教务数据」拖到书签栏（只需一次）；
//   2. 点「去教务系统登录」：这个页面自己打开教务标签（保留 opener），同学登录后在教务页面上点书签；
//   3. 书签以同学自己的身份读培养方案执行计划、成绩、学业完成情况、课表、学籍，用 postMessage 交回这个页面（只认 jwxt.zuel.edu.cn 发来的），
//      然后关掉教务标签，浏览器回到这里；不是从这里打开的教务页面，书签会新开一个 /import?from=jwxt 来接收（见 bookmarklet.src.js 的 sjConnect）；
//   4. 这里在浏览器里生成培养方案和修读记录，先给同学看预览（培养方案有问题时说明怎么办），确认后存进 IndexedDB。
// 教务数据从头到尾不经过学旅的服务器。另外可以用之前下载的备份文件恢复。
// 培养方案外的课，学分按课程号查学旅自己的开课库（courses.json），不从教务网页上猜；查不到的列出来让同学手填。
// 教务页面读不到的课（微专业、辅修、学分认定……）可以在预览里用 AI 补录（import/AiSupplement.tsx），只有这一步会经过学旅的服务器。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { moduleVersion, stage } from "../domain/calendar";
import { formatCredits } from "../domain/format";
import { applyImport, buildImportPlan, countStatus, missingFromUpcoming, NOTE_PENDING, type ImportPlan, type ImportedRecord, type UnresolvedCourse } from "../domain/jwxt";
import { withAiRecords } from "../domain/ai-import";
import { courseFinder } from "../domain/offerings";
import type { Course, Term } from "../domain/types";
import { loadCourseIndex, publishedSemesters } from "../app/offerings";
import prerequisites from "../data/prerequisites.json";
import { BOOKMARK_VERSION, bookmarkletHref, JWXT_LOGIN, JWXT_ORIGIN } from "../import/bookmarklet";
import { navigate } from "../app/router";
import { droppedMessage, useStore } from "../app/store";
import { parseBackup } from "../storage/db";
import { buttonClass, Icon } from "../ui/ui";
import { TURNSTILE_SITEKEY } from "../app/ai";
import { AiSupplement } from "./import/AiSupplement";

type Phase =
  | { kind: "idle" }
  | { kind: "login" } // 已经打开教务系统，等同学登录后点书签
  | { kind: "reading" } // 书签正在读教务页面
  | { kind: "preview"; plan: ImportPlan }
  | { kind: "error"; message: string };

/** 预览里的一行：一条修读记录，或者它之前没通过的某一次 */
interface Row { course: Course; term: Term; status: ImportedRecord["status"]; score: number | null; note: string | null; attempt: boolean }

const sum = (rows: Row[]) => rows.reduce((s, r) => s + r.course.credits, 0);
const scoreText = (score: number) => formatCredits(Math.round(score * 10) / 10);

/** 教务数据 → 导入预览。先拿课程索引（只下载一次），按同学的年级选开课表里的模块归属。 */
async function planFrom(payload: unknown): Promise<ImportPlan> {
  const [index, published] = await Promise.all([loadCourseIndex(), publishedSemesters()]);
  const year = (payload as { student?: { enrollment_year?: unknown } } | null)?.student?.enrollment_year;
  const findOffered = index && typeof year === "number" ? courseFinder(index, moduleVersion(year)) : undefined;
  return buildImportPlan(payload, { prerequisites, findOffered, isPublished: (semester) => published.has(semester) });
}

export function ImportPage({ welcome }: { welcome: boolean }) {
  const { state, replace, setFlash } = useStore();
  // 书签新开的接收页（同学不是从学旅打开的教务页面，或者用的是旧书签）
  const fromJwxt = useMemo(() => new URLSearchParams(location.search).has("from") && Boolean(window.opener), []);
  const [phase, setPhase] = useState<Phase>(fromJwxt ? { kind: "reading" } : { kind: "idle" });
  // 旧书签导完会多开一个学旅页面（没有 bv）、读不到还没切过去的下学期课表（bv 2），提醒同学重新拖一次
  const [oldBookmark, setOldBookmark] = useState(false);
  const [dragHint, setDragHint] = useState(false);
  const [onPhone, setOnPhone] = useState(isPhone);
  const href = useMemo(() => bookmarkletHref(location.origin), []);
  const fileInput = useRef<HTMLInputElement>(null);

  // 只在开发环境：/import?dev-payload 用测试数据（test/golden/jwxt-payload.json）走一遍预览，生产构建里这段会被删掉。
  // /import?dev-payload=next 模拟下学期课表已经公布：课表页默认显示下学期，原来的课表变成之前学期里的一项
  useEffect(() => {
    const dev = import.meta.env.DEV ? new URLSearchParams(location.search).get("dev-payload") : null;
    if (dev === null) return;
    fetch("/test/golden/jwxt-payload.json")
      .then((r) => r.json())
      .then((raw) => dev !== "next" ? raw : {
        ...raw, semester: "2026-2027-2", sections: [{ code: "B0300490", name: "", seq: "2", attr: "必修" }],
        history: [{ semester: "2025-2026-2", codes: ["LG1880040", "B0600052", "B0601320"] }, { semester: raw.semester, codes: raw.sections.map((s: { code: string }) => s.code), courses: raw.sections }],
      })
      .then(planFrom)
      .then((plan) => setPhase({ kind: "preview", plan }))
      .catch((err) => setPhase({ kind: "error", message: String(err) }));
  }, []);

  // 接收教务页面上的书签发来的消息（只认 jwxt.zuel.edu.cn）：
  // sj-hello → 回 sj-ready，表示数据交给这里；sj-start → 开始读取；sj-jwxt / sj-jwxt-error → 结果
  useEffect(() => {
    let received = false;
    const onMessage = (e: MessageEvent) => {
      const data = e.data as { type?: unknown; bv?: unknown; payload?: unknown; message?: unknown } | null;
      if (e.origin !== JWXT_ORIGIN || !data || typeof data !== "object") return;
      if (data.type === "sj-hello") {
        (e.source as Window | null)?.postMessage({ type: "sj-ready" }, JWXT_ORIGIN);
      } else if (data.type === "sj-start") {
        setPhase({ kind: "reading" });
      } else if (data.type === "sj-jwxt") {
        received = true;
        setOldBookmark(!(Number(data.bv) >= BOOKMARK_VERSION));
        planFrom(data.payload)
          .then((plan) => setPhase({ kind: "preview", plan }))
          .catch((err) => setPhase({ kind: "error", message: err instanceof Error ? err.message : "读取教务数据失败。" }));
      } else if (data.type === "sj-jwxt-error") {
        received = true;
        setPhase({ kind: "error", message: String(data.message || "读取教务数据失败。") });
      }
    };
    addEventListener("message", onMessage);
    if (!fromJwxt) return () => removeEventListener("message", onMessage);

    // 书签新开的接收页：一直告诉教务页面「准备好了」，直到收到数据（旧书签也靠这个）
    let tries = 0;
    const ping = setInterval(() => {
      if (received || ++tries > 120) {
        clearInterval(ping);
        if (!received) setPhase({ kind: "error", message: "没有收到教务系统的数据。请回到教务页面，确认已经登录后再点一次书签。" });
        return;
      }
      try {
        window.opener?.postMessage({ type: "sj-ready" }, JWXT_ORIGIN);
      } catch {
        /* 教务页面已经关了 */
      }
    }, 500);
    return () => {
      removeEventListener("message", onMessage);
      clearInterval(ping);
    };
  }, [fromJwxt]);

  async function confirmImport(plan: ImportPlan, credits: Record<string, number>, drop: string[]) {
    await replace(applyImport(state, plan, new Date(), credits, drop));
    const added = plan.unresolved.filter((u) => (credits[u.code] ?? 0) > 0);
    const count = (status: ImportedRecord["status"]) => countStatus(plan, status) + added.filter((u) => u.status === status).length;
    const planned = plan.upcoming ? count("计划修读") : 0;
    setFlash({
      message: `已导入教务数据：已修读 ${count("已修读")} 门、正在修读 ${count("正在修读")} 门` + (planned
        ? `，${stage(plan.upcoming!.term)}课表里的 ${planned} 门排进了计划${drop.length ? `，移出了 ${drop.length} 门` : ""}。你自己排在以后学期的其他课没有改动。`
        : "。以后学期的计划没有改动。"),
      undoImport: true,
    });
    navigate("/", true);
    scrollTo(0, 0); // 确认按钮在长长的预览底部，回到顶上才看得到「已导入……撤销导入」
  }

  async function restore(file: File) {
    try {
      const { state: restored, dropped } = parseBackup(await file.text());
      if (state && !confirm("恢复备份会替换这个浏览器里现在的数据。确定恢复吗？")) return;
      await replace(restored);
      setFlash({ message: `已从备份恢复：${restored.program.name}。${dropped.length ? droppedMessage(dropped) : ""}` });
      navigate("/", true);
    } catch (err) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "备份文件读不出来。" });
    }
  }

  const receiving = fromJwxt && phase.kind === "reading";

  return (
    <div class="mx-auto mt-10 max-w-[640px]">
      {welcome ? (
        <>
          <hgroup>
            <p class="text-xs text-ink-2">中南财经政法大学 · 本科四年选课规划</p>
            <h1 class="mt-2 font-serif text-2xl font-semibold tracking-wide">把四年的课，<span class="inline-block">排明白</span></h1>
          </hgroup>
          <p class="mt-3 text-base text-ink-2">导入教务数据，算清离毕业还差多少学分，排好剩下的学期。</p>
        </>
      ) : (
        <hgroup>
          <h1 class="font-serif text-2xl font-semibold tracking-wide">重新导入教务数据</h1>
          <p class="mt-2 text-sm text-ink-2">过去和本学期以教务为准，以后学期的计划不变。</p>
        </hgroup>
      )}

      {phase.kind === "error" && (
        <p role="alert" class="mt-8 flex gap-2 rounded-lg border border-danger/30 bg-surface px-4 py-3 text-sm text-danger">
          <Icon name="triangle-alert" size={14} class="mt-1 shrink-0" />{phase.message}
        </p>
      )}
      {phase.kind === "preview" && (
        <>
          {oldBookmark && (
            <p class="mt-8 flex gap-2 text-xs text-ink-2">
              <Icon name="info" size={14} class="mt-0.5 shrink-0" />
              <span>书签有新版：在「重新导入」页把「导入教务数据」重新拖到书签栏，下学期课表一公布就能读到。</span>
            </p>
          )}
          <Preview plan={phase.plan} missing={missingFromUpcoming(state, phase.plan)} onConfirm={confirmImport} onPlan={(plan) => setPhase({ kind: "preview", plan })}
            onCancel={() => { setPhase({ kind: "idle" }); navigate("/", true); }} />
        </>
      )}

      {receiving && (
        <p role="status" class="mt-8 flex items-center gap-2 rounded-lg border border-line bg-surface p-5 text-sm text-ink-2">
          <Icon name="refresh-cw" class="animate-spin" />正在从教务系统接收数据…
        </p>
      )}

      {phase.kind !== "preview" && !receiving && onPhone && <PhoneGuide onRestore={() => fileInput.current?.click()} onShowSteps={() => setOnPhone(false)} />}
      {phase.kind !== "preview" && !receiving && !onPhone && (
        <section aria-labelledby="import-steps" class="mt-8 rounded-lg border border-line bg-surface p-6">
          <h2 id="import-steps" class="sr-only">导入步骤</h2>
          <ol class="grid gap-6">
            <Step n={1} id="step-bookmark" title="把「导入教务数据」拖到书签栏"
              hint="只需一次。看不到书签栏时按 Ctrl + Shift + B（Mac 为 ⌘ + Shift + B）。">
              <a href={href} draggable aria-describedby="step-bookmark-hint"
                class={`${buttonClass("secondary")} mt-3 cursor-grab active:cursor-grabbing`}
                onClick={(e) => { e.preventDefault(); setDragHint(true); }}>
                <Icon name="graduation-cap" />导入教务数据
              </a>
              {dragHint && <p role="status" class="mt-2 text-xs text-gold">请按住它拖到书签栏，不要直接点。</p>}
            </Step>
            <Step n={2} id="step-login" title="登录教务系统，点书签"
              hint="导完后教务页面会自动关闭，回到这里确认。">
              <a href={JWXT_LOGIN} target="sj-jwxt" rel="opener" aria-describedby="step-login-hint"
                class={`${buttonClass("primary")} mt-3`} onClick={() => setPhase({ kind: "login" })}>
                {phase.kind === "login" ? "重新打开教务系统" : "去教务系统登录"}<Icon name="arrow-right" size={14} />
              </a>
              <p role="status" class="mt-2 flex items-center gap-2 text-xs text-ink-2 empty:hidden">
                {phase.kind === "login" && "已打开教务系统。登录后，点书签栏里的「导入教务数据」。"}
                {phase.kind === "reading" && <><Icon name="refresh-cw" size={14} class="animate-spin" />正在从教务系统读取…</>}
              </p>
            </Step>
          </ol>
        </section>
      )}

      <ul class="mt-6 grid gap-2 text-xs text-ink-2">
        <li class="flex gap-2"><Icon name="lock" size={14} class="mt-0.5 shrink-0" /><span>学旅拿不到你的账号、密码和登录状态；数据只存在这个浏览器里，不读取姓名和学号。</span></li>
        {!onPhone && (
          <li class="flex gap-2"><Icon name="info" size={14} class="mt-0.5 shrink-0" />
            <span>换了浏览器？<button type="button" class="font-medium text-blue underline-offset-4 hover:underline" onClick={() => fileInput.current?.click()}>用备份文件恢复</button></span>
          </li>
        )}
      </ul>
      <input ref={fileInput} type="file" accept=".json,application/json" class="hidden" aria-label="选择备份文件"
        onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) void restore(f); e.currentTarget.value = ""; }} />
    </div>
  );
}

/** 手机和平板：没有能拖书签的书签栏，导入走不通。微信、QQ 里打开的也算。 */
function isPhone(): boolean {
  return /Android|iPhone|iPad|iPod|HarmonyOS|Mobile/i.test(navigator.userAgent)
    || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1); // iPad 默认自称 Mac
}

/** 复制文字；微信等内置浏览器不给剪贴板权限时用老办法。 */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
    box.style.cssText = "position:fixed;opacity:0";
    document.body.append(box);
    box.select();
    const ok = document.execCommand("copy");
    box.remove();
    return ok;
  }
}

function PhoneGuide({ onRestore, onShowSteps }: { onRestore(): void; onShowSteps(): void }) {
  const [copied, setCopied] = useState<"" | "ok" | "failed">("");
  return (
    <section aria-labelledby="phone-guide" class="mt-8 rounded-lg border border-line bg-surface p-6">
      <h2 id="phone-guide" class="text-base font-semibold">第一次导入要用电脑</h2>
      <p class="mt-1 text-sm text-ink-2">把链接发到电脑，用浏览器打开。</p>
      <p class="mt-4 select-all break-all text-base">{location.host}</p>
      <button type="button" class={`${buttonClass("primary")} mt-3 h-11 w-full`}
        onClick={() => void copyText(location.href).then((ok) => setCopied(ok ? "ok" : "failed"))}>
        {copied === "ok" ? <><Icon name="check" />已复制</> : "复制链接"}
      </button>
      <p role="status" class="mt-2 text-sm text-ink-2 empty:hidden">
        {copied === "ok" && "发到微信「文件传输助手」，再在电脑上打开。"}
        {copied === "failed" && "没能复制，请长按上面的网址复制。"}
      </p>
      <h3 class="mt-8 text-base font-semibold">电脑上已经导入过</h3>
      <p class="mt-1 text-sm text-ink-2">在电脑上点「下载备份」，把文件发到手机，就能在这里打开。</p>
      <button type="button" class={`${buttonClass("secondary")} mt-3 h-11 w-full`} onClick={onRestore}>选择备份文件</button>
      <button type="button" class="mt-6 text-sm text-blue underline-offset-4 hover:underline" onClick={onShowSteps}>我就在用电脑，显示导入步骤</button>
    </section>
  );
}

function Step({ n, id, title, hint, children }: { n: number; id: string; title: string; hint: string; children?: preact.ComponentChildren }) {
  return (
    <li class="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
      <span class="num flex size-7 items-center justify-center rounded-full bg-fill text-sm font-semibold" aria-hidden="true">{n}</span>
      <div>
        <h3 id={id} class="font-medium">{title}</h3>
        <p id={`${id}-hint`} class="mt-1 text-xs text-ink-2">{hint}</p>
        {children}
      </div>
    </li>
  );
}

/** 导入预览：先给同学看培养方案和会写进哪些课，确认后才保存。培养方案有 error 级问题时不能导入。 */
function Preview({ plan, missing, onConfirm, onPlan, onCancel }: {
  plan: ImportPlan;
  /** 原来排在下学期、教务的下学期课表里没有的课 */
  missing: Course[];
  onConfirm(plan: ImportPlan, credits: Record<string, number>, drop: string[]): void;
  /** AI 补录加了课以后的新预览 */
  onPlan(plan: ImportPlan): void;
  onCancel(): void;
}) {
  const [busy, setBusy] = useState(false);
  // 查不到学分的课：同学手填的学分（文本框原样存，确认时再转数字；不填 = 跳过）
  const [typed, setTyped] = useState<Record<string, string>>({});
  // 勾选了要移出下学期的课；默认都留着
  const [dropped, setDropped] = useState<Record<string, boolean>>({});
  const drop = missing.filter((c) => dropped[c.code]).map((c) => c.code);
  const credits: Record<string, number> = {};
  for (const u of plan.unresolved) {
    const n = Number(typed[u.code]);
    if (typed[u.code] && Number.isFinite(n) && n > 0 && n <= 30) credits[u.code] = n;
  }
  const filled = plan.unresolved.filter((u) => Object.hasOwn(credits, u.code))
    .map((u) => ({ ...u, course: { ...placeholder(u), credits: credits[u.code]! } }));
  const records = [...plan.records, ...filled];
  const rows: Row[] = records.map((r) => ({ course: r.course, term: r.term, status: r.status, score: r.score,
    note: "note" in r ? r.note : null, attempt: false }));
  // 之前没通过的那几次也列在各自学期里（不计学分）
  const attempts: Row[] = records.flatMap((r) => r.failed.map((a) => ({
    course: r.course, term: a.term, status: "未通过" as const, score: a.score, note: null, attempt: true,
  })));
  const groups: [string, Row[], string][] = [
    ["已修读", rows.filter((r) => r.status === "已修读"), "text-ink"],
    ["正在修读", rows.filter((r) => r.status === "正在修读"), "text-ink"],
  ];
  const upcoming = rows.filter((r) => r.status === "计划修读");
  if (plan.upcoming && upcoming.length) groups.push([`${stage(plan.upcoming.term)}计划`, upcoming, "text-ink"]);
  const byTerm = new Map<number, Row[]>();
  for (const r of [...rows, ...attempts].sort((a, b) => a.term - b.term ||
    a.course.code.localeCompare(b.course.code))) {
    byTerm.set(r.term, [...(byTerm.get(r.term) ?? []), r]);
  }
  const errors = plan.issues.filter((i) => i.level === "error");
  const warnings = plan.issues.filter((i) => i.level === "warning");
  const required = plan.program.requirements.reduce((s, r) => s + r.credits, 0);
  const courseCount = Object.keys(plan.program.courses).length;

  return (
    <section class="mt-8 rounded-lg border border-line bg-surface p-6">
      <p class="text-xs text-ink-2">{plan.student.major}{plan.student.className ? ` · ${plan.student.className}` : ""} · {plan.student.enrollmentYear} 级 · 现在是{stage(plan.term)}</p>
      <h2 class="mt-1 font-serif text-lg font-semibold">确认导入</h2>

      <div class="mt-5 rounded-md bg-fill px-4 py-3">
        <p class="text-xs text-ink-2">你的培养方案</p>
        <p class="mt-1 text-sm"><span class="num font-semibold">{courseCount}</span> 门方案课 · 毕业要求 <span class="num font-semibold">{formatCredits(required)}</span> 学分</p>
        <ul class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-ink-2">
          {plan.program.categoryOrder.map((c) => (
            <li key={c}>{plan.program.categoryNames[c]} <span class="num">{formatCredits(plan.program.requirements.filter((r) => r.category === c).reduce((s, r) => s + r.credits, 0))}</span></li>
          ))}
        </ul>
      </div>

      {errors.length > 0 && (
        <div role="alert" class="mt-4 rounded-md border border-danger/30 px-3 py-2 text-sm text-danger">
          {errors.map((i) => <p key={i.code} class="flex gap-2"><Icon name="triangle-alert" size={14} class="mt-1 shrink-0" />{i.message}</p>)}
          <p class="mt-1 text-xs text-ink-2">这种情况先不导入。可以在教务系统里打开「培养方案」页面确认能看到课程表后，再点一次书签；还不行的话，请把你的专业和年级告诉学旅的作者。</p>
        </div>
      )}

      <dl class={`mt-5 grid gap-3 ${groups.length > 2 ? "grid-cols-3" : "grid-cols-2"}`}>
        {groups.map(([label, rows, tone]) => (
          <div key={label} class="min-w-0 rounded-md bg-fill px-3 py-3 sm:px-4">
            <dt class="text-xs text-ink-2">{label}</dt>
            <dd class={`num mt-0.5 text-xl font-semibold ${tone}`}>{rows.length}<span class="ml-0.5 text-xs font-normal text-ink-2">门</span></dd>
            <dd class="num whitespace-nowrap text-xs text-ink-2">{formatCredits(sum(rows))} 学分</dd>
          </div>
        ))}
      </dl>

      <div class="mt-5 flex flex-col gap-1">
        {[...byTerm].map(([term, list]) => (
          <details key={term} class="group rounded-md border border-line" open={term === plan.term}>
            <summary class="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm">
              <Icon name="chevron-right" size={14} class="text-ink-2 transition-transform group-open:rotate-90" />
              <span class="font-medium">{stage(term)}</span>
              <span class="num text-xs text-ink-2">{list.length} 门 · {formatCredits(sum(list.filter((r) => r.status !== "未通过")))} 学分</span>
            </summary>
            <ul class="border-t border-line px-3 py-1">
              {list.map((r) => (
                <li key={r.course.code + (r.attempt ? "-failed" : "")} class="flex items-baseline gap-3 py-1.5 text-sm">
                  <span class="min-w-0 flex-1 break-words">
                    {r.course.name}
                    {!r.course.inProgram && <span class="ml-1.5 text-xs text-ink-2">自选 · {r.course.nature}</span>}
                    {r.note && <span class="ml-1.5 text-xs text-ink-2" title={r.note}>{r.note === NOTE_PENDING ? "成绩待确认" : r.note}</span>}
                  </span>
                  <span class="num shrink-0 text-xs text-ink-2">{formatCredits(r.course.credits)} 学分</span>
                  <span class="num w-12 shrink-0 text-right text-xs text-ink-2">
                    {r.status === "正在修读" ? "在修" : r.status === "计划修读" ? "计划"
                      : r.status === "未通过" ? (r.score !== null ? scoreText(r.score) : "不合格")
                      : r.score !== null ? scoreText(r.score) : "已修"}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>

      {plan.unresolved.length > 0 && (
        <div class="mt-4 rounded-md border border-line px-4 py-3">
          <p class="text-sm font-medium">这 {plan.unresolved.length} 门课查不到学分</p>
          <p class="mt-1 text-xs text-ink-2">它们不在你的培养方案里，学旅的开课库里也没有（比如微专业、辅修的课）。填上学分就会一起导入，记成自选课；不填就跳过。</p>
          <ul class="mt-2">
            {plan.unresolved.map((u) => (
              <li key={u.code} class="flex items-center gap-3 py-1.5 text-sm">
                <span class="min-w-0 flex-1 break-words">{u.name}
                  <span class="ml-1.5 text-xs text-ink-2">{stage(u.term)} · {u.status === "正在修读" ? "在修" : u.status === "计划修读" ? "计划" : u.status}{u.attr ? ` · ${u.attr}` : ""}</span>
                </span>
                <label class="flex shrink-0 items-center gap-1.5 text-xs text-ink-2">
                  <input type="number" inputMode="decimal" min="0" max="30" step="0.25" placeholder="跳过"
                    class="num w-16 rounded-md border border-line bg-surface px-2 py-1 text-right text-sm text-ink"
                    aria-label={`「${u.name}」的学分`} value={typed[u.code] ?? ""}
                    onInput={(e) => { const v = e.currentTarget.value; setTyped((t) => ({ ...t, [u.code]: v })); }} />学分
                </label>
              </li>
            ))}
          </ul>
        </div>
      )}

      {plan.upcoming && missing.length > 0 && (
        <fieldset class="mt-4 rounded-md border border-line px-4 py-3">
          <legend class="sr-only">{stage(plan.upcoming.term)}计划里教务没有的课</legend>
          <p class="text-sm font-medium">有 {missing.length} 门课不在教务的{stage(plan.upcoming.term)}课表里</p>
          <p class="mt-1 text-xs text-ink-2">你之前把它们排在了{stage(plan.upcoming.term)}。已经退掉的请勾选，导入时会移出{stage(plan.upcoming.term)}；不勾选就保留。</p>
          <ul class="mt-2">
            {missing.map((c) => (
              <li key={c.code}>
                <label class="flex cursor-pointer items-baseline gap-2 py-1.5 text-sm">
                  <input type="checkbox" class="translate-y-0.5 accent-[var(--blue)]" checked={Boolean(dropped[c.code])}
                    onChange={(e) => { const on = e.currentTarget.checked; setDropped((d) => ({ ...d, [c.code]: on })); }} />
                  <span class="min-w-0 flex-1 break-words">{c.name}
                    <span class="ml-1.5 text-xs text-ink-2">{c.inProgram ? "移出后回到课程库" : "自选课，移出后会删掉"}</span></span>
                  <span class="num shrink-0 text-xs text-ink-2">{formatCredits(c.credits)} 学分</span>
                </label>
              </li>
            ))}
          </ul>
        </fieldset>
      )}

      {/* 构建时没给 Turnstile 站点密钥 = 还没开通，不显示入口 */}
      {TURNSTILE_SITEKEY && <AiSupplement plan={plan} onAdd={(records) => onPlan(withAiRecords(plan, records))} />}

      {(plan.warnings.length > 0 || warnings.length > 0) && (
        <ul class="mt-4 grid gap-1 rounded-md bg-gold/10 px-3 py-2 text-xs text-gold">
          {[...warnings.map((w) => w.message), ...plan.warnings].map((w) => (
            <li key={w} class="flex gap-2"><Icon name="triangle-alert" size={14} class="mt-0.5 shrink-0" /><span>{w}</span></li>
          ))}
        </ul>
      )}

      <p class="mt-5 text-xs text-ink-2">
        过去和本学期以教务系统为准：你在这些学期里排的、教务里没有的课会回到课程库；{Object.keys(plan.sections).length > 0 ? "本学期的教学班按教务课表选好；" : ""}{plan.upcoming && upcoming.length > 0
          ? `${stage(plan.upcoming.term)}的课表已经公布，里面的课会排进${stage(plan.upcoming.term)}的计划，你自己排在以后学期的其他课不动。`
          : "以后学期的计划不动。"}导入后可以撤销。
      </p>
      <div class="mt-4 flex items-center justify-end gap-2">
        <button type="button" class={buttonClass("ghost")} onClick={onCancel}>取消</button>
        <button type="button" class={buttonClass("primary")} disabled={busy || errors.length > 0}
          onClick={() => { setBusy(true); onConfirm(plan, credits, drop); }}>
          <Icon name="check" />确认导入
        </button>
      </div>
    </section>
  );
}

/** 查不到学分的课在预览里先按同学填的学分显示（和 applyImport 生成的自选课一致） */
function placeholder(u: UnresolvedCourse): Course {
  return {
    code: u.code, name: u.name, credits: 0, category: "general_education", nature: u.attr === "通选" ? "选修" : "跨专业",
    offeredTerm: null, subcategory: null, prerequisiteCode: null, creditCountTo: null, inProgram: false,
  };
}
