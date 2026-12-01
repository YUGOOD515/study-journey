// 导入预览里的「还有课没导进来？」：同学粘贴文字或添加截图 → AI 认出课程 → 在这里补学期、学分，勾选后并进这次导入。
// 识别结果只是候选，什么都不会自动写进去；确认导入前还能在上面的学期列表里看到，导入后也能撤销。
import { useEffect, useMemo, useRef, useState } from "preact/hooks";
import { moduleVersion, stage } from "../../domain/calendar";
import { formatCredits } from "../../domain/format";
import { AI_MAX_IMAGES, AI_MAX_TEXT, aiRecord, aiStatus as statusOf, draftsFrom, type AiDraft, type Finders } from "../../domain/ai-import";
import type { ImportedRecord, ImportPlan } from "../../domain/jwxt";
import { courseFinder, courseNameFinder } from "../../domain/offerings";
import type { Term } from "../../domain/types";
import { loadCourseIndex } from "../../app/offerings";
import { AiError, aiStatus, compressImage, mountTurnstile, recognize, startSession, TURNSTILE_SITEKEY } from "../../app/ai";
import { buttonClass, Icon, iconButtonClass } from "../../ui/ui";

interface Pick { on: boolean; term: Term | null; credits: string }

export function AiSupplement({ plan, onAdd }: { plan: ImportPlan; onAdd(records: ImportedRecord[]): void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [images, setImages] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [remaining, setRemaining] = useState<number | null>(null);
  /** null = 还不知道；false = 要先做人机验证 */
  const [verified, setVerified] = useState<boolean | null>(null);
  const [drafts, setDrafts] = useState<AiDraft[] | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [finders, setFinders] = useState<Finders>({});
  const fileInput = useRef<HTMLInputElement>(null);
  const widget = useRef<HTMLDivElement>(null);

  // 打开时查一下今天还剩几次、令牌还能不能用；顺便准备开课库（按课程号、课程名找课）
  useEffect(() => {
    if (!open) return;
    aiStatus()
      .then((s) => {
        if (!s.enabled) return setError("AI 补录还没开通。");
        setRemaining(s.remaining);
        setVerified(s.valid);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : "AI 补录暂时用不了。"));
    void loadCourseIndex().then((index) => {
      if (!index) return;
      const version = moduleVersion(plan.student.enrollmentYear);
      setFinders({ byCode: courseFinder(index, version), byName: courseNameFinder(index, version) });
    });
  }, [open, plan.student.enrollmentYear]);

  // 要做人机验证时放上 Turnstile；大多数情况下自动通过，不用点
  useEffect(() => {
    if (verified !== false || !widget.current) return;
    if (!TURNSTILE_SITEKEY) { setError("AI 补录还没开通。"); return; }
    return mountTurnstile(widget.current, (answer) => {
      startSession(answer)
        .then((r) => { setVerified(true); setRemaining(r.remaining); setError(null); })
        .catch((e: unknown) => setError(e instanceof Error ? e.message : "人机验证没通过。"));
    }, setError);
  }, [verified]);

  async function addImages(files: Iterable<File>) {
    setError(null);
    const list = [...files].filter((f) => f.type.startsWith("image/"));
    if (images.length + list.length > AI_MAX_IMAGES) setError(`一次最多 ${AI_MAX_IMAGES} 张截图。`);
    try {
      const added = await Promise.all(list.slice(0, AI_MAX_IMAGES - images.length).map(compressImage));
      setImages((prev) => [...prev, ...added].slice(0, AI_MAX_IMAGES));
    } catch (e) {
      setError(e instanceof Error ? e.message : "截图读不出来。");
    }
  }

  async function run() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const r = await recognize(text.trim(), images);
      setRemaining(r.remaining);
      const found = draftsFrom(r.courses, plan, finders);
      setDrafts(found.length ? found : null);
      setPicks(found.map((d) => {
        const credits = d.aiCredits === null ? "" : String(d.aiCredits);
        const ok = !("problem" in aiRecord(d, d.term, Number(credits) || null, plan.term));
        return { on: ok && !d.existing, term: d.term, credits };
      }));
      if (!found.length) setError("没认出课程。可以换个说法，或者截图清楚一点再试。");
      else if (r.truncated) setNotice("内容太多，AI 只读了前面一部分，剩下的可以再识别一次。");
    } catch (e) {
      if (e instanceof AiError && e.code === "token") setVerified(false);
      setError(e instanceof Error ? e.message : "AI 补录出错了。");
    } finally {
      setBusy(false);
    }
  }

  const results = useMemo(() => (drafts ?? []).map((d, i) => {
    const p = picks[i]!;
    const n = Number(p.credits);
    return aiRecord(d, p.term, p.credits && Number.isFinite(n) ? n : null, plan.term);
  }), [drafts, picks, plan.term]);
  const chosen = results.filter((r, i): r is ImportedRecord => picks[i]!.on && !("problem" in r));

  function add() {
    onAdd(chosen);
    setNotice(`已加入 ${chosen.length} 门，在上面的学期列表里能看到，点「确认导入」时一起保存。`);
    setDrafts(null);
    setText("");
    setImages([]);
  }

  const setPick = (i: number, patch: Partial<Pick>) => setPicks((ps) => ps.map((p, j) => (j === i ? { ...p, ...patch } : p)));
  const terms = Array.from({ length: plan.term }, (_, i) => i + 1);
  const canRun = !busy && verified === true && (text.trim() !== "" || images.length > 0) && remaining !== 0;

  if (!open) {
    return (
      <div class="mt-4 rounded-md border border-dashed border-line px-4 py-3">
        <p class="flex items-center gap-1.5 text-sm font-medium"><Icon name="wand-sparkles" size={14} />还有课没导进来？</p>
        <p class="mt-1 text-xs text-ink-2">微专业、辅修、交换、学分认定这类课，教务页面上可能读不到。把成绩单或通知的文字粘贴进来，或者添加截图，AI 帮你认出来，确认后和这次导入一起保存。</p>
        <button type="button" class={`${buttonClass("secondary", "sm")} mt-3`} onClick={() => setOpen(true)}>
          <Icon name="wand-sparkles" size={14} />用 AI 补录
        </button>
        {notice && <p role="status" class="mt-2 text-xs text-green">{notice}</p>}
      </div>
    );
  }

  return (
    <section aria-labelledby="ai-supplement" class="mt-4 rounded-md border border-line px-4 py-3"
      onPaste={(e) => { const files = e.clipboardData?.files; if (files?.length) { e.preventDefault(); void addImages(files); } }}>
      <div class="flex items-center justify-between gap-2">
        <h3 id="ai-supplement" class="flex items-center gap-1.5 text-sm font-medium"><Icon name="wand-sparkles" size={14} />用 AI 补录</h3>
        <button type="button" class={iconButtonClass} aria-label="收起 AI 补录" onClick={() => setOpen(false)}><Icon name="x" /></button>
      </div>

      {!drafts && (
        <>
          <textarea rows={5} maxLength={AI_MAX_TEXT} value={text} onInput={(e) => setText(e.currentTarget.value)}
            aria-label="要补录的课程（粘贴文字）"
            placeholder={"粘贴成绩单、选课结果或通知里的文字，比如：\n2025 春  微专业  区块链原理  2 学分  优秀\n2024-2025-1  辅修  法学导论  3 学分  81"}
            class="mt-3 w-full resize-y rounded-md border border-line bg-surface px-3 py-2 text-sm placeholder:text-ink-2/70" />
          <div class="mt-2 flex flex-wrap items-center gap-2">
            {images.map((src, i) => (
              <div key={i} class="relative">
                <img src={src} alt={`截图 ${i + 1}`} class="size-16 rounded-md border border-line object-cover" />
                <button type="button" aria-label={`去掉截图 ${i + 1}`} onClick={() => setImages((l) => l.filter((_, j) => j !== i))}
                  class="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-ink text-surface"><Icon name="x" size={12} /></button>
              </div>
            ))}
            {images.length < AI_MAX_IMAGES && (
              <button type="button" class={buttonClass("ghost", "sm")} onClick={() => fileInput.current?.click()}>
                <Icon name="plus" size={14} />添加截图
              </button>
            )}
            <span class="text-xs text-ink-2">也可以直接 Ctrl + V 粘贴截图，最多 {AI_MAX_IMAGES} 张</span>
          </div>
          <input ref={fileInput} type="file" accept="image/png,image/jpeg,image/webp" multiple class="hidden" aria-label="选择截图"
            onChange={(e) => { const f = e.currentTarget.files; if (f) void addImages(f); e.currentTarget.value = ""; }} />
          {verified === false && <div ref={widget} class="mt-3" />}
          <div class="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p class="flex min-w-0 flex-1 gap-1.5 text-xs text-ink-2">
              <Icon name="lock" size={14} class="mt-0.5 shrink-0" />
              <span>你粘贴的文字和截图会经过学旅转发给 DeepSeek 识别，学旅不保存。{remaining !== null && `今天还能用 ${remaining} 次。`}</span>
            </p>
            <button type="button" class={buttonClass("secondary")} disabled={!canRun} onClick={() => void run()}>
              {busy ? <><Icon name="refresh-cw" class="animate-spin" />正在识别…</> : <><Icon name="wand-sparkles" />识别</>}
            </button>
          </div>
          {busy && <p role="status" class="mt-2 text-xs text-ink-2">AI 正在读，一般 10 到 30 秒。</p>}
        </>
      )}

      {drafts && drafts.length > 0 && (
        <>
          <p class="mt-3 text-xs text-ink-2">认出 {drafts.length} 门课。勾选要加入的，学期和学分不对可以改；培养方案和开课库里有的课，学分按学旅的数据。</p>
          <ul class="mt-2 divide-y divide-line">
            {drafts.map((d, i) => {
              const p = picks[i]!;
              const r = results[i]!;
              const problem = "problem" in r ? r.problem : null;
              const status = p.term === null ? null : statusOf(p.term, d.score, plan.term);
              return (
                <li key={d.code} class="py-2">
                  <div class="flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
                    <label class="flex min-w-0 flex-1 basis-48 items-baseline gap-2">
                      <input type="checkbox" checked={p.on} disabled={!!problem} onChange={(e) => setPick(i, { on: e.currentTarget.checked })} class="translate-y-0.5" />
                      <span class="min-w-0 break-words">{d.name}
                        <span class="ml-1.5 text-xs text-ink-2">{d.matched ? (d.matched.inProgram ? "培养方案课" : "开课库") : "自选课"}</span>
                        {d.existing && <span class="ml-1.5 text-xs text-gold">已在导入里，勾选会替换</span>}
                      </span>
                    </label>
                    <select aria-label={`「${d.name}」的学期`} value={p.term ?? ""}
                      onChange={(e) => { const v = e.currentTarget.value; setPick(i, { term: v ? Number(v) : null, on: true }); }}
                      class="rounded-md border border-line bg-surface px-1.5 py-1 text-xs">
                      <option value="">选学期</option>
                      {terms.map((t) => <option key={t} value={t}>{stage(t)}</option>)}
                    </select>
                    {d.matched ? (
                      <span class="num w-16 text-right text-xs text-ink-2">{formatCredits(d.matched.credits)} 学分</span>
                    ) : (
                      <label class="flex items-center gap-1 text-xs text-ink-2">
                        <input type="number" inputMode="decimal" min="0" max="30" step="0.25" placeholder="?" value={p.credits}
                          aria-label={`「${d.name}」的学分`} onInput={(e) => setPick(i, { credits: e.currentTarget.value, on: true })}
                          class="num w-12 rounded-md border border-line bg-surface px-1.5 py-1 text-right text-sm text-ink" />学分
                      </label>
                    )}
                    <span class="num w-12 text-right text-xs text-ink-2">
                      {!status || "problem" in status ? "" : status.status === "正在修读" ? "在修"
                        : status.score !== null ? formatCredits(status.score) : status.status === "未通过" ? "不合格" : "已修"}
                    </span>
                  </div>
                  {problem && <p class="mt-1 pl-6 text-xs text-gold">{problem}</p>}
                </li>
              );
            })}
          </ul>
          <div class="mt-3 flex items-center justify-end gap-2">
            <button type="button" class={buttonClass("ghost", "sm")} onClick={() => { setDrafts(null); setNotice(null); }}>重新识别</button>
            <button type="button" class={buttonClass("secondary", "sm")} disabled={!chosen.length} onClick={add}>
              <Icon name="plus" size={14} />加入这次导入（{chosen.length} 门）
            </button>
          </div>
        </>
      )}

      {error && <p role="alert" class="mt-2 flex gap-1.5 text-xs text-danger"><Icon name="triangle-alert" size={14} class="mt-0.5 shrink-0" />{error}</p>}
      {notice && <p role="status" class="mt-2 text-xs text-green">{notice}</p>}
    </section>
  );
}
