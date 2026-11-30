// 导入页（也是还没有数据时的首页）。流程（移植自 Flask 版 import.html + import.js + _import_preview.html）：
//   1. 同学把「导入教务数据」拖到书签栏，登录教务系统，在教务页面上点书签；
//   2. 书签以同学自己的身份读培养方案执行计划、成绩、学业完成情况、课表、学籍，打开 /import?from=jwxt，
//      用 postMessage 把数据交给这个页面（只认 jwxt.zuel.edu.cn 发来的）；
//   3. 这里在浏览器里生成培养方案和修读记录，先给同学看预览（培养方案有问题时说明怎么办），确认后存进 IndexedDB。
// 数据从头到尾不经过学旅的服务器。另外可以用之前下载的备份文件恢复。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { stage } from "../domain/calendar";
import { formatCredits } from "../domain/format";
import { applyImport, buildImportPlan, countStatus, type ImportPlan, type ImportedRecord } from "../domain/jwxt";
import prerequisites from "../data/prerequisites.json";
import { bookmarkletHref, JWXT_LOGIN, JWXT_ORIGIN } from "../import/bookmarklet";
import { navigate } from "../app/router";
import { useStore } from "../app/store";
import { parseBackup } from "../storage/db";
import { buttonClass, Icon } from "../ui/ui";

type Phase =
  | { kind: "idle" }
  | { kind: "waiting" }
  | { kind: "preview"; plan: ImportPlan }
  | { kind: "error"; message: string };

const sum = (rows: ImportedRecord[]) => rows.reduce((s, r) => s + r.course.credits, 0);

export function ImportPage({ welcome }: { welcome: boolean }) {
  const { state, replace, setFlash } = useStore();
  const fromJwxt = useMemo(() => new URLSearchParams(location.search).has("from") && Boolean(window.opener), []);
  const [phase, setPhase] = useState<Phase>(fromJwxt ? { kind: "waiting" } : { kind: "idle" });
  const href = useMemo(() => bookmarkletHref(location.origin), []);
  const fileInput = useRef<HTMLInputElement>(null);

  // 只在开发环境：/import?dev-payload 用测试数据（test/golden/jwxt-payload.json）走一遍预览，生产构建里这段会被删掉
  useEffect(() => {
    if (!import.meta.env.DEV || !new URLSearchParams(location.search).has("dev-payload")) return;
    fetch("/test/golden/jwxt-payload.json")
      .then((r) => r.json())
      .then((payload) => setPhase({ kind: "preview", plan: buildImportPlan(payload, { prerequisites }) }))
      .catch((err) => setPhase({ kind: "error", message: String(err) }));
  }, []);

  // 从教务页面点书签打开时：告诉对方「准备好了」，等它把数据发过来
  useEffect(() => {
    if (!fromJwxt) return;
    let received = false;
    const onMessage = (e: MessageEvent) => {
      if (e.origin !== JWXT_ORIGIN || e.source !== window.opener || !e.data || received) return;
      if (e.data.type === "sj-jwxt") {
        received = true;
        try {
          setPhase({ kind: "preview", plan: buildImportPlan(e.data.payload, { prerequisites }) });
        } catch (err) {
          setPhase({ kind: "error", message: err instanceof Error ? err.message : "读取教务数据失败。" });
        }
      } else if (e.data.type === "sj-jwxt-error") {
        received = true;
        setPhase({ kind: "error", message: String(e.data.message || "读取教务数据失败。") });
      }
    };
    addEventListener("message", onMessage);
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

  async function confirmImport(plan: ImportPlan) {
    await replace(applyImport(state, plan, new Date()));
    setFlash({
      message: `已导入教务数据：已修读 ${countStatus(plan, "已修读")} 门、未通过 ${countStatus(plan, "未通过")} 门、正在修读 ${countStatus(plan, "正在修读")} 门。以后学期的计划没有改动。`,
      undoImport: true,
    });
    navigate("/", true);
  }

  async function restore(file: File) {
    try {
      const restored = parseBackup(await file.text());
      if (state && !confirm("恢复备份会替换这个浏览器里现在的数据。确定恢复吗？")) return;
      await replace(restored);
      setFlash({ message: `已从备份恢复：${restored.program.name}。` });
      navigate("/", true);
    } catch (err) {
      setPhase({ kind: "error", message: err instanceof Error ? err.message : "备份文件读不出来。" });
    }
  }

  return (
    <div class="mx-auto mt-10 max-w-[720px]">
      {welcome ? (
        <>
          <p class="text-xs text-ink-2">中南财经政法大学本科生 · 四年选课规划</p>
          <h1 class="mt-2 font-serif text-2xl font-semibold tracking-wide">把四年的课，<span class="inline-block">排明白</span></h1>
          <p class="mt-3 max-w-[560px] text-base text-ink-2">
            先导入你的教务数据：学旅按你自己的培养方案，填好已经修完、正在修读的课和成绩，算出离毕业还差多少学分，再帮你排好剩下的学期、挑好这学期的教学班。
          </p>
        </>
      ) : (
        <>
          <h1 class="font-serif text-2xl font-semibold tracking-wide">导入教务数据</h1>
          <p class="mt-2 text-sm text-ink-2">从教务系统重新读你的培养方案、各门课成绩和本学期课表。过去和本学期以教务为准，以后学期的计划不动。</p>
        </>
      )}

      {phase.kind === "waiting" && (
        <section class="mt-8 rounded-lg border border-line bg-surface p-5" aria-live="polite">
          <p class="flex items-center gap-2 text-sm text-ink-2"><Icon name="refresh-cw" class="animate-spin" />正在从教务系统接收数据…</p>
        </section>
      )}
      {phase.kind === "error" && (
        <section class="mt-8 rounded-lg border border-danger/30 bg-surface p-5 text-sm text-danger" role="alert">
          <p>{phase.message}</p>
        </section>
      )}
      {phase.kind === "preview" && <Preview plan={phase.plan} onConfirm={confirmImport} onCancel={() => navigate("/", true)} />}

      {phase.kind !== "preview" && phase.kind !== "waiting" && (
        <section class="mt-8 rounded-lg border border-line bg-surface p-6">
          <ol class="grid gap-6">
            <Step n={1} title="把下面这个按钮拖到浏览器的书签栏" hint="只需要做一次。看不到书签栏的话，按 Ctrl + Shift + B（Mac 是 ⌘ + Shift + B）打开。手机浏览器不方便用书签，请在电脑上导入。">
              <a href={href} draggable class={`${buttonClass("primary")} mt-3 cursor-grab active:cursor-grabbing`}
                onClick={(e) => { e.preventDefault(); alert("请把这个按钮拖到浏览器的书签栏，然后在教务系统的页面上点它。"); }}>
                <Icon name="graduation-cap" />导入教务数据
              </a>
            </Step>
            <Step n={2} title="打开教务系统，自己登录" hint="走学校的统一身份认证，企业微信扫码、短信、密码都可以。">
              <a href={JWXT_LOGIN} target="_blank" rel="noopener" class={`${buttonClass("secondary")} mt-3`}>打开教务系统<Icon name="arrow-right" size={14} /></a>
            </Step>
            <Step n={3} title="在教务系统的页面上，点书签栏里的「导入教务数据」" hint="学旅会弹出一个新窗口，先给你看会导入哪些课，确认后才保存。" />
          </ol>
        </section>
      )}

      <section class="mt-6 grid gap-3 text-xs text-ink-2 sm:grid-cols-2">
        <p class="flex gap-2"><Icon name="lock" size={14} class="mt-0.5 shrink-0" /><span>学旅拿不到你的账号、密码和登录状态：书签只在你自己的浏览器里读你本来就能看到的页面。</span></p>
        <p class="flex gap-2"><Icon name="info" size={14} class="mt-0.5 shrink-0" /><span>培养方案、成绩和课表只存在你这个浏览器里，不上传到任何服务器；不读取姓名、学号，只用到年级、专业和班级。</span></p>
      </section>

      <p class="mt-6 text-xs text-ink-2">
        换了浏览器或电脑？
        <button type="button" class="font-medium text-blue underline-offset-4 hover:underline" onClick={() => fileInput.current?.click()}>用备份文件恢复</button>
        <input ref={fileInput} type="file" accept=".json,application/json" class="hidden"
          onChange={(e) => { const f = e.currentTarget.files?.[0]; if (f) void restore(f); e.currentTarget.value = ""; }} />
      </p>
    </div>
  );
}

function Step({ n, title, hint, children }: { n: number; title: string; hint: string; children?: preact.ComponentChildren }) {
  return (
    <li class="grid grid-cols-[28px_minmax(0,1fr)] gap-x-3">
      <span class="num flex size-7 items-center justify-center rounded-full bg-fill text-sm font-semibold">{n}</span>
      <div>
        <p class="font-medium">{title}</p>
        <p class="mt-1 text-xs text-ink-2">{hint}</p>
        {children}
      </div>
    </li>
  );
}

/** 导入预览：先给同学看培养方案和会写进哪些课，确认后才保存。培养方案有 error 级问题时不能导入。 */
function Preview({ plan, onConfirm, onCancel }: { plan: ImportPlan; onConfirm(plan: ImportPlan): void; onCancel(): void }) {
  const [busy, setBusy] = useState(false);
  const groups: [string, ImportedRecord[], string][] = [
    ["已修读", plan.records.filter((r) => r.status === "已修读"), "text-ink"],
    ["正在修读", plan.records.filter((r) => r.status === "正在修读"), "text-ink"],
    ["未通过", plan.records.filter((r) => r.status === "未通过"), "text-danger"],
  ];
  const byTerm = new Map<number, ImportedRecord[]>();
  for (const r of [...plan.records].sort((a, b) => a.term - b.term || a.course.code.localeCompare(b.course.code))) {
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
          <p class="mt-1 text-xs text-ink-2">这种情况先不导入。可以在教务系统里打开「培养方案」页面确认能看到课程表后，再点一次书签；还不行的话，请点右上角「反馈」告诉我们你的专业和年级。</p>
        </div>
      )}

      <dl class="mt-5 grid grid-cols-3 gap-3">
        {groups.map(([label, rows, tone]) => (
          <div key={label} class="min-w-0 rounded-md bg-fill px-3 py-3 sm:px-4">
            <dt class="text-xs text-ink-2">{label}</dt>
            <dd class={`num mt-0.5 text-xl font-semibold ${tone}`}>{rows.length}<span class="ml-0.5 text-xs font-normal text-ink-2">门</span></dd>
            <dd class="num whitespace-nowrap text-xs text-ink-2">{formatCredits(sum(rows))} 学分</dd>
          </div>
        ))}
      </dl>

      <div class="mt-5 flex flex-col gap-1">
        {[...byTerm].map(([term, rows]) => (
          <details key={term} class="group rounded-md border border-line" open={term === plan.term}>
            <summary class="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-sm">
              <Icon name="chevron-right" size={14} class="text-ink-2 transition-transform group-open:rotate-90" />
              <span class="font-medium">{stage(term)}</span>
              <span class="num text-xs text-ink-2">{rows.length} 门 · {formatCredits(sum(rows))} 学分</span>
            </summary>
            <ul class="border-t border-line px-3 py-1">
              {rows.map((r) => (
                <li key={r.course.code} class="flex items-baseline gap-3 py-1.5 text-sm">
                  <span class="min-w-0 flex-1 break-words">
                    {r.course.name}
                    {!r.course.inProgram && <span class="ml-1.5 text-xs text-ink-2">自选 · {r.course.nature}</span>}
                    {r.note && <span class="ml-1.5 text-xs text-gold">{r.note}</span>}
                  </span>
                  <span class="num shrink-0 text-xs text-ink-2">{formatCredits(r.course.credits)} 学分</span>
                  <span class={`num w-12 shrink-0 text-right text-xs ${r.status === "未通过" ? "font-medium text-danger" : "text-ink-2"}`}>
                    {r.status === "正在修读" ? "在修" : r.score !== null ? formatCredits(Math.round(r.score * 10) / 10) : r.status}
                    {r.status === "未通过" ? " 未通过" : ""}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>

      {(plan.warnings.length > 0 || warnings.length > 0) && (
        <ul class="mt-4 grid gap-1 rounded-md bg-gold/10 px-3 py-2 text-xs text-gold">
          {[...warnings.map((w) => w.message), ...plan.warnings].map((w) => (
            <li key={w} class="flex gap-2"><Icon name="triangle-alert" size={14} class="mt-0.5 shrink-0" /><span>{w}</span></li>
          ))}
        </ul>
      )}

      <p class="mt-5 text-xs text-ink-2">
        过去和本学期以教务系统为准：你在这些学期里排的、教务里没有的课会回到课程库；{Object.keys(plan.sections).length > 0 ? "本学期的教学班按教务课表选好；" : ""}以后学期的计划不动。导入后可以撤销。
      </p>
      <div class="mt-4 flex items-center justify-end gap-2">
        <button type="button" class={buttonClass("ghost")} onClick={onCancel}>取消</button>
        <button type="button" class={buttonClass("primary")} disabled={busy || errors.length > 0}
          onClick={() => { setBusy(true); onConfirm(plan); }}>
          <Icon name="check" />确认导入
        </button>
      </div>
    </section>
  );
}
